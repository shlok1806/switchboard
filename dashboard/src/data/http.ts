import type {
  AccountsResponse,
  AccountUsage,
  ActionResult,
  AgentId,
  AgentResponse,
  AgentRole,
  AgentSummary,
  AgentsResponse,
  ArtifactResponse,
  ArtifactsResponse,
  BriefResponse,
  ChannelEvent,
  ChannelSnapshot,
  ClaimRefusal,
  ClaimRequest,
  ConnectLangfuseRequest,
  ControlAgentResponse,
  CreateTaskRequest,
  CreateTaskResponse,
  DeleteArtifactResponse,
  ErrorResponse,
  HistoryResponse,
  HostsResponse,
  JoinResponse,
  LangfuseSettingsResponse,
  MemoryQuery,
  MemoryResponse,
  Person,
  PersonAction,
  PersonsResponse,
  PublishArtifactRequest,
  PublishArtifactResponse,
  ReadSkillFilesResponse,
  RelayResponse,
  SetHostAllowRequest,
  SetHostAllowResponse,
  SkillEntry,
  SkillResponse,
  SkillsResponse,
  SpawnAgentRequest,
  SpawnAgentResponse,
  StopAgentResponse,
  StreamMessage,
  Task,
  TaskActionResponse,
  TaskListResponse,
  TaskNumber,
  TerminalInputFrame,
  TerminalWatchFrame,
  Verdict,
} from "@shared/index";
import {
  ARTIFACTS_PATH,
  agentPath,
  approvalDenyPath,
  artifactPagePath,
  artifactPath,
  BRIEF_PATH,
  claimPath,
  downloadSkillFiles,
  LANGFUSE_SETTINGS_PATH,
  LIVE_PING,
  MAX_EVENT_IDS,
  MAX_HISTORY_LIMIT,
  memoryQueryString,
  nicknamePath,
  releasePath,
  rolePath,
  SKILL_FILES_READ_PATH,
  SKILLS_PATH,
  skillPath,
  summaryPath,
  verdictsOf,
} from "@shared/index";
import { type Answer, LinkedChannel } from "./linked";
import type {
  Capabilities,
  ChannelSource,
  ClaimResult,
  ConnectionState,
  EventPage,
  HistoryScope,
  LangfuseResult,
  LoadedSnapshot,
  PublishArtifactResult,
  SpawnResult,
  TerminalFrame,
  TerminalLink,
} from "./source";

/**
 * What the Worker on main can do today: join, Events, Updates, the stream (#5),
 * Tasks (#8), Agents with Presence (#6), Hook Captures (#7), Claims (#9),
 * which the Tasks board claims and releases through, and the Relay's Verdicts
 * (#12), Takeover of a Stale Claim (#11), and Proxy Capture with each Agent's
 * Proxy mode (#15), which also makes Captures comparable, and Directives from a
 * Person to one Agent (#14).
 */
const LIVE_CAPABILITIES: Capabilities = {
  agents: true,
  verdicts: true,
  captures: true,
  claims: true,
  takeover: true,
  directives: true,
  proxyMode: true,
  createTask: true,
};

/** What each Person action needs from the Worker, so a missing route explains itself. */
const ACTION_NAME: Record<PersonAction["type"], string> = {
  update: "Updates",
  directive: "Directives",
  takeover: "Takeover",
  "proxy-mode": "changing Proxy mode",
  rename: "renaming Agents",
  "deny-approval": "denying permission prompts",
};

/**
 * The real Channel client, matching worker/src (ADR 0007):
 * - the Channel of a repo lives at `/r/<owner>/<repo>/api/...`; `base` is that prefix;
 * - every call carries the Person's session in the HttpOnly `sb_session` cookie, which
 *   the browser sends by itself, the WebSocket's included;
 * - the WebSocket at `/api/stream` sends `?after=`;
 * - the history is `GET /api/events`, Tasks `GET /api/tasks`, Agents `GET /api/agents`.
 * - the Relay's settings are `GET /api/relay`.
 * The Worker has no `/api/snapshot`, so the snapshot is assembled from the routes that
 * exist, and an action whose route is missing answers with a readable refusal.
 * A linked Channel answers `join` with a Person ID and no name: what differs there is in `linked`.
 */
export class HttpChannelSource implements ChannelSource {
  /** The signed-in Person, their GitHub login, as the Channel answered `join` with. */
  readonly me: string;
  readonly capabilities: Capabilities = LIVE_CAPABILITIES;
  readonly isMock = false;
  private readonly base: string;
  /** The stream's socket while it is open: terminal frames go out on it. */
  private socket: WebSocket | null = null;
  /** Who watches each Agent's terminal from this page. */
  private readonly watching = new Map<AgentId, Set<(frame: TerminalFrame) => void>>();
  /** Set only on a linked Channel. */
  private readonly linked?: LinkedChannel;
  readonly resync?: LinkedChannel;
  readonly watchAccess?: (gone: () => void) => () => void;

  constructor(
    base: string,
    /** The Channel's repo, `owner/name`. */
    private readonly repo: string,
    me: string,
    /** The signed-in Person's ID, on a linked Channel. */
    personId?: string,
  ) {
    this.base = base.replace(/\/$/, "");
    if (personId === undefined) {
      this.me = me;
      return;
    }
    const linked = new LinkedChannel(this.base, repo, personId, (url) => this.request(url));
    this.me = linked.nameless.me;
    // It refuses raw turns in every mode, so the choice is not offered there (OD-41).
    this.capabilities = { ...LIVE_CAPABILITIES, proxyMode: false };
    this.linked = linked;
    this.resync = linked;
    this.watchAccess = (gone) => linked.watchAccess(gone);
  }

  private async call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T | ErrorResponse | null }> {
    const { status, body } = await this.request(`${this.base}${path}`, init);
    return { status, body: body as T | ErrorResponse | null };
  }

  private async request(url: string, init?: RequestInit): Promise<Answer> {
    // On a linked Channel nothing goes out, and no answer comes in, once access is gone.
    const check = this.linked?.enter();
    // `include` also carries the cookie when VITE_CHANNEL_URL points at another origin.
    const res = await fetch(url, {
      ...init,
      credentials: "include",
      headers: { "content-type": "application/json" },
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    check?.();
    return { status: res.status, body };
  }

  private async get<T>(path: string): Promise<T> {
    const { status, body } = await this.call<T>(path);
    if (status >= 400) {
      const reason = body && typeof body === "object" && "reason" in body ? body.reason : `HTTP ${status}`;
      throw new Error(`${path}: ${reason}`);
    }
    return body as T;
  }

  /**
   * `POST /api/join` with the session cookie: joins (or rejoins) the Channel of `repo`.
   * `status` tells a missing session (401) from a Person without write access (403)
   * and a Worker without the GitHub App (503).
   */
  static async join(base: string, repo: string): Promise<{ ok: true; source: HttpChannelSource } | { ok: false; status: number; reason: string }> {
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await fetch(`${base.replace(/\/$/, "")}/api/join`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ timeZone }),
      });
      const body = (await res.json().catch(() => null)) as JoinResponse | ErrorResponse | null;
      if (res.ok && body && "person" in body) {
        const { name, personId } = body.person as Partial<Person> & { personId?: string };
        // A linked Channel answers with the Person's ID and no name.
        if (name === undefined && personId !== undefined) return { ok: true, source: new HttpChannelSource(base, repo, "", personId) };
        return { ok: true, source: new HttpChannelSource(base, repo, body.person.name) };
      }
      const reason = body && "reason" in body ? String(body.reason) : `HTTP ${res.status}`;
      return { ok: false, status: res.status, reason };
    } catch {
      return { ok: false, status: 0, reason: "The Channel could not be reached." };
    }
  }

  /** `POST /api/join`: joins (or rejoins) the Channel, answering with the Person. */
  async join(): Promise<{ ok: true; person: Person } | { ok: false; reason: string }> {
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const { status, body } = await this.call<JoinResponse>("/api/join", {
        method: "POST",
        body: JSON.stringify({ timeZone }),
      });
      if (status < 400 && body && "person" in body) return { ok: true, person: body.person };
      const reason = body && typeof body === "object" && "reason" in body ? String(body.reason) : `HTTP ${status}`;
      return { ok: false, reason };
    } catch {
      return { ok: false, reason: "The Channel could not be reached." };
    }
  }

  async snapshot(): Promise<LoadedSnapshot> {
    if (this.linked) return this.linked.snapshot();
    // The Worker has no /api/snapshot yet, so assemble it from the routes it has.
    const joined = await this.join();
    if (!joined.ok) throw new Error(joined.reason);
    const me = joined.person;

    // Only the latest Events: a Channel's history only grows, and every row read is billed.
    const latest = await this.get<HistoryResponse>(`/api/events?tail=${MAX_HISTORY_LIMIT}`);
    const { events, verdicts } = splitVerdicts(latest.events);
    // Tasks need GitHub; if it is unreachable the board is empty, not broken.
    const [persons, tasks, agents, relay, accounts] = await Promise.all([
      // A Worker older than `GET /api/persons`: the Persons the loaded Events name.
      this.get<PersonsResponse>("/api/persons")
        .then((r) => withMe(r.persons, me))
        .catch(() => personsFrom(events, me)),
      this.get<TaskListResponse>("/api/tasks")
        .then((r) => r.tasks)
        .catch((): Task[] => []),
      this.get<AgentsResponse>("/api/agents")
        .then((r) => r.agents)
        .catch(() => []),
      this.get<RelayResponse>("/api/relay").then((r) => r.relay),
      // A Worker older than ADR 0011 has no accounts: the panel is empty, not broken.
      this.get<AccountsResponse>("/api/accounts")
        .then((r) => r.accounts)
        .catch((): AccountUsage[] => []),
    ]);

    return {
      channel: { id: this.repo, repo: this.repo, mainBranch: "main" },
      persons,
      agents,
      verdicts,
      tasks,
      events,
      relay,
      accounts,
      cursor: latest.cursor,
      ...olderThan(latest.events),
      ...(latest.unavailable === undefined ? {} : { unavailable: latest.unavailable }),
    };
  }

  async agent(id: AgentId) {
    try {
      const { agent } = await this.get<AgentSummary>(summaryPath(id));
      return this.linked ? this.linked.agent(agent) : agent;
    } catch {
      return null;
    }
  }

  async olderEvents(before: number): Promise<Pick<ChannelSnapshot, "events" | "verdicts" | "olderBefore">> {
    const page = await this.get<HistoryResponse>(`/api/events?tail=${MAX_HISTORY_LIMIT}&before=${before}`);
    return { ...splitVerdicts(this.events(page)), ...olderThan(page.events) };
  }

  async scopedEvents(scope: HistoryScope, before?: number): Promise<EventPage> {
    const of = "agent" in scope ? `agent=${encodeURIComponent(scope.agent)}` : `task=${scope.task}`;
    const page = await this.get<HistoryResponse>(`/api/events?tail=${SCOPED_PAGE}&${of}${before === undefined ? "" : `&before=${before}`}`);
    const oldest = page.events[0]?.seq;
    const events = this.events(page).filter((e) => e.type !== "verdict");
    const unavailable = this.linked ? this.linked.gaps(page) : page.unavailable === undefined ? {} : { unavailable: page.unavailable };
    return page.events.length === SCOPED_PAGE && oldest !== undefined ? { events, olderBefore: oldest, ...unavailable } : { events, ...unavailable };
  }

  async eventsById(ids: readonly string[]): Promise<ChannelEvent[]> {
    const pages = [];
    for (let i = 0; i < ids.length; i += MAX_EVENT_IDS) {
      const some = ids
        .slice(i, i + MAX_EVENT_IDS)
        .map(encodeURIComponent)
        .join(",");
      pages.push(this.get<HistoryResponse>(`/api/events?ids=${some}`).then((r) => this.events(r)));
    }
    return (await Promise.all(pages)).flat().sort((a, b) => a.seq - b.seq);
  }

  async wakesAfter(after: number): Promise<ChannelEvent[]> {
    return this.events(await this.get<HistoryResponse>(`/api/events?type=wake&after=${after}&limit=${WAKES_PAGE}`));
  }

  private events(page: HistoryResponse): ChannelEvent[] {
    return this.linked ? this.linked.events(page.events) : page.events;
  }

  subscribe(cursor: number, onMessage: (message: StreamMessage) => void, onState: (state: ConnectionState) => void): () => void {
    let socket: WebSocket | null = null;
    let ping: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    let last = cursor;
    let retry = 0;
    const { linked } = this;

    const open = () => {
      // Stopped while it waited to connect again.
      if (linked && closed) return;
      let opened = false;
      onState(retry === 0 ? "connecting" : "reconnecting");
      const url = new URL(`${this.base}/api/stream`, window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      // The Worker replays the Events after `after`, so a reconnect misses nothing. One too
      // far behind is told to `reload` instead, and the store loads the snapshot again.
      url.searchParams.set("after", String(last));
      socket = new WebSocket(url);
      this.socket = socket;
      socket.onopen = () => {
        if (linked) {
          if (closed) return;
          opened = true;
          linked.opened();
        }
        retry = 0;
        onState("live");
        // A new socket watches nothing yet: ask again for every terminal this page shows.
        for (const agent of this.watching.keys()) this.sendFrame({ type: "terminal.watch", agent, on: true });
        ping = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send(LIVE_PING), 25_000);
      };
      socket.onmessage = (e) => {
        let message: StreamMessage;
        try {
          message = JSON.parse(String(e.data)) as StreamMessage;
        } catch {
          return; // the "pong" keepalive answer
        }
        if (linked) {
          const known = closed ? null : linked.frame(message);
          if (known === null) return;
          message = known;
        }
        const terminal = message as unknown as TerminalFrame;
        if (terminal.type === "terminal.screen" || terminal.type === "terminal.refused") {
          for (const listener of this.watching.get(terminal.agent) ?? []) listener(terminal);
          return;
        }
        if (message.type === "event") last = Math.max(last, message.event.seq);
        // A Verdict Event reaches the views as Verdicts, one per Agent, next to the Event they are about.
        if (message.type === "event" && message.event.type === "verdict") {
          for (const verdict of verdictsOf(message.event.payload)) onMessage({ type: "verdict", verdict });
          return;
        }
        onMessage(message);
      };
      socket.onclose = (e?: CloseEvent) => {
        clearInterval(ping);
        if (closed) return;
        retry += 1;
        onState("reconnecting");
        setTimeout(open, linked?.ended(opened, e?.code) ?? Math.min(10_000, 500 * 2 ** retry));
      };
    };

    open();
    return () => {
      closed = true;
      clearInterval(ping);
      // With a code: a close without one went unanswered before ADR 0052.
      socket?.close(1000);
      if (this.socket === socket) this.socket = null;
    };
  }

  terminal(agent: AgentId, onFrame: (frame: TerminalFrame) => void): TerminalLink {
    let listeners = this.watching.get(agent);
    if (listeners === undefined) {
      listeners = new Set();
      this.watching.set(agent, listeners);
      this.sendFrame({ type: "terminal.watch", agent, on: true });
    }
    listeners.add(onFrame);
    return {
      send: (input) => this.sendFrame({ type: "terminal.input", ...input }),
      close: () => {
        listeners.delete(onFrame);
        if (listeners.size > 0 || this.watching.get(agent) !== listeners) return;
        this.watching.delete(agent);
        this.sendFrame({ type: "terminal.watch", agent, on: false });
      },
    };
  }

  private sendFrame(frame: TerminalWatchFrame | TerminalInputFrame): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  async createTask(request: CreateTaskRequest): Promise<{ ok: true; task: Task } | { ok: false; reason: string }> {
    try {
      const { status, body } = await this.call<CreateTaskResponse>("/api/tasks", {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (status < 400 && body && "task" in body) return { ok: true, task: body.task };
      const reason = body && typeof body === "object" && "reason" in body ? String(body.reason) : `HTTP ${status}`;
      return { ok: false, reason };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  claim(task: TaskNumber, forAgent?: AgentId): Promise<ClaimResult> {
    const body: ClaimRequest = forAgent === undefined ? {} : { for: forAgent };
    return this.claimAction(claimPath(task), body);
  }

  release(task: TaskNumber): Promise<ClaimResult> {
    return this.claimAction(releasePath(task));
  }

  /** Claim and release answer with the Task, or a refusal that names the holder in `heldBy`. */
  private async claimAction(path: string, request: ClaimRequest = {}): Promise<ClaimResult> {
    try {
      const { status, body } = await this.call<TaskActionResponse | ClaimRefusal>(path, {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (status < 400 && body && "task" in body) return { ok: true, task: body.task };
      if (body && typeof body === "object" && "reason" in body) {
        const refusal = body as ClaimRefusal;
        return { ok: false, reason: String(refusal.reason), ...(refusal.heldBy ? { heldBy: refusal.heldBy } : {}) };
      }
      return { ok: false, reason: `HTTP ${status}` };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async hosts(): Promise<HostsResponse | null> {
    const { status, body } = await this.call<HostsResponse>("/api/hosts");
    // A Worker from before Hosts (ADR 0015): the Dashboard leaves them out.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as HostsResponse;
  }

  async memory(query: MemoryQuery): Promise<MemoryResponse | null> {
    const { status, body } = await this.call<MemoryResponse>(memoryQueryString(query));
    // A Worker from before shared memory (ADR 0019): the Dashboard leaves it out.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as MemoryResponse;
  }

  async skills(): Promise<SkillsResponse | null> {
    const { status, body } = await this.call<SkillsResponse>(SKILLS_PATH);
    // A Worker from before shared skills (ADR 0039): the Dashboard leaves them out.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as SkillsResponse;
  }

  async skill(name: string, version?: number): Promise<SkillResponse> {
    const { status, body } = await this.call<SkillResponse>(skillPath(name, version));
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as SkillResponse;
  }

  skillFiles(files: SkillEntry[]): Promise<Map<string, Uint8Array>> {
    return downloadSkillFiles(files, async (request) => {
      const { status, body } = await this.call<ReadSkillFilesResponse>(SKILL_FILES_READ_PATH, {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (status >= 400) throw new Error(reasonOf(body, status));
      return body as ReadSkillFilesResponse;
    });
  }

  async artifacts(): Promise<ArtifactsResponse | null> {
    const { status, body } = await this.call<ArtifactsResponse>(ARTIFACTS_PATH);
    // A Worker from before artifacts (ADR 0053): the Dashboard says so.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as ArtifactsResponse;
  }

  async artifact(name: string, version?: number): Promise<ArtifactResponse> {
    const { status, body } = await this.call<ArtifactResponse>(artifactPath(name, version));
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as ArtifactResponse;
  }

  artifactPageUrl(name: string, version?: number, download = false): string {
    return `${this.base}${artifactPagePath(name, version, download)}`;
  }

  async publishArtifact(name: string, request: PublishArtifactRequest): Promise<PublishArtifactResult> {
    try {
      const { status, body } = await this.call<PublishArtifactResponse>(artifactPath(name), { method: "PUT", body: JSON.stringify(request) });
      if (status < 400 && body && "artifact" in body) return { ok: true, answer: body };
      return { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async deleteArtifact(name: string): Promise<ActionResult> {
    try {
      const { status, body } = await this.call<DeleteArtifactResponse>(artifactPath(name), { method: "DELETE" });
      return status < 400 ? { ok: true } : { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async brief(): Promise<BriefResponse | null> {
    const { status, body } = await this.call<BriefResponse>(BRIEF_PATH);
    // A Worker from before the Brief (ADR 0042): the Dashboard leaves it out.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as BriefResponse;
  }

  async langfuse(): Promise<LangfuseSettingsResponse | null> {
    const { status, body } = await this.call<LangfuseSettingsResponse>(LANGFUSE_SETTINGS_PATH);
    // A Worker from before the Channel's settings (ADR 0044): the page says so.
    if (status === 404) return null;
    if (status >= 400) throw new Error(reasonOf(body, status));
    return body as LangfuseSettingsResponse;
  }

  async connectLangfuse(request: ConnectLangfuseRequest): Promise<LangfuseResult> {
    return this.changeLangfuse({ method: "PUT", body: JSON.stringify(request) });
  }

  async removeLangfuse(): Promise<LangfuseResult> {
    return this.changeLangfuse({ method: "DELETE" });
  }

  private async changeLangfuse(init: RequestInit): Promise<LangfuseResult> {
    try {
      const { status, body } = await this.call<LangfuseSettingsResponse>(LANGFUSE_SETTINGS_PATH, init);
      if (status < 400 && body && "canManage" in body) return { ok: true, settings: body };
      return { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async spawnAgent(request: SpawnAgentRequest): Promise<SpawnResult> {
    try {
      const { status, body } = await this.call<SpawnAgentResponse>("/api/agents/spawn", {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (status < 400 && body && "spawn" in body) return { ok: true, answer: body };
      return { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async stopAgent(agent: AgentId): Promise<ActionResult> {
    try {
      const { status, body } = await this.call<StopAgentResponse>(`${agentPath(agent)}/stop`, { method: "POST" });
      return status < 400 ? { ok: true } : { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async setHostAllow(name: string, request: SetHostAllowRequest): Promise<ActionResult> {
    try {
      const { status, body } = await this.call<SetHostAllowResponse>(`/api/hosts/${encodeURIComponent(name)}/allow`, {
        method: "POST",
        body: JSON.stringify(request),
      });
      return status < 400 ? { ok: true } : { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async pauseAgent(agent: AgentId): Promise<ActionResult> {
    return this.control(agent, "pause");
  }

  async resumeAgent(agent: AgentId): Promise<ActionResult> {
    return this.control(agent, "resume");
  }

  private async control(agent: AgentId, action: "pause" | "resume"): Promise<ActionResult> {
    try {
      const { status, body } = await this.call<ControlAgentResponse>(`${agentPath(agent)}/${action}`, { method: "POST" });
      return status < 400 ? { ok: true } : { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async setRole(agent: AgentId, role: AgentRole | null): Promise<ActionResult> {
    try {
      const { status, body } = await this.call<AgentResponse>(
        rolePath(agent),
        role === null ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify({ role }) },
      );
      return status < 400 ? { ok: true } : { ok: false, reason: reasonOf(body, status) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }

  async act(action: PersonAction): Promise<ActionResult> {
    const route = (() => {
      switch (action.type) {
        case "update":
          return { path: "/api/updates", body: { text: action.text, task: action.task, to: action.to } };
        case "directive":
          return { path: "/api/directives", body: { to: action.to, text: action.text } };
        case "takeover":
          return { path: `/api/tasks/${action.task}/takeover`, body: { to: action.to } };
        case "proxy-mode":
          return { path: `/api/agents/${encodeURIComponent(action.agent)}/proxy-mode`, body: { mode: action.mode } };
        case "rename":
          return { path: nicknamePath(action.agent), body: { nickname: action.nickname } };
        case "deny-approval":
          return { path: approvalDenyPath(action.agent), body: { id: action.id, message: action.message } };
      }
    })();
    try {
      const { status, body } = await this.call<unknown>(route.path, { method: "POST", body: JSON.stringify(route.body) });
      if (status < 400) return { ok: true };
      if (status === 404) return { ok: false, reason: `This Channel does not support ${ACTION_NAME[action.type]} yet.` };
      const reason = body && typeof body === "object" && "reason" in body ? String(body.reason) : `HTTP ${status}`;
      return { ok: false, reason };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "The Channel could not be reached." };
    }
  }
}

/** The Worker's reason for a refusal, or its HTTP status when it gave none. */
function reasonOf(body: unknown, status: number): string {
  return body && typeof body === "object" && "reason" in body ? String(body.reason) : `HTTP ${status}`;
}

/** Separates the Relay's Verdict Events from the rest, keeping order, as one Verdict per Agent. */
function splitVerdicts(all: ChannelEvent[]): { events: ChannelEvent[]; verdicts: Verdict[] } {
  const events: ChannelEvent[] = [];
  const verdicts: Verdict[] = [];
  for (const e of all) {
    if (e.type === "verdict") verdicts.push(...verdictsOf(e.payload));
    else events.push(e);
  }
  return { events, verdicts };
}

/** A full page of history means there may be older Events: page back from its oldest. */
/** How many of an Agent's or a Task's Events one read loads. */
const SCOPED_PAGE = 200;
/** How many Wakes after an Event one read loads: they come soon after it. */
const WAKES_PAGE = 200;

function olderThan(page: ChannelEvent[]): { olderBefore?: number } {
  const oldest = page[0]?.seq;
  return page.length === MAX_HISTORY_LIMIT && oldest !== undefined && oldest > 1 ? { olderBefore: oldest } : {};
}

/** The Channel's Persons, with `me` as it just joined. */
function withMe(persons: Person[], me: Person): Person[] {
  return [...persons.filter((p) => p.name !== me.name), me];
}

/** For a Worker without `GET /api/persons`: the Persons whose `person.join` Events are loaded. */
function personsFrom(events: ChannelEvent[], me: Person): Person[] {
  const byName = new Map<string, Person>();
  for (const e of events) {
    if (e.type === "person.join" && e.actor.kind === "person") {
      byName.set(e.actor.person, { name: e.actor.person, timeZone: e.payload.timeZone, joinedAt: e.at });
    }
  }
  return withMe([...byName.values()], me);
}
