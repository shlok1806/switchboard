import type {
  ActionResult,
  Agent,
  AgentId,
  AgentRole,
  ArtifactResponse,
  ArtifactsResponse,
  BriefResponse,
  ChannelEvent,
  ChannelSnapshot,
  ClaimRefusal,
  ConnectLangfuseRequest,
  CreateTaskRequest,
  HistoryGap,
  HostsResponse,
  LangfuseSettingsResponse,
  MemoryQuery,
  MemoryResponse,
  PersonAction,
  PersonName,
  PublishArtifactRequest,
  PublishArtifactResponse,
  SetHostAllowRequest,
  SkillEntry,
  SkillResponse,
  SkillsResponse,
  SpawnAgentRequest,
  SpawnAgentResponse,
  StreamMessage,
  Task,
  TaskNumber,
  TerminalInputFrame,
  TerminalRefusedFrame,
  TerminalScreenFrame,
} from "@shared/index";
import type { Names } from "./linked";

/** A spawn answers with the Agent once it is on the Channel, or with the Host still starting it (ADR 0015). */
export type SpawnResult = { ok: true; answer: SpawnAgentResponse } | { ok: false; reason: string };

/** Connecting or removing the Langfuse project answers with the setting as it is now, or why not. */
export type LangfuseResult = { ok: true; settings: LangfuseSettingsResponse } | { ok: false; reason: string };

/** A publish answers with the version as it is now (`published` false when nothing changed), or why not. */
export type PublishArtifactResult = { ok: true; answer: PublishArtifactResponse } | { ok: false; reason: string };

/** A Claim or release answers with the Task as it is now, or a refusal naming the holder. */
export type ClaimResult = { ok: true; task: Task } | ClaimRefusal;

export type ConnectionState = "connecting" | "live" | "reconnecting";

/** What the Channel carries from an Agent's wrapper to a socket watching its terminal (ADR 0021). */
export type TerminalFrame = TerminalScreenFrame | TerminalRefusedFrame;

/** Watching one Agent's terminal: open until `close`, kept across reconnects. */
export interface TerminalLink {
  /** Sends a signed input frame to the Agent's wrapper. False when the socket is not open. */
  send(input: Omit<TerminalInputFrame, "type" | "from">): boolean;
  close(): void;
}

/** The Events about one Agent, or on one Task. */
export type HistoryScope = { agent: AgentId } | { task: TaskNumber };

/** A page of Events, oldest first, with `olderBefore` set when there are older ones still. */
export interface EventPage {
  events: ChannelEvent[];
  olderBefore?: number;
  /** The Local Events this page could not read: their machines are away (ADR 0037). */
  unavailable?: HistoryGap[];
}

/** The snapshot, which on a linked Channel comes with the reading of the Persons' names. */
export type LoadedSnapshot = ChannelSnapshot & { names?: PartRead<Names> };

/** One part read again: what it is now, or whether it was refused rather than not answered. */
export type PartRead<T> = { ok: true; value: T } | { ok: false; refused: boolean };

/** The latest pages of the Channel's history, oldest Event first, and how many pages they are. */
export interface HistoryPages extends EventPage {
  pages: number;
}

/** The parts of a linked Channel's page that are read again while it is open. None of them throws. */
export interface Resync {
  /** What Persons are called while nobody's name is loaded. */
  readonly nameless: Names;
  agents(): Promise<PartRead<Agent[]>>;
  tasks(): Promise<PartRead<Task[]>>;
  names(): Promise<PartRead<Names>>;
  history(pages: number): Promise<PartRead<HistoryPages>>;
}

/**
 * What the Channel behind a source can do today. Views hide or explain the
 * parts that are not there yet instead of showing errors or made-up data.
 */
export interface Capabilities {
  /** Agents and Presence (#6). */
  agents: boolean;
  /** Relay Verdicts with Jev's probabilities (#12). */
  verdicts: boolean;
  /** Proxy and Hook Captures, so moments can be compared (#7, #15). */
  captures: boolean;
  /** Claims held by Agents or Persons (#9). */
  claims: boolean;
  /** Takeover of a Stale Claim (#11). */
  takeover: boolean;
  /** Directives from a Person to an Agent (#14). */
  directives: boolean;
  /** Changing an Agent's Proxy mode (#15). */
  proxyMode: boolean;
  /** Creating a Task, which creates the GitHub Issue (#8). */
  createTask: boolean;
}

/** The issue that will bring each missing capability, for empty states. */
export const CAPABILITY_ISSUE: Record<keyof Capabilities, number> = {
  agents: 6,
  verdicts: 12,
  captures: 7,
  claims: 9,
  takeover: 11,
  directives: 14,
  proxyMode: 15,
  createTask: 8,
};

export const ALL_CAPABILITIES: Capabilities = {
  agents: true,
  verdicts: true,
  captures: true,
  claims: true,
  takeover: true,
  directives: true,
  proxyMode: true,
  createTask: true,
};

/**
 * Everything the Dashboard needs from a Channel. The mock and the real
 * HTTP + WebSocket client both implement it, so views never know which one runs.
 */
export interface ChannelSource {
  /** The Person using this Dashboard. */
  readonly me: PersonName;
  readonly capabilities: Capabilities;
  /** True for the simulated Channel, so the UI can say it is a demo. */
  readonly isMock: boolean;
  /** The Channel now, with only its latest Events: older ones come from `olderEvents`. */
  snapshot(): Promise<LoadedSnapshot>;
  /** One Agent by address, including a Gone Agent no longer in the current roster. */
  agent(id: AgentId): Promise<Agent | null>;
  /** The page of Events before `seq`, oldest first, with `olderBefore` set when there are older ones still. */
  olderEvents(before: number): Promise<Pick<ChannelSnapshot, "events" | "verdicts" | "olderBefore">>;
  /** The latest page of `scope`'s Events, or the page before `seq` `before`. Never Verdicts. */
  scopedEvents(scope: HistoryScope, before?: number): Promise<EventPage>;
  /** The Events with these IDs, oldest first; IDs the Channel does not know are left out. */
  eventsById(ids: readonly string[]): Promise<ChannelEvent[]>;
  /** The first Wakes after `seq` `after`, oldest first. */
  wakesAfter(after: number): Promise<ChannelEvent[]>;
  /**
   * Follow the stream after `cursor`. Returns an unsubscribe function. A stream too far
   * behind to replay what it missed sends `reload`: the subscriber loads the snapshot again.
   */
  subscribe(cursor: number, onMessage: (message: StreamMessage) => void, onState: (state: ConnectionState) => void): () => void;
  /**
   * Only on a linked Channel: `gone` is called once, when this Person's access is gone. From
   * then on the source asks nothing, until this is called again. Returns how to stop watching.
   */
  watchAccess?(gone: () => void): () => void;
  /** Only on a linked Channel: reads parts of the page again, where the stream says nothing. */
  readonly resync?: Resync;
  act(action: PersonAction): Promise<ActionResult>;
  /** Create a Task. The Channel creates the GitHub Issue first. */
  createTask(request: CreateTaskRequest): Promise<{ ok: true; task: Task } | { ok: false; reason: string }>;
  /**
   * `POST /api/tasks/:number/claim`: claim a Task for the Person using this Dashboard (#9),
   * or, with `forAgent`, for one of that Person's own Agents.
   */
  claim(task: TaskNumber, forAgent?: AgentId): Promise<ClaimResult>;
  /** `POST /api/tasks/:number/release`: release a Claim this Person holds (#9). */
  release(task: TaskNumber): Promise<ClaimResult>;
  /** `GET /api/hosts`: the Channel's Hosts (ADR 0015), or null when its Worker has none. */
  hosts(): Promise<HostsResponse | null>;
  /** `GET /api/memory`: the notes Agents left for each other (ADR 0019), latest or matching `q`; null when the Worker has none. */
  memory(query: MemoryQuery): Promise<MemoryResponse | null>;
  /** `GET /api/skills`: each skill Persons share on the Channel, its latest version (ADR 0039); null when the Worker has none. */
  skills(): Promise<SkillsResponse | null>;
  /** `GET /api/skills/:name`: one version of a skill with its manifest (the latest when `version` is left out), and every version. */
  skill(name: string, version?: number): Promise<SkillResponse>;
  /** `POST /api/skill-files/read`: the bytes of a version's files, by path, each checked against its SHA-256 (ADR 0050). */
  skillFiles(files: SkillEntry[]): Promise<Map<string, Uint8Array>>;
  /** `GET /api/artifacts`: each artifact's latest version, the latest published first (ADR 0053); null when the Worker has none. */
  artifacts(): Promise<ArtifactsResponse | null>;
  /** `GET /api/artifacts/:name`: one version (the latest when `version` is left out), and every version kept. */
  artifact(name: string, version?: number): Promise<ArtifactResponse>;
  /** Where a version's page is served, sandboxed, for a frame or a new tab; with `download`, as a file to save. */
  artifactPageUrl(name: string, version?: number, download?: boolean): string;
  /** `PUT /api/artifacts/:name`: publish the next version as the Person using this Dashboard. */
  publishArtifact(name: string, request: PublishArtifactRequest): Promise<PublishArtifactResult>;
  /** `DELETE /api/artifacts/:name`: delete every kept version, as its owner; it cannot be undone. */
  deleteArtifact(name: string): Promise<ActionResult>;
  /** `GET /api/brief`: the Brief's pages, current versions, the overview first (ADR 0042); null when the Worker has none. */
  brief(): Promise<BriefResponse | null>;
  /** `GET /api/settings/langfuse`: the Channel's Langfuse project, never its secret key, and whether this Person may change it (ADR 0044); null when the Worker has none. */
  langfuse(): Promise<LangfuseSettingsResponse | null>;
  /** `PUT /api/settings/langfuse`: the owner connects the Channel's Langfuse project, or replaces its keys. */
  connectLangfuse(request: ConnectLangfuseRequest): Promise<LangfuseResult>;
  /** `DELETE /api/settings/langfuse`: the owner removes it. */
  removeLangfuse(): Promise<LangfuseResult>;
  /** `POST /api/agents/spawn`: start an Agent on one of this Person's own Hosts, or one that allows them (ADR 0028). */
  spawnAgent(request: SpawnAgentRequest): Promise<SpawnResult>;
  /** `POST /api/agents/:id/stop`: ask the Host that runs an Agent to stop it: this Person's, or on a Host that allows them. */
  stopAgent(agent: AgentId): Promise<ActionResult>;
  /** `POST /api/agents/:id/pause`: ask the Host to end the Agent's process and keep its session (ADR 0028). */
  pauseAgent(agent: AgentId): Promise<ActionResult>;
  /** `POST /api/agents/:id/resume`: ask the Host to relaunch a Paused Agent from its session (ADR 0028). */
  resumeAgent(agent: AgentId): Promise<ActionResult>;
  /** `POST /api/hosts/:name/allow`: a signed change to who may use one of this Person's Hosts (ADR 0028). */
  setHostAllow(name: string, request: SetHostAllowRequest): Promise<ActionResult>;
  /** `PUT` or `DELETE /api/agents/:id/role`: grant one of this Person's Agents a role, or take it back (ADR 0018). */
  setRole(agent: AgentId, role: AgentRole | null): Promise<ActionResult>;
  /** Watch Agent `agent`'s terminal over the stream's socket (ADR 0021). Needs `subscribe` to be open. */
  terminal(agent: AgentId, onFrame: (frame: TerminalFrame) => void): TerminalLink;
}
