// The one sender loop of a linked Channel's live streams (B4a-4a part 3): what happened since a socket
// was last served goes out here, for all sockets together. It decides nothing about access. The
// Organization answers each flush afresh, for each recipient (`authorizeStreamFlush`), and
// `Channel.#sendManaged` checks every single send. A mark only says that something may wait: what is
// sent is always read from storage, and a flush starts from a timer, never in the step of the mark, so
// that an Update's stamp is written by then.
import type { Agent, AgentId, ChannelEvent, StreamMessage, Task, TaskNumber } from "../../shared/src/index";
import { isLocalEvent, MAX_STREAM_REPLAY } from "../../shared/src/index";
import type { SafeAgent } from "../../shared/src/m1";
import { managedStoredEvent } from "./managed-history";
import { safeAgent, safeUpdate } from "./managed-projection";
import { type Counted, type fits, NOTHING_SENT, plus, type Sent } from "./managed-stream-budget";
import { attributionOf, authorOf, type SafeUpdate, type UpdateSource } from "./managed-update-sources";
import { MAX_FLUSH_FACTS, MAX_FLUSH_RECIPIENTS, type StreamFlush, type StreamFlushAnswer } from "./organization";
import { ANSWER_MS, type LeaseSubject } from "./stream-lease";

/** The time from a mark to its flush, and the least time between two flushes. */
export const FLUSH_MS = 250;
/** The longest delay after repeated failures. It starts at FLUSH_MS and doubles. */
const MAX_DELAY_MS = 5000;
/** Rows of one flush, and how much room a group's window needs, so that none is tiny. */
const MAX_ROWS = 1000;
const MIN_ROOM = 500;
const MAX_GROUPS = 8;
/** How far ahead of the Organization's clock a row may be and still be waited for. */
const CLOCK_AHEAD_MS = 5000;
/** The least time between two frames of an agent that only show that it is still there. */
const SLOW_MS = 15_000;
/** Both shares of what a socket may be sent count in windows of this length. */
const WINDOW_MS = 10_000;
/** The Events' share. Past it the page reloads, and its Events rest. */
const EVENT_SHARE = { messages: 100, bytes: 384 * 1024 };
const REST_MS = 30_000;
/** No `agent` frame is longer. Only for asking ahead whether one more could go; each send is measured. */
const AGENT_FRAME_BYTES = 640;

export type StreamKind = "events" | "agents" | "tasks";
const KINDS: readonly StreamKind[] = ["events", "agents", "tasks"];

/** What a socket's attachment holds for the pump, so that it survives hibernation. */
export interface StreamNotes {
  /** This socket has passed every stored Event up to this `seq`, sent or hidden. */
  after: number;
  /** The kinds refused on this connection, which are not asked for again: any change of rights closes it. */
  refused?: StreamKind[];
}

/** Everything that the pump may send. */
export type ManagedStreamMessage =
  | { type: "event"; event: SafeUpdate | NonNullable<ReturnType<typeof managedStoredEvent>> }
  | { type: "agent"; agent: SafeAgent }
  | { type: "task"; task: Task }
  | { type: "reload" };

/** The Channel's side: reading rows, asking the Organization, the time, and the one way to send. */
export interface PumpHost<Socket> {
  now(): number;
  /** Runs `work` after `ms`, and gives what stops it. */
  later(ms: number, work: () => Promise<void>): () => void;
  /** The Workspace this Channel is linked to now, or null. */
  workspace(): string | null;
  /** The open sockets that hold a lease, current or not. */
  sockets(): Socket[];
  /** The lease of an open socket, or null without one. `current` as `#sendManaged` would find it at `now`. */
  held(
    socket: Socket,
    now: number,
  ): { subject: LeaseSubject; channel: string; revision: number; current: boolean } | null;
  /** Tells whether the socket still belongs to whom it belongs to now. Null for an agent whose run is not active. */
  recipient(socket: Socket): (() => boolean) | null;
  notes(socket: Socket): StreamNotes | undefined;
  note(socket: Socket, notes: StreamNotes): void;
  /** The highest stored `seq`, or 0. */
  newest(): number;
  /** A reader of the stored Events after `after` (`managedEventWindow`), which refuses nobody. */
  events(
    after: number,
  ): (position: string | null, limit: number) => { events: ChannelEvent[]; next: string | null; exhausted: boolean };
  stamps(events: readonly string[]): Map<string, UpdateSource>;
  /** The agent's active run on this Channel. */
  run(agent: AgentId): string | undefined;
  agent(agent: AgentId): Agent | null;
  /** The Task as it is stored now, by the same code as `GET /api/tasks/:n`, or null. */
  task(number: TaskNumber): Task | null;
  /** The Organization's answer to one flush, or null when it refuses the whole question. */
  ask(
    question: Pick<StreamFlush, "recipients" | "authors" | "runs"> & { channel: string },
  ): Promise<{ revision: number; value: StreamFlushAnswer } | null>;
  /** Raises the revision floor. False when the answer is below it, or the Channel is linked elsewhere by now. */
  observe(workspace: string, revision: number): boolean;
  fits: typeof fits;
  /** `Channel.#sendManaged`. */
  send(socket: Socket, message: ManagedStreamMessage, until: number, recipient: () => boolean): boolean;
}

/** What the pump remembers of a socket. In memory only: after an eviction, renewal runs find what waits. */
interface Stream {
  /** Agents whose visible state changed, and those that only gave a sign of life. In the order of their marks. */
  changed: Set<AgentId>;
  slow: Set<AgentId>;
  /** Tasks that were written, in the order of their marks. */
  tasks: Set<TaskNumber>;
  /** When each agent was last sent, for as long as that holds back a slow mark. */
  shown: Map<AgentId, number>;
  /** The share of agents and Tasks, and the agents that had their first change in this window. */
  window: { since: number; sent: Sent; firsts: Set<AgentId> } | null;
  /** The Events' share. */
  events: { since: number; messages: number; bytes: number } | null;
  restsUntil: number;
  /** Events sent since this socket was last caught up. */
  backlog: number;
  delay: Delay | null;
}
/** What waits of one kind. A change is a further one ("other") if its agent had one in this window. */
type Marks = { counted: "first" | "other"; agents: AgentId[] } | { counted: "task"; tasks: TaskNumber[] };
interface Delay {
  ms: number;
  until: number;
}
const longer = (delay: Delay | null, now: number): Delay => {
  const ms = delay ? Math.min(delay.ms * 2, MAX_DELAY_MS) : FLUSH_MS;
  return { ms, until: now + ms };
};

/** An Event that stored facts do not hide from everybody. Its author must be admitted, or the run that wrote it. */
type Row = { event: ChannelEvent } & (
  | { author: string; attribution: ReturnType<typeof attributionOf> }
  | { agent: AgentId; at: number }
);
/** The sockets at one cursor, and one window behind it. */
interface Group<Socket> {
  after: number;
  readers: Reader<Socket>[];
  events: ChannelEvent[];
  rows: Row[];
  /** The newest Event when the flush began. */
  newest: number;
  /** Where the cursor stands once all of it is sent or hidden, and whether nothing was left behind it. */
  next: number;
  end: boolean;
}
/** A socket in one flush. */
interface Reader<Socket> {
  socket: Socket;
  stream: Stream;
  subject: LeaseSubject;
  channel: string;
  holds(): boolean;
  group?: Group<Socket>;
  asks: Record<StreamKind, boolean>;
}
/** The one list of authors and runs of a flush. Their positions are the order they were added in. */
interface Question {
  authors: Map<string, StreamFlush["authors"][number]>;
  runs: Map<AgentId, StreamFlush["runs"][number]>;
}
/** One answer, for the sockets of its own call. */
interface Facts {
  question: Question;
  authors: Set<string>;
  runs: Map<AgentId, StreamFlushAnswer["runs"][number]>;
  /** The Tasks read since the answer came, which is one step. */
  tasks: TaskFrames;
}
/** Tasks read in one synchronous step, so that many sockets read each of them once. Never kept past an `await`. */
type TaskFrames = Map<TaskNumber, Pick<Frame, "message" | "bytes"> | null>;
/** One frame on its way: how long the answer behind it holds, and whether its sockets and authors still stand. */
interface Frame {
  message: ManagedStreamMessage;
  bytes: number;
  until: number;
  holds(): boolean;
}

const encoder = new TextEncoder();
/** The length of the frame as it is sent. */
const sizeOf = (message: ManagedStreamMessage) => encoder.encode(JSON.stringify(message)).length;

export class ManagedPump<Socket extends object> {
  readonly #streams = new Map<Socket, Stream>();
  /** What a linked reader could see of each agent when it was last broadcast. Kept also while nobody watches. */
  readonly #seen = new Map<AgentId, string>();
  /** When the next flush is due, and the timer for it. */
  #due: number | null = null;
  #timer: { at: number; stop: () => void } | null = null;
  #running = false;
  #started = Number.NEGATIVE_INFINITY;
  /** Set while the Organization does not answer: it holds back the whole pump. */
  #failing: Delay | null = null;

  constructor(readonly host: PumpHost<Socket>) {}

  /** Something was broadcast. Nothing is sent here, and nothing but Events, agents and Tasks counts. */
  mark(message: StreamMessage): void {
    if (message.type === "event") {
      if (!isLocalEvent(message.event) && this.host.sockets().some((socket) => !this.#refused(socket, "events")))
        this.wake();
    } else if (message.type === "agent") this.#markAgent(message.agent);
    else if (message.type === "task") this.#markTask(message.task.number);
  }

  /** Only which Task it is: a mark that is there already keeps its place, and the latest state is sent. */
  #markTask(number: TaskNumber): void {
    for (const socket of this.host.sockets()) {
      if (this.#refused(socket, "tasks")) continue;
      this.#stream(socket).tasks.add(number);
      this.wake();
    }
  }

  /** The agent's stored state was written without a broadcast. `changed` says whether a reader sees a difference. */
  markAgent(id: AgentId, changed: boolean): void {
    const agent = this.host.agent(id);
    if (agent) this.#markAgent(agent, changed);
  }

  /**
   * Most broadcasts of an agent change nothing that a linked reader sees: its name, its model, an
   * approval prompt. Those are slow marks, so that they do not use up the room of real changes.
   */
  #markAgent(agent: Agent, changed?: boolean): void {
    const { id } = agent;
    const visible = JSON.stringify([agent.presence, agent.startedAt, this.host.run(id)]);
    const differs = changed ?? this.#seen.get(id) !== visible;
    this.#seen.set(id, visible);
    for (const socket of this.host.sockets()) {
      if (this.#refused(socket, "agents")) continue;
      const { changed: changes, slow } = this.#stream(socket);
      // A mark that is there already keeps its place, and a slow one never replaces a change.
      if (differs) {
        slow.delete(id);
        changes.add(id);
      } else if (!changes.has(id)) slow.add(id);
      this.wake();
    }
  }

  /** Something waits: a flush follows. */
  wake(): void {
    this.#wakeBy(this.host.now() + FLUSH_MS);
  }

  /** After each renewal run. The marks may be lost to an eviction; the cursors are not. */
  wakeIfBehind(): void {
    // The cursor of a socket that was refused Events never moves again, and would wake the pump for nothing.
    const sockets = this.host.sockets().filter((socket) => !this.#refused(socket, "events"));
    if (sockets.length === 0) return;
    const newest = this.host.newest();
    if (sockets.some((socket) => this.#cursor(socket, newest) < newest)) this.wake();
  }

  /** The link is over: nothing of it is sent any more. */
  clear(): void {
    this.#streams.clear();
    this.#seen.clear();
    this.#due = null;
    this.#failing = null;
    this.#timer?.stop();
    this.#timer = null;
  }

  #refused(socket: Socket, kind: StreamKind): boolean {
    return this.host.notes(socket)?.refused?.includes(kind) ?? false;
  }
  #stream(socket: Socket): Stream {
    let stream = this.#streams.get(socket);
    if (!stream) {
      stream = {
        changed: new Set(),
        slow: new Set(),
        tasks: new Set(),
        shown: new Map(),
        window: null,
        events: null,
        restsUntil: 0,
        backlog: 0,
        delay: null,
      };
      this.#streams.set(socket, stream);
    }
    return stream;
  }
  #cursor(socket: Socket, newest: number): number {
    const notes = this.host.notes(socket);
    if (!notes) this.host.note(socket, { after: newest });
    return notes?.after ?? newest;
  }
  #move(socket: Socket, after: number): void {
    const notes = this.host.notes(socket);
    if (notes?.after !== after) this.host.note(socket, { ...notes, after });
  }

  #wakeBy(at: number): void {
    if (this.#due === null || at < this.#due) this.#due = at;
    this.#arm();
  }
  #arm(): void {
    if (this.#running || this.#due === null) return;
    const at = Math.max(this.#due, this.#started + FLUSH_MS, this.#failing?.until ?? 0);
    if (this.#timer && this.#timer.at <= at) return;
    this.#timer?.stop();
    const stop = this.host.later(Math.max(0, at - this.host.now()), () => {
      this.#timer = null;
      return this.#flush();
    });
    this.#timer = { at, stop };
  }

  /** One flush at a time. It never rejects: whatever goes wrong, no cursor has moved past what was not sent. */
  async #flush(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    this.#due = null;
    this.#started = this.host.now();
    try {
      if (await this.#round()) this.#failing = null;
    } catch {
      this.#failing = longer(this.#failing, this.host.now());
      this.#due = this.#failing.until;
    } finally {
      this.#running = false;
      this.#arm();
    }
  }

  /** Tells whether the Organization was asked. Throws when it did not answer, or refused the whole question. */
  async #round(): Promise<boolean> {
    const { host } = this;
    const workspace = host.workspace();
    if (workspace === null) {
      this.clear();
      return false;
    }
    const readers = this.#readers(host.now());
    if (readers.length === 0) return false;
    // Before any window is read: whatever is stored from now on lies behind it.
    const newest = host.newest();
    const runs = new Map<AgentId, string | undefined>();
    const run = (agent: AgentId) => {
      if (!runs.has(agent)) runs.set(agent, host.run(agent));
      return runs.get(agent);
    };
    const question: Question = { authors: new Map(), runs: new Map() };
    for (const group of this.#groups(readers, newest)) {
      group.rows = this.#visible(group.events, workspace, question, run);
      for (const reader of group.readers) {
        // Nothing here can be shown to anybody, so no answer is needed to pass it.
        if (group.rows.length === 0) this.#passed(reader, group);
        else {
          reader.group = group;
          reader.asks.events = true;
          reader.asks.tasks =
            group.rows.some((row) => "author" in row && row.event.task !== undefined) &&
            !this.#refused(reader.socket, "tasks");
        }
      }
    }
    this.#askAboutMarks(readers, question, run);

    const asking = readers.filter(({ asks }) => asks.events || asks.agents || asks.tasks);
    const calls: Reader<Socket>[][] = [];
    for (let i = 0; i < asking.length; i += MAX_FLUSH_RECIPIENTS) calls.push(asking.slice(i, i + MAX_FLUSH_RECIPIENTS));
    const settled = await Promise.allSettled(
      calls.map(async (call) => {
        // The answer's time starts before the question: the decision may be as old as that.
        const askedAt = host.now();
        const reply = await host.ask({
          channel: call[0]?.channel ?? "",
          recipients: call.map(({ subject, asks }) => ({ subject, ...asks })),
          authors: [...question.authors.values()],
          runs: [...question.runs.values()],
        });
        if (!reply) throw new Error("The Organization refused the flush.");
        this.#answered(workspace, call, question, reply, askedAt);
      }),
    );
    for (const result of settled) if (result.status === "rejected") throw result.reason;
    return calls.length > 0;
  }

  /** The sockets of this flush. The windows of both shares end here and nowhere else, so never within a flush. */
  #readers(now: number): Reader<Socket>[] {
    const { host } = this;
    const sockets = host.sockets();
    const open = new Set(sockets);
    for (const socket of this.#streams.keys()) if (!open.has(socket)) this.#streams.delete(socket);
    return sockets.flatMap((socket) => {
      const held = host.held(socket, now);
      if (!held?.current) return [];
      const stream = this.#stream(socket);
      if (stream.delay && stream.delay.until > now) {
        this.#wakeBy(stream.delay.until);
        return [];
      }
      const holds = host.recipient(socket);
      if (!holds) return [];
      if (stream.window && now >= stream.window.since + WINDOW_MS) stream.window = null;
      if (stream.events && now >= stream.events.since + WINDOW_MS) stream.events = null;
      for (const [agent, at] of stream.shown) if (now >= at + SLOW_MS) stream.shown.delete(agent);
      const { subject, channel } = held;
      return [{ socket, stream, subject, channel, holds, asks: { events: false, agents: false, tasks: false } }];
    });
  }

  /** The sockets that are behind, by cursor, each group with its window. What does not fit waits for the next flush. */
  #groups(readers: readonly Reader<Socket>[], newest: number): Group<Socket>[] {
    const now = this.host.now();
    const groups = new Map<number, Group<Socket>>();
    for (const reader of readers) {
      if (this.#refused(reader.socket, "events")) continue;
      const after = this.#cursor(reader.socket, newest);
      if (after >= newest) continue;
      // A rest holds back Events only.
      if (reader.stream.restsUntil > now) {
        this.#wakeBy(reader.stream.restsUntil);
        continue;
      }
      const group = groups.get(after) ?? { after, readers: [], events: [], rows: [], newest, next: after, end: false };
      group.readers.push(reader);
      groups.set(after, group);
    }
    let room = MAX_ROWS;
    const read: Group<Socket>[] = [];
    for (const group of [...groups.values()].sort((a, b) => b.after - a.after)) {
      if (read.length === MAX_GROUPS || room < MIN_ROOM) {
        this.wake();
        break;
      }
      this.#window(group, room);
      room -= group.events.length;
      read.push(group);
    }
    return read;
  }

  /**
   * Reads on past hidden rows until one shows or nothing is left. Another flush would begin a new reader,
   * which walks the same rows again. A reader that stands still ends the flush like a failed call.
   */
  #window(group: Group<Socket>, limit: number): void {
    const read = this.host.events(group.after);
    let next = group.after;
    let window = read(null, limit);
    const step = () => {
      const reached = Number(window.next ?? Number.NaN);
      if (!(reached > next)) throw new Error("The reader of the history stands still.");
      next = reached;
    };
    while (window.events.length === 0 && !window.exhausted) {
      step();
      window = read(window.next, limit);
    }
    // While an index is still to be built, a window with a row never says that it is the last one.
    group.end = window.exhausted || Number(window.next) === group.newest;
    if (!group.end) step();
    group.next = group.end ? group.newest : next;
    group.events = window.events;
  }

  /**
   * The rows that somebody may see, as far as the Channel knows, and the question about them. The
   * reader's SQL leaves out most others, but not all, and none while an index is still to be built. One
   * bad row must not spoil the question for everybody.
   */
  #visible(
    events: readonly ChannelEvent[],
    workspace: string,
    question: Question,
    run: (agent: AgentId) => string | undefined,
  ): Row[] {
    const stamps = this.host.stamps(events.flatMap(({ id, type }) => (type === "update" ? [id] : [])));
    return events.flatMap((event): Row[] => {
      const stamp = stamps.get(event.id);
      if (stamp) {
        // An Update with a stamp never falls back to the rule for the others.
        const author = stamp.workspace === workspace ? authorOf(event, stamp) : null;
        if (!author) return [];
        const key = JSON.stringify(author);
        question.authors.set(key, author);
        return [{ event, author: key, attribution: attributionOf(author) }];
      }
      const at = Date.parse(event.at);
      if (event.actor.kind !== "agent" || Number.isNaN(at) || !managedStoredEvent(event)) return [];
      const agent = event.actor.agentId;
      const executionId = run(agent);
      if (executionId === undefined) return [];
      this.#askAboutRun(question, agent, executionId, at);
      return [{ event, agent, at }];
    });
  }

  /** Each agent once, with the earliest and the latest time that anything needs. */
  #askAboutRun({ runs }: Question, agentId: AgentId, executionId: string, at: number): void {
    const known = runs.get(agentId);
    runs.set(agentId, {
      agentId,
      executionId,
      from: Math.min(known?.from ?? at, at),
      until: Math.max(known?.until ?? at, at),
    });
  }

  /**
   * Adds the agents that some socket could be sent now: first changes, then further ones, then signs of
   * life. And asks for Tasks where the first one that waits has room. What no socket can send yet is not
   * asked about; the timer is set to when that changes.
   */
  #askAboutMarks(
    readers: readonly Reader<Socket>[],
    question: Question,
    run: (agent: AgentId) => string | undefined,
  ): void {
    const now = this.host.now();
    const gone = new Map<AgentId, boolean>();
    const over = (agent: AgentId) => {
      if (!gone.has(agent)) gone.set(agent, run(agent) === undefined || this.#gone(agent));
      return gone.get(agent);
    };
    const read: TaskFrames = new Map();
    const ready: [Reader<Socket>, AgentId][][] = [];
    for (const reader of readers) {
      const { stream } = reader;
      for (const marks of [stream.changed, stream.slow]) for (const id of marks) if (over(id)) marks.delete(id);
      for (const [order, marks] of this.#marks(stream).entries()) {
        ready[order] ??= [];
        if (marks.counted === "task") {
          const first = this.#firstTask(stream, marks.tasks, read);
          // An Event with a Task number may have asked for the same right already.
          if (first && this.#fits(stream, "task", first.bytes, now)) reader.asks.tasks = true;
          continue;
        }
        const due = marks.agents.filter((agent) => this.#isDue(stream, agent, now));
        if (due.length === 0) continue;
        if (this.#fits(stream, marks.counted, AGENT_FRAME_BYTES, now))
          for (const agent of due) ready[order].push([reader, agent]);
      }
    }
    for (const [reader, agent] of ready.flat()) {
      const executionId = run(agent);
      if (executionId === undefined) continue;
      if (!question.runs.has(agent) && question.runs.size >= MAX_FLUSH_FACTS) {
        this.wake();
        continue;
      }
      this.#askAboutRun(question, agent, executionId, now);
      reader.asks.agents = true;
    }
  }

  /** What waits for a socket, in the order it is sent. */
  #marks({ changed, slow, tasks, window }: Stream): Marks[] {
    const again = (agent: AgentId) => window?.firsts.has(agent) ?? false;
    return [
      { counted: "first", agents: [...changed].filter((agent) => !again(agent)) },
      { counted: "task", tasks: [...tasks] },
      { counted: "other", agents: [...changed].filter(again) },
      { counted: "other", agents: [...slow] },
    ];
  }
  /** The frame of a Task as it is stored now, or null when it is stored no more. */
  #task(number: TaskNumber, read: TaskFrames): Pick<Frame, "message" | "bytes"> | null {
    let frame = read.get(number);
    if (frame === undefined) {
      const task = this.host.task(number);
      const message = task && { type: "task" as const, task };
      frame = message && { message, bytes: sizeOf(message) };
      read.set(number, frame);
    }
    return frame;
  }
  /** The first Task that waits and is still stored. The marks of deleted ones before it are dropped. */
  #firstTask(stream: Stream, tasks: readonly TaskNumber[], read: TaskFrames) {
    for (const number of tasks) {
      const frame = this.#task(number, read);
      if (frame) return frame;
      stream.tasks.delete(number);
    }
    return null;
  }
  #gone(agent: AgentId): boolean {
    return (this.host.agent(agent)?.presence ?? "gone") === "gone";
  }
  /** Whether the agent may be sent: a mere sign of life only some time after its last frame. */
  #isDue({ slow, shown }: Stream, agent: AgentId, now: number): boolean {
    const last = shown.get(agent);
    if (!slow.has(agent) || last === undefined || now >= last + SLOW_MS) return true;
    this.#wakeBy(last + SLOW_MS);
    return false;
  }
  /** Asks the one rule of the share of agents and Tasks. What does not fit waits for the next window. */
  #fits({ window }: Stream, counted: Counted, bytes: number, now: number): boolean {
    if (this.host.fits(window?.sent ?? NOTHING_SENT, counted, bytes)) return true;
    this.#wakeBy((window?.since ?? now) + WINDOW_MS);
    return false;
  }

  /** Synchronous from here to the last send: nothing can change between a check and its send. */
  #answered(
    workspace: string,
    call: readonly Reader<Socket>[],
    question: Question,
    { revision, value }: { revision: number; value: StreamFlushAnswer },
    askedAt: number,
  ): void {
    const { host } = this;
    const counts = host.observe(workspace, revision);
    const authors = [...question.authors.keys()];
    const agents = [...question.runs.keys()];
    const facts: Facts = {
      question,
      authors: new Set(value.authors.flatMap((position) => authors[position] ?? [])),
      runs: new Map(
        value.runs.flatMap((run) => {
          const agent = agents[run.position];
          return agent === undefined ? [] : [[agent, run] as const];
        }),
      ),
      tasks: new Map(),
    };
    for (const [position, reader] of call.entries()) {
      // An answer counts only under the very policy of the socket's lease. A lease renewed meanwhile
      // under a newer one outdates it, also before the push has come. An older lease has just ended.
      if (counts && host.held(reader.socket, host.now())?.revision === revision)
        this.#serve(reader, value.recipients[position] ?? null, facts, askedAt);
      else this.#delay(reader);
    }
  }

  /** The socket waits alone, for longer each time. One that is closed or lost its lease is not waited for. */
  #delay({ socket, stream }: Reader<Socket>): void {
    const now = this.host.now();
    if (!this.host.held(socket, now)?.current) return;
    stream.delay = longer(stream.delay, now);
    this.#wakeBy(stream.delay.until);
  }

  #serve(reader: Reader<Socket>, answer: StreamFlushAnswer["recipients"][number], facts: Facts, askedAt: number): void {
    const { socket, stream, asks } = reader;
    const refused = KINDS.filter((kind) => answer === null || (asks[kind] && !answer[kind]));
    if (refused.length > 0) {
      const notes = this.host.notes(socket);
      if (notes) this.host.note(socket, { ...notes, refused: [...new Set([...(notes.refused ?? []), ...refused])] });
    }
    if (refused.includes("agents")) {
      stream.changed.clear();
      stream.slow.clear();
    }
    if (refused.includes("tasks")) stream.tasks.clear();
    const until = Math.min(askedAt + ANSWER_MS, answer?.deadline ?? 0);
    const sent =
      (!answer?.events || !reader.group || this.#sendEvents(reader, reader.group, facts, until, answer.tasks)) &&
      (!answer || this.#sendMarks(reader, answer, facts, until));
    if (sent) stream.delay = null;
    else this.#delay(reader);
  }

  /** False when the socket did not take it: then nothing more is sent to it in this flush. */
  #send({ socket, stream }: Reader<Socket>, { message, until, holds }: Omit<Frame, "bytes">): boolean {
    if (!this.host.send(socket, message, until, holds)) return false;
    stream.delay = null;
    return true;
  }

  /** All of the window was sent or is hidden from this socket. */
  #passed({ socket, stream }: Reader<Socket>, { next, end }: Group<Socket>): void {
    this.#move(socket, next);
    if (end) stream.backlog = 0;
    else this.wake();
  }

  /** Sends this recipient's Events in order and moves its cursor. False when a send was refused. */
  #sendEvents(reader: Reader<Socket>, group: Group<Socket>, facts: Facts, until: number, showTask: boolean): boolean {
    const { socket, stream } = reader;
    const frames: (Frame & { seq: number })[] = [];
    let waiting: number | undefined;
    for (const row of group.rows) {
      const frame = this.#event(reader, row, facts, until, showTask);
      if (frame === "waits") {
        waiting = row.event.seq;
        break;
      }
      if (frame) frames.push({ ...frame, seq: row.event.seq });
    }
    // Too far behind: the page reads everything again, which is less than sending it.
    if (stream.backlog + frames.length > MAX_STREAM_REPLAY)
      return this.#reload(reader, group, until, !this.#roomForEvent(stream, 0));
    for (const frame of frames) {
      if (!this.#roomForEvent(stream, frame.bytes)) {
        this.#move(socket, frame.seq - 1);
        return this.#reload(reader, group, until, true);
      }
      if (!this.#send(reader, frame)) {
        // Directly in front of it: what came before was sent or is hidden, and is not read again.
        this.#move(socket, frame.seq - 1);
        return false;
      }
      this.#countEvent(stream, frame.bytes);
      stream.backlog++;
    }
    if (waiting === undefined) this.#passed(reader, group);
    else {
      this.#move(socket, waiting - 1);
      this.wake();
    }
    return true;
  }

  /** An Event as this recipient may see it: null when it is hidden, "waits" when it is a little ahead of the clock. */
  #event(
    { holds }: Reader<Socket>,
    row: Row,
    { question, authors, runs }: Facts,
    until: number,
    showTask: boolean,
  ): Frame | "waits" | null {
    if ("author" in row) {
      const event = authors.has(row.author) ? safeUpdate(row.event, row.attribution, showTask) : null;
      if (!event) return null;
      const message = { type: "event" as const, event };
      return { message, bytes: sizeOf(message), until, holds };
    }
    const run = runs.get(row.agent);
    if (!run || row.at < run.from) return null;
    // The Organization cut the range at its own clock, which moves on: so this ends by itself.
    if (row.at > run.until) return row.at - run.until <= CLOCK_AHEAD_MS ? "waits" : null;
    const event = managedStoredEvent(row.event);
    if (!event) return null;
    const message = { type: "event" as const, event };
    return { message, bytes: sizeOf(message), ...this.#whileRunning(holds, row.agent, question, until, run.deadline) };
  }

  /** What depends on an agent's run holds only while that run is active here, and no longer than its grant. */
  #whileRunning(holds: () => boolean, agent: AgentId, { runs }: Question, until: number, deadline: number) {
    const executionId = runs.get(agent)?.executionId;
    return {
      until: Math.min(until, deadline),
      holds: () => holds() && executionId !== undefined && this.host.run(agent) === executionId,
    };
  }

  #roomForEvent({ events }: Stream, bytes: number): boolean {
    return (events?.messages ?? 0) < EVENT_SHARE.messages && (events?.bytes ?? 0) + bytes <= EVENT_SHARE.bytes;
  }
  #countEvent(stream: Stream, bytes: number): void {
    stream.events ??= { since: this.host.now(), messages: 0, bytes: 0 };
    stream.events.messages++;
    stream.events.bytes += bytes;
  }

  /** One `reload` instead of the Events that wait. With `rest`, their share is used up, and they rest for a while. */
  #reload(reader: Reader<Socket>, group: Group<Socket>, until: number, rest: boolean): boolean {
    const { socket, stream, holds } = reader;
    const message = { type: "reload" as const };
    if (!this.#send(reader, { message, until, holds })) return false;
    this.#countEvent(stream, sizeOf(message));
    if (rest) stream.restsUntil = this.host.now() + REST_MS;
    stream.backlog = 0;
    this.#move(socket, group.newest);
    return true;
  }

  /**
   * Sends the agents and Tasks that wait, as they are stored now, each kind only if this recipient's own
   * answer grants it. False when a send was refused.
   */
  #sendMarks(
    reader: Reader<Socket>,
    granted: Record<"agents" | "tasks", boolean>,
    facts: Facts,
    until: number,
  ): boolean {
    if (granted.agents) this.#dropAgents(reader.stream, facts);
    for (const marks of this.#marks(reader.stream)) {
      const done =
        marks.counted === "task"
          ? !granted.tasks || this.#sendTasks(reader, marks.tasks, facts, until)
          : !granted.agents || this.#sendAgents(reader, marks.counted, marks.agents, facts, until);
      if (!done) return false;
    }
    return true;
  }

  /** Drops the marks of agents that cannot be shown: gone, without an active run, or not admitted. */
  #dropAgents(stream: Stream, { question, runs }: Facts): void {
    for (const agent of [...stream.changed, ...stream.slow]) {
      const executionId = this.host.run(agent);
      // Asked about and not admitted: about a run that began since then, nobody was asked.
      const denied = !runs.has(agent) && question.runs.get(agent)?.executionId === executionId;
      if (executionId === undefined || denied || this.#gone(agent)) this.#dropAgent(stream, agent);
    }
  }
  #dropAgent({ changed, slow }: Stream, agent: AgentId): void {
    changed.delete(agent);
    slow.delete(agent);
  }

  /** False when a send was refused. What finds no room stays, and waits for the next window. */
  #sendAgents(
    reader: Reader<Socket>,
    counted: "first" | "other",
    agents: readonly AgentId[],
    { question, runs }: Facts,
    until: number,
  ): boolean {
    const { stream, holds } = reader;
    const now = this.host.now();
    for (const id of agents) {
      const run = runs.get(id);
      const agent = this.host.agent(id);
      // Without an answer about it the mark is new, and has its own flush.
      if (!run || !agent || !this.#isDue(stream, id, now)) continue;
      const message = { type: "agent" as const, agent: safeAgent(agent, run.target) };
      const outcome = this.#sendCounted(reader, counted, {
        message,
        bytes: sizeOf(message),
        ...this.#whileRunning(holds, id, question, until, run.deadline),
      });
      if (outcome === "refused") return false;
      if (outcome === "full") break;
      this.#dropAgent(stream, id);
      stream.shown.set(id, now);
      if (counted === "first") stream.window?.firsts.add(id);
    }
    return true;
  }

  /** The same for Tasks. One that finds no room is the first of the next window, and those behind it wait too. */
  #sendTasks(reader: Reader<Socket>, tasks: readonly TaskNumber[], { tasks: read }: Facts, until: number): boolean {
    const { stream, holds } = reader;
    for (const number of tasks) {
      const frame = this.#task(number, read);
      if (frame) {
        const outcome = this.#sendCounted(reader, "task", { ...frame, until, holds });
        if (outcome === "refused") return false;
        if (outcome === "full") break;
      }
      stream.tasks.delete(number);
    }
    return true;
  }

  /** The only sender of the share of agents and Tasks: it asks the rule for this very frame, and counts what went out. */
  #sendCounted(reader: Reader<Socket>, counted: Counted, frame: Frame): "sent" | "full" | "refused" {
    const { stream } = reader;
    const now = this.host.now();
    if (!this.#fits(stream, counted, frame.bytes, now)) return "full";
    if (!this.#send(reader, frame)) return "refused";
    stream.window ??= { since: now, sent: NOTHING_SENT, firsts: new Set() };
    stream.window.sent = plus(stream.window.sent, counted, frame.bytes);
    return "sent";
  }
}
