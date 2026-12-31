/*
 * A linked Channel, one that belongs to an Organization's Workspace, as the Dashboard reads it.
 * The Channel names a Person only by an ID there. An unlinked Channel never touches this file:
 *
 * - Names. A login comes only from the Workspace page's own answer, so this page names exactly
 *   whom that page names to the same reader (OD-18). Everybody else is `Person 1a2b3c4d`.
 * - Access. Whether this reader may still read the Channel is asked with one small read. Once
 *   it is gone nothing more is asked, and no answer that was on its way is taken in.
 * - Refresh. The stream says nothing about what changed while it was not open, about a Task
 *   that was deleted or about a row that was hidden since, so the page reads those parts again.
 */

import type { Actor, Agent, ChannelEvent, HistoryGap, HistoryResponse, Person, RelayResponse, StreamMessage, Task, TaskListResponse } from "@shared/index";
import { channelKey, MAX_HISTORY_LIMIT, personFromLogin } from "@shared/index";
import type { SafeAgent } from "@shared/m1";
import { channelBase } from "@/lib/session";
import type { Page, Profiles, Roster } from "@/org/source";
import type { ConnectionState, HistoryPages, LoadedSnapshot, PartRead, Resync } from "./source";

type Timer = ReturnType<typeof setTimeout>;

/** The most pages a refresh reads again, of the Channel's history or of one Agent's or Task's. */
export const MAX_REFRESH_PAGES = 5;
/** The close code of a stream whose rights may have changed. */
const POLICY_CHANGED = 4403;
/** A refusal can be a passing one, while a policy change lands: how long until each further try. */
const REFUSED_RETRY_MS = [300, 1000, 2000];
/** How many refusals in a row say that access is gone, and the time between two of them. */
const PROBES = 3;
const PROBE_MS = 2000;
/** A question about access or names that has no answer by then has none. */
const NO_ANSWER_MS = 10_000;
/** How long a load waits for the names before the page is drawn without them. */
const NAMES_WAIT_MS = 1500;
/** The lists of Agents and Tasks are read again this long after every connection. */
const LISTS_AFTER_MS = [2000, 7000] as const;
/** History and names are read again at most this often. */
const REST_MS = 15_000;
/** Persons nobody has named yet cause a read of the names at most this often. */
const UNKNOWN_MS = 30_000;

const ACCESS_GONE = "You no longer have access to this Channel, or your sign-in has ended";

/** A refusal or failure with the status the Channel answered; 0 when it gave no answer. */
export class ChannelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const statusOf = (e: unknown) => (e instanceof ChannelError ? e.status : 0);
const isRefusal = (status: number) => status === 401 || status === 403 || status === 404;
const between = (from: number, to: number) => from + Math.random() * (to - from);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The wait after the first, second, … failure in a row: doubling from `first` to `most`. */
const backoff = (failures: number, first: number, most: number) => Math.min(most, first * 2 ** (failures - 1));

/** Reads once more after each 404, up to three times. `read` hears whether this is its last try. */
async function retryRefused<T>(read: (last: boolean) => Promise<T>, onRefused?: () => void, stopped = () => false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = REFUSED_RETRY_MS[attempt];
    try {
      return await read(wait === undefined);
    } catch (e) {
      if (isRefusal(statusOf(e))) onRefused?.();
      if (statusOf(e) !== 404 || wait === undefined) throw e;
      await sleep(wait * between(0.8, 1.2));
      if (stopped()) throw e;
    }
  }
}

/** Runs a read of history until it succeeds: at once, then after 5 s, doubling to 60 s. Returns how to stop it. */
export function untilRead(read: () => Promise<void>): () => void {
  let stopped = false;
  let timer: Timer | undefined;
  let failures = 0;
  const attempt = () => {
    retryRefused(read, undefined, () => stopped).catch(() => {
      failures += 1;
      if (!stopped) timer = setTimeout(attempt, backoff(failures, 5000, 60_000));
    });
  };
  attempt();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/* ── Names ────────────────────────────────────────────────── */

const shortId = (personId: string) => `Person ${personId.slice(0, 8)}`;

/** What the reader may call each Person: one answer of the Workspace page, never two merged. */
export class Names {
  private readonly logins = new Map<string, string>();

  constructor(
    /** The Person ID of who reads. */
    readonly reader: string,
    profiles: Profiles = {},
  ) {
    for (const [id, { login }] of Object.entries(profiles)) {
      const name = personFromLogin(login);
      if (name !== null) this.logins.set(id, name);
    }
  }

  /** The reader's login as the Channel takes it, or null while it is not loaded. */
  get myLogin(): string | null {
    return this.logins.get(this.reader) ?? null;
  }

  get me(): string {
    return this.myLogin ?? shortId(this.reader);
  }

  knows(personId: string): boolean {
    return this.logins.has(personId);
  }

  label(personId: string): string {
    if (personId === this.reader) return this.me;
    const login = this.logins.get(personId);
    // An account name can pass to somebody else: nobody else may look like the reader.
    return login === undefined || login === this.me ? shortId(personId) : login;
  }
}

/** The ID of the Person an Event is by. Only a linked Channel gives one. */
export function personIdOf(actor: Actor): string | undefined {
  return actor.kind === "person" ? (actor as { personId?: string }).personId : undefined;
}

const ownerOf = (agent: Agent) => (agent as Agent & Partial<SafeAgent>).ownerPersonId;

/** `list` with every label made anew, and the same list when no label changed. */
function relabel<T>(list: T[], idOf: (item: T) => string | undefined, labelOf: (item: T) => string, put: (item: T, label: string) => T, names: Names): T[] {
  let changed = false;
  const next = list.map((item) => {
    const id = idOf(item);
    if (id === undefined || labelOf(item) === names.label(id)) return item;
    changed = true;
    return put(item, names.label(id));
  });
  return changed ? next : list;
}

/** The one place that names who wrote an Event. Without `names`, on an unlinked Channel, nothing changes. */
export function labelEvents(events: ChannelEvent[], names: Names | undefined): ChannelEvent[] {
  if (names === undefined) return events;
  return relabel(
    events,
    (e) => personIdOf(e.actor),
    (e) => (e.actor as { person: string }).person,
    (e, person) => ({ ...e, actor: { ...e.actor, person } }) as ChannelEvent,
    names,
  );
}

/** The one place that names whose an Agent is. */
export function labelAgents(agents: Agent[], names: Names | undefined): Agent[] {
  if (names === undefined) return agents;
  return relabel(
    agents,
    ownerOf,
    (a) => a.person,
    (a, person) => ({ ...a, person }),
    names,
  );
}

/** The Persons behind these Events and Agents whom `names` does not name. */
export function unnamed(events: ChannelEvent[], agents: Agent[], names: Names): string[] {
  const ids = [...events.map((e) => personIdOf(e.actor)), ...agents.map(ownerOf)];
  return ids.filter((id): id is string => id !== undefined && id !== names.reader && !names.knows(id));
}

/** The only Person the page lists by itself: the reader, at their own browser's time. */
export function readerOf(names: Names): Person {
  return { name: names.me, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, joinedAt: "" };
}

/* ── The Channel's Workspace ──────────────────────────────── */

const workspaceKey = (repo: string) => `switchboard.workspace:${repo}`;

/** Keeps which Workspace `repo` belongs to, for this tab: only its ID, no name and nothing secret. */
export function rememberWorkspace(repo: string, workspaceId: string): void {
  try {
    sessionStorage.setItem(workspaceKey(repo), workspaceId);
  } catch {
    // storage blocked: the next page load searches again
  }
}

function rememberedWorkspace(repo: string): string | null {
  try {
    return sessionStorage.getItem(workspaceKey(repo));
  } catch {
    return null;
  }
}

function forgetWorkspace(repo: string): void {
  try {
    sessionStorage.removeItem(workspaceKey(repo));
  } catch {
    // storage blocked: there is nothing to forget
  }
}

/* ── Reading the Channel ──────────────────────────────────── */

/** An Agent as the page draws it. What a linked Channel does not say is left unknown, or prints nothing. */
function asAgent(agent: SafeAgent): Agent {
  return { ...agent, person: shortId(agent.ownerPersonId), secretMasking: true, canReceiveInterrupts: true } as unknown as Agent;
}

/** A linked Channel says by a code that it has no Local history, and names no Agents with it. */
function asGaps(gaps: HistoryGap[]): HistoryGap[] {
  return gaps.map((gap) => ({
    ...gap,
    agents: gap.agents ?? [],
    reason: gap.reason === "managed_local_history_unavailable" ? "Local history is not available on a linked Channel." : gap.reason,
  }));
}

export interface Answer {
  status: number;
  body: unknown;
}

/** A linked Channel's own part of the HTTP source. It gives short IDs only: the store puts the names in. */
export class LinkedChannel implements Resync {
  /** Nothing is asked and nothing is taken in: access is gone. */
  private closed = false;
  /** Access was gone, and no load has succeeded since. */
  private lost = false;
  /** Grows when access ends and when it is tried again: what was asked before is not taken in after. */
  private era = 0;
  private tell?: () => void;
  /** The page is drawn, so a refused load leaves on it what the reader may no longer see. */
  private drawn = false;
  private probing?: { timer?: Timer };
  /** Connections in a row that ended before they opened. */
  private failed = 0;
  /** The last connection was closed because rights may have changed. */
  private revoked = false;
  private workspace?: string;
  /** What the search still has to ask. It is not filled again, so one page load searches once. */
  private toSearch = ["/organizations"];
  private searching?: Promise<string | null | undefined>;
  readonly nameless: Names;

  constructor(
    private readonly base: string,
    private readonly repo: string,
    private readonly personId: string,
    private readonly request: (url: string) => Promise<Answer>,
  ) {
    this.nameless = new Names(personId);
  }

  /** Lets one request out, or throws. The answer comes in through what this returns, which throws if access ended meanwhile. */
  enter(): () => void {
    const { era } = this;
    const check = () => {
      if (this.closed || era !== this.era) throw new ChannelError(ACCESS_GONE, 0);
    };
    check();
    return check;
  }

  /* Access */

  /** Opens the Channel for reading and tells when access is gone, until what it returns is called. */
  watchAccess(gone: () => void): () => void {
    if (this.closed) this.era += 1;
    this.closed = false;
    this.failed = 0;
    this.revoked = false;
    this.tell = gone;
    return () => {
      if (this.tell !== gone) return;
      this.tell = undefined;
      this.stands();
    };
  }

  /** Something just proved that this reader has access, or nobody listens any more. */
  private stands(): void {
    clearTimeout(this.probing?.timer);
    this.probing = undefined;
  }

  /** The stream opened. */
  opened(): void {
    this.failed = 0;
    this.stands();
  }

  /** A connection ended. Returns how long to wait before the next one, or null for the usual backoff. */
  ended(opened: boolean, code: number | undefined): number | null {
    if (!opened) {
      this.failed += 1;
      if (this.revoked || this.failed >= 2) this.probe();
    }
    this.revoked = code === POLICY_CHANGED;
    return this.revoked ? between(250, 1250) : null;
  }

  /** Asks whether this reader may still read the Channel, with the smallest read that every reader has. */
  private probe(): void {
    if (this.probing || this.closed) return;
    const run: { timer?: Timer } = {};
    this.probing = run;
    let refusals = 0;
    const ask = async () => {
      const { status } = await this.ask(`${this.base}/api/relay`);
      if (this.probing !== run) return;
      if (!isRefusal(status)) {
        // Allowed, or no answer about access at all: then the next failure asks again.
        this.probing = undefined;
        return;
      }
      refusals += 1;
      if (refusals === PROBES) this.lose();
      else run.timer = setTimeout(() => void ask(), PROBE_MS);
    };
    void ask();
  }

  private lose(): void {
    this.closed = true;
    this.lost = true;
    this.era += 1;
    this.drawn = false;
    this.stands();
    this.workspace = undefined;
    // "Try again" loads the Channel anew, and may have to find its Workspace again.
    this.toSearch = ["/organizations"];
    forgetWorkspace(this.repo);
    this.tell?.();
  }

  /** One question whose failure is an answer too: status 0 when none came. */
  private async ask(url: string): Promise<Answer> {
    const none: Answer = { status: 0, body: null };
    let timer: Timer | undefined;
    const late = new Promise<Answer>((resolve) => {
      timer = setTimeout(() => resolve(none), NO_ANSWER_MS);
    });
    const answer = await Promise.race([this.request(url).catch(() => none), late]);
    clearTimeout(timer);
    return answer;
  }

  private async get<T>(path: string): Promise<T> {
    const { status, body } = await this.request(`${this.base}${path}`);
    if (status >= 400) throw new ChannelError(`${path}: ${(body as { reason?: string } | null)?.reason ?? `HTTP ${status}`}`, status);
    return body as T;
  }

  /* The load */

  async snapshot(): Promise<LoadedSnapshot> {
    const { era } = this;
    const check = this.enter();
    try {
      const snapshot = await retryRefused(
        (last) => this.load(last),
        () => {
          if (this.drawn) this.probe();
        },
      );
      check();
      this.drawn = true;
      this.lost = false;
      this.stands();
      return snapshot;
    } catch (e) {
      // "Try again" changed nothing: the page that says so asks nothing by itself.
      if (this.lost && era === this.era) this.closed = true;
      throw e;
    }
  }

  private async load(last: boolean): Promise<LoadedSnapshot> {
    const latest = await this.get<HistoryResponse>(`/api/events?tail=${MAX_HISTORY_LIMIT}`);
    const events = this.events(latest.events);
    // Every reader may read both lists, so a 404 is a passing one; any other failure leaves the list empty.
    const orNone = (e: unknown): never[] => {
      if (statusOf(e) === 404 && !last) throw e;
      return [];
    };
    const [names, tasks, agents, { relay }] = await Promise.all([
      Promise.race([this.names(), sleep(NAMES_WAIT_MS).then((): PartRead<Names> => ({ ok: false, refused: false }))]),
      this.readTasks().catch(orNone),
      this.readAgents().catch(orNone),
      this.get<RelayResponse>("/api/relay"),
    ]);
    return {
      channel: { id: this.repo, repo: this.repo, mainBranch: "main" },
      names,
      persons: [],
      agents,
      tasks,
      events,
      verdicts: [],
      relay,
      accounts: [],
      // The Channel's own cursor is encrypted: the stream starts after the newest Event the page has.
      cursor: events.reduce((newest, e) => Math.max(newest, e.seq), 0),
      ...this.older(latest.events),
      ...this.gaps(latest),
    };
  }

  /** A full page of history means there may be older Events: page back from its oldest. */
  private older(page: ChannelEvent[]): { olderBefore?: number } {
    const oldest = page[0]?.seq;
    return page.length === MAX_HISTORY_LIMIT && oldest !== undefined && oldest > 1 ? { olderBefore: oldest } : {};
  }

  /** Events as the page keeps them, each Person still by ID. */
  events(events: ChannelEvent[]): ChannelEvent[] {
    return labelEvents(events, this.nameless);
  }

  agent(agent: Agent): Agent {
    return asAgent(agent as unknown as SafeAgent);
  }

  gaps(page: { unavailable?: HistoryGap[] }): { unavailable?: HistoryGap[] } {
    return page.unavailable === undefined ? {} : { unavailable: asGaps(page.unavailable) };
  }

  /** What the stream may bring to the page of a linked Channel. Anything else is left out. */
  frame(message: StreamMessage): StreamMessage | null {
    switch (message.type) {
      case "event":
        return { ...message, event: this.events([message.event])[0] };
      case "agent":
        return { ...message, agent: this.agent(message.agent) };
      case "task":
      case "reload":
        return message;
      default:
        return null;
    }
  }

  /* The parts a refresh reads */

  private async readAgents(): Promise<Agent[]> {
    return (await this.get<{ agents: SafeAgent[] }>("/api/agents")).agents.map(asAgent);
  }

  private async readTasks(): Promise<Task[]> {
    return (await this.get<TaskListResponse>("/api/tasks")).tasks;
  }

  agents(): Promise<PartRead<Agent[]>> {
    return partRead(this.readAgents());
  }

  tasks(): Promise<PartRead<Task[]>> {
    return partRead(this.readTasks());
  }

  history(pages: number): Promise<PartRead<HistoryPages>> {
    return partRead(
      retryRefused(async () => {
        const read: HistoryPages = { events: [], pages: 0 };
        do {
          const before: string = read.olderBefore === undefined ? "" : `&before=${read.olderBefore}`;
          const page = await this.get<HistoryResponse>(`/api/events?tail=${MAX_HISTORY_LIMIT}${before}`);
          // What the newest page could not read is what the page is missing now.
          if (read.pages === 0) Object.assign(read, this.gaps(page));
          read.events = [...this.events(page.events), ...read.events];
          read.olderBefore = this.older(page.events).olderBefore;
          read.pages += 1;
        } while (read.pages < pages && read.olderBefore !== undefined);
        return read;
      }),
    );
  }

  names(): Promise<PartRead<Names>> {
    // An answer that is no roster says nothing.
    return this.readNames().catch(() => ({ ok: false, refused: false }));
  }

  /** The names in the Workspace page's answer. The Channel's Workspace is found first, if it is not known. */
  private async readNames(): Promise<PartRead<Names>> {
    const known = this.workspace ?? rememberedWorkspace(this.repo);
    if (known !== null) {
      const { status, names } = await this.roster(known);
      if (names) return { ok: true, value: names };
      // No answer about this Workspace: the same one is asked again later.
      if (status !== 200 && !isRefusal(status)) return { ok: false, refused: false };
      if (status === 401) return { ok: false, refused: true };
      forgetWorkspace(this.repo);
      // With the search spent, a Workspace that refused is the only one to ask, and may answer again.
      if (status === 200 || this.toSearch.length > 0) this.workspace = undefined;
      if (this.toSearch.length === 0) return { ok: false, refused: true };
    }
    this.searching ??= this.search().finally(() => {
      this.searching = undefined;
    });
    const found = await this.searching;
    if (found === undefined) return { ok: false, refused: false };
    if (found === null) return { ok: false, refused: true };
    this.workspace = found;
    const { status, names } = await this.roster(found);
    return names ? { ok: true, value: names } : { ok: false, refused: status === 200 || isRefusal(status) };
  }

  /** The names in one Workspace's answer; none when the Workspace has another Channel. */
  private async roster(workspaceId: string): Promise<{ status: number; names?: Names }> {
    const { status, body } = await this.ask(`${channelBase()}/api/m1/workspaces/${encodeURIComponent(workspaceId)}/roster`);
    if (status !== 200 || body === null) return { status: status === 200 ? 0 : status };
    const { value, profiles } = body as { value: Roster; profiles: Profiles };
    if (!this.isHere(value.workspace.channel)) return { status };
    this.workspace = workspaceId;
    rememberWorkspace(this.repo, workspaceId);
    return { status, names: new Names(this.personId, profiles) };
  }

  /** The Workspace this Channel belongs to; null when the reader sees none, undefined when an answer is still missing. */
  private async search(): Promise<string | null | undefined> {
    for (let path = this.toSearch[0]; path !== undefined; path = this.toSearch[0]) {
      const { status, body } = await this.ask(`${channelBase()}/api/m1${path}`);
      // The next search goes on from here, so nothing is asked twice.
      if (status !== 200 && status !== 400 && !isRefusal(status)) return undefined;
      this.toSearch.shift();
      if (status !== 200 || body === null) continue;
      const { items, cursor } = body as Page<{ id: string; channel?: string }>;
      const list = path.split("?")[0];
      if (cursor) this.toSearch.unshift(`${list}?cursor=${encodeURIComponent(cursor)}`);
      if (list === "/organizations") {
        this.toSearch.push(...items.map((o) => `/organizations/${encodeURIComponent(o.id)}/workspaces`));
        continue;
      }
      const found = items.find((w) => this.isHere(w.channel));
      if (found) {
        this.toSearch = [];
        return found.id;
      }
    }
    return null;
  }

  private isHere(channel: string | undefined): boolean {
    return channel !== undefined && channelKey(channel) === channelKey(this.repo);
  }
}

async function partRead<T>(read: Promise<T>): Promise<PartRead<T>> {
  try {
    return { ok: true, value: await read };
  } catch (e) {
    return { ok: false, refused: isRefusal(statusOf(e)) };
  }
}

/* ── The refresh ──────────────────────────────────────────── */

/** One part the refresh reads, and which of its reads counts. */
class Part {
  /** How many reads began, and the latest one taken in: an older one never replaces it. */
  begun = 0;
  applied = 0;
  refusals = 0;
  failures = 0;
  timer?: Timer;
  /** What arrived live, by ID, with the read that was the latest then. */
  private readonly arrived = new Map<string, number>();

  constructor(
    /** The wait after the first failure, doubling to `most`. */
    readonly first: number,
    readonly most: number,
  ) {}

  live(id: string): void {
    this.arrived.set(id, this.begun);
  }

  /** Whether an ID arrived live after read `turn` began, so that the page has it newer than the read. */
  since(turn: number): (id: string) => boolean {
    return (id) => (this.arrived.get(id) ?? -1) >= turn;
  }
}

/** What the refresh needs of the store. `newer` says what arrived live since the read began. */
export interface RefreshHost {
  readonly resync: Resync;
  setAgents(agents: Agent[], newer: (id: string) => boolean): void;
  setTasks(tasks: Task[], newer: (number: string) => boolean): void;
  /** Null: the names were refused, so nobody has one. */
  setNames(names: Names | null): void;
  setHistory(history: HistoryPages, newer: (id: string) => boolean): void;
  /** The views read the rows they hold themselves again. */
  refreshing(): void;
  /** How many pages of history the reader has loaded, once no older one is on its way, and whether that still holds. */
  pages(): Promise<{ count: number; same: () => boolean }>;
}

/** Who the names were read for already, and when: kept over a reload, which would otherwise ask again. */
export class Strangers {
  readonly asked = new Set<string>();
  readAt = Number.NEGATIVE_INFINITY;
}

/**
 * Keeps one loaded page of a linked Channel current. A reload, the end of access and leaving the
 * page end it: then it asks nothing more, and nothing it asked before is taken in.
 */
export class Refresh {
  private ended = false;
  private live = false;
  /** Which connection is the current one, so a read knows whether it kept the same one throughout. */
  private connection = 0;
  private lists?: Timer;
  private rest?: Timer;
  private stranger?: Timer;
  readonly agents = new Part(1000, 10_000);
  readonly tasks = new Part(5000, 60_000);
  readonly history = new Part(5000, 60_000);
  private readonly names = new Part(5000, 60_000);

  constructor(
    private readonly host: RefreshHost,
    /** When the page last read everything: at first, when its load began. */
    private restBegan: number,
    private readonly strangers: Strangers,
  ) {}

  end(): void {
    this.ended = true;
    for (const timer of [this.lists, this.rest, this.stranger]) clearTimeout(timer);
    for (const part of [this.agents, this.tasks, this.history, this.names]) clearTimeout(part.timer);
  }

  /** Before every connection lies a time that no frame tells about. */
  connected(state: ConnectionState): void {
    const live = state === "live";
    if (live === this.live) return;
    this.live = live;
    if (!live) return;
    this.connection += 1;
    for (const part of [this.agents, this.tasks, this.names]) part.refusals = 0;
    // A later connection never moves a timer that runs: with one a second, the lists would never be read.
    this.lists ??= setTimeout(
      () => {
        this.lists = undefined;
        this.readAgents();
        this.readTasks();
        this.readRest();
      },
      between(...LISTS_AFTER_MS),
    );
  }

  /** The load came without names. */
  namesSoon(): void {
    this.names.timer = setTimeout(() => this.readNames(), 1000);
  }

  /** Persons without a name: each of them causes one read of the names. */
  met(personIds: string[]): void {
    const strangers = personIds.filter((id) => !this.strangers.asked.has(id));
    if (strangers.length === 0) return;
    for (const id of strangers) this.strangers.asked.add(id);
    this.stranger ??= setTimeout(
      () => {
        this.stranger = undefined;
        this.strangers.readAt = Date.now();
        this.readNames();
      },
      Math.max(0, this.strangers.readAt + UNKNOWN_MS - Date.now()),
    );
  }

  private readAgents(): void {
    void this.read(
      this.agents,
      () => this.host.resync.agents(),
      (agents, newer) => this.host.setAgents(agents, newer),
      () => this.host.setAgents([], () => false),
      () => this.readAgents(),
    );
  }

  private readTasks(): void {
    void this.read(
      this.tasks,
      () => this.host.resync.tasks(),
      (tasks, newer) => this.host.setTasks(tasks, newer),
      () => this.host.setTasks([], () => false),
      () => this.readTasks(),
    );
  }

  private readNames(): void {
    void this.read(
      this.names,
      () => this.host.resync.names(),
      (names) => this.host.setNames(names),
      () => this.host.setNames(null),
      () => this.readNames(),
    );
  }

  private readHistory(): void {
    void this.read(
      this.history,
      () => this.pagesAsLoaded(),
      (history, newer) => this.host.setHistory(history, newer),
      // Refused, it keeps the page: whether access is gone is for the probe to say.
      undefined,
      () => this.readHistory(),
    );
  }

  /** As many pages as the reader has loaded. Another one loaded meanwhile would be lost, so it reads again. */
  private async pagesAsLoaded(): Promise<PartRead<HistoryPages>> {
    for (;;) {
      const loaded = await this.host.pages();
      if (this.ended) return { ok: false, refused: false };
      const read = await this.host.resync.history(Math.min(MAX_REFRESH_PAGES, loaded.count));
      if (this.ended || !read.ok || loaded.same()) return read;
    }
  }

  private readRest(): void {
    if (this.rest !== undefined) return;
    const wait = this.restBegan + REST_MS - Date.now();
    if (wait > 0) {
      this.rest = setTimeout(() => {
        this.rest = undefined;
        this.readRest();
      }, wait);
      return;
    }
    this.restBegan = Date.now();
    this.host.refreshing();
    this.readNames();
    this.readHistory();
  }

  private async read<T>(
    part: Part,
    ask: () => Promise<PartRead<T>>,
    take: (value: T, newer: (id: string) => boolean) => void,
    /** What two refusals do; undefined when a refusal is a failure like any other. */
    clear: (() => void) | undefined,
    again: () => void,
  ): Promise<void> {
    clearTimeout(part.timer);
    part.begun += 1;
    const turn = part.begun;
    const during = this.live ? this.connection : undefined;
    const answer = await ask();
    if (this.ended || turn < part.applied) return;
    if (answer.ok) {
      part.applied = turn;
      part.refusals = 0;
      part.failures = 0;
      take(answer.value, part.since(turn));
      return;
    }
    // A later read is on its way, and decides.
    if (turn !== part.begun) return;
    if (answer.refused && clear) {
      // A policy change refused it and closed the stream too: the next connection reads again.
      if (!this.live || during !== this.connection) return;
      part.refusals += 1;
      if (part.refusals === 1) {
        part.timer = setTimeout(again, 1000);
        return;
      }
      clear();
    }
    part.failures += 1;
    part.timer = setTimeout(again, backoff(part.failures, part.first, part.most));
  }
}
