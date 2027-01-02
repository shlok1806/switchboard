import {
  ARTIFACT_CSP,
  BRIEF_PAGE_PATTERN,
  checkArtifact,
  cleanBriefWrite,
  fromBase64,
  SKILL_TRANSFER_BYTES,
  sha256Hex,
  toBase64,
} from "../../shared/src/index";
import { managedBriefConstituent, managedConnectorConstituents } from "./managed-connectors";
import { dispatchManagedEffect } from "./managed-effect-dispatch";
import { ManagedEffectProvenances } from "./managed-effect-provenance";
import { FrameLimits, FrameQueues, type ManagedFrame, parseManagedFrame } from "./managed-frames";
import { managedGitHubRead } from "./managed-github";
import { managedEventsById, managedEventWindow, managedHistoryQuery, managedStoredEvent } from "./managed-history";
import { extendedHistory, HistoryCursors } from "./managed-history-selectors";
import { managedLibrarian } from "./managed-librarian";
import { ManagedLocalHistory } from "./managed-local-history";
import { managedOutcome, OUTCOME_BATCH_SIZE, OUTCOME_TABLES, outcomeAuditId } from "./managed-outcomes";
import { ManagedPump, type ManagedStreamMessage, type PumpHost, type StreamNotes } from "./managed-pump";
import { type ConstituentDescriptor, managedQueryResponse, type SharedChecks } from "./managed-query";
import { managedAgentAttribution } from "./managed-query-attribution";
import {
  createManagedQuery,
  MANAGED_PREPARATIONS,
  MANAGED_QUERIES,
  type ManagedPreparationRequest,
  managedQueryId,
} from "./managed-query-registry";
import { appendManagedOutcome, MANAGED_OUTCOME_TTL_MS } from "./managed-retention";
import { runningAuthors } from "./managed-running-authors";
import { fits } from "./managed-stream-budget";
import { managedSummary } from "./managed-summary";
import { ManagedUpdateSources, managedUpdateReads, updateSources } from "./managed-update-sources";
import { parseSince } from "./mcp/since";
import { POLICY_INVALIDATION_PATH, policyInvalidation } from "./policy-invalidation-protocol";
import { commitRegistration, RegistrationEffects, RegistrationRefused } from "./registration-commit";
import { IntentConflict, InvalidIntent, RegistrationIntents, registrationIntentRequest } from "./registration-intents";
import type { RegistrationProof } from "./registration-protocol";
import type { RegistrationAcknowledgement } from "./registration-reservations";
import {
  ANSWER_MS,
  type HeldLease,
  LEASE_RENEW_AHEAD_MS,
  LEASE_RETRY_MS,
  type LeaseSubject,
  leaseReplaces,
  STREAM_ACTION_DENIED,
  type StreamLease,
  streamLeaseCurrent,
} from "./stream-lease";
// One Durable Object per Channel (ADR 0004), and one Channel per GitHub repo,
// named by `owner/repo` (ADR 0007). It owns the Channel's Persons, who may join
// (write access to the repo, and the Agent tokens), its append-only Event stream
// in SQLite, and every live WebSocket, using WebSocket hibernation so idle
// subscribers cost nothing.

import { DurableObject } from "cloudflare:workers";
import type {
  AccountUsage,
  Actor,
  Agent,
  AgentContext,
  AgentId,
  AgentRole,
  AgentSummary,
  ApprovalDenyMessage,
  ArtifactSummary,
  BriefPage,
  BriefPageSummary,
  Capture,
  ChannelEvent,
  DeliveryMessage,
  DenyApprovalRequest,
  DirectiveInterruptMessage,
  DirectiveMessage,
  EventPayloads,
  EventType,
  HistoryGap,
  HistoryRequestMessage,
  Holder,
  HookCaptureReply,
  Host,
  HostAllowMessage,
  HostId,
  HostPauseMessage,
  HostResumeMessage,
  HostSpawnedMessage,
  HostSpawnMessage,
  HostStopMessage,
  InterruptAttached,
  InterruptMessage,
  InterruptResult,
  LibrarianFeedResponse,
  MemoryNote,
  MemoryQuery,
  MoveLibrarianCursorRequest,
  PendingApproval,
  Person,
  PersonName,
  PostNoteRequest,
  ProxyCaptureReply,
  ProxyMode,
  QuietClaim,
  RegisterAgentRequest,
  RegisterHostRequest,
  ReportedPresence,
  ReportedUsage,
  SetHostAllowRequest,
  Skill,
  SkillEntry,
  SkillSummary,
  SpawnAgentRequest,
  StreamMessage,
  Task,
  TaskNumber,
  TerminalInputFrame,
  TerminalReadRequestMessage,
  TerminalReadResponse,
  TerminalRefusedFrame,
  TerminalScreenFrame,
  TerminalWatchersMessage,
  TouchedFile,
  TranscriptRequestMessage,
  TranscriptResponse,
  WriteBriefRequest,
} from "../../shared/src/index";
import {
  agentIdFor,
  cleanApproval,
  cleanDeny,
  cleanHistoryPage,
  cleanLangfuseConnect,
  cleanNote,
  cleanTerminalText,
  cleanTranscriptPage,
  DEFAULT_ARTIFACT_PUBLISHES_PER_DAY,
  DEFAULT_BRIEF_WRITES_PER_DAY,
  DEFAULT_GONE_AFTER_SECONDS,
  DEFAULT_HOST_AGENTS_LIVE_CAP,
  DEFAULT_LEAD_AGENTS_LIVE_CAP,
  DEFAULT_MEMORY_NOTES_PER_DAY,
  describeActivity,
  HISTORY_WAIT_MS,
  hostIdFor,
  isAgentRole,
  isLocalEvent,
  LIVE_PING,
  LIVE_PONG,
  MAX_ADDRESSEES,
  MAX_DIRECTIVE_LENGTH,
  MAX_EFFORT_LENGTH,
  MAX_FINISH_SUMMARY_LENGTH,
  MAX_MODEL_LENGTH,
  MAX_SPAWN_FAILURE_LENGTH,
  MAX_STREAM_REPLAY,
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_UPDATE_LENGTH,
  mergePages,
  offlineReason,
  SESSION_COOKIE,
  SUMMARY_MAX_ACTIVITY,
  SUMMARY_MAX_FILES,
  SUMMARY_MAX_NOTES,
  SUMMARY_MAX_UPDATES,
  SWITCHBOARD_TOOLS,
  TRANSCRIPT_WAIT_MS,
} from "../../shared/src/index";
import type { SafeAgent } from "../../shared/src/m1";
import { Access, type AdmitResult, MEMBERSHIP_TTL_MS } from "./access";
import { AgentRoster, createAgentsTable, type Heard, type RosterResult } from "./agents";
import { isProxyMode, parseModelField, parseNickname, parseRegister } from "./agents-api";
import { Alarms } from "./alarms";
import { ARTIFACTS_SCHEMA, type ArtifactResult, Artifacts } from "./artifacts";
import { askChannel, type ChannelAnswer, type ChannelQuestion, DEFAULT_QUIET_CLAIM_HOURS } from "./ask";
import type { Credential } from "./auth";
import { devMode, readCookie, readNativeActor, readNativeClaims, sessionSecret } from "./auth";
import { Branches, type CodeEventResult } from "./branches";
import { BRIEF_SCHEMA, Brief, type BriefResult, migrateBrief } from "./brief";
import { type Caller, type ClaimRefusal, type ClaimResult, Claims } from "./claims";
import { isAgentId } from "./claims-api";
import { DEFAULT_ATTACH_WAIT_MS, DIRECTIVES_SCHEMA, type DirectiveResult, Directives } from "./directives";
import { type CodeChange, type GitHub, gitHubFor, readerFor, type WebhookChange } from "./github/index";
import { HOOK_CAPTURE_SCHEMA, HookCapture, MANAGED_TOUCHED_FILES } from "./hook-capture";
import { type ControlResult, DEFAULT_SPAWN_WAIT_MS, Hosts, type SpawnResult } from "./hosts";
import { readJson } from "./http";
import { LangfuseProject, openKeys, projectOf, type StoredLangfuse, sealSecretKey } from "./langfuse";
import { LIBRARIAN_SCHEMA, librarianFeed, moveLibrarianCursor } from "./librarian";
import { ManagedUpdateBudgets } from "./managed-budgets";
import {
  ManagedReadFailure,
  managedEnforcement,
  managedError,
  managedOperationRoute,
  managedQueryAuthorization,
} from "./managed-channel";
import type { LangfuseCommand } from "./managed-langfuse";
import { safeAgent } from "./managed-projection";
import { type GrantResult, McpGrants } from "./mcp/grants";
import { MEMORY_SCHEMA, Memory, type MemoryReadResult, type NoteResult } from "./memory";
import { memoryQuery } from "./memory-api";
import type { ChannelAuthorization } from "./organization";
import { workspaceParent } from "./policy";
import {
  AuthorityUnavailable,
  authorityRequest,
  LocalMutationPermits,
  type MutationPermit,
  type PermitBinding,
  resourceKey,
} from "./policy-permits";
import { forgetOldProxyText, ProxyCapture } from "./proxy-capture";
import { jevFor } from "./relay/jev";
import { interruptIntervalMs, interruptThreshold, Relay, relaySettings } from "./relay/relay";
import { type NativeSessionClaims, verifyPayload } from "./session";
import { migrateSkills, SKILLS_SCHEMA, type SkillResult, Skills, type UploadedChunk } from "./skills";
import { StaleClaims } from "./stale-claims";
import { StatusComments } from "./status-comment";
import { type NewTask, type TaskResult, Tasks, workingTasks } from "./tasks";
import {
  InputRate,
  MAX_WATCHED,
  parseAttached,
  parseInput,
  parseRefused,
  parseScreen,
  type WatchAttachment,
} from "./terminal";
import { AccountUsageStore } from "./usage";
import { Wakes } from "./wakes";

type EventRow = {
  seq: number;
  id: string;
  at: string;
  type: string;
  actor: string;
  capture: string | null;
  task: number | null;
  turn: string | null;
  payload: string;
};

type PersonRow = { name: string; time_zone: string; joined_at: string };

/** The parts of an Event its author supplies. The Channel adds `id`, `seq` and `at`. */
export interface NewEvent<K extends EventType> {
  type: K;
  actor: Actor;
  capture: Capture | null;
  payload: EventPayloads[K];
  task?: TaskNumber;
  turn?: string;
}

/**
 * Creates the `events` table, which is append-only: this object only ever INSERTs
 * into it, apart from the one-time backfill of the actor columns below.
 *
 * The table holds the Channel's history apart from Local Events, which their machines
 * keep (ADR 0037; rows from before it stay and are read with the rest), so every
 * query on a hot path must reach its rows through an index; Durable Objects bill
 * each row a query reads. The
 * partial indexes cover the few Event types that are looked up later: pushes and
 * merges (the Relay's recent code) and Updates (the status comment, Takeovers).
 * `actor_kind` and `actor_id` copy the actor's kind and Agent ID or Person name out
 * of the JSON, so an index can find one holder's Updates.
 */
export function createEventsTable(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      at TEXT NOT NULL,
      type TEXT NOT NULL,
      actor TEXT NOT NULL,
      capture TEXT,
      task INTEGER,
      turn TEXT,
      payload TEXT NOT NULL,
      actor_kind TEXT,
      actor_id TEXT
    );
  `);
  // What one-off work on the whole table writes, per UTC day (`buildHistoryIndexes`).
  // `sizes` is what the missing history indexes would cover, once that day has counted them.
  sql.exec("CREATE TABLE IF NOT EXISTS index_builds (day TEXT PRIMARY KEY, rows INTEGER NOT NULL, sizes TEXT)");
  const columns = sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('events')").toArray();
  if (!columns.some((c) => c.name === "actor_kind")) {
    // A table made before the actor columns: add them and fill them in, once. That
    // writes a row per Event, so it spends the same day's budget as building indexes.
    sql.exec("ALTER TABLE events ADD COLUMN actor_kind TEXT");
    sql.exec("ALTER TABLE events ADD COLUMN actor_id TEXT");
    const filled = sql.exec(`
      UPDATE events SET
        actor_kind = json_extract(actor, '$.kind'),
        actor_id = coalesce(json_extract(actor, '$.agentId'), json_extract(actor, '$.person'))
    `);
    filled.toArray();
    chargeIndexBuilds(sql, utcDay(), filled.rowsWritten);
  }
  sql.exec(`
    CREATE INDEX IF NOT EXISTS events_code ON events (seq) WHERE type IN ('push', 'merge');
    CREATE INDEX IF NOT EXISTS events_updates_by_task ON events (task, seq) WHERE type = 'update';
    CREATE INDEX IF NOT EXISTS events_updates_by_actor ON events (actor_kind, actor_id, seq) WHERE type = 'update';
    CREATE INDEX IF NOT EXISTS events_updates_by_actor_task ON events (actor_kind, actor_id, task, seq) WHERE type = 'update';
  `);
}

/**
 * The indexes the scoped history reads need (an Agent's, a Task's, Events by Wake).
 * Each is partial, so it writes a row only for the Events its `where` holds.
 */
export const HISTORY_INDEXES = [
  { name: "events_by_agent", on: "(actor_id, seq)", where: "actor_kind = 'agent'" },
  { name: "events_directives_to", on: "(json_extract(payload, '$.to'), seq)", where: "type = 'directive'" },
  // Renames of an Agent, and its stops by its Person (ADR 0009, ADR 0015).
  {
    name: "events_about_agent",
    on: "(json_extract(payload, '$.agent'), seq)",
    where: "type IN ('agent.rename', 'agent.stop')",
  },
  { name: "events_by_task", on: "(task, seq)", where: "task IS NOT NULL AND type <> 'verdict'" },
  { name: "events_wakes", on: "(seq)", where: "type = 'wake'" },
  // What People and Agents said, newest first, for the read-only connector (ADR 0040).
  { name: "events_said", on: "(seq)", where: "type IN ('update', 'directive')" },
] as const;

export type HistoryIndex = (typeof HISTORY_INDEXES)[number]["name"];

/**
 * Rows a Channel may spend building history indexes in one UTC day. Building an
 * index writes one row per Event it covers. The free plan allows 100,000 written rows
 * a day, which may be the account's rather than one Durable Object's, and a Channel's
 * own traffic used up to 51,000 on its busiest day: so a quarter of it.
 */
export const INDEX_BUILD_BUDGET = 25_000;

/**
 * The largest index a Channel builds, on a day it has spent nothing else. Bigger than
 * that, the index is never built and its history reads say so (`IndexTooLarge`).
 */
export const INDEX_BUILD_CEILING = 80_000;

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Adds `rows` written by one-off work to `day`'s spend. */
function chargeIndexBuilds(sql: SqlStorage, day: string, rows: number): void {
  sql.exec(
    "INSERT INTO index_builds (day, rows) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET rows = rows + excluded.rows",
    day,
    rows,
  );
}

/** Which history indexes exist, and which never will: they cover more than `INDEX_BUILD_CEILING` Events. */
export interface HistoryIndexes {
  built: Set<HistoryIndex>;
  tooLarge: Set<HistoryIndex>;
}

/**
 * Builds the history indexes that fit today's budget, and says which exist. A day that
 * has spent nothing may build one index past the budget, up to the ceiling, so no index
 * waits forever. Counting what the missing indexes would cover reads every Event, so it
 * is done once a day at most: a later start that day reuses the count.
 */
export function buildHistoryIndexes(
  sql: SqlStorage,
  today = utcDay(),
  budget = INDEX_BUILD_BUDGET,
  ceiling = INDEX_BUILD_CEILING,
): HistoryIndexes {
  const existing = new Set(
    sql
      // The Events table's own index list, not a scan of every table's and index's schema row.
      .exec<{ name: string }>("SELECT name FROM pragma_index_list('events')")
      .toArray()
      .map((row) => row.name),
  );
  const missing = HISTORY_INDEXES.filter((index) => !existing.has(index.name));
  const tooLarge = new Set<HistoryIndex>();
  if (missing.length > 0) {
    const day = sql
      .exec<{ rows: number; sizes: string | null }>("SELECT rows, sizes FROM index_builds WHERE day = ?", today)
      .toArray()[0];
    let sizes: Partial<Record<HistoryIndex, number>>;
    if (day?.sizes != null) {
      // Counted today already: what is left is built on a later day.
      sizes = JSON.parse(day.sizes) as Partial<Record<HistoryIndex, number>>;
      for (const index of missing) if ((sizes[index.name] ?? 0) > ceiling) tooLarge.add(index.name);
    } else {
      const counted = sql
        .exec<Record<string, number>>(
          `SELECT ${missing.map((index, i) => `coalesce(sum(CASE WHEN ${index.where} THEN 1 ELSE 0 END), 0) AS n${i}`).join(", ")} FROM events`,
        )
        .one();
      sizes = Object.fromEntries(missing.map((index, i) => [index.name, Number(counted[`n${i}`] ?? 0)]));
      let spent = day?.rows ?? 0;
      for (const index of missing) {
        const rows = sizes[index.name] ?? 0;
        if (rows > ceiling) {
          tooLarge.add(index.name);
          continue;
        }
        if (spent + rows > budget && spent > 0) continue;
        const cursor = sql.exec(`CREATE INDEX IF NOT EXISTS ${index.name} ON events ${index.on} WHERE ${index.where}`);
        cursor.toArray();
        // What the build wrote, or what the count said it would if SQLite reports less.
        spent += Math.max(rows, cursor.rowsWritten);
        existing.add(index.name);
      }
      sql.exec(
        "INSERT INTO index_builds (day, rows, sizes) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET rows = excluded.rows, sizes = excluded.sizes",
        today,
        spent,
        JSON.stringify(sizes),
      );
    }
  }
  return {
    built: new Set(HISTORY_INDEXES.map((index) => index.name).filter((name) => existing.has(name))),
    tooLarge,
  };
}

/** The answer to a scoped history read whose index is not built yet: it is built on a later day. */
/** A transcript page, or why there is none: no such Agent, Gone, already being read, no wrapper, or no answer in time. */
export type TranscriptResult =
  | { ok: true; page: TranscriptResponse }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429 | 502 | 503 | 504; reason: string };

/** An Agent's screen, or why there is none: the same refusals as a transcript read (ADR 0024). */
export type TerminalReadResult =
  | { ok: true; screen: TerminalReadResponse }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429 | 502 | 503 | 504; reason: string };

/** A read asked of a wrapper and not answered yet: whose, and how to hand back its answer or why not. */
interface WrapperRead<T> {
  agent: AgentId;
  answer: (answer: T | string) => void;
}

export type IndexPending = { pending: HistoryIndex };

/** A page of history: the Channel's stored Events merged with the machines' Local Events, and what it could not read (ADR 0037). */
export interface HistoryPage {
  events: ChannelEvent[];
  unavailable: HistoryGap[];
}

/** What a history read asks of a machine. */
type HistoryAsk = Pick<HistoryRequestMessage, "agent" | "task" | "before" | "limit">;

/** A history read asked of a wrapper's or Host's socket, waiting for its page. */
interface HistoryRead {
  /** The socket's tags: only that socket answers. */
  person: PersonName;
  tag: string;
  asked: HistoryAsk;
  answer: (events: ChannelEvent[] | null) => void;
}

/** A socket that keeps Local Events, and what to ask it. */
interface HistoryHolder {
  ws: WebSocket;
  asked: HistoryAsk;
}

/** The answer to a scoped history read whose index covers too many Events to build. */
export type IndexTooLarge = { tooLarge: HistoryIndex };

/** The actor's kind and its Agent ID or Person name, as `actor_kind` and `actor_id` keep them. */
function actorColumns(actor: Actor): [string, string | null] {
  switch (actor.kind) {
    case "agent":
      return [actor.kind, actor.agentId];
    case "person":
      return [actor.kind, actor.person];
    default:
      return [actor.kind, null];
  }
}

function rowToEvent(row: EventRow): ChannelEvent {
  return {
    id: row.id,
    seq: row.seq,
    at: row.at,
    type: row.type,
    actor: JSON.parse(row.actor),
    capture: row.capture,
    ...(row.task === null ? {} : { task: row.task }),
    ...(row.turn === null ? {} : { turn: row.turn }),
    payload: JSON.parse(row.payload),
  } as ChannelEvent;
}

function rowToPerson(row: PersonRow): Person {
  return { name: row.name, timeZone: row.time_zone, joinedAt: row.joined_at };
}

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// A request object created only by the trusted internal RPC carries its preparation
// context in memory. HTTP serialization cannot forge this identity; consume once.
const managedPreparationContexts = new WeakMap<Request, ManagedPreparationRequest>();

export class Channel extends DurableObject<Env> {
  /** The one Durable Object alarm, shared by every job that wakes on a timer. */
  private readonly alarms: Alarms;
  /** Tasks mirrored from GitHub Issues (ADR 0001). */
  private readonly tasks: Tasks;
  /** Agents and their Presence. */
  private readonly agents: AgentRoster;
  /** Hook Events the wrappers send, and each Agent's touched files. */
  private readonly hooks: HookCapture;
  /** The Proxy Events wrappers send, one per model turn. */
  private readonly proxy: ProxyCapture;
  /** Claims on Tasks, and their Steps. */
  private readonly claims: Claims;
  /** Task branches, pull requests, and the pushes and merges GitHub reports. */
  private readonly branches: Branches;
  /** Stale Claims, Takeovers and Claims blocked after they were made (ADR 0002). */
  private readonly staleClaims: StaleClaims;
  /** Verdicts for every new Event and connected Agent, and Queue deliveries (ADR 0003, ADR 0005). */
  private readonly relay: Relay;
  private readonly usage: AccountUsageStore;
  /** Directives from Persons to Agents, delivered without the Relay (ADR 0005). */
  private readonly directives: Directives;
  private readonly hosts: Hosts;
  /** Set only during the synchronous managed registration apply transaction. */
  private registrationEffects?: RegistrationEffects;
  private managedHistoryAdapter?: ManagedLocalHistory;
  private managedHistoryCursors?: HistoryCursors;
  /** Records the wrappers' idle wakes. */
  private readonly wakes: Wakes;
  private readonly inputRate = new InputRate();
  /** Who may use the Channel: membership of the repo, and Agent tokens (ADR 0007). */
  private readonly access: Access;
  /** Each Issue's one status comment (issue #2). */
  private readonly status: StatusComments;
  /** The notes Agents write for each other (ADR 0019). */
  private readonly memory: Memory;
  private readonly skills: Skills;
  /** The Brief's pages (ADR 0042). */
  private readonly brief: Brief;
  /** The HTML pages shared on the Channel (ADR 0053). */
  private readonly artifacts: Artifacts;
  /** The read-only connector's sign-ins (ADR 0040). */
  private readonly mcpGrants: McpGrants;
  /** The repo's own Langfuse project, its secret key sealed (ADR 0044). */
  private readonly langfuse: LangfuseProject;
  /** A Claim with no Update for this long is Quiet (ADR 0040). */
  private readonly quietAfterMs: number;
  /** How long a transcript read waits for the wrapper's page: TRANSCRIPT_WAIT_MS, or shorter in tests. */
  private readonly transcriptWaitMs: number;
  /** Transcript reads waiting for their wrapper's page, by request ID. In memory: a read lasts one request. */
  private readonly transcriptReads = new Map<string, WrapperRead<Omit<TranscriptResponse, "agent">>>();
  /** Screen reads waiting for their wrapper's text (ADR 0024), the same way. */
  private readonly terminalReads = new Map<string, WrapperRead<Omit<TerminalReadResponse, "agent">>>();
  /** History reads waiting for a machine's page (ADR 0037), the same way. */
  private readonly historyReads = new Map<string, HistoryRead>();
  /** How long a history read waits: HISTORY_WAIT_MS, or shorter in tests. */
  private readonly historyWaitMs: number;
  /** The last `seq` this object gave, read from the stored Events at its first Event (ADR 0037). */
  private lastSeq: number | null = null;
  /**
   * The newest Local Events, which the Channel does not store (ADR 0037), by ID: so an
   * Event sent again after a reconnect is recorded once and acknowledged as it was, and
   * a recent one is still read by ID. In memory, for as long as this object lives.
   */
  private readonly recentLocal = new Map<string, ChannelEvent>();
  /**
   * The execution that sent each Event of `recentLocal` over a managed socket, set once the Event is
   * committed. An Event names its Agent but not its execution, and an ack gives a known Event only
   * to the execution that sent it (B4a-4a).
   */
  readonly #localMadeBy = new WeakMap<ChannelEvent, string>();
  /** The history indexes built so far (`buildHistoryIndexes`), and the UTC day they were last tried. */
  private historyIndexes: HistoryIndexes;
  private historyIndexesDay = utcDay();

  private managedRegistration: Promise<void> = Promise.resolve();

  /** Frames from admitted managed sockets (B4a-3): how many each sender may send, and their order. */
  private readonly frameLimits = new FrameLimits();
  private readonly frameQueues = new FrameQueues<WebSocket>((ws, frame) => this.#managedFrame(ws, frame));
  /** The one sender loop of the live streams of a linked Channel (B4a-4a). An unlinked one never marks anything in it. */
  private readonly managedPump = new ManagedPump<WebSocket>(this.#pumpHost());

  private binding!: {
    version: number;
    generation: number;
    workspace: string | null;
    operation: string | null;
    state: string;
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Additive migration: never infer legacy access from an unknown managed version.
    let existed = true;
    try {
      const snapshot = ctx.storage.sql
        .exec<typeof this.binding>("SELECT version,generation,workspace,operation,state FROM m1_binding WHERE id=1")
        .toArray()[0];
      if (snapshot) this.binding = snapshot;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("no such table: m1_binding")) throw error;
      existed = false;
    }
    // Hibernation reconstructs the object. A durable snapshot needs no migration
    // writes or transaction on every wake (including terminal/Interrupt frames).
    if (!this.binding) {
      ctx.storage.transactionSync(() => {
        ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS m1_binding (
          id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
          generation INTEGER NOT NULL, workspace TEXT, operation TEXT, state TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS m1_binding_outbox (
          operation TEXT PRIMARY KEY, generation INTEGER NOT NULL, body TEXT NOT NULL);`);
        // Missing state in a previously migrated object is not proof of legacy access.
        ctx.storage.sql.exec(
          `INSERT OR IGNORE INTO m1_binding
        SELECT 1,1,0,NULL,NULL,CASE WHEN ? OR EXISTS(SELECT 1 FROM m1_binding_outbox)
        THEN 'recovery_required' ELSE 'unlinked' END`,
          existed ? 1 : 0,
        );
      });
      this.binding = ctx.storage.sql
        .exec<typeof this.binding>("SELECT version,generation,workspace,operation,state FROM m1_binding WHERE id=1")
        .one();
    }
    // Channels linked before B4a gain the table once; legacy Channels never do.
    if (this.binding.state === "linked") ManagedEffectProvenances.createTable(ctx.storage.sql);
    createEventsTable(ctx.storage.sql);
    this.historyIndexes = buildHistoryIndexes(ctx.storage.sql);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS persons (
        name TEXT PRIMARY KEY,
        time_zone TEXT NOT NULL,
        joined_at TEXT NOT NULL
      );
    `);
    createAgentsTable(ctx.storage.sql);
    this.usage = new AccountUsageStore(ctx.storage.sql);
    ctx.storage.sql.exec(HOOK_CAPTURE_SCHEMA);
    ctx.storage.sql.exec(DIRECTIVES_SCHEMA);
    ctx.storage.sql.exec(MEMORY_SCHEMA);
    ctx.storage.sql.exec(SKILLS_SCHEMA);
    this.skills = new Skills(ctx.storage);
    void ctx.blockConcurrencyWhile(() => migrateSkills(ctx.storage));
    ctx.storage.sql.exec(BRIEF_SCHEMA);
    migrateBrief(ctx.storage.sql);
    ctx.storage.sql.exec(LIBRARIAN_SCHEMA);
    const briefWrites = Number(env.BRIEF_WRITES_PER_DAY);
    this.brief = new Brief(
      ctx.storage.sql,
      Number.isInteger(briefWrites) && briefWrites >= 0 ? briefWrites : DEFAULT_BRIEF_WRITES_PER_DAY,
    );
    ctx.storage.sql.exec(ARTIFACTS_SCHEMA);
    const artifactPublishes = Number(env.ARTIFACT_PUBLISHES_PER_DAY);
    this.artifacts = new Artifacts(
      ctx.storage,
      Number.isInteger(artifactPublishes) && artifactPublishes >= 0
        ? artifactPublishes
        : DEFAULT_ARTIFACT_PUBLISHES_PER_DAY,
    );
    this.mcpGrants = new McpGrants(ctx.storage.sql);
    this.langfuse = new LangfuseProject(ctx.storage.sql);
    const quietHours = Number(env.QUIET_CLAIM_HOURS);
    this.quietAfterMs = (quietHours > 0 ? quietHours : DEFAULT_QUIET_CLAIM_HOURS) * 60 * 60 * 1000;
    const notesPerDay = Number(env.MEMORY_NOTES_PER_DAY);
    this.memory = new Memory(
      ctx.storage.sql,
      Number.isInteger(notesPerDay) && notesPerDay >= 0 ? notesPerDay : DEFAULT_MEMORY_NOTES_PER_DAY,
    );
    // Answer keepalive pings without waking the object from hibernation.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
    this.alarms = new Alarms(ctx.storage);
    this.access = new Access({
      sql: ctx.storage.sql,
      gitHub: () => this.gitHub(),
      refused: (person) => this.closeSockets(person, 4003, "No longer a member of this Channel's repo."),
      // When each Person's access was last checked rides on their sockets, through hibernation.
      remember: (person, checkedAt) => {
        const sockets = this.ctx.getWebSockets(person);
        for (const ws of sockets) note(ws, { checkedAt });
        return sockets.length > 0;
      },
      remembered: () =>
        this.ctx.getWebSockets().flatMap((ws) => {
          const [person] = this.ctx.getTags(ws);
          const { checkedAt } = notes(ws);
          return person === undefined || checkedAt === undefined ? [] : [[person, checkedAt] as const];
        }),
    });
    this.tasks = new Tasks({
      storage: ctx.storage,
      gitHub: () => this.gitHub(),
      nextReconcile: () => this.alarms.deadline("tasks"),
      scheduleReconcile: (at) => this.alarms.set("tasks", at),
      append: (event) => this.append(event),
      broadcast: (message) => this.broadcast(message),
      changed: (task) => this.staleClaims.taskChanged(task),
      mirror: (target, operation) => (!this.managedClosed() ? undefined : this.#prepareIntegration(target, operation)),
    });
    const goneAfterSeconds = Number(env.PRESENCE_GONE_AFTER_SECONDS);
    this.agents = new AgentRoster({
      sql: ctx.storage.sql,
      schedulePresenceCheck: (at) => this.alarms.set("presence", at),
      presenceCheckBy: (at) => this.alarms.wakeBy("presence", at),
      retentionCheckBy: (at) => ctx.waitUntil(this.alarms.wakeBy("retention", at)),
      goneAfterMs: (goneAfterSeconds > 0 ? goneAfterSeconds : DEFAULT_GONE_AFTER_SECONDS) * 1000,
      // What the roster heard and has not written rides on the Agent's wrapper sockets, through hibernation.
      remember: (id, heard) => {
        for (const ws of this.ctx.getWebSockets(agentTag(id))) note(ws, { heard });
      },
      forget: (id) => {
        for (const ws of this.ctx.getWebSockets(agentTag(id))) note(ws, { heard: undefined });
        this.closeSockets(agentTag(id), 4001, "Agent history expired.");
      },
      remembered: () =>
        this.ctx.getWebSockets().flatMap((ws) => {
          const [, tag] = this.ctx.getTags(ws);
          const { heard } = notes(ws);
          return !tag?.startsWith(AGENT_TAG) || heard === undefined
            ? []
            : [[tag.slice(AGENT_TAG.length) as AgentId, heard] as const];
        }),
      append: (event) => this.append(event),
      broadcast: (message) => this.broadcast(message),
      presenceChanged: (id, presence) => {
        this.staleClaims.presenceChanged(id, presence);
        if (presence === "gone" && this.binding.workspace !== null) {
          const association = this.managedAssociation(id);
          if (association) {
            this.queueManagedEnd(id, association);
            this.ctx.waitUntil(this.deliverManagedEnd(id, association));
          }
        }
        // An Agent's token stops working when it goes Gone; resuming issues a new one.
        if (presence === "gone" && this.access.revokeAgent(id)) {
          this.closeSockets(agentTag(id), 4001, "Agent token revoked: the Agent is Gone.");
        }
      },
    });
    this.hooks = new HookCapture({
      sql: ctx.storage.sql,
      touchAgent: (person, id) => this.agents.touch(person, id),
      currentTask: (id) => this.currentTask(id),
      appendOnce: (id, event) => this.insert(id, event),
      recorded: (id) => this.eventsById([id])[0] ?? null,
    });
    this.proxy = new ProxyCapture({
      touchAgent: (person, id) => this.agents.touch(person, id),
      currentTask: (id) => this.currentTask(id),
      appendOnce: (id, event) => this.insert(id, event),
      recorded: (id) => this.eventsById([id])[0] ?? null,
    });
    this.status = new StatusComments({
      sql: ctx.storage.sql,
      tasks: this.tasks,
      agents: this.agents,
      quotesUpdates: () => !this.managedClosed(),
    });
    this.claims = new Claims({
      tasks: this.tasks,
      agents: this.agents,
      status: this.status,
      gitHub: () => this.gitHub(),
      append: (event) => this.append(event),
      mirror: (target, operation) => (!this.managedClosed() ? undefined : this.#prepareIntegration(target, operation)),
    });
    this.branches = new Branches({
      tasks: this.tasks,
      claims: this.claims,
      gitHub: () => this.gitHub(),
      append: (event) => this.append(event),
      appendOnce: (id, event) => this.insert(id, event),
    });
    this.staleClaims = new StaleClaims({
      sql: ctx.storage.sql,
      tasks: this.tasks,
      agents: this.agents,
      claims: this.claims,
      append: (event) => this.append(event),
    });
    this.relay = new Relay({
      sql: ctx.storage.sql,
      // No managed Relay source has a native provenance/dispatch protocol yet.
      // Suppress legacy and in-flight work before Jev, Verdict or queue effects.
      current: () => !this.managedClosed(),
      heldTasks: () => this.tasks.held(),
      liveAgents: () => this.agents.live(),
      agent: (id) => this.agents.find(id),
      task: (number) => this.tasks.read(number),
      touchedFiles: (id) => this.hooks.touchedFiles(id),
      jev: () => jevFor(env),
      threshold: interruptThreshold(env.RELAY_INTERRUPT_THRESHOLD),
      interruptIntervalMs: interruptIntervalMs(env.RELAY_INTERRUPT_INTERVAL_SECONDS),
      append: (id, event) => {
        const stored = this.insert(id, event);
        if (!stored) throw new Error("Event ID collision");
        return stored;
      },
      sendTo: (person, message) => {
        for (const ws of this.personSockets(person)) this.send(ws, message);
      },
      interruptTo: (agent, message) => this.interruptTo(agent, message),
      waitUntil: (work) => this.ctx.waitUntil(work),
    });
    const attachWait = Number(env.DIRECTIVE_ATTACH_WAIT_SECONDS);
    this.directives = new Directives({
      sql: ctx.storage.sql,
      findAgent: (id) => this.agents.find(id),
      append: (event) => this.append(event),
      sendTo: (person, message) => {
        if (this.binding.state === "linked") {
          for (const ws of this.personSockets(person))
            this.ctx.waitUntil(Promise.resolve().then(() => this.dispatchManagedDirective(ws, message)));
          return;
        }
        for (const ws of this.personSockets(person)) this.send(ws, message);
      },
      interruptTo: (agent, message) => this.interruptTo(agent, message),
      waitUntil: (work) => this.ctx.waitUntil(work),
      schedule: (at) => this.alarms.set("directives", at),
      attachWaitMs: attachWait > 0 ? attachWait * 1000 : DEFAULT_ATTACH_WAIT_MS,
      current: (agent, directive) => {
        if (!this.managedClosed()) return true;
        if (this.binding.state !== "linked" || !this.binding.workspace) return false;
        const association = this.managedAssociation(agent);
        if (association?.active !== 1) return false;
        const evidence = new ManagedEffectProvenances(this.ctx.storage.sql).resolve(
          directive.id,
          this.binding.workspace,
          this.binding.generation,
          association.executionId,
        );
        return !!evidence && evidence.resource.targetId === agent;
      },
      retired: (id) => {
        if (this.binding.state !== "linked") return;
        new ManagedEffectProvenances(this.ctx.storage.sql).remove(id);
      },
      acknowledged: (agent, id) => {
        if (this.binding.state !== "linked") return;
        if (
          this.ctx.storage.sql.exec("SELECT id FROM directive_deliveries WHERE agent=? AND id=?", agent, id).toArray()
            .length
        )
          new ManagedEffectProvenances(this.ctx.storage.sql).remove(id);
      },
      taken: (directives) => {
        if (this.binding.state !== "linked" || !directives.length) return;
        const provenance = new ManagedEffectProvenances(this.ctx.storage.sql);
        for (const directive of directives) provenance.remove(directive.id);
      },
    });
    this.wakes = new Wakes({ sql: ctx.storage.sql, append: (event) => this.append(event) });
    const transcriptWait = Number(env.TRANSCRIPT_WAIT_SECONDS);
    this.transcriptWaitMs = transcriptWait > 0 ? transcriptWait * 1000 : TRANSCRIPT_WAIT_MS;
    const historyWait = Number(env.HISTORY_WAIT_SECONDS);
    this.historyWaitMs = historyWait > 0 ? historyWait * 1000 : HISTORY_WAIT_MS;
    const wait = Number(env.HOST_SPAWN_WAIT_SECONDS);
    // Bootstrap old Channels once. Restarts must leave an existing deadline alone,
    // including a cleared job on a Channel with no Gone Agents.
    const retentionStarted =
      ctx.storage.sql
        .exec("INSERT OR IGNORE INTO channel_meta (key, value) VALUES ('retention_started', '1') RETURNING key")
        .toArray().length > 0;
    if (retentionStarted) {
      const next = this.agents.retentionDeadline();
      if (next !== null) ctx.waitUntil(this.alarms.wakeBy("retention", next));
    }
    this.hosts = new Hosts({
      sql: ctx.storage.sql,
      append: (event) => this.append(event),
      attached: (id) => this.hostSocket(id) !== null,
      sendTo: (id, message) => {
        if (this.binding.workspace !== null && this.registrationEffects) {
          // Registration uses this for spawn completion/failed-librarian stop only.
          this.registrationEffects.defer(() => {
            const ws = this.hostSocket(id);
            if (ws !== null) this.send(ws, message);
          });
          return true;
        }
        const ws = this.hostSocket(id);
        return ws !== null && this.send(ws, message);
      },
      close: (id) => this.closeSockets(hostTag(id), 4004, "This Host was removed."),
      findAgent: (id) => this.agents.find(id),
      pauseAgent: (id) => {
        this.agents.pause(id);
      },
      unpauseAgent: (id) => this.ctx.waitUntil(this.agents.unpause(id)),
      endPausedAgent: (id) => {
        this.agents.endPaused(id);
      },
      revokeAgent: (id) => {
        if (this.access.revokeAgent(id))
          this.closeSockets(agentTag(id), 4001, "Agent token revoked: the Agent is Paused.");
      },
      inSubtree: (lead, id) => this.agents.inSubtree(lead, id),
      liveInSubtree: (lead) => this.agents.liveInSubtree(lead),
      setParent: (id, parent) => this.agents.setParent(id, parent),
      schedule: (at) => this.alarms.set("hosts", at),
      cap: this.hostCap(),
      leadCap: this.leadCap(),
      spawnWaitMs: wait > 0 ? wait * 1000 : DEFAULT_SPAWN_WAIT_MS,
      afterCommit: (effect) => {
        if (this.binding.workspace !== null && this.registrationEffects) this.registrationEffects.defer(effect);
        else effect();
      },
    });
  }

  /**
   * The shared alarm: runs each job whose deadline has come (the Task reconcile,
   * the Presence silence check). Each job schedules its own next run.
   *
   * Managed stream leases last 5 seconds, so their renewal runs first, and neither it nor the
   * other jobs can stop the other by failing. `takeDue` has already taken its row, so a failed
   * renewal is put back on the schedule. Every failure still leaves this method.
   */
  override async alarm(): Promise<void> {
    const due = this.alarms.takeDue();
    const failures: unknown[] = [];
    const attempt = async (work: () => Promise<void>): Promise<boolean> => {
      try {
        await work();
        return true;
      } catch (error) {
        failures.push(error);
        return false;
      }
    };
    if (due.has("stream-leases") && !(await attempt(() => this.#renewManagedLeases())))
      await attempt(() => this.alarms.wakeBy("stream-leases", Date.now() + LEASE_RETRY_MS));
    // In order; one that throws stops the ones after it.
    await attempt(async () => {
      if (due.has("retention")) {
        let left = PRUNE_ROWS;
        const next = this.agents.prune((id) => {
          left -= this.forgetAgentRows(id, left);
          return !this.hasAgentRows(id);
        });
        await this.alarms.set("retention", next);
      }
      if (this.binding.state === "linked" && due.has("managed-outcomes")) await this.#exportManagedOutcomes();
      if (this.binding.generation > 0 && due.has("registration-intents")) await this.#retryRegistrationIntents();
      if (due.has("tasks")) await this.tasks.alarm();
      if (due.has("presence")) await this.agents.expireSilent();
      if (due.has("executions")) await this.retryManagedEnds();
      if (due.has("members")) await this.recheckMembers();
      if (due.has("hosts")) await this.hosts.alarm();
      if (due.has("directives")) await this.directives.alarm();
    });
    await attempt(() => this.alarms.arm());
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Several alarm jobs failed.");
  }

  /** Deletes up to `count` of Agent `id`'s rows in `AGENT_TABLES`, retention pruning it: how many it deleted. */
  private forgetAgentRows(id: AgentId, count: number): number {
    this.hooks.forget(id);
    let deleted = 0;
    for (const table of AGENT_TABLES) {
      if (deleted >= count) break;
      deleted += this.ctx.storage.sql
        .exec(
          `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE agent = ? LIMIT ?) RETURNING 1`,
          id,
          count - deleted,
        )
        .toArray().length;
    }
    return deleted;
  }

  /** Whether any of `AGENT_TABLES` still has a row for Agent `id`. */
  private hasAgentRows(id: AgentId): boolean {
    return AGENT_TABLES.some(
      (table) => this.ctx.storage.sql.exec(`SELECT 1 FROM ${table} WHERE agent = ? LIMIT 1`, id).toArray().length > 0,
    );
  }

  /** Queue durably inside the same transaction as the managed outcome. */
  #queueManagedOutcomes(): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO alarm_deadlines VALUES('managed-outcomes',?) ON CONFLICT(job) DO UPDATE SET at=MIN(at,excluded.at)",
      Date.now() + 1000,
    );
  }

  /** Bounded, redacted batches; lost replies replay and acknowledgments compare the original row. */
  async #exportManagedOutcomes(): Promise<void> {
    // No new storage or RPC work on an unlinked Channel's alarm path.
    const binding = this.binding;
    if (binding.version !== 1 || binding.state !== "linked" || !binding.workspace || !binding.operation) return;
    const organizationId = workspaceParent(binding.workspace);
    if (!organizationId) return;
    const current = () =>
      this.binding.version === 1 &&
      this.binding.state === "linked" &&
      this.binding.generation === binding.generation &&
      this.binding.workspace === binding.workspace &&
      this.binding.operation === binding.operation;
    // Persist a retry before the RPC, including crashes after the authority commits.
    await this.alarms.set("managed-outcomes", Date.now() + 60_000);
    if (!current()) return;
    let remaining = false;
    for (const table of OUTCOME_TABLES) {
      const sql = this.ctx.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
      sql.exec(
        `DELETE FROM ${table} WHERE COALESCE(json_extract(body, '$.at'),0)<=?`,
        Date.now() - MANAGED_OUTCOME_TTL_MS,
      );
      // Retained historical/unverifiable rows must not starve later evidence.
      // Persist before transport so a lost reply also advances to the next bounded batch.
      sql.exec("CREATE TABLE IF NOT EXISTS managed_outcome_cursors (name TEXT PRIMARY KEY, after_id TEXT NOT NULL)");
      const after =
        sql.exec<{ after_id: string }>("SELECT after_id FROM managed_outcome_cursors WHERE name=?", table).toArray()[0]
          ?.after_id ?? "";
      const rows = sql
        .exec<{ id: string; body: string }>(
          `SELECT id,body FROM ${table} WHERE id>? AND (?='managed_outcome_outbox' OR json_extract(body, '$.outcome') IN ('pr_created','pr_failed','issue_created','issue_failed')) ORDER BY id LIMIT ?`,
          after,
          table,
          OUTCOME_BATCH_SIZE,
        )
        .toArray();
      sql.exec("INSERT OR REPLACE INTO managed_outcome_cursors VALUES(?,?)", table, rows.at(-1)?.id ?? "");
      const prepared = rows.flatMap((row) => {
        try {
          const outcome = managedOutcome(table, row.id, JSON.parse(row.body));
          return outcome &&
            outcome.resource.organizationId === organizationId &&
            outcome.resource.id === binding.workspace
            ? [{ row, outcome }]
            : [];
        } catch {
          return [];
        }
      });
      if (prepared.length) {
        try {
          const acknowledged = await authorityRequest(() =>
            this.env.ORGANIZATION.getByName(organizationId).recordChannelOutcomes(
              prepared.map(({ outcome }) => outcome),
            ),
          );
          if (!current()) return;
          const ids = new Set(acknowledged);
          this.ctx.storage.transactionSync(() => {
            for (const { row, outcome } of prepared)
              if (ids.has(outcomeAuditId(outcome)))
                sql.exec(`DELETE FROM ${table} WHERE id=? AND body=?`, row.id, row.body);
          });
        } catch {
          // The durable retry survives transport failure; never delete unacknowledged evidence.
        }
      }
      remaining ||= sql.exec(`SELECT id FROM ${table} LIMIT 1`).toArray().length > 0;
    }
    if (current() && !remaining) await this.alarms.set("managed-outcomes", null);
  }

  /** The GitHub for this Channel's repo, or null when the App is not configured. */
  private gitHub(): GitHub | null {
    const repo = this.access.repo();
    return repo === null ? null : gitHubFor(this.env, repo);
  }

  /** Exact repository/binding mirror permits; no ambient user authorization. */
  async #prepareIntegration(targetId: string, operation: "github.mirror" | "github.code" | "github.coordination") {
    const binding = this.bindingState();
    const repo = this.access.repo();
    const organizationId = binding.workspace ? workspaceParent(binding.workspace) : null;
    if (
      !repo ||
      !organizationId ||
      !binding.workspace ||
      binding.state !== "linked" ||
      binding.version !== 1 ||
      !this.env.CHANNEL.idFromName(repo).equals(this.ctx.id)
    )
      throw new ManagedReadFailure(404);
    const actor: import("./policy-permits").IntegrationActor = {
      kind: "integration",
      provider: "github",
      repository: repo,
      workspaceId: binding.workspace,
      generation: binding.generation,
    };
    const resource = {
      kind: "workspace" as const,
      organizationId,
      id: binding.workspace,
      channel: repo,
      targetId,
      operation,
    };
    const requestId = crypto.randomUUID();
    const result = await authorityRequest(
      async () =>
        await this.env.ORGANIZATION.getByName(organizationId).issueIntegrationPermit({ actor, resource, requestId }),
    );
    if (!result.ok) throw new ManagedReadFailure(404);
    const permit = result.value;
    const current = () =>
      this.bindingCurrent(binding.generation, true) &&
      this.binding.workspace === binding.workspace &&
      this.binding.operation === binding.operation &&
      this.access.repo() === repo;
    if (
      !current() ||
      resourceKey(permit.resource) !== resourceKey(resource) ||
      permit.actor.kind !== "integration" ||
      JSON.stringify(permit.actor) !== JSON.stringify(actor) ||
      permit.requestId !== requestId ||
      permit.action !== "task.update"
    )
      throw new ManagedReadFailure(404);
    const permits = new LocalMutationPermits<import("./policy-permits").IntegrationActor>(this.ctx.storage.sql);
    permits.observeRevision(binding.workspace, permit.policyRevision);
    permits.install(permit);
    return {
      commit: (write: () => void) => {
        this.ctx.storage.transactionSync(() => {
          if (
            !current() ||
            !permits.consume(permit.id, {
              actor,
              resource,
              requestId,
              action: "task.update",
              generation: binding.generation,
              policyRevision: permit.policyRevision,
            })
          )
            throw new ManagedReadFailure(404);
          appendManagedOutcome(this.ctx.storage.sql, "managed_outcome_outbox", permit.id, {
            actor,
            requestId,
            action: permit.action,
            resource,
            policyRevision: permit.policyRevision,
            outcome: "committed",
            at: Date.now(),
          });
          write();
          this.#queueManagedOutcomes();
        });
        this.ctx.waitUntil(this.alarms.arm());
      },
    };
  }

  /** Internal binding snapshot. Unknown schemas and pending bindings deny all admission. */
  bindingState(): {
    version: number;
    generation: number;
    workspace: string | null;
    operation: string | null;
    state: string;
  } {
    return { ...this.binding };
  }

  /**
   * B4a-1: keeps every admitted managed socket's eligibility fresh, and reclaims sockets whose
   * lease lapsed. Each renewal is a fresh Organization decision from the socket's subject
   * reference, all started concurrently and each bounded by its own lease's remaining time.
   * A reply is applied only if the socket still holds the same, still-current lease and the
   * result is current against this moment's binding and revision floor: renewal never revives
   * an expired lease (the client reconnects) and never outruns an invalidation. A denial closes
   * the socket with 4403; an unavailable authority leaves the lease to lapse on its own.
   */
  async #renewManagedLeases(now = Date.now()): Promise<void> {
    const binding = this.binding;
    const workspace = binding.workspace;
    const organizationId = workspace ? workspaceParent(workspace) : null;
    if (binding.state !== "linked" || binding.version !== 1 || !workspace || !organizationId) return;
    const floor = () => new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace);
    const due: { ws: WebSocket; held: HeldLease & { channel: string } }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const held = heldLease(ws);
      if (!held) continue;
      if (!streamLeaseCurrent(held.lease, binding, floor(), now)) this.#reclaimManaged(ws);
      else if (notes(ws).managedCapped === held.lease.leaseExpiresAt)
        continue; // Renewal cannot extend it.
      else if (held.lease.leaseExpiresAt - now <= LEASE_RENEW_AHEAD_MS) due.push({ ws, held });
    }
    this.managedPump?.wakeIfBehind();
    // Nothing to ask the authority: it cannot fail this run, so a Channel with no lease left stops.
    if (due.length === 0) return this.#scheduleLeaseRenewal();
    const org = this.env.ORGANIZATION.getByName(organizationId);
    await Promise.allSettled(
      due.map(async ({ ws, held }) => {
        const remaining = held.lease.leaseExpiresAt - Date.now();
        if (remaining <= 0) return this.#reclaimManaged(ws);
        let result: Awaited<ReturnType<typeof org.renewChannelLease>>;
        try {
          result = await authorityRequest(
            async () =>
              await org.renewChannelLease({
                subject: held.subject,
                action: "channel.subscribe",
                generation: held.lease.generation,
                requestId: crypto.randomUUID(),
                resource: {
                  kind: "workspace",
                  organizationId,
                  id: held.lease.workspace,
                  channel: held.channel,
                  targetId: "stream",
                  operation: "stream.subscribe",
                },
              }),
            remaining,
          );
        } catch {
          return; // Unavailable: the held lease lapses at its own deadline.
        }
        // Re-read after the await: the socket may have been renewed, replaced or closed meanwhile.
        const current = heldLease(ws);
        if (!current || current.lease.leaseExpiresAt !== held.lease.leaseExpiresAt) return;
        if (!result.ok) return result.status === 503 ? undefined : this.#reclaimManaged(ws);
        if (!leaseReplaces(current.lease, result.value, this.binding, floor(), Date.now())) return;
        // A lease capped by its session, credential or grant cannot be extended: stop asking,
        // and wake at its deadline to reclaim it.
        if (result.value.leaseExpiresAt <= current.lease.leaseExpiresAt)
          note(ws, { managedCapped: current.lease.leaseExpiresAt });
        else note(ws, { managedLease: result.value });
      }),
    );
    await this.#scheduleLeaseRenewal();
  }

  /** Ends a managed socket whose eligibility is over. */
  #reclaimManaged(ws: WebSocket): void {
    this.frameQueues.clear(ws);
    // Drop the lease first: a reclaimed socket is never renewed or reclaimed again.
    note(ws, {
      managedLease: undefined,
      managedSubject: undefined,
      managedChannel: undefined,
      managedCapped: undefined,
      managedStream: undefined,
    });
    try {
      ws.close(4403, "Stream eligibility ended.");
    } catch {
      /* Already closed. */
    }
  }

  /**
   * After a renewal run: wakes for the earliest renewal or reclaim any held lease needs, or
   * clears the job. Only the run itself may call this, because it can move the deadline later.
   */
  async #scheduleLeaseRenewal(): Promise<void> {
    let next: number | null = null;
    for (const ws of this.ctx.getWebSockets()) {
      const at = leaseWake(ws);
      if (at !== null) next = next === null ? at : Math.min(next, at);
    }
    await this.alarms.set("stream-leases", next);
  }

  /** Trusted internal Organization RPC: can only invalidate, never grant access. */
  invalidateManagedPolicy(workspace: string, revision: number) {
    // No managed storage or extra work for legacy Channels.
    if (this.binding.state !== "linked" || this.binding.version !== 1 || this.binding.workspace !== workspace) return;
    if (!Number.isSafeInteger(revision) || revision < 1) return;
    const permits = new LocalMutationPermits(this.ctx.storage.sql);
    // Persist the monotonic floor before acknowledging or settling callbacks.
    permits.observeRevision(workspace, revision);
    new ManagedEffectProvenances(this.ctx.storage.sql).clear();
    this.managedHistoryAdapter?.invalidate();
    this.frameQueues?.clearAll();
    this.directives?.cancelPending?.();
    this.relay?.cancelPending?.();
    for (const read of this.transcriptReads.values()) read.answer("");
    for (const read of this.terminalReads.values()) read.answer("");
    for (const read of this.historyReads.values()) read.answer(null);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4403, "Workspace authority changed.");
      } catch {
        /* Already closed. */
      }
    }
    return { workspace, revision: permits.revisionFloor(workspace), generation: this.binding.generation };
  }

  /** Denial-only, internal fetch protocol. No public route forwards requests here. */
  private async invalidateManagedFetch(request: Request): Promise<Response> {
    const generation = this.binding.generation;
    const workspace = this.binding.workspace;
    if (request.method !== "POST" || request.signal.aborted) return managedError(404, "resource_denied");
    let body: unknown;
    try {
      const text = await request.text();
      if (text.length > 1024) return managedError(404, "resource_denied");
      body = JSON.parse(text);
    } catch {
      return managedError(404, "resource_denied");
    }
    if (
      request.signal.aborted ||
      !policyInvalidation(body) ||
      body.workspace !== workspace ||
      !this.env.CHANNEL.idFromName(body.channel).equals(this.ctx.id) ||
      !this.bindingCurrent(generation, true) ||
      this.binding.workspace !== workspace
    )
      return managedError(404, "resource_denied");
    const acknowledgment = this.invalidateManagedPolicy(body.workspace, body.revision);
    return acknowledgment ? Response.json(acknowledgment) : managedError(404, "resource_denied");
  }

  /** Synchronous transition fence, immediately before dispatch or result release. */
  bindingCurrent(generation: number, managed = false): boolean {
    if (managed)
      return (
        this.binding.version === 1 &&
        this.binding.state === "linked" &&
        this.binding.workspace !== null &&
        this.binding.operation !== null &&
        this.binding.generation === generation
      );
    return !this.managedClosed() && this.binding.generation === generation;
  }

  private managedClosed(): boolean {
    const binding = this.binding;
    return (
      binding.version !== 1 ||
      !Number.isSafeInteger(binding.generation) ||
      binding.generation < 0 ||
      binding.state !== "unlinked" ||
      binding.workspace !== null ||
      binding.operation !== null
    );
  }

  /**
   * Trusted internal RPC. Actor-free calls and unknown plans deny before content access. The
   * actor is a credential the Organization verifies, never a Person the caller names (B1R-1).
   */
  async prepareManagedQuery(repo: string, preparation: ManagedPreparationRequest): Promise<Response> {
    if (
      this.binding.state !== "linked" ||
      !credentialActor(preparation?.actor) ||
      (preparation.selectors !== undefined &&
        (typeof preparation.selectors !== "string" || preparation.selectors.length > 8192)) ||
      preparation.generation !== this.binding.generation ||
      !Object.hasOwn(MANAGED_PREPARATIONS, preparation.id)
    )
      return managedError(404, "resource_denied");
    const descriptor = MANAGED_PREPARATIONS[preparation.id];
    const url = new URL(`https://managed.invalid/r/${repo}${descriptor.path}`);
    url.search = preparation.selectors ?? "";
    if (preparation.id === "local.history") url.searchParams.set("source", "local");
    const request = new Request(url);
    managedPreparationContexts.set(request, preparation);
    return this.managedRequest(request, repo);
  }

  /** Native credentials are resolved here, never from HTTP Person/Agent query fields. */
  async managedRequest(request: Request, repo: string): Promise<Response> {
    const binding = this.bindingState();
    if (binding.version !== 1 || binding.state !== "linked" || !binding.workspace || !binding.operation)
      return managedError(404, "resource_denied");
    const preparation = managedPreparationContexts.get(request);
    managedPreparationContexts.delete(request);
    const url = new URL(request.url);
    // Bind the HTTP route to the actual named DO, even for direct internal invocations.
    if (!this.env.CHANNEL.idFromName(repo).equals(this.ctx.id) || !url.pathname.startsWith(`/r/${repo}/api/`))
      return managedError(404, "resource_denied");
    const path = url.pathname.slice(`/r/${repo}`.length);
    const prepared = preparation ? MANAGED_PREPARATIONS[preparation.id] : undefined;
    const route =
      preparation && prepared
        ? {
            ...MANAGED_QUERIES[preparation.id],
            operation: preparation.id,
            targetId: prepared.targetId,
            mode: "read" as const,
          }
        : managedOperationRoute(request.method, path);
    if (!route) return managedError(404, "resource_denied");
    const organizationId = workspaceParent(binding.workspace);
    if (!organizationId) return managedError(404, "resource_denied");
    const preparationDeadline = Date.now() + 10000;
    const bindingCurrent = () =>
      this.binding.version === 1 &&
      this.binding.state === "linked" &&
      this.binding.generation === binding.generation &&
      this.binding.workspace === binding.workspace &&
      this.binding.operation === binding.operation;
    try {
      const token = request.headers.get("Authorization")?.startsWith("Bearer m1.")
        ? request.headers.get("Authorization")?.slice(7).trim()
        : undefined;
      const actor =
        preparation?.actor ??
        (token ? { token } : await authorityRequest(() => readNativeActor(request, url, this.env)));
      if (!actor || !bindingCurrent()) return managedError(404, "resource_denied");
      const org = this.env.ORGANIZATION.getByName(organizationId);
      const input: ChannelAuthorization = {
        actor,
        action: route.action,
        generation: binding.generation,
        requestId: crypto.randomUUID(),
        ...(route.action.startsWith("agent.private_") || (route.action === "agent.view" && route.targetId !== "agents")
          ? { targetExecutionId: this.managedAssociation(route.targetId as AgentId)?.executionId }
          : {}),
        resource: {
          kind: "workspace",
          organizationId,
          id: binding.workspace,
          channel: repo,
          targetId: route.targetId,
          operation: route.operation,
        },
      };
      const rosterChecks: ChannelAuthorization[] = [];
      const current = () =>
        bindingCurrent() &&
        rosterChecks.every((check) => {
          const association = this.managedAssociation(check.resource.targetId as AgentId);
          return association?.active === 1 && association.executionId === check.targetExecutionId;
        });
      const enforcement = managedEnforcement({ current, authorize: (check) => org.authorizeChannelRead(check) });
      if (["host.spawn.status", "host.spawn.descriptor", "host.spawn.cancel"].includes(route.operation))
        return await this.#managedSpawnReservation(request, input, current);
      if (route.operation.startsWith("langfuse.")) return await this.#managedLangfuse(request, input, current);
      if (route.mode === "write") return await this.#managedWrite(request, path, input, current);
      const queryId = managedQueryId(route.operation);
      if (queryId) {
        const pinnedTargets = new Set<string>();
        const pinTarget = (check: ChannelAuthorization) => {
          const key = JSON.stringify([check.resource.targetId, check.targetExecutionId]);
          if (!pinnedTargets.has(key)) {
            pinnedTargets.add(key);
            rosterChecks.push(check);
          }
        };
        const workspaceId = binding.workspace;
        const permits = new LocalMutationPermits(this.ctx.storage.sql);
        const guard = {
          preparationDeadline,
          bindingCurrent: current,
          revisionFloor: () => permits.revisionFloor(workspaceId),
          now: () => Date.now(),
        };
        let streamPersons: unknown;
        const authorizeQuery = async (check: ChannelAuthorization) => {
          if (streamPersons !== undefined && check.resource.operation === "persons.read") {
            const latest = await org.readChannelPersons(check);
            if (!latest.ok || !current() || JSON.stringify(latest.value) !== JSON.stringify(streamPersons))
              return { ok: false as const, status: 403 as const, reason: "resource_denied", policyRevision: 0 };
          }
          if (!token && !preparation) {
            const actor = await readNativeActor(request, url, this.env);
            if (
              !actor ||
              !current() ||
              "token" in check.actor ||
              actor.personId !== check.actor.personId ||
              actor.githubId !== check.actor.githubId
            )
              return { ok: false as const, status: 403 as const, reason: "resource_denied", policyRevision: 0 };
            check = { ...check, actor };
          }
          return org.authorizeChannelRead(check);
        };
        const queryEnforcement = managedEnforcement({ current, authorize: authorizeQuery });
        const scope = {
          id: queryId,
          binding: {
            organizationId,
            workspaceId: binding.workspace,
            channel: repo,
            generation: binding.generation,
            operation: binding.operation,
          },
          authorization: input,
        };
        const page = { source: "stored" as const, selector: { kind: "tail" as const }, wakesOnly: false, limit: 1000 };
        const constituents: ConstituentDescriptor<unknown>[] = [];
        let assemble: (parts: ReadonlyMap<string, readonly unknown[]>) => unknown;
        const sourceId = prepared?.base ?? queryId;
        let about: string | undefined;
        let since: number | undefined;
        if (queryId === "connector.channel") {
          for (const key of url.searchParams.keys())
            if (!["about", "since", "limit"].includes(key) || url.searchParams.getAll(key).length !== 1)
              throw new ManagedReadFailure(404);
          about = url.searchParams.get("about")?.trim().toLowerCase();
          const sinceText = url.searchParams.get("since");
          const parsedSince = parseSince(sinceText, Date.now());
          if ((about?.length ?? 0) > 200 || "error" in parsedSince) throw new ManagedReadFailure(404);
          since = Date.parse(parsedSince.at);
          url.searchParams.delete("about");
          url.searchParams.delete("since");
        }
        if (sourceId === "brief") {
          for (const key of url.searchParams.keys())
            if (key !== "area" || url.searchParams.getAll(key).length !== 1) throw new ManagedReadFailure(404);
          const area = url.searchParams.get("area") ?? undefined;
          if (area !== undefined && !BRIEF_PAGE_PATTERN.test(area)) throw new ManagedReadFailure(404);
          constituents.push(managedBriefConstituent(this.ctx.storage.sql, input, area));
          assemble = (parts) => ({ pages: parts.get("brief") });
        } else if (queryId === "librarian") {
          const feed = managedLibrarian({
            sql: this.ctx.storage.sql,
            input,
            agent: (id) => this.agents.find(id),
            association: (id) => this.managedAssociation(id),
            event: (row) => rowToEvent(row as EventRow),
            pin: pinTarget,
            budget: () => this.brief.budget(),
            now: Date.now(),
            quietAfterMs: this.quietAfterMs,
          });
          constituents.push(...feed.constituents);
          assemble = feed.assemble;
        } else if (queryId === "summary") {
          if (input.targetExecutionId) pinTarget(input);
          this.managedHistoryAdapter ??= new ManagedLocalHistory();
          const localHistory = this.managedHistoryAdapter;
          const summary = managedSummary({
            localActivity: () => localHistory.unavailableActivity(),
            sql: this.ctx.storage.sql,
            input,
            agent: (id) => this.agents.find(id),
            association: (id) => this.managedAssociation(id),
            event: (row) => rowToEvent(row as EventRow),
            pin: pinTarget,
          });
          constituents.push(...summary.constituents);
          assemble = summary.assemble;
        } else if (sourceId === "history") {
          const selection = extendedHistory(url.searchParams);
          // B4 has not admitted any managed recipient transport. Do not derive native
          // Host ownership/local limits from advisory login-based legacy Host rows.
          // Keep a lazy Channel-owned cancellation boundary ready for admitted holders.
          if (selection) this.managedHistoryCursors ??= new HistoryCursors();
          const cursors = selection ? this.managedHistoryCursors : undefined;
          const boundary = selection && cursors ? await cursors.decode(scope.binding, selection) : 0;
          if (!current()) throw new ManagedReadFailure(404);
          const query = selection
            ? { after: 0, limit: selection.limit + 1, wakes: false }
            : managedHistoryQuery(url.searchParams);
          const wanted = (event: ChannelEvent) =>
            (selection?.agent === undefined ||
              (event.actor.kind === "agent" && event.actor.agentId === selection.agent)) &&
            (selection?.task === undefined || event.task === selection.task) &&
            (!query.wakes || event.type === "wake");
          const updates = managedUpdateReads({
            sql: this.ctx.storage.sql,
            input,
            event: (row) => rowToEvent(row as EventRow),
            wanted,
            tasks: selection?.task === undefined ? "show" : "filter",
          });
          const running = runningAuthors({ input, association: (id) => this.managedAssociation(id), pin: pinTarget });
          const shared: SharedChecks = {
            ...updates.shared,
            admit: async (rows, check) => {
              await updates.shared.admit(rows, check);
              const unstamped = rows
                .map((row) => rowToEvent(row.value as EventRow))
                .filter(
                  (event) =>
                    wanted(event) && updates.find(event.id) === undefined && managedStoredEvent(event) !== null,
                );
              await running.admit(unstamped, check);
            },
            release: (keys) => [...updates.shared.release(keys), ...running.release(keys)],
            settle: running.settle,
          };
          // A window may be empty or short before the end: the source reports the end itself, when its own
          // query found fewer rows than it asked for. While an index is pending, only an empty window is one.
          const storedWindow = managedEventWindow<EventRow>({
            sql: this.ctx.storage.sql,
            indexes: this.historyIndexes,
            workspace: binding.workspace,
            forward: selection?.direction !== "backward",
            start: selection ? boundary : query.after,
            page: query.limit,
            agent: selection?.agent,
            task: selection?.task,
            wakes: query.wakes,
            refusedAuthors: updates.refused,
            refusedAgents: running.refused,
          });
          constituents.push({
            id: "events",
            authorization: { ...input, action: "channel.update.read" },
            page: {
              ...page,
              ...(selection ? { source: selection.source, agentId: selection.agent, taskNumber: selection.task } : {}),
              selector: query.ids ? { kind: "ids", ids: query.ids } : { kind: "forward", after: query.after },
              wakesOnly: query.wakes,
              limit: query.limit,
            },
            shared,
            projection: {
              id: "stored-event",
              project: async (row, context) => {
                const event = rowToEvent(row.value as EventRow);
                if (!wanted(event)) return null;
                const update = updates.find(event.id);
                const projected = update === undefined ? managedStoredEvent(event) : update;
                if (!projected) return null;
                // The author of an Update with a stamp was checked for the whole window, and will be again
                // at release. So was any other author, and only that one is pinned: a pin needs a running
                // agent, and the run of an Update with a stamp may be over.
                if (update === undefined && !running.admits(event)) return null;
                if (!selection || !cursors) return projected;
                const cursor = await cursors.encode(scope.binding, selection, projected.seq);
                context.boundary();
                return { event: projected, cursor };
              },
            },
            readWindow: async (position, limit) => {
              if (query.ids) return managedEventsById<EventRow>(this.ctx.storage.sql, query.ids);
              if (selection && selection.source !== "stored") this.managedHistoryAdapter ??= new ManagedLocalHistory();
              // No holder is eligible until native enrollment, local ceiling AND B4
              // recipient lease exist. Unavailability is not exhaustion evidence.
              if (selection?.source === "local") return { rows: [], nextInternal: null, exhausted: true };
              return storedWindow(position, limit);
            },
          });
          // AV is an independently protected constituent, admitted before any Event scan.
          constituents.unshift({
            id: "agents",
            authorization: { ...input, action: "agent.view", resource: { ...input.resource, targetId: "agents" } },
            page,
            projection: {
              id: "safe-prepared-agent",
              project: async (row, context) =>
                managedAgentAttribution(
                  {
                    input,
                    agent: (id) => this.agents.find(id),
                    association: (id) => this.managedAssociation(id),
                    pin: pinTarget,
                  },
                  row.value as AgentId,
                  context,
                ),
            },
            readWindow: async () => ({
              rows:
                queryId === "connector.channel" || queryId === "stream.backlog" || queryId === "stream.event"
                  ? this.agents.list(false).map((agent) => ({ key: agent.id, value: agent.id }))
                  : [],
              nextInternal: null,
              exhausted: true,
            }),
          });
          assemble = (parts) => {
            if (!selection) {
              const events = parts.get("events") as { seq: number }[];
              return { events, cursor: events.at(-1)?.seq ?? query.after };
            }
            const candidates = parts.get("events") as { event: { seq: number; id: string }; cursor: string }[];
            const selected = candidates.slice(0, selection.limit);
            const cursor = selected.at(-1)?.cursor ?? selection.cursor ?? null;
            // Lookahead comes only from an additional admitted Event, never raw rows.
            const more = candidates.length > selection.limit ? true : selection.source === "stored" ? false : undefined;
            return {
              events: selected.map((row) => row.event).sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id)),
              cursor,
              ...(more === undefined ? {} : { more }),
              ...(selection.source === "stored"
                ? {}
                : { unavailable: [{ reason: "managed_local_history_unavailable" }] }),
            };
          };
        } else if (queryId === "agents") {
          constituents.push({
            id: "agents",
            authorization: input,
            page,
            readWindow: async () => ({
              rows: this.agents.list(false).map((agent) => ({ key: agent.id, value: agent })),
              nextInternal: null,
              exhausted: true,
            }),
            projection: {
              id: "safe-agent",
              project: async (row, context) => {
                const candidate = row.value as Agent;
                const association = this.managedAssociation(candidate.id);
                if (association?.active !== 1) return null;
                const check = {
                  ...input,
                  targetExecutionId: association.executionId,
                  resource: { ...input.resource, targetId: candidate.id },
                };
                const result = await context.check(check);
                context.boundary();
                const latest = this.managedAssociation(candidate.id);
                const agent = this.agents.find(candidate.id);
                if (
                  !result?.target ||
                  !agent ||
                  agent.presence === "gone" ||
                  latest?.active !== 1 ||
                  latest.executionId !== association.executionId
                )
                  return null;
                pinTarget(check);
                return safeAgent(agent, result.target);
              },
            },
          });
          assemble = (parts) => ({ agents: parts.get("agents") });
        } else {
          let snapshot: unknown;
          const read = async () => {
            if (sourceId === "github") return managedGitHubRead(this.env, repo, url);
            const result = await authorityRequest(async () => await org.readChannelPersons(input));
            if (!result.ok || !current()) throw new ManagedReadFailure(404);
            snapshot = result.value;
            return snapshot;
          };
          constituents.push({
            id: queryId === "persons" ? "persons" : "tasks",
            authorization: input,
            page: { ...page, limit: queryId === "persons" ? 1000 : 1 },
            readWindow: async () => {
              const value = await read();
              const rows =
                queryId === "persons"
                  ? (value as { persons: { personId: string }[] }).persons.map((person) => ({
                      key: person.personId,
                      value: person,
                    }))
                  : [{ key: queryId, value }];
              return { rows, nextInternal: null, exhausted: true };
            },
            projection: { id: queryId, project: async (row) => row.value },
          });
          assemble = (parts) => (queryId === "persons" ? { persons: parts.get("persons") } : parts.get("tasks")?.[0]);
          // The roster adapter independently checks subject memberships at release.
          const queryFacade = managedEnforcement({
            current,
            authorize: async (check) => {
              if (snapshot !== undefined && queryId === "persons") {
                const latest = await org.readChannelPersons(check);
                if (!latest.ok || !current() || JSON.stringify(latest.value) !== JSON.stringify(snapshot))
                  return { ok: false as const, status: 403 as const, reason: "resource_denied", policyRevision: 0 };
              }
              return authorizeQuery(check);
            },
          });
          const result = await queryFacade.query(createManagedQuery({ scope, constituents, assemble }), guard);
          return managedQueryResponse(result, guard);
        }
        if (queryId === "stream.event" || queryId === "stream.backlog") {
          const host = {
            sql: this.ctx.storage.sql,
            input,
            agent: (id: AgentId) => this.agents.find(id),
            association: (id: AgentId) => this.managedAssociation(id),
            event: (row: unknown) => rowToEvent(row as EventRow),
            pin: pinTarget,
            budget: () => this.brief.budget(),
            now: Date.now(),
            quietAfterMs: this.quietAfterMs,
          };
          const tasks = managedLibrarian(host).constituents.find((part) => part.id === "tasks");
          if (!tasks) throw new ManagedReadFailure(404);
          const personsInput: ChannelAuthorization = {
            ...input,
            action: "workspace.read",
            resource: { ...input.resource, targetId: "persons", operation: "persons.read" },
          };
          constituents.push(tasks, {
            id: "persons",
            authorization: personsInput,
            page,
            readWindow: async () => {
              const result = await org.readChannelPersons(personsInput);
              if (!result.ok || !current()) throw new ManagedReadFailure(404);
              streamPersons = result.value;
              return {
                rows: result.value.persons.map((person) => ({ key: person.personId, value: person })),
                nextInternal: null,
                exhausted: true,
              };
            },
            projection: { id: "native-person", project: async (row) => row.value },
          });
          const events = assemble;
          assemble = (parts) => ({
            ...(events(parts) as object),
            agents: parts.get("agents"),
            tasks: parts.get("tasks"),
            persons: parts.get("persons"),
          });
        }
        if (queryId === "connector.channel") {
          const host = {
            sql: this.ctx.storage.sql,
            input,
            agent: (id: AgentId) => this.agents.find(id),
            association: (id: AgentId) => this.managedAssociation(id),
            event: (row: unknown) => rowToEvent(row as EventRow),
            pin: pinTarget,
            budget: () => this.brief.budget(),
            now: Date.now(),
            quietAfterMs: this.quietAfterMs,
          };
          const tasks = managedLibrarian(host).constituents.find((part) => part.id === "tasks");
          if (!tasks) throw new ManagedReadFailure(404);
          const [historyScope, notes] = managedConnectorConstituents(host);
          if (!historyScope || !notes) throw new ManagedReadFailure(404);
          constituents.unshift(historyScope);
          constituents.push(tasks, notes);
          // Filter projected rows before the executor retains row dependencies/cursors.
          for (let index = 0; index < constituents.length; index++) {
            const part = constituents[index];
            if (!part) throw new ManagedReadFailure(404);
            const projection = part.projection;
            constituents[index] = {
              ...part,
              projection: {
                id: projection.id,
                project: async (row, context) => {
                  const projected = await projection.project(row, context);
                  context.boundary();
                  if (projected === null) return null;
                  const value = projected as { at?: string };
                  if (since !== undefined && value.at && Date.parse(value.at) < since) return null;
                  return !about || JSON.stringify(projected).toLowerCase().includes(about) ? projected : null;
                },
              },
            };
          }
          assemble = (parts) => ({
            tasks: parts.get("tasks"),
            events: parts.get("events"),
            agents: parts.get("agents"),
            notes: parts.get("notes"),
          });
        }
        const result = await queryEnforcement.query(createManagedQuery({ scope, constituents, assemble }), guard);
        return managedQueryResponse(result, guard);
      }

      return managedEnforcement({
        current,
        authorize: async (input) => {
          // Return local denials: authorityRequest maps thrown errors to authority outages.
          const denied = { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 } as const;
          let authorization = input;
          if (!token) {
            const currentActor = await readNativeActor(request, url, this.env);
            if (!current()) return denied;
            if (!currentActor)
              return { ok: false, status: 403, reason: "native_authentication_required", policyRevision: 0 };
            authorization = { ...input, actor: currentActor };
          }
          return managedQueryAuthorization(
            authorization,
            rosterChecks,
            (check) => org.authorizeChannelRead(check),
            current,
          );
        },
      }).read(input, async () => {
        if (route.operation === "host.list") {
          // Advisory metadata is never ownership evidence. Shared discovery exposes
          // only this allowlist; roots, allow entries and trust configuration stay private.
          return {
            hosts: this.hosts.list().map((host) => ({
              id: host.id,
              person: host.person,
              name: host.name,
              live: host.live,
            })),
          };
        }
        if (path === "/api/relay") return { relay: relaySettings(this.env) };
        if (route.operation === "skill-files.read") {
          // Parsing and bytes stay behind initial authorization. The local Skills
          // store only releases completed blobs held by this Channel's publications.
          const { chunks } = await readJson(request);
          if (!current()) throw new ManagedReadFailure(404);
          if (!Array.isArray(chunks) || chunks.length === 0) return managedError(400, "invalid_skill_chunks");
          const wanted: { digest: string; index: number }[] = [];
          for (const chunk of chunks) {
            if (
              typeof chunk?.digest !== "string" ||
              !/^[0-9a-f]{64}$/.test(chunk.digest) ||
              !Number.isSafeInteger(chunk.index) ||
              chunk.index < 0
            )
              throw new ManagedReadFailure(404);
            wanted.push({ digest: chunk.digest, index: chunk.index });
          }
          const result = this.skills.readChunks(wanted);
          if (!result.ok) {
            if (result.status === 413) return managedError(413, "skill_transfer_limit");
            throw new ManagedReadFailure(404);
          }
          return {
            chunks: result.value.map(({ digest, index, data }) => ({ digest, index, data: toBase64(data) })),
          };
        }
        if (route.operation === "memory.read") {
          const parsed = memoryQuery(url.searchParams);
          if (!parsed.ok) return managedError(400, "invalid_memory_query");
          const authors: AgentId[] = [];
          for (const agent of this.agents.list(false)) {
            const association = this.managedAssociation(agent.id);
            if (association?.active !== 1) continue;
            const check: ChannelAuthorization = {
              ...input,
              action: "agent.view",
              targetExecutionId: association.executionId,
              resource: { ...input.resource, targetId: agent.id, operation: "memory.author" },
            };
            const allowed = await enforcement.check(check);
            if (!current()) throw new ManagedReadFailure(404);
            const latest = this.managedAssociation(agent.id);
            if (!allowed.ok || latest?.active !== 1 || latest.executionId !== association.executionId) continue;
            rosterChecks.push(check);
            authors.push(agent.id);
          }
          const result = this.memory.read(parsed.query, authors);
          if (!result.ok) return managedError(400, "invalid_memory_query");
          return { notes: result.notes, ...(result.more ? { more: true } : {}) };
        }
        if (route.action === "channel.update.read") {
          const versionText = url.searchParams.get("version");
          if (versionText !== null && !/^[1-9]\d{0,8}$/.test(versionText)) throw new ManagedReadFailure(404);
          const version = versionText === null ? undefined : Number(versionText);
          if (path === "/api/skills") return { skills: this.skills.list() };
          if (path === "/api/artifacts") return { artifacts: this.artifacts.list() };
          if (path === "/api/brief") return { pages: this.brief.pages() };
          const separator = route.targetId.indexOf("/");
          const family = route.targetId.slice(0, separator);
          const name = route.targetId.slice(separator + 1);
          const result =
            family === "skills"
              ? this.skills.read(name, version)
              : family === "brief"
                ? this.brief.read(name, version)
                : route.operation === "content.page"
                  ? this.artifacts.page(name, version)
                  : this.artifacts.read(name, version);
          if (!result.ok) throw new ManagedReadFailure(404);
          if (route.operation === "content.page" && "html" in result.value) {
            return new Response(result.value.html, {
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy": ARTIFACT_CSP,
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "no-store",
                ...(url.searchParams.get("download") === "1" ? { "Content-Disposition": "attachment" } : {}),
              },
            });
          }
          return result.value;
        }

        if (route.action === "agent.view") {
          const candidates =
            route.targetId === "agents"
              ? this.agents.list(false)
              : [this.agents.find(route.targetId as AgentId)].filter((a): a is Agent => a !== null);
          const agents: SafeAgent[] = [];
          for (const candidate of candidates) {
            const association = this.managedAssociation(candidate.id);
            if (association?.active !== 1) continue;
            const check: ChannelAuthorization = {
              ...input,
              targetExecutionId: association.executionId,
              resource: { ...input.resource, targetId: candidate.id },
            };
            const result = await enforcement.check(check);
            if (!current()) throw new ManagedReadFailure(404);
            if (!result.ok || !result.value.target) continue;
            const agent = this.agents.find(candidate.id);
            if (!agent || agent.presence === "gone") continue;
            rosterChecks.push(check);
            agents.push(safeAgent(agent, result.value.target));
          }
          if (route.targetId !== "agents" && !agents[0]) throw new ManagedReadFailure(404);
          return route.targetId === "agents" ? { agents } : { agent: agents[0] };
        }

        if (route.action.startsWith("agent.private_")) {
          const id = route.targetId as AgentId;
          const agent = this.agents.find(id);
          if (!agent || agent.presence === "gone") throw new ManagedReadFailure(404);
          if (route.operation === "touched-files") return { agent: id, files: this.hooks.touchedFiles(id) };
          if (route.operation === "terminal") {
            const screen = await this.askWrapper(
              this.terminalReads,
              id,
              (request): TerminalReadRequestMessage => ({ type: "terminal.read.request", agent: id, id: request }),
            );
            if (!screen || typeof screen === "string") throw new ManagedReadFailure(503);
            return { screen: { agent: id, ...screen } };
          }
          const from = Number(url.searchParams.get("from") ?? 0);
          if (!Number.isSafeInteger(from) || from < 0) throw new ManagedReadFailure(404);
          const page = await this.askWrapper(
            this.transcriptReads,
            id,
            (request): TranscriptRequestMessage => ({
              type: "transcript.request",
              agent: id,
              id: request,
              from,
              ...(url.searchParams.get("latest") === "true" ? { latest: true } : {}),
            }),
          );
          if (!page || typeof page === "string") throw new ManagedReadFailure(503);
          return { page: { agent: id, ...page } };
        }

        const result = path === "/api/tasks" ? await this.tasks.list() : await this.tasks.get(Number(route.targetId));
        if (!result.ok) throw new ManagedReadFailure(result.status);
        return path === "/api/tasks" ? { tasks: result.value } : { task: result.value };
      });
    } catch (error) {
      if (error instanceof ManagedReadFailure) return managedError(error.status, "resource_denied");
      return managedError(503, "authority_unavailable");
    }
  }

  /** Inactive precursor only; dispatch requires the separate fenced transport. */
  async #managedSpawnReserve(
    request: Request,
    body: Record<string, unknown>,
    input: ChannelAuthorization,
    current: () => boolean,
  ): Promise<Response> {
    if ("token" in input.actor || input.actor.kind !== "person") throw new ManagedReadFailure(404);
    const org = this.env.ORGANIZATION.getByName(input.resource.organizationId);
    // Visibility admission only. reserveHostSpawn separately decides START for
    // the exact verified Host/principal before creating the inactive reservation.
    const admission = await authorityRequest(
      async () =>
        await org.authorizeChannelRead({
          ...input,
          action: "workspace.read",
          resource: { ...input.resource, operation: "workspace.read", targetId: "workspace" },
        }),
    );
    if (!current()) throw new ManagedReadFailure(404);
    if (!admission.ok) throw new ManagedReadFailure(admission.status === 503 ? 503 : 404);
    const key = request.headers.get("Idempotency-Key");
    if (!key || new TextEncoder().encode(key).length > 128) return managedError(400, "invalid_spawn");
    if (body.reservationId !== undefined) return managedError(503, "managed_transport_unavailable");
    if (typeof body.host !== "string" || !body.host) return managedError(400, "invalid_spawn");
    const credential = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
    const encoded = credential?.split(".")[1];
    if (!encoded) throw new ManagedReadFailure(404);
    const expiry = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))).exp;
    if (!Number.isSafeInteger(expiry)) throw new ManagedReadFailure(404);
    const actor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
    if (!actor || actor.personId !== input.actor.personId || actor.githubId !== input.actor.githubId || !current())
      throw new ManagedReadFailure(404);
    const reserved = await authorityRequest(
      async () =>
        await org.reserveHostSpawn(
          {
            ...input,
            actor,
            credentialExpiresAt: expiry * 1000,
            resource: { ...input.resource, hostId: body.host as string, targetId: body.host as string },
          },
          body,
          key,
        ),
    );
    if (!current()) throw new ManagedReadFailure(404);
    if (!reserved.ok) return managedError(reserved.status, reserved.reason);
    // Creation does not authorize releasing the correlation IDs. Reauthenticate
    // after the write await, then resolve current participant authority separately.
    const releaseActor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
    if (
      !releaseActor ||
      releaseActor.personId !== actor.personId ||
      releaseActor.githubId !== actor.githubId ||
      !current()
    )
      throw new ManagedReadFailure(404);
    const released = await authorityRequest(
      async () =>
        await org.hostSpawnReservation({
          ...input,
          actor: releaseActor,
          action: "workspace.read",
          credentialExpiresAt: expiry * 1000,
          resource: { ...input.resource, operation: "host.spawn.status", targetId: reserved.value.reservationId },
        }),
    );
    if (!current()) throw new ManagedReadFailure(404);
    if (!released.ok) throw new ManagedReadFailure(released.status === 503 ? 503 : 404);
    return Response.json(
      { ok: true, ...reserved.value, state: released.value.state },
      {
        status: 202,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  /** Reservation IDs are correlation only. Resolve owner/participant facts in
   * Organization, then reauthenticate and recheck reads before releasing bytes. */
  async #managedSpawnReservation(
    request: Request,
    input: ChannelAuthorization,
    current: () => boolean,
  ): Promise<Response> {
    if ("token" in input.actor || input.actor.kind !== "person") throw new ManagedReadFailure(404);
    const credential = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
    const encoded = credential?.split(".")[1];
    if (!encoded) throw new ManagedReadFailure(404);
    const expiry = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))).exp;
    if (!Number.isSafeInteger(expiry)) throw new ManagedReadFailure(404);
    input = { ...input, credentialExpiresAt: expiry * 1000 };
    const org = this.env.ORGANIZATION.getByName(input.resource.organizationId);
    const resolve = async (check: ChannelAuthorization) => {
      const actor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
      if (
        !actor ||
        "token" in check.actor ||
        actor.personId !== check.actor.personId ||
        actor.githubId !== check.actor.githubId ||
        !current()
      )
        throw new ManagedReadFailure(404);
      return org.hostSpawnReservation({ ...check, actor });
    };
    const enforcement = managedEnforcement({ current, authorize: resolve });
    const result = await enforcement.check(input);
    if (!result.ok)
      return managedError(result.status === 503 ? 503 : result.status === 409 ? 409 : 404, "resource_denied");
    if (input.resource.operation === "host.spawn.cancel")
      return Response.json({ ok: true, ...result.value }, { headers: { "Cache-Control": "no-store" } });
    const released = await enforcement.check(input);
    if (!released.ok)
      return managedError(released.status === 503 ? 503 : released.status === 409 ? 409 : 404, "resource_denied");
    // Return only the freshly authorized projection, never the earlier result.
    return Response.json({ ok: true, ...released.value }, { headers: { "Cache-Control": "no-store" } });
  }

  /** DD-2: explicit owner-driven migration; the journal stores identifiers, never credentials.
   * Organization retains the prepared credential as the recovery journal if the caller
   * disappears after local deletion. Repeating PUT {migrate:true} resumes each phase. */
  async #managedLangfuse(request: Request, input: ChannelAuthorization, current: () => boolean): Promise<Response> {
    if ("token" in input.actor || input.actor.kind !== "person") throw new ManagedReadFailure(404);
    const credential = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
    const encodedCredential = credential?.split(".")[1];
    if (!encodedCredential) throw new ManagedReadFailure(404);
    const credentialExpiry = JSON.parse(atob(encodedCredential.replace(/-/g, "+").replace(/_/g, "/"))).exp;
    if (typeof credentialExpiry !== "number" || !Number.isFinite(credentialExpiry)) throw new ManagedReadFailure(404);
    const personId = input.actor.personId;
    input = { ...input, credentialExpiresAt: credentialExpiry * 1000 };
    const org = this.env.ORGANIZATION.getByName(input.resource.organizationId);
    const login = await authorityRequest(() => this.nativeLogin(request));
    if (!login || !current()) throw new ManagedReadFailure(404);
    const authorize = async (check: ChannelAuthorization, command: LangfuseCommand = { kind: "read" }) => {
      const actor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
      if (
        !actor ||
        "token" in input.actor ||
        actor.personId !== input.actor.personId ||
        actor.githubId !== input.actor.githubId ||
        !current()
      )
        throw new ManagedReadFailure(404);
      return authorityRequest(async () => await org.managedLangfuse({ ...check, actor }, login, command));
    };
    const readInput = { ...input, resource: { ...input.resource, operation: "langfuse.read" } };
    const enforcement = managedEnforcement({ current, authorize: (check) => authorize(check) });
    const admission = await enforcement.check(readInput);
    if (!admission.ok || !current()) throw new ManagedReadFailure(404);
    if (request.method === "GET")
      return enforcement.read(readInput, async () => {
        const result = await authorize(readInput);
        if (!result.ok || !current()) throw new ManagedReadFailure(404);
        return { ...result.value, canManage: true, migrationRequired: this.langfuse.get() !== null };
      });
    const body = request.method === "PUT" ? await readJson(request) : {};
    if (!current()) throw new ManagedReadFailure(404);
    const workspace = input.resource.id;
    const sql = this.ctx.storage.sql;
    // Managed-only lazy singleton. Expired local identifiers can be recovered from
    // Organization's prepared journal; expiring them never deletes either credential.
    sql.exec(`CREATE TABLE IF NOT EXISTS managed_langfuse_migration (
      slot INTEGER PRIMARY KEY CHECK(slot=1), workspace TEXT NOT NULL,
      generation INTEGER NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL)`);
    sql.exec("DELETE FROM managed_langfuse_migration WHERE expires<=?", Date.now());
    const journal = () =>
      sql
        .exec<{ workspace: string; generation: number; id: string }>(
          "SELECT workspace,generation,id FROM managed_langfuse_migration WHERE slot=1",
        )
        .toArray()[0];
    const localCommit = async (write: () => void) => {
      const actor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
      if (
        !actor ||
        "token" in input.actor ||
        actor.personId !== input.actor.personId ||
        actor.githubId !== input.actor.githubId ||
        !current()
      )
        throw new ManagedReadFailure(404);
      const secretToken = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
      const encoded = secretToken?.split(".")[1];
      if (!encoded) throw new ManagedReadFailure(404);
      const expiry = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))).exp;
      if (typeof expiry !== "number" || !Number.isFinite(expiry)) throw new ManagedReadFailure(404);
      await enforcement.prepare(
        {
          actor,
          action: input.action,
          resource: input.resource,
          requestId: input.requestId,
          generation: input.generation,
        },
        async () => await org.issueMutationPermit({ ...input, actor, credentialExpiresAt: expiry * 1000 }, login),
        (permit) => {
          const permits = new LocalMutationPermits(sql);
          permits.observeRevision(workspace, permit.policyRevision);
          permits.install(permit);
          this.ctx.storage.transactionSync(() => {
            if (
              !current() ||
              !permits.consume(permit.id, {
                actor,
                action: input.action,
                resource: input.resource,
                requestId: input.requestId,
                generation: input.generation,
                policyRevision: permit.policyRevision,
              })
            )
              throw new ManagedReadFailure(404);
            write();
            appendManagedOutcome(sql, "managed_outcome_outbox", permit.id, {
              requestId: input.requestId,
              actor: permit.actor,
              action: permit.action,
              resource: permit.resource,
              policyRevision: permit.policyRevision,
              outcome: "committed",
              at: Date.now(),
            });
          });
          this.#queueManagedOutcomes();
          this.ctx.waitUntil(this.alarms.arm());
        },
      );
    };
    if (body.migrate === true && request.method === "PUT") {
      const legacy = this.langfuse.get();
      const snapshot = JSON.stringify(legacy);
      const previous = journal();
      if (previous && (previous.workspace !== workspace || previous.generation !== input.generation))
        throw new ManagedReadFailure(404);
      const id = previous?.id ?? admission.value.migrationId ?? crypto.randomUUID();
      if (!legacy && !previous && !admission.value.migrationId) return managedError(409, "migration_not_pending");
      // Validate that the old sealed row still opens before authorizing its removal.
      if (legacy) {
        const secret = sessionSecret(this.env, devMode(this.env, new URL(request.url)));
        if (!secret || !(await openKeys(secret, input.resource.channel ?? "", legacy)))
          return managedError(409, "migration_key_unavailable");
      }
      await localCommit(() => {
        if (JSON.stringify(this.langfuse.get()) !== snapshot || (journal() && journal()?.id !== id))
          throw new ManagedReadFailure(404);
        sql.exec(
          "INSERT OR REPLACE INTO managed_langfuse_migration VALUES(1,?,?,?,?)",
          workspace,
          input.generation,
          id,
          Date.now() + 86400000,
        );
      });
      if (legacy) {
        const prepared = await authorize(input, { kind: "migrate.prepare", id, stored: legacy });
        if (!prepared.ok || !current()) throw new ManagedReadFailure(404);
        // A second prepare is an exact read-back verification, without returning keys.
        const verified = await authorize(input, { kind: "migrate.prepare", id, stored: legacy });
        if (!verified.ok || verified.policyRevision !== prepared.policyRevision || !current())
          throw new ManagedReadFailure(404);
        await localCommit(() => {
          if (journal()?.id !== id || JSON.stringify(this.langfuse.get()) !== snapshot)
            throw new ManagedReadFailure(404);
          this.langfuse.remove();
        });
      }
      const activated = await authorize(input, { kind: "migrate.activate", id });
      if (!activated.ok || !current()) throw new ManagedReadFailure(404);
      await localCommit(() => {
        if (this.langfuse.get() !== null || journal()?.id !== id) throw new ManagedReadFailure(404);
        sql.exec("DELETE FROM managed_langfuse_migration WHERE slot=1");
      });
    } else {
      if (this.langfuse.get() || journal() || admission.value.migrationId)
        return managedError(409, "explicit_migration_required");
      let command: LangfuseCommand = { kind: "delete" };
      if (request.method === "PUT") {
        const checked = cleanLangfuseConnect(body);
        if (!checked.ok) return managedError(400, "invalid_langfuse_settings");
        const project = await projectOf(checked.connect);
        if (!project.ok) return managedError(422, "langfuse_connection_refused");
        const secret = sessionSecret(this.env, devMode(this.env, new URL(request.url)));
        if (!secret) return managedError(503, "integration_unavailable");
        command = {
          kind: "put",
          stored: {
            host: checked.connect.host,
            publicKey: checked.connect.publicKey,
            secretSealed: await sealSecretKey(secret, input.resource.channel ?? "", checked.connect.secretKey),
            project: project.project,
            connectedBy: personId,
            connectedAt: new Date().toISOString(),
          },
        };
      }
      // OTX: credential write and redacted audit commit together in Organization.
      const result = await authorize(input, command);
      if (!result.ok || !current()) throw new ManagedReadFailure(404);
    }
    return enforcement.read(readInput, async () => {
      const result = await authorize(readInput);
      if (!result.ok || !current()) throw new ManagedReadFailure(404);
      return { ...result.value, canManage: true, migrationRequired: this.langfuse.get() !== null };
    });
  }

  /** Exact, request-local permits; never an ambient authorization flag. */
  async #managedWrite(
    request: Request,
    path: string,
    input: ChannelAuthorization,
    current: () => boolean,
  ): Promise<Response> {
    const body = await readJson(request);
    if (!current()) throw new ManagedReadFailure(404);
    if (path === "/api/agents/spawn") return this.#managedSpawnReserve(request, body, input, current);
    if (path === "/api/directives") {
      if (!isAgentId(body.to)) return managedError(400, "invalid_target");
      input = {
        ...input,
        targetExecutionId: this.managedAssociation(body.to)?.executionId,
        resource: { ...input.resource, targetId: body.to },
      };
    }
    const org = this.env.ORGANIZATION.getByName(input.resource.organizationId);
    const enforcement = managedEnforcement({
      current,
      authorize: async (check) => {
        if (!("token" in check.actor)) {
          const actor = await readNativeActor(request, new URL(request.url), this.env);
          if (
            !actor ||
            actor.personId !== check.actor.personId ||
            actor.githubId !== check.actor.githubId ||
            !current()
          )
            return { ok: false as const, status: 403 as const, reason: "resource_denied", policyRevision: 0 };
          check = { ...check, actor };
        }
        return org.authorizeChannelRead(check);
      },
    });
    const login = "token" in input.actor ? null : await authorityRequest(() => this.nativeLogin(request));
    if (!current()) throw new ManagedReadFailure(404);
    const verified =
      "token" in input.actor
        ? await authorityRequest(
            async () => await org.verifyExecution(input.actor && "token" in input.actor ? input.actor.token : ""),
          )
        : input.actor;
    const caller = verified ? this.#managedCaller(verified, login) : undefined;
    if (!verified || !caller || !current()) throw new ManagedReadFailure(404);
    let outcome = "committed";
    let intentRevision = 0;
    const prepare = async (intent = false, issuedPermit?: MutationPermit) => {
      // Preparation (including artifact hashing) may yield before requesting a permit.
      if (!current()) throw new ManagedReadFailure(404);
      if (!("token" in input.actor)) {
        const actor = await authorityRequest(() => readNativeActor(request, new URL(request.url), this.env));
        if (!actor || actor.personId !== input.actor.personId || actor.githubId !== input.actor.githubId || !current())
          throw new ManagedReadFailure(404);
        // The same immutable credential was just verified; parsing only narrows its permit deadline.
        const credential = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
        const encoded = credential?.split(".")[1];
        if (!encoded) throw new ManagedReadFailure(404);
        const expiry = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))).exp;
        if (typeof expiry !== "number" || !Number.isFinite(expiry)) throw new ManagedReadFailure(404);
        input = { ...input, credentialExpiresAt: expiry * 1000 };
      }
      return enforcement.prepare(
        {
          actor: verified,
          action: input.action,
          resource: input.resource,
          requestId: input.requestId,
          generation: input.generation,
        },
        async () =>
          issuedPermit
            ? { ok: true as const, value: issuedPermit, policyRevision: issuedPermit.policyRevision }
            : await org.issueMutationPermit(input),
        (permit) => {
          if (intent) intentRevision = permit.policyRevision;

          const permits = new LocalMutationPermits(this.ctx.storage.sql);
          permits.observeRevision(input.resource.id, permit.policyRevision);
          permits.install(permit);
          return {
            commit: (write: () => void) => {
              this.ctx.storage.transactionSync(() => {
                if (
                  !current() ||
                  !this.#managedCaller(permit.actor, login) ||
                  !permits.consume(permit.id, {
                    actor: verified,
                    action: input.action,
                    resource: input.resource,
                    requestId: input.requestId,
                    generation: this.binding.generation,
                    policyRevision: permit.policyRevision,
                  })
                )
                  throw new ManagedReadFailure(404);
                if (intent)
                  appendManagedOutcome(this.ctx.storage.sql, "managed_external_outcomes", input.requestId, {
                    requestId: input.requestId,
                    actor: permit.actor,
                    action: permit.action,
                    resource: permit.resource,
                    policyRevision: permit.policyRevision,
                    outcome: "external_pending",
                  });
                // Reserve evidence capacity before append/broadcast/Relay side effects.
                appendManagedOutcome(this.ctx.storage.sql, "managed_outcome_outbox", permit.id, {
                  requestId: input.requestId,
                  actor: permit.actor,
                  action: permit.action,
                  resource: permit.resource,
                  policyRevision: permit.policyRevision,
                  outcome: "pending_commit",
                });
                write();
                appendManagedOutcome(this.ctx.storage.sql, "managed_outcome_outbox", permit.id, {
                  requestId: input.requestId,
                  actor: permit.actor,
                  action: permit.action,
                  resource: permit.resource,
                  policyRevision: permit.policyRevision,
                  outcome: intent ? "external_intent" : outcome,
                  at: Date.now(),
                });
                this.#queueManagedOutcomes();
              });
              this.ctx.waitUntil(this.alarms.arm());
            },
          };
        },
      );
    };
    if (input.resource.operation === "presence.join") {
      if (caller.agent || verified.kind !== "person") return managedError(404, "resource_denied");
      input = { ...input, resource: { ...input.resource, targetId: verified.personId } };
      const prepared = await prepare();
      if (body.timeZone !== undefined && (typeof body.timeZone !== "string" || !isTimeZone(body.timeZone)))
        return managedError(400, "invalid_presence");
      const personId = verified.personId;
      prepared.commit(() => {
        // Native presence is keyed by immutable identity, never a recycled login.
        // No raw Person/time-zone frame is broadcast into the shared Channel.
        this.ctx.storage.sql.exec(
          "INSERT INTO persons(name,time_zone,joined_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET time_zone=excluded.time_zone",
          personId,
          body.timeZone ?? "UTC",
          new Date().toISOString(),
        );
      });
      const released = await enforcement.check(input);
      if (!released.ok || !current()) return managedError(404, "resource_denied");
      return Response.json({ ok: true, person: { personId } }, { headers: { "Cache-Control": "no-store" } });
    }
    if (input.resource.operation === "telemetry.append") {
      if (!caller.agent || verified.kind !== "execution") return managedError(404, "resource_denied");
      input = { ...input, resource: { ...input.resource, targetId: verified.executionId } };
      const prepared = await prepare();
      // Arbitrary tool args/output can contain secrets or private machine data. Store metadata only.
      if (
        !SWITCHBOARD_TOOLS.includes(body.tool as never) ||
        typeof body.ok !== "boolean" ||
        typeof body.durationMs !== "number" ||
        !Number.isFinite(body.durationMs) ||
        body.durationMs < 0 ||
        body.durationMs > 86400000 ||
        (body.agent !== undefined && body.agent !== caller.agent) ||
        (body.executionId !== undefined && body.executionId !== verified.executionId) ||
        body.task !== undefined
      )
        return managedError(400, "invalid_telemetry");
      prepared.commit(() => {
        this.append({
          type: "tool.call",
          actor: { kind: "agent", agentId: caller.agent as AgentId },
          capture: "tool",
          payload: {
            tool: body.tool as EventPayloads["tool.call"]["tool"],
            arg: "",
            ok: body.ok as boolean,
            durationMs: Math.round(body.durationMs as number),
          },
        });
      });
      return Response.json({ ok: true }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    if (input.resource.operation === "task.create") {
      if (caller.agent || verified.kind !== "person") return managedError(404, "resource_denied");
      const read = await enforcement.check({ ...input, action: "task.read" });
      if (!read.ok || !current()) return managedError(404, "resource_denied");
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const description = body.description ?? "";
      const labels = body.labels ?? [];
      if (
        !title ||
        title.length > MAX_TASK_TITLE_LENGTH ||
        typeof description !== "string" ||
        description.length > MAX_TASK_DESCRIPTION_LENGTH ||
        !Array.isArray(labels) ||
        labels.length > 100 ||
        !labels.every((label) => typeof label === "string" && label.trim().length > 0 && label.length <= 100)
      )
        return managedError(400, "invalid_task");
      const intentResource = {
        ...input.resource,
        targetId: `create:${input.requestId}`,
        operation: "task.create.intent",
      };
      input = { ...input, resource: intentResource };
      const result = await this.tasks.createManaged(
        caller.person,
        { title, description, labels: labels.map((label: string) => label.trim()) },
        {
          intent: () => prepare(true),
          external: (number) => {
            this.ctx.storage.transactionSync(() => {
              appendManagedOutcome(this.ctx.storage.sql, "managed_external_outcomes", input.requestId, {
                actor: verified,
                requestId: input.requestId,
                action: input.action,
                resource: intentResource,
                policyRevision: intentRevision,
                outcome: number === null ? "issue_failed" : "issue_created",
                issue: number,
                at: Date.now(),
              });
              this.#queueManagedOutcomes();
            });
            this.ctx.waitUntil(this.alarms.arm());
          },
          prepare: async (number) => {
            input = { ...input, resource: { ...input.resource, targetId: String(number), operation: "task.create" } };
            return prepare();
          },
        },
      );
      const released = await enforcement.check({ ...input, action: "task.read" });
      if (!released.ok || !current()) return managedError(404, "resource_denied");
      return result.ok
        ? Response.json({ ok: true, task: result.value }, { status: 201, headers: { "Cache-Control": "no-store" } })
        : managedError(result.status, "managed_external_unavailable");
    }
    if (input.resource.operation === "librarian.cursor") {
      const prepared = await prepare();
      const ownLibrarian = () => {
        const fresh = this.#managedCaller(verified, login);
        return (
          fresh?.agent === caller.agent &&
          caller.agent !== undefined &&
          this.agents.find(caller.agent)?.librarian === true
        );
      };
      if (!ownLibrarian()) return managedError(404, "resource_denied");
      const { through, quiet } = body;
      if (
        typeof through !== "number" ||
        !Number.isSafeInteger(through) ||
        through < 0 ||
        !Array.isArray(quiet) ||
        quiet.length > 100 ||
        !quiet.every((task) => typeof task === "number" && Number.isSafeInteger(task) && task > 0)
      )
        return managedError(400, "invalid_cursor");
      let result: ReturnType<typeof moveLibrarianCursor> | undefined;
      prepared.commit(() => {
        // Reread enrollment and the local librarian ceiling after the permit await.
        if (!ownLibrarian() || !caller.agent) throw new ManagedReadFailure(404);
        result = moveLibrarianCursor(this.ctx.storage.sql, caller.agent, through, quiet as TaskNumber[]);
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(400, "invalid_cursor");
      return Response.json({ ok: true, cursor: through }, { headers: { "Cache-Control": "no-store" } });
    }
    if (input.resource.operation === "brief.write") {
      // Response includes page content: admit and release that read independently of the write permit.
      const readInput = { ...input, action: "channel.update.read" };
      const admitted = await enforcement.check(readInput);
      if (!admitted.ok || !current()) return managedError(404, "resource_denied");
      const page = input.resource.targetId?.slice("brief/".length) ?? "";
      const checked = cleanBriefWrite(page, body);
      // Keep resource denials outside the authority transport error path.
      let issuedPermit: MutationPermit | undefined;
      if ("token" in input.actor) {
        const issued = await authorityRequest(async () => await org.issueMutationPermit(input));
        if (!issued.ok || !current()) return managedError(404, "resource_denied");
        issuedPermit = issued.value;
      }
      const prepared = await prepare(false, issuedPermit);
      if (!caller.agent) return managedError(403, "brief_requires_agent");
      if (!checked.ok) return managedError(400, "invalid_brief");
      let result: ReturnType<Channel["writeBriefPage"]> | undefined;
      prepared.commit(() => {
        result = this.#writeBriefPage(
          {
            person: caller.person,
            agent: caller.agent,
            ...(this.agents.find(caller.agent as AgentId)?.librarian ? { librarian: true as const } : {}),
          },
          page,
          checked.write,
        );
        if (!result.ok) outcome = "local_restriction_denied";
      });
      const released = await enforcement.check(readInput);
      if (!released.ok || !current()) return managedError(404, "resource_denied");
      if (!result) throw new ManagedReadFailure(404);
      return result.ok
        ? Response.json(
            { ok: true, ...result.value },
            { status: result.value.written ? 201 : 200, headers: { "Cache-Control": "no-store" } },
          )
        : managedError(result.status, "resource_denied");
    }
    if (input.resource.operation === "memory.write") {
      // Preserve the existing Agent-only writer predicate; never accept a body author.
      const note = cleanNote(body);
      const prepared = await prepare();
      if (!caller.agent) return managedError(403, "memory_requires_agent");
      if (!note.ok) return managedError(400, "invalid_note");
      let result: NoteResult | ClaimRefusal | undefined;
      prepared.commit(() => {
        result =
          caller.agent && this.agents.find(caller.agent)?.librarian
            ? { ok: false, status: 403, reason: "librarian_write_denied" }
            : this.#writeNote(caller, note.note);
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result) return managedError(404, "resource_denied");
      return result.ok
        ? Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } })
        : managedError(result.status, "resource_denied");
    }
    if (["skill-files.upload", "skill.publish"].includes(input.resource.operation ?? "")) {
      const admitted = await authorityRequest(async () => await org.issueMutationPermit(input));
      if (!admitted.ok || !current()) throw new ManagedReadFailure(404);
      const guardedPrepare = async () => {
        const prepared = await prepare();
        return {
          commit: (write: () => void) =>
            prepared.commit(() => {
              if (caller.agent && this.agents.find(caller.agent)?.librarian) throw new ManagedReadFailure(404);
              write();
            }),
        };
      };
      if (input.resource.operation === "skill-files.upload") {
        if (!Array.isArray(body.chunks) || body.chunks.length === 0) return managedError(400, "invalid_skill_chunks");
        const decoded: UploadedChunk[] = [];
        let transferred = 0;
        for (const chunk of body.chunks) {
          if (typeof chunk?.data !== "string") return managedError(400, "invalid_skill_chunks");
          transferred += chunk.data.length;
          if (transferred > Math.ceil(SKILL_TRANSFER_BYTES / 3) * 4) return managedError(413, "skill_transfer_limit");
          const data = fromBase64(chunk.data);
          if (!data) return managedError(400, "invalid_skill_chunks");
          decoded.push({ digest: chunk.digest, size: chunk.size, index: chunk.index, data });
        }
        const preparedBytes = await this.skills.prepareUpload(decoded);
        if (!preparedBytes.ok) return managedError(preparedBytes.status, "invalid_skill_chunks");
        // Bind the final one-use receipt to this exact batch of bytes, not merely
        // to the upload endpoint. No credential material enters this fingerprint.
        const batch = await sha256Hex(
          new TextEncoder().encode(
            JSON.stringify(
              decoded.map((chunk) => ({
                digest: chunk.digest,
                size: chunk.size,
                index: chunk.index,
                data: toBase64(chunk.data),
              })),
            ),
          ),
        );
        input = { ...input, resource: { ...input.resource, targetId: `skill-files/${batch}` } };
        const prepared = await guardedPrepare();
        let result: SkillResult<{ complete: string[] }> | undefined;
        prepared.commit(() => {
          result = preparedBytes.value.commit();
          if (!result.ok) outcome = "local_restriction_denied";
        });
        if (!result) throw new ManagedReadFailure(404);
        return result.ok
          ? Response.json(result.value, { headers: { "Cache-Control": "no-store" } })
          : managedError(result.status, "resource_denied");
      }
      if (!Array.isArray(body.files)) return managedError(400, "invalid_skill_manifest");
      const result = await this.skills.publish(
        caller,
        (input.resource.targetId ?? "").slice("skills/".length),
        body.files as SkillEntry[],
        guardedPrepare,
        (value) => {
          if (!value.ok) outcome = "local_restriction_denied";
        },
      );
      // Publication metadata is content: reauthorize its release independently.
      const released = await enforcement.check({ ...input, action: "channel.update.read" });
      if (!released.ok || !current()) throw new ManagedReadFailure(404);
      if (!result.ok && result.missing)
        return Response.json(
          { ok: false, reason: "missing_skill_files", missing: result.missing },
          { status: result.status, headers: { "Cache-Control": "no-store" } },
        );
      return result.ok
        ? Response.json(result.value, {
            status: result.value.published ? 201 : 200,
            headers: { "Cache-Control": "no-store" },
          })
        : managedError(result.status, "resource_denied");
    }
    if (input.resource.operation === "artifact.publish") {
      // Admission precedes payload validation/preparation, so even malformed
      // publications from nonmembers receive the same denial. This permit is
      // deliberately not installed or used: hashing precedes a fresh commit permit.
      const admitted = await authorityRequest(async () => await org.issueMutationPermit(input));
      if (!admitted.ok || !current()) throw new ManagedReadFailure(404);
      const name = input.resource.targetId?.slice("artifacts/".length) ?? "";
      const checked = checkArtifact(name, body);
      if (!checked.ok) return managedError(400, "invalid_artifact");
      const result = await this.artifacts.publish(
        { person: caller.person, ...(caller.agent ? { agent: caller.agent } : {}) },
        name,
        checked.publish,
        async () => {
          const prepared = await prepare();
          return {
            commit: (write: () => void) =>
              prepared.commit(() => {
                if (caller.agent && this.agents.find(caller.agent)?.librarian) throw new ManagedReadFailure(404);
                write();
              }),
          };
        },
        (result) => {
          if (!result.ok) outcome = "local_restriction_denied";
        },
      );
      return result.ok
        ? Response.json(result.value, {
            status: result.value.published ? 201 : 200,
            headers: { "Cache-Control": "no-store" },
          })
        : managedError(result.status, "resource_denied");
    }
    if (input.resource.operation === "artifact.delete") {
      if (caller.agent) return managedError(403, "artifact_delete_requires_person");
      const prepared = await prepare();
      let result: ReturnType<Artifacts["delete"]> | undefined;
      prepared.commit(() => {
        result = this.artifacts.delete(caller.person, input.resource.targetId?.slice("artifacts/".length) ?? "");
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result) return managedError(404, "resource_denied");
      return result.ok
        ? Response.json({ ok: true, ...result.value }, { headers: { "Cache-Control": "no-store" } })
        : managedError(result.status, "resource_denied");
    }
    if (path === "/api/directives") {
      if (caller.agent || !isAgentId(body.to)) return managedError(403, "directive_denied");
      const to = body.to;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_DIRECTIVE_LENGTH) return managedError(400, "invalid_directive");
      const prepared = await prepare();
      let result: DirectiveResult | undefined;
      prepared.commit(() => {
        const targetExecutionId = this.managedAssociation(to)?.executionId;
        if (verified.kind !== "person" || !targetExecutionId || !input.credentialExpiresAt)
          throw new ManagedReadFailure(404);
        const now = Date.now();
        const provenance = new ManagedEffectProvenances(this.ctx.storage.sql);
        provenance.pruneDirectiveQueues(input.resource.id, input.generation, now);
        result = this.directives.send({ person: caller.person }, to, text, (event) => {
          provenance.record(
            {
              id: event.id,
              actor: verified,
              credentialExpiresAt: input.credentialExpiresAt as number,
              workspace: input.resource.id,
              generation: input.generation,
              targetExecutionId,
              action: input.action,
              resource: input.resource,
              requestId: input.requestId,
              createdAt: now,
              expiresAt: Math.min(input.credentialExpiresAt as number, now + MANAGED_OUTCOME_TTL_MS),
            },
            now,
          );
        });
      });
      if (!result) return managedError(404, "resource_denied");
      return Response.json(result, {
        status: result.ok ? 201 : result.status,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (path === "/api/updates") {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_UPDATE_LENGTH) return managedError(400, "invalid_update");
      const task = body.task;
      if (task !== undefined && !(typeof task === "number" && Number.isSafeInteger(task) && task > 0))
        return managedError(400, "invalid_task");
      const to = Array.isArray(body.to) && body.to.every(isAgentId) ? [...new Set(body.to)] : undefined;
      if (body.to !== undefined && (!to || to.length < 1 || to.length > MAX_ADDRESSEES))
        return managedError(400, "invalid_addressees");
      const prepared = await prepare();
      let answer: ReturnType<Channel["postUpdate"]> | undefined;
      let retry = 0;
      prepared.commit(() => {
        const executionId = caller?.agent ? this.managedAssociation(caller.agent)?.executionId : undefined;
        retry = new ManagedUpdateBudgets(this.ctx.storage.sql).consume(executionId);
        if (!retry && caller)
          answer = this.#postUpdate(caller, text, task as number | undefined, to, (event) => {
            // Who wrote it, from the verified subject only: never the body, the login or the Event.
            new ManagedUpdateSources(this.ctx.storage.sql).record(event.id, input.resource.id, verified);
            // Pin potential recipients at the original permitted commit. Relay still
            // decides relevance later; this evidence never admits a delivery itself.
            // Execution sources remain suppressed until their credential-generation
            // continuation is wired. Never substitute their sponsor as the sender.
            if (verified.kind !== "person" || !input.credentialExpiresAt) return;
            const now = Date.now();
            const provenance = new ManagedEffectProvenances(this.ctx.storage.sql);
            for (const target of this.agents.live()) {
              if (to !== undefined && !to.includes(target.id)) continue;
              const association = this.managedAssociation(target.id);
              if (association?.active !== 1 || association.organizationId !== input.resource.organizationId) continue;
              provenance.record(
                {
                  id: `${event.id}:${association.executionId}`,
                  actor: verified,
                  credentialExpiresAt: input.credentialExpiresAt,
                  workspace: input.resource.id,
                  generation: input.generation,
                  targetExecutionId: association.executionId,
                  action: input.action,
                  resource: input.resource,
                  requestId: input.requestId,
                  createdAt: now,
                  expiresAt: Math.min(input.credentialExpiresAt, now + MANAGED_OUTCOME_TTL_MS),
                },
                now,
              );
            }
          });
        if (retry || !answer?.ok) outcome = retry ? "update_budget_exhausted" : "local_restriction_denied";
      });
      if (retry)
        return Response.json(
          { ok: false, reason: "update_budget_exhausted" },
          {
            status: 429,
            headers: { "Retry-After": String(retry), "Cache-Control": "no-store" },
          },
        );
      if (!answer) return managedError(404, "resource_denied");
      return Response.json(answer, {
        status: answer.ok ? 201 : answer.status,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (input.resource.operation === "agent.register") {
      if (caller.agent || verified.kind !== "person") return managedError(404, "resource_denied");
      const intent = body.managed ?? { principalId: body.principalId, workspaceId: body.workspaceId };
      const parsed = parseRegister(body);
      if (!parsed.ok) return managedError(400, "invalid_registration");
      if (!input.resource.channel) return managedError(404, "resource_denied");
      this.access.setRepo(input.resource.channel);
      return this.registerManagedAgent(request, parsed.value, intent);
    }
    // All managed roster outcomes cross this allowlist and release boundary.
    const releaseRoster = async (
      result: RosterResult,
      endedIdentity?: Pick<SafeAgent, "principalId" | "executionId" | "ownerPersonId">,
    ): Promise<Response> => {
      if (!result.ok) return managedError(result.status, "resource_denied");
      const association = this.managedAssociation(result.agent.id);
      const read = endedIdentity
        ? undefined
        : await enforcement.check({
            ...input,
            action: "agent.view",
            targetExecutionId: association?.executionId,
          });
      const identity = endedIdentity ?? (read?.ok ? read.value.target : undefined);
      if (
        !identity ||
        (!endedIdentity && (association?.active !== 1 || identity.executionId !== association.executionId))
      )
        return managedError(404, "resource_denied");
      // End intentionally terminates target enrollment. Its admitted identity is
      // immutable; current actor authority and binding must still hold at release.
      // Read authorization rejects mutation actions; request a fresh receipt,
      // used only for revalidation and never installed or consumed locally.
      const released = await enforcement.revalidate(read?.ok ? read.policyRevision : undefined, () =>
        org.issueMutationPermit(input),
      );
      if (!released.ok || !current())
        return managedError(!released.ok && released.status === 503 ? 503 : 404, "resource_denied");
      if (Date.now() >= released.value.expiresAt || (read?.ok && Date.now() >= read.value.deadline))
        return managedError(404, "resource_denied");
      const latest = this.managedAssociation(result.agent.id);
      if (latest?.executionId !== identity.executionId || latest.active !== (endedIdentity ? 0 : 1))
        return managedError(404, "resource_denied");
      return Response.json(
        { ok: true, agent: safeAgent(result.agent, identity) },
        { headers: { "Cache-Control": "no-store" } },
      );
    };
    if (input.resource.operation === "agent.heartbeat") {
      if (verified.kind !== "execution") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1 || assoc.executionId !== verified.executionId)
        return managedError(404, "resource_denied");
      const { presence } = body;
      if (presence !== "live" && presence !== "idle") return managedError(400, "invalid_presence");
      const prepared = await prepare();
      let heartbeatResult: RosterResult | undefined;
      const before = this.agents.find(agentId)?.presence;
      prepared.commit(() => {
        this.ctx.storage.sql.exec(
          "UPDATE agents SET presence = ?, last_seen_at = ? WHERE id = ?",
          presence,
          Date.now(),
          agentId,
        );
        const agent = this.agents.find(agentId);
        if (!agent) throw new ManagedReadFailure(404);
        heartbeatResult = { ok: true, agent };
      });
      this.managedPump?.markAgent(agentId, before !== presence);
      await authorityRequest(() => org.touchRegisteredExecution(assoc.executionId, agentId));
      if (!heartbeatResult?.ok) return managedError(400, "resource_denied");
      return releaseRoster(heartbeatResult);
    }
    if (input.resource.operation === "agent.end") {
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1 || this.agents.find(agentId)?.presence === "gone")
        return managedError(404, "resource_denied");
      const isOwnExecution = verified.kind === "execution" && assoc.executionId === verified.executionId;
      const isOwnerPerson =
        verified.kind === "person" &&
        (await authorityRequest(() => org.registeredExecutionOwnedBy(assoc.executionId, verified.personId)));
      if (!isOwnExecution && !isOwnerPerson) return managedError(404, "resource_denied");
      // A run may end itself without the right to view agents (OD-34): its answer names no agent.
      let endIdentity: Pick<SafeAgent, "principalId" | "executionId" | "ownerPersonId"> | undefined;
      if (!isOwnExecution) {
        const read = await enforcement.check({ ...input, action: "agent.view", targetExecutionId: assoc.executionId });
        if (!read.ok || !read.value.target) return managedError(404, "resource_denied");
        endIdentity = read.value.target;
      }
      const prepared = await prepare();
      let endResult: RosterResult | undefined;
      prepared.commit(() => {
        // The run may have ended, or a new one begun, while the checks above were waited for.
        const now = this.managedAssociation(agentId);
        if (now?.active !== 1 || now.executionId !== assoc.executionId) throw new ManagedReadFailure(404);
        this.ctx.storage.sql.exec(
          "UPDATE agents SET presence = 'gone', last_seen_at = ? WHERE id = ?",
          Date.now(),
          agentId,
        );
        this.append({
          type: "session.end",
          actor: { kind: "agent", agentId },
          capture: null,
          payload: { reason: "exit", ...(typeof body.detail === "string" ? { detail: body.detail.slice(0, 40) } : {}) },
        });
        // Its open Claims turn Stale with it (OD-30).
        this.staleClaims.presenceChanged(agentId, "gone");
        const agent = this.agents.find(agentId);
        if (!agent) throw new ManagedReadFailure(404);
        endResult = { ok: true, agent };
      });
      if (!(await this.endManagedAssociation(agentId))) return managedError(503, "authority_unavailable");
      if (!endResult?.ok) return managedError(400, "resource_denied");
      // The caller has just ended its own credential, so nothing can be checked with it again. It
      // learns only that its own commit happened.
      if (isOwnExecution) return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      return releaseRoster(endResult, endIdentity);
    }
    if (input.resource.operation === "agent.proxy-mode") {
      if (verified.kind !== "person") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1) return managedError(404, "resource_denied");
      const owned = await authorityRequest(() => org.registeredExecutionOwnedBy(assoc.executionId, verified.personId));
      if (!owned) return managedError(404, "resource_denied");
      if (!isProxyMode(body.mode)) return managedError(400, "invalid_proxy_mode");
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        result = this.agents.setProxyMode(
          caller.person,
          agentId,
          body.mode as import("../../shared/src/domain").ProxyMode,
        );
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    if (input.resource.operation === "agent.nickname") {
      if (verified.kind !== "person") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1) return managedError(404, "resource_denied");
      const owned = await authorityRequest(() => org.registeredExecutionOwnedBy(assoc.executionId, verified.personId));
      if (!owned) return managedError(404, "resource_denied");
      const nickname = parseNickname(body.nickname);
      if (nickname === false || nickname === undefined || (typeof body.nickname === "string" && nickname === null))
        return managedError(400, "invalid_nickname");
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        result = this.agents.rename(agentId, nickname, {
          actor: { kind: "person", person: caller.person },
          capture: null,
        });
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    if (input.resource.operation === "agent.model") {
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1) return managedError(404, "resource_denied");
      const isOwnExecution = verified.kind === "execution" && assoc.executionId === verified.executionId;
      const isOwnerPerson =
        verified.kind === "person" &&
        (await authorityRequest(() => org.registeredExecutionOwnedBy(assoc.executionId, verified.personId)));
      if (!isOwnExecution && !isOwnerPerson) return managedError(404, "resource_denied");
      const model = parseModelField(body.model, MAX_MODEL_LENGTH);
      const effort = parseModelField(body.effort, MAX_EFFORT_LENGTH);
      if (model === false || model === undefined || effort === false) return managedError(400, "invalid_model");
      const via = body.via === "proxy" ? "proxy" : null;
      const cleanEffort = effort === undefined ? null : effort;
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        result = this.agents.setModel(caller.person, agentId, model, cleanEffort, via);
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    if (input.resource.operation === "agent.approval") {
      if (verified.kind !== "execution") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1 || assoc.executionId !== verified.executionId)
        return managedError(404, "resource_denied");
      const approval = cleanApproval(body.approval);
      if (approval === undefined) return managedError(400, "invalid_approval");
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        result = this.agents.setApproval(caller.person, agentId, approval);
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    if (input.resource.operation === "agent.approval.deny") {
      if (verified.kind !== "person") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1) return managedError(404, "resource_denied");
      const deny = cleanDeny(body);
      if (deny === undefined) return managedError(400, "invalid_deny");
      const agent = this.agents.find(agentId);
      if (!agent?.host) return managedError(404, "resource_denied");
      // Only a lookup hint: Organization resolves the trusted enrollment.
      // Rebind the OUTER input captured by prepare(), not a preliminary copy.
      const targetHost = agent.host;
      input = {
        ...input,
        targetExecutionId: assoc.executionId,
        resource: { ...input.resource, hostId: targetHost },
      };
      const target = await authorityRequest(
        async () => await org.authorizeChannelRead({ ...input, action: "agent.view" }),
      );
      if (!target.ok) return managedError(target.status === 503 ? 503 : 404, "resource_denied");
      if (target.value.target?.executionId !== assoc.executionId || !current())
        return managedError(404, "resource_denied");
      input = { ...input, resource: { ...input.resource, ownerPersonId: target.value.target.ownerPersonId } };
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        const live = this.managedAssociation(agentId);
        if (
          live?.active !== 1 ||
          live.executionId !== assoc.executionId ||
          this.agents.find(agentId)?.host !== targetHost ||
          this.agents.find(agentId)?.person !== agent.person
        )
          throw new ManagedReadFailure(404);
        result = this.agents.denyApproval(
          caller.person,
          agentId,
          deny,
          () =>
            this.interruptTo(agentId, {
              type: "approval.deny",
              agent: agentId,
              id: deny.id,
              person: caller.person,
              ...(deny.message === undefined ? {} : { message: deny.message }),
            }),
          agent.person,
        );
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    if (input.resource.operation === "agent.role") {
      if (verified.kind !== "person") return managedError(404, "resource_denied");
      const agentId = input.resource.targetId as AgentId;
      const assoc = this.managedAssociation(agentId);
      if (assoc?.active !== 1) return managedError(404, "resource_denied");
      const role = request.method === "DELETE" ? null : body.role;
      if (request.method === "PUT" && !isAgentRole(role)) return managedError(400, "invalid_role");
      const prepared = await prepare();
      let result: RosterResult | undefined;
      prepared.commit(() => {
        result = this.agents.setRole(
          caller.person,
          agentId,
          role as import("../../shared/src/domain").AgentRole | null,
        );
        if (!result.ok) outcome = "local_restriction_denied";
      });
      if (!result?.ok) return managedError(result?.status ?? 400, "resource_denied");
      return releaseRoster(result);
    }
    const admitted = await enforcement.check({ ...input, action: "task.read" });
    if (!admitted.ok || !current()) return managedError(404, "resource_denied");

    const number = Number(input.resource.targetId);
    const mutation = {
      prepare,
      prepareIntent: () => prepare(true),
      externalOutcome: (pr: { number: number; url: string } | null) => {
        this.ctx.storage.transactionSync(() => {
          appendManagedOutcome(this.ctx.storage.sql, "managed_external_outcomes", input.requestId, {
            actor: verified,
            requestId: input.requestId,
            action: input.action,
            resource: input.resource,
            policyRevision: intentRevision,
            outcome: pr ? "pr_created" : "pr_failed",
            pr: pr?.number,
            at: Date.now(),
          });
          this.#queueManagedOutcomes();
        });
        this.ctx.waitUntil(this.alarms.arm());
      },
    };
    let result: ClaimResult;
    if (input.resource.operation === "task.claim") {
      if (body.for !== undefined && !isAgentId(body.for)) return managedError(400, "invalid_agent");
      result = await this.claims.claim(caller, number, body.for as AgentId | undefined, mutation);
    } else if (input.resource.operation === "task.release")
      result = await this.claims.release(caller, number, mutation);
    else if (input.resource.operation === "task.branch") {
      if (typeof body.branch !== "string" || body.branch.length > 255) return managedError(400, "invalid_branch");
      result = await this.branches.record(caller, number, body.branch, mutation);
    } else if (input.resource.operation === "task.finish") {
      if (
        body.summary !== undefined &&
        (typeof body.summary !== "string" || body.summary.length > MAX_FINISH_SUMMARY_LENGTH)
      )
        return managedError(400, "invalid_summary");
      result = await this.branches.finish(caller, number, body.summary as string | undefined, mutation);
    } else if (input.resource.operation === "task.takeover") {
      const to = body.to;
      if (caller.agent || !to || typeof to !== "object") return managedError(403, "takeover_denied");
      const holder = to as Partial<Holder>;
      if (holder.kind === "person" && "person" in holder && holder.person === caller.person)
        result = await this.staleClaims.takeover(caller, number, { kind: "person", person: caller.person }, mutation);
      else if (holder.kind === "agent" && "agentId" in holder && isAgentId(holder.agentId))
        result = await this.staleClaims.takeover(caller, number, { kind: "agent", agentId: holder.agentId }, mutation);
      else return managedError(400, "invalid_holder");
    } else
      result = await this.claims.completeStep(
        caller,
        number,
        Number(input.resource.operation?.split("/")[1]),
        mutation,
      );
    const released = await enforcement.check({ ...input, action: "task.read" });
    if (!released.ok || !current()) return managedError(404, "resource_denied");
    return Response.json(result, { status: result.ok ? 200 : result.status, headers: { "Cache-Control": "no-store" } });
  }

  #managedCaller(actor: MutationPermit["actor"], login: string | null): Caller | undefined {
    if (actor.kind === "person") return login ? { person: login } : undefined;
    const row = this.ctx.storage.sql
      .exec<{ agent: AgentId }>(
        "SELECT agent FROM m1_agent_executions WHERE executionId=? AND active=1",
        actor.executionId,
      )
      .toArray()[0];
    const agent = row ? this.agents.find(row.agent) : null;
    return agent ? { person: agent.person, agent: agent.id } : undefined;
  }

  /** Bare legacy RPCs carry no managed actor and must never authorize linked content. */
  private requireLegacyAccess(): void {
    if (this.managedClosed()) throw new Error("managed_actor_required");
  }

  async bindingOwner(repo: string, person: PersonName, githubId: string, failUnavailable = false): Promise<boolean> {
    this.access.setRepo(repo);
    const result = await this.isOwner(person, false);
    if (!result.ok) {
      if (failUnavailable) throw new AuthorityUnavailable();
      return false;
    }
    if (!result.owner) return false;
    // Bind the fresh permission proof to the numeric native identity, including after login recycling.
    const reader = readerFor(this.env, repo);
    if (!reader) {
      if (failUnavailable) throw new AuthorityUnavailable();
      return false;
    }
    try {
      const response = await reader.call(`/repos/${repo}/collaborators/${encodeURIComponent(person)}/permission`);
      if (!response.ok) {
        await response.body?.cancel();
        if (failUnavailable && ![401, 403, 404].includes(response.status)) throw new AuthorityUnavailable();
        return false;
      }
      const proof = (await response.json()) as { user?: { id?: number }; permission?: string; role_name?: string };
      return (
        Number.isSafeInteger(proof.user?.id) &&
        String(proof.user?.id) === githubId &&
        (proof.permission === "admin" || proof.role_name === "admin")
      );
    } catch {
      if (failUnavailable) throw new AuthorityUnavailable();
      return false;
    }
  }

  /** Keep recoverable storage failures inside the owning DO, rather than throwing over RPC. */
  transitionBinding(
    phase: "prepare" | "finish",
    workspace: string,
    operation: string,
    generation: number,
    unlink: boolean,
  ): { ok: true; accepted: boolean } | { ok: false } {
    try {
      if (phase !== "prepare" && phase !== "finish") return { ok: false };
      const accepted =
        phase === "prepare"
          ? this.prepareBinding(workspace, operation, generation, unlink)
          : this.finishBinding(workspace, operation, generation, unlink);
      return { ok: true, accepted };
    } catch {
      return { ok: false };
    }
  }

  /** Server-only CAS; operation evidence and fence commit in the same local transaction. */
  prepareBinding(workspace: string, operation: string, expectedGeneration: number, unlink = false): boolean {
    if (
      !workspace ||
      !operation ||
      !Number.isSafeInteger(expectedGeneration) ||
      expectedGeneration < 0 ||
      expectedGeneration >= Number.MAX_SAFE_INTEGER
    )
      return false;
    const accepted = this.ctx.storage.transactionSync(() => {
      const old = this.bindingState();
      if (old.version !== 1) return false;
      if (old.operation === operation) {
        if (
          old.workspace === workspace &&
          old.generation === expectedGeneration + 1 &&
          (old.state === (unlink ? "pending_unlink" : "pending") || (!unlink && old.state === "linked"))
        )
          return old;
        return false;
      }
      if (
        old.generation !== expectedGeneration ||
        (unlink ? old.state !== "linked" || old.workspace !== workspace : this.managedClosed())
      )
        return false;
      this.ctx.storage.sql.exec(
        "UPDATE m1_binding SET generation=generation+1,workspace=?,operation=?,state=? WHERE id=1",
        workspace,
        operation,
        unlink ? "pending_unlink" : "pending",
      );
      this.ctx.storage.sql.exec(
        "INSERT INTO m1_binding_outbox VALUES(?,?,?)",
        operation,
        expectedGeneration + 1,
        JSON.stringify({ workspace, outcome: "pending" }),
      );
      return {
        ...old,
        generation: expectedGeneration + 1,
        workspace,
        operation,
        state: unlink ? "pending_unlink" : "pending",
      };
    });
    if (accepted) {
      this.managedHistoryAdapter?.invalidate();
      this.frameQueues?.clearAll();
      this.managedPump?.clear();
      if (this.binding.state === "linked") {
        // Command text a linked Channel took in is not for the legacy reads an unlink opens again.
        this.recentLocal?.clear();
        new ManagedEffectProvenances(this.ctx.storage.sql).clear();
        this.directives.cancelPending();
        this.relay.cancelPending();
      }
      this.binding = accepted;
      // Resolve outstanding reads before closing their transports. Their completion
      // checks below discard data captured before the pending transition.
      for (const read of this.transcriptReads.values()) read.answer("");
      for (const read of this.terminalReads.values()) read.answer("");
      for (const read of this.historyReads.values()) read.answer(null);
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1008, "Channel binding changed; managed access is closed.");
        } catch {
          /* Already closed. */
        }
      }
    }
    return accepted !== false;
  }

  /** Finalization follows the Organization commit; RPC is server-only. */
  finishBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean {
    const accepted = this.ctx.storage.transactionSync(() => {
      const old = this.bindingState();
      if (old.version !== 1 || old.generation !== generation) return false;
      const evidence = this.ctx.storage.sql
        .exec<{ body: string }>(
          "SELECT body FROM m1_binding_outbox WHERE operation=? AND generation=?",
          operation,
          generation,
        )
        .toArray()[0];
      if (!evidence) return false;
      const outcome = JSON.parse(evidence.body) as { workspace: string; outcome: string };
      if (outcome.workspace !== workspace) return false;
      if (outcome.outcome === (unlink ? "unlinked" : "linked")) {
        const same = unlink
          ? old.state === "unlinked" && old.workspace === null && old.operation === null
          : old.state === "linked" && old.operation === operation && old.workspace === workspace;
        return same ? old : false;
      }
      if (
        old.workspace !== workspace ||
        old.operation !== operation ||
        old.state !== (unlink ? "pending_unlink" : "pending")
      )
        return false;
      this.ctx.storage.sql.exec(
        "UPDATE m1_binding SET workspace=?,operation=?,state=? WHERE id=1",
        unlink ? null : workspace,
        unlink ? null : operation,
        unlink ? "unlinked" : "linked",
      );
      // A linked Channel's managed schema exists from the link commit on, so later
      // managed reads, cleanups and cancellations never change the schema (R14).
      if (!unlink) ManagedEffectProvenances.createTable(this.ctx.storage.sql);
      this.ctx.storage.sql.exec(
        "UPDATE m1_binding_outbox SET body=? WHERE operation=?",
        JSON.stringify({ workspace, outcome: unlink ? "unlinked" : "linked" }),
        operation,
      );
      return {
        ...old,
        workspace: unlink ? null : workspace,
        operation: unlink ? null : operation,
        state: unlink ? "unlinked" : "linked",
      };
    });
    if (accepted) {
      this.managedHistoryAdapter?.invalidate();
      this.frameQueues?.clearAll();
      this.binding = accepted;
    }
    return accepted !== false;
  }

  /**
   * Admits a call to the Channel of `repo` (ADR 0007): a live Agent token, and a
   * Person with write access to the repo, checked with GitHub at most every few
   * minutes. `fresh` asks GitHub now, as sign-in does.
   */
  async admit(
    repo: string,
    credential: Credential,
    dev: boolean,
    fresh = false,
  ): Promise<AdmitResult & { generation?: number }> {
    if (this.managedClosed()) return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    const generation = this.bindingState().generation;
    this.access.setRepo(repo);
    const admitted = await this.access.admit(credential, dev, fresh);
    // GitHub admission may yield while a pending binding closes this Channel.
    if (this.managedClosed() || this.bindingState().generation !== generation)
      return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    return admitted.ok ? { ...admitted, generation } : admitted;
  }

  /**
   * While streams are open, re-checks their Persons' access every few minutes, so
   * someone removed from the repo stops seeing the Channel even without a new call.
   */
  private async recheckMembers(): Promise<void> {
    // A deadline left from before the link: managed sockets answer to their lease, not to GitHub.
    if (this.managedClosed()) return;
    const persons = new Set(this.ctx.getWebSockets().flatMap((ws) => this.socketIdentityTags(ws).slice(0, 1)));
    await this.access.recheck(persons);
    await this.watchMembers();
  }

  private async watchMembers(): Promise<void> {
    const open = this.ctx.getWebSockets().length > 0;
    if (!open) await this.alarms.set("members", null);
    else if (this.alarms.deadline("members") === null) await this.alarms.set("members", Date.now() + MEMBERSHIP_TTL_MS);
  }

  /** Closes every WebSocket carrying `tag`: a Person's, or an Agent's (`agentTag`). */
  private closeSockets(tag: string, code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets(tag)) {
      try {
        ws.close(code, reason);
      } catch {
        // Already closed.
      }
    }
  }

  listTasks(): Promise<TaskResult<Task[]>> {
    this.requireLegacyAccess();
    return this.tasks.list();
  }

  getTask(number: TaskNumber): Promise<TaskResult<Task>> {
    this.requireLegacyAccess();
    return this.tasks.get(number);
  }

  /** A Person creating a Task, which creates its GitHub Issue first. */
  createTask(name: PersonName, task: NewTask): Promise<TaskResult<Task>> {
    this.requireLegacyAccess();
    this.#joinPerson(name);
    return this.tasks.create(name, task);
  }

  /** Claims a Task for the caller, or, for a Person, for one of their own Agents. */
  claimTask(caller: Caller, number: TaskNumber, forAgent?: AgentId): Promise<ClaimResult> {
    this.requireLegacyAccess();
    this.#joinPerson(caller.person);
    return this.claims.claim(caller, number, forAgent);
  }

  releaseTask(caller: Caller, number: TaskNumber): Promise<ClaimResult> {
    this.requireLegacyAccess();
    return this.claims.release(caller, number);
  }

  completeStep(caller: Caller, number: TaskNumber, index: number): Promise<ClaimResult> {
    this.requireLegacyAccess();
    return this.claims.completeStep(caller, number, index);
  }

  /** The holder's wrapper reporting the Task branch it created (ADR 0006). */
  recordBranch(caller: Caller, number: TaskNumber, branch: string): Promise<ClaimResult> {
    this.requireLegacyAccess();
    return this.branches.record(caller, number, branch);
  }

  /** The holder finishing a Task: a pull request that closes the Issue, and the Task goes to review. */
  finishTask(caller: Caller, number: TaskNumber, summary?: string): Promise<ClaimResult> {
    this.requireLegacyAccess();
    return this.branches.finish(caller, number, summary);
  }

  /** A verified GitHub `push` or `pull_request` delivery, recorded once per delivery ID. */
  gitHubCodeWebhook(repo: string, delivery: string, change: CodeChange): Promise<CodeEventResult> {
    if (this.managedClosed()) {
      if (!this.env.CHANNEL.idFromName(repo).equals(this.ctx.id))
        return Promise.resolve({ ok: false, status: 503, reason: "resource_denied" });
      this.access.setRepo(repo);
      return this.#managedCodeWebhook(delivery, change);
    }
    this.access.setRepo(repo);
    return this.branches.codeEvent(delivery, change);
  }

  async #managedCodeWebhook(delivery: string, change: CodeChange): Promise<CodeEventResult> {
    try {
      const admitted = await this.#prepareIntegration(`delivery:${delivery}`, "github.code");
      admitted.commit(() => {});
      const result = await this.branches.codeEvent(delivery, change, {
        prepare: () => this.#prepareIntegration(`delivery:${delivery}`, "github.code"),
      });
      return result.ok
        ? { ok: true, event: null }
        : { ok: false, status: 503, reason: "managed_integration_unavailable" };
    } catch {
      return { ok: false, status: 503, reason: "managed_integration_unavailable" };
    }
  }

  /** A Person moving a Stale Claim to themselves or one of their own Agents (ADR 0002). */
  takeoverTask(caller: Caller, number: TaskNumber, to: Holder): Promise<ClaimResult> {
    this.requireLegacyAccess();
    this.#joinPerson(caller.person);
    return this.staleClaims.takeover(caller, number, to);
  }

  /** An Agent reporting one call to a Switchboard tool, recorded with the Tool Capture. */
  recordToolCall(
    caller: Caller,
    call: EventPayloads["tool.call"],
    task?: TaskNumber,
  ): { ok: true; event: ChannelEvent } | ClaimRefusal {
    this.requireLegacyAccess();
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    if (who.acting.actor.kind !== "agent") {
      return { ok: false, status: 400, reason: "Only an Agent reports tool calls." };
    }
    const event = this.append({
      type: "tool.call",
      actor: who.acting.actor,
      capture: "tool",
      payload: call,
      ...(task === undefined ? {} : { task }),
    });
    return { ok: true, event };
  }

  /** A verified GitHub webhook delivery, reduced to the Issues it touched. */
  gitHubWebhook(repo: string, change: WebhookChange): Promise<TaskResult<null>> {
    if (this.managedClosed()) {
      if (!this.env.CHANNEL.idFromName(repo).equals(this.ctx.id))
        return Promise.resolve({ ok: false, status: 404, reason: "resource_denied" });
    }
    this.access.setRepo(repo);
    if (this.managedClosed()) return this.#managedMirrorWebhook(change);
    return this.tasks.webhook(change);
  }

  async #managedMirrorWebhook(change: WebhookChange): Promise<TaskResult<null>> {
    try {
      const admitted = await this.#prepareIntegration("webhook", "github.mirror");
      admitted.commit(() => {});
      const result = await this.tasks.webhook(change);
      return result.ok ? result : { ok: false, status: 503, reason: "managed_integration_unavailable" };
    } catch (error) {
      return {
        ok: false,
        status: error instanceof ManagedReadFailure ? 404 : 503,
        reason: "managed_integration_unavailable",
      };
    }
  }

  /** Every Agent the Channel has seen, most recently seen first. */
  listAgents(includeGone = false): Agent[] {
    this.requireLegacyAccess();
    return this.agents.list(includeGone);
  }

  /** Only association IDs enter Channel storage. Managed content stays closed until P3. */
  async registerManagedAgent(request: Request, registration: RegisterAgentRequest, intent: unknown): Promise<Response> {
    const deny = (status: number) =>
      Response.json(
        { ok: false, reason: "Managed registration denied." },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    const previous = this.managedRegistration;
    let release!: () => void;
    this.managedRegistration = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (!intent || typeof intent !== "object" || Array.isArray(intent)) return deny(400);
      const fields = intent as Record<string, unknown>;
      if (
        Object.keys(fields).some((k) => k !== "principalId" && k !== "workspaceId") ||
        typeof fields.principalId !== "string" ||
        typeof fields.workspaceId !== "string"
      )
        return deny(400);
      const actor = await readNativeActor(request, new URL(request.url), this.env);
      if (!actor) return deny(401);
      const organizationId = workspaceParent(fields.workspaceId);
      const channel = this.access.repo();
      const generation = this.binding.generation;
      // A finalized link retains its operation ID for binding replay evidence.
      // The state distinguishes it from pending transitions.
      if (
        !organizationId ||
        !channel ||
        this.binding.version !== 1 ||
        this.binding.state !== "linked" ||
        this.binding.operation === null ||
        this.binding.workspace !== fields.workspaceId
      )
        return deny(403);
      const org = this.env.ORGANIZATION.getByName(organizationId);
      const workspace = await authorityRequest(async () => await org.workspace(actor, fields.workspaceId as string));
      if (!workspace || workspace.channel !== channel) return deny(403);
      // Login is read only from the same signed native session just authenticated above.
      const person = await this.nativeLogin(request);
      if (!person) return deny(401);
      const id = agentIdFor(person, registration.cli, registration.sessionId);
      if (registration.continues) {
        if (registration.continues === agentIdFor(person, registration.cli, registration.sessionId)) {
          return Response.json(
            { ok: false, status: 409, reason: "A session cannot continue its own Agent." },
            { status: 409, headers: { "Cache-Control": "no-store" } },
          );
        }
        const predecessor = this.agents.find(registration.continues);
        if (!predecessor) {
          return Response.json(
            { ok: false, status: 404, reason: `No Agent ${registration.continues} on this Channel to continue.` },
            { status: 404, headers: { "Cache-Control": "no-store" } },
          );
        }
        const predecessorAssoc = this.managedAssociation(registration.continues);
        if (predecessorAssoc) {
          const owned = await authorityRequest(
            async () => await org.registeredExecutionOwnedBy(predecessorAssoc.executionId, actor.personId),
          );
          if (!owned) {
            const consentCheck = await authorityRequest(
              async () =>
                await org.issueMutationPermit({
                  actor,
                  action: "agent.handoff.cross_owner",
                  generation,
                  requestId: crypto.randomUUID(),
                  targetExecutionId: predecessorAssoc.executionId,
                  resource: {
                    kind: "workspace",
                    organizationId,
                    id: fields.workspaceId as string,
                    channel,
                    targetId: registration.continues,
                    operation: "agent.handoff",
                  },
                }),
            );
            if (!consentCheck.ok) return deny(consentCheck.status === 503 ? 503 : 404);
          }
        }
      }
      const expectedPredecessor = registration.continues
        ? this.managedAssociation(registration.continues)?.executionId
        : undefined;
      const prior = this.managedAssociation(id);
      if (
        prior &&
        !(await authorityRequest(
          async () =>
            await this.env.ORGANIZATION.getByName(prior.organizationId).registeredExecutionOwnedBy(
              prior.executionId,
              actor.personId,
            ),
        ))
      )
        return deny(403);
      const key = request.headers.get("Idempotency-Key");
      if (!key || key.length > 128) return deny(400);
      const canonicalRequest = registrationIntentRequest(registration as unknown as Record<string, unknown>);
      registration = JSON.parse(canonicalRequest) as RegisterAgentRequest;
      const secret = sessionSecret(this.env, devMode(this.env, new URL(request.url)));
      const token = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
      const native = secret && token ? await verifyPayload(secret, token) : null;
      if (!native || typeof native.exp !== "number") return deny(401);
      if (registration.host !== undefined && !this.hosts.find(person, registration.host)) return deny(409);
      const hostId = registration.host === undefined ? null : hostIdFor(person, registration.host);
      const intents = new RegistrationIntents(this.ctx.storage.sql);
      const existing = intents.find(fields.workspaceId, generation, actor.personId, key);
      if (existing) {
        if (existing.payload.request !== canonicalRequest || existing.payload.principalId !== fields.principalId)
          return deny(409);
        await this.#reconcileRegistration(existing.payload.intentId);
        const recovered = intents.get(existing.payload.intentId);
        if (recovered?.state !== "completed") return deny(recovered?.state === "applied" ? 503 : 409);
        const completion = await authorityRequest(
          async () =>
            await org.completeRegistration({
              reservationId: recovered.payload.reservationId,
              intentId: recovered.payload.intentId,
              startPermitId: recovered.payload.startPermitId,
              handoffPermitId: recovered.payload.handoffPermitId,
              executionId: recovered.payload.reservedExecutionId,
              workspaceId: recovered.payload.workspaceId,
              channelId: recovered.payload.channelId,
              generation: recovered.payload.bindingGeneration,
            }),
        );
        if (!completion.ok || this.binding.generation !== generation || this.binding.workspace !== fields.workspaceId)
          return deny(completion.ok ? 404 : completion.status);
        const recorded = this.agents.find(id);
        if (!recorded) return deny(404);
        return Response.json(
          {
            ok: true,
            agent: safeAgent(recorded, {
              principalId: recovered.payload.principalId,
              executionId: recovered.payload.reservedExecutionId,
              ownerPersonId: actor.personId,
            }),
            execution: completion.value.execution,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      const synced = await this.tasks.ensureSynced();
      if (!synced.ok) return deny(503);
      const prepared = await authorityRequest(
        async () =>
          await org.prepareRegistration({
            actor,
            principalId: fields.principalId as string,
            workspaceId: fields.workspaceId as string,
            channelId: channel,
            generation,
            agentId: id,
            hostId,
            requestId: key,
            request: canonicalRequest,
            credentialExpiresAt: (native.exp as number) * 1000,
          }),
      );
      if (!prepared.ok) return deny(prepared.status);
      const { reservation: r, permits: receipts } = prepared.value;
      const startReceipt = receipts.find((p) => p.id === r.startPermitId);
      const handReceipt = receipts.find((p) => p.id === r.handoffPermitId);
      if (!startReceipt || !handReceipt) return deny(503);
      const current = () =>
        this.binding.state === "linked" &&
        this.binding.generation === generation &&
        this.binding.workspace === fields.workspaceId &&
        this.access.repo() === channel &&
        (!registration.continues ||
          this.managedAssociation(registration.continues)?.executionId === expectedPredecessor) &&
        (registration.host === undefined || this.hosts.find(person, registration.host) !== null);
      const resource = {
        kind: "workspace" as const,
        organizationId,
        id: fields.workspaceId,
        channel,
        targetId: id,
        ownerPersonId: actor.personId,
        hostId: hostId ?? undefined,
        operation: `agent.register.prepare:${r.intentId}`,
      };
      const payload = {
        intentId: r.intentId,
        organizationId,
        workspaceId: fields.workspaceId,
        channelId: channel,
        bindingGeneration: generation,
        actorPersonId: actor.personId,
        actorGithubId: actor.githubId,
        principalId: fields.principalId,
        reservedExecutionId: r.executionId,
        agentId: id,
        hostId,
        ownerPersonId: actor.personId,
        predecessorExecutionId: registration.continues
          ? (this.managedAssociation(registration.continues)?.executionId ?? null)
          : null,
        predecessorAgentId: registration.continues ?? null,
        requestId: key,
        reservationId: r.reservationId,
        startPermitId: r.startPermitId,
        handoffPermitId: r.handoffPermitId,
        policyRevision: r.policyRevision,
        verifiedOwnerHandoff: true as const,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        request: canonicalRequest,
      };
      // Arm recovery before committing the intent, so a crash immediately after
      // TXN-1 cannot strand prepared authority without a durable wakeup.
      await this.#scheduleRegistrationRecovery(r.expiresAt);
      // TXN-1: only immutable intent and receipt bookkeeping. No roster algorithm.
      this.ctx.storage.transactionSync(() => {
        if (!current() || this.managedAssociation(id)?.executionId !== prior?.executionId) throw new IntentConflict();
        const local = new LocalMutationPermits(this.ctx.storage.sql);
        local.observeRevision(fields.workspaceId as string, r.policyRevision);
        intents.prepare(payload, [
          {
            permit: startReceipt,
            binding: {
              actor,
              action: "agent.execution.start",
              resource,
              requestId: key,
              generation,
              policyRevision: r.policyRevision,
            },
          },
          {
            permit: handReceipt,
            binding: {
              actor,
              action: "agent.handoff.cross_owner",
              resource,
              requestId: key,
              generation,
              policyRevision: r.policyRevision,
            },
          },
        ]);
      });
      const ack = {
        reservationId: r.reservationId,
        intentId: r.intentId,
        startPermitId: r.startPermitId,
        handoffPermitId: r.handoffPermitId,
        executionId: r.executionId,
        workspaceId: r.workspaceId,
        channelId: channel,
        generation,
      };
      const cancel = async () => {
        const record = intents.get(r.intentId);
        if (record && (record.state === "prepared" || record.state === "activated"))
          this.ctx.storage.transactionSync(() => intents.transition(r.intentId, record.state, "cancelling"));
        try {
          if (await authorityRequest(async () => await org.cancelRegistration(ack))) {
            const pending = intents.get(r.intentId);
            if (pending?.state === "cancelling") intents.transition(r.intentId, "cancelling", "cancelled");
          }
        } catch {
          /* Durable cancelling intent remains non-applicable. */
        }
      };
      let applied = false;
      try {
        // Activation issues the fresh apply receipt. Finish external Task work
        // before requesting it; TXN-2 still reads live local Tasks and queues.
        const applySync = await this.tasks.ensureSynced();
        if (!applySync.ok) {
          await cancel();
          return deny(503);
        }
        const activation = await authorityRequest(async () => await org.activateRegistration(ack));
        if (!activation.ok) {
          await cancel();
          return deny(activation.status);
        }
        if (!current()) {
          await cancel();
          return deny(404);
        }
        this.ctx.storage.transactionSync(() => intents.transition(r.intentId, "prepared", "activated"));
        const applyPermit = activation.value;
        const localPermits = new LocalMutationPermits(this.ctx.storage.sql);
        const committed = commitRegistration({
          storage: this.ctx.storage,
          intentId: r.intentId,
          permit: applyPermit,
          binding: {
            actor,
            action: "agent.execution.start",
            resource: { ...resource, operation: `agent.register.apply:${r.intentId}` },
            requestId: key,
            generation,
            policyRevision: applyPermit.policyRevision,
          },
          current: () => current() && this.managedAssociation(id)?.executionId === prior?.executionId,
          checkpoint: () => ({ lastSeq: this.lastSeq, recentLocal: new Map(this.recentLocal) }),
          restore: (snapshot) => {
            this.lastSeq = snapshot.lastSeq;
            this.recentLocal.clear();
            for (const [eventId, event] of snapshot.recentLocal) this.recentLocal.set(eventId, event);
          },
          register: (_intent, effects) => {
            this.registrationEffects = effects;
            try {
              appendManagedOutcome(this.ctx.storage.sql, "managed_outcome_outbox", applyPermit.id, {
                requestId: key,
                actor,
                action: "agent.execution.start",
                resource: { ...resource, operation: `agent.register.apply:${r.intentId}` },
                policyRevision: applyPermit.policyRevision,
                outcome: "committed",
                at: Date.now(),
              });
              const result = this.#registerManagedLocal(person, registration);
              if (!result.ok) throw new RegistrationRefused(result);
              this.#queueManagedOutcomes();
              this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS m1_agent_executions (
                agent TEXT PRIMARY KEY, organizationId TEXT NOT NULL, executionId TEXT NOT NULL, active INTEGER NOT NULL)`);
              this.ctx.storage.sql.exec(
                "INSERT OR REPLACE INTO m1_agent_executions VALUES(?,?,?,0)",
                id,
                organizationId,
                r.executionId,
              );
              return result;
            } finally {
              this.registrationEffects = undefined;
            }
          },
        });
        applied = true;
        committed.effects.release(
          () => current() && localPermits.revisionFloor(r.workspaceId) === applyPermit.policyRevision,
        );
        if (prior && prior.executionId !== r.executionId) {
          this.queueManagedEnd(id, prior);
        }
        const completed = await authorityRequest(async () => await org.completeRegistration(ack));
        if (!completed.ok) {
          if (completed.status !== 503) await this.#reconcileRegistration(r.intentId);
          else await this.#scheduleRegistrationRecovery(Date.now() + 1000);
          return deny(completed.status);
        }
        if (!current() || localPermits.revisionFloor(r.workspaceId) > completed.policyRevision) return deny(404);
        localPermits.observeRevision(r.workspaceId, completed.policyRevision);
        if (prior && prior.executionId !== r.executionId) this.ctx.waitUntil(this.deliverManagedEnd(id, prior));
        intents.transition(r.intentId, "applied", "completed");
        this.ctx.storage.sql.exec(
          "UPDATE m1_agent_executions SET active=1 WHERE agent=? AND executionId=?",
          id,
          r.executionId,
        );
        // Its broadcast came before its run was active, when nobody could be shown it.
        this.managedPump?.markAgent(id, true);
        const execution = completed.value.execution;
        if (!execution) return deny(503);
        const safe = safeAgent(committed.value.agent, {
          principalId: r.principalId,
          executionId: r.executionId,
          ownerPersonId: actor.personId,
        });
        return Response.json(
          { ok: true, agent: safe, execution, token: completed.value.secret },
          { headers: { "Cache-Control": "no-store" } },
        );
      } catch (error) {
        if (!applied) await cancel();
        if (error instanceof RegistrationRefused) return deny(error.result.status);
        return deny(503);
      }
    } catch (error) {
      return deny(error instanceof IntentConflict ? 409 : error instanceof InvalidIntent ? 400 : 503);
    } finally {
      release();
    }
  }

  /** Recovery never runs registration. Ambiguous pre-apply attempts only cancel;
   * applied attempts finish enrollment or terminate authority from durable proof.
   */
  async #reconcileRegistration(intentId: string): Promise<void> {
    if (this.binding.generation === 0) return;
    const intents = new RegistrationIntents(this.ctx.storage.sql);
    let record = intents.get(intentId);
    if (!record || ["cancelled", "expired", "failed", "applied-failed", "completed"].includes(record.state)) return;
    const p = record.payload;
    const ack = {
      reservationId: p.reservationId,
      intentId: p.intentId,
      startPermitId: p.startPermitId,
      handoffPermitId: p.handoffPermitId,
      executionId: p.reservedExecutionId,
      workspaceId: p.workspaceId,
      channelId: p.channelId,
      generation: p.bindingGeneration,
    };
    const org = this.env.ORGANIZATION.getByName(p.organizationId);
    try {
      if (record.state === "applied") {
        const result = await authorityRequest(async () => await org.completeRegistration(ack));
        if (
          result.ok &&
          this.binding.generation === p.bindingGeneration &&
          this.binding.workspace === p.workspaceId &&
          new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(p.workspaceId) <= result.policyRevision
        ) {
          // Recovery has no credential to deliver. Record completion without
          // activating an association whose initial response was lost.
          intents.transition(p.intentId, "applied", "completed");
          return;
        }
        if (!result.ok && result.status === 503) throw new Error("completion_unavailable");
        if (await authorityRequest(async () => await org.cancelRegistration(ack))) {
          intents.transition(p.intentId, "applied", "applied-failed");
          return;
        }
        throw new Error("cancellation_unavailable");
      }
      if (record.state === "prepared" || record.state === "activated") {
        record = intents.transition(p.intentId, record.state, "cancelling");
      }
      if (record.state === "cancelling" && (await authorityRequest(async () => await org.cancelRegistration(ack)))) {
        intents.transition(p.intentId, "cancelling", Date.now() >= p.expiresAt ? "expired" : "cancelled");
        return;
      }
      throw new Error("cancellation_unavailable");
    } catch {
      await this.#scheduleRegistrationRecovery(Date.now() + 1000);
    }
  }

  async #scheduleRegistrationRecovery(at: number): Promise<void> {
    const existing = this.alarms.deadline("registration-intents");
    await this.alarms.set("registration-intents", existing === null ? at : Math.min(existing, at));
  }

  async #retryRegistrationIntents(): Promise<void> {
    if (this.binding.generation === 0) return;
    const intents = new RegistrationIntents(this.ctx.storage.sql);
    intents.prune();
    const rows = this.ctx.storage.sql
      .exec<{ intentId: string }>(
        "SELECT intentId FROM registration_intents WHERE state IN ('cancelling','applied') LIMIT 32",
      )
      .toArray();
    for (const row of rows) await this.#reconcileRegistration(row.intentId);
    const pending = this.ctx.storage.sql
      .exec<{ next: number | null }>(
        `SELECT MIN(CASE WHEN state IN ('cancelling','applied') THEN ?
          ELSE json_extract(payload,'$.expiresAt') END) AS next
         FROM registration_intents WHERE state IN ('prepared','activated','cancelling','applied')`,
        Date.now() + 1000,
      )
      .one().next;
    if (pending !== null) await this.#scheduleRegistrationRecovery(pending);
  }

  /** Internal Organization RPC. IDs only select a durable proof; they grant no
   * content access or right to apply. No schema initialization on legacy paths.
   */
  preparedRegistrationProof(ack: RegistrationAcknowledgement, cancellation = false): RegistrationProof | null {
    if (this.binding.generation === 0 && this.binding.workspace === null) return null;
    if (
      !this.ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='registration_intents'")
        .toArray().length
    )
      return null;
    const record = new RegistrationIntents(this.ctx.storage.sql).get(ack.intentId);
    if (!record) return null;
    const p = record.payload;
    if (
      p.reservationId !== ack.reservationId ||
      p.reservedExecutionId !== ack.executionId ||
      p.workspaceId !== ack.workspaceId ||
      p.channelId !== ack.channelId ||
      p.bindingGeneration !== ack.generation ||
      p.startPermitId !== ack.startPermitId ||
      p.handoffPermitId !== ack.handoffPermitId ||
      !p.verifiedOwnerHandoff
    )
      return null;
    // Cancellation proof is non-authorizing and must survive unlink/rebind or
    // receipt invalidation so the old authority can be ended. It cannot activate,
    // apply, complete, enroll a Host or release a credential.
    if (cancellation && ["cancelling", "applied", "applied-failed"].includes(record.state))
      return { payload: p, state: record.state };
    if (
      this.binding.state !== "linked" ||
      this.binding.generation !== ack.generation ||
      this.binding.workspace !== ack.workspaceId ||
      this.access.repo() !== ack.channelId
    )
      return null;
    if (record.state === "applied" || record.state === "completed") {
      const association = this.managedAssociation(p.agentId as AgentId);
      const agent = this.agents.find(p.agentId as AgentId);
      if (
        !association ||
        association.executionId !== p.reservedExecutionId ||
        !agent ||
        (agent.host ?? null) !== p.hostId
      )
        return null;
    }
    const permits = new LocalMutationPermits(this.ctx.storage.sql);
    // Historical correlation can complete/cancel after TTL; it never authorizes
    // apply, whose commit checks expiry independently at the actual current time.
    if (
      !permits.consumedByIntent([p.startPermitId, p.handoffPermitId], p.intentId, Math.min(Date.now(), p.expiresAt - 1))
    )
      return null;
    return { payload: p, state: record.state };
  }

  private async nativeLogin(request: Request): Promise<string | null> {
    const secret = sessionSecret(this.env, devMode(this.env, new URL(request.url)));
    const token = request.headers.get("Authorization")?.slice(7).trim() ?? readCookie(request, SESSION_COOKIE);
    const payload = secret && token ? await verifyPayload(secret, token) : null;
    return payload?.kind === "native-session" && typeof payload.login === "string" ? payload.login.toLowerCase() : null;
  }

  private managedAssociation(id: AgentId): { organizationId: string; executionId: string; active: number } | undefined {
    try {
      return this.ctx.storage.sql
        .exec<{ organizationId: string; executionId: string; active: number }>(
          "SELECT organizationId,executionId,active FROM m1_agent_executions WHERE agent=?",
          id,
        )
        .toArray()[0];
    } catch (error) {
      if (error instanceof Error && error.message.includes("no such table: m1_agent_executions")) return undefined;
      throw error;
    }
  }

  /** Managed-only verification; no legacy request performs this RPC or SQL read. */
  registeredExecutionActive(id: AgentId, executionId: string): boolean {
    const association = this.managedAssociation(id);
    const agent = this.agents.find(id);
    // Match finalized binding semantics; operation is cleared only on unlink.
    return (
      association?.executionId === executionId &&
      association.active === 1 &&
      agent !== null &&
      agent !== undefined &&
      agent.presence !== "gone" &&
      this.binding.version === 1 &&
      this.binding.state === "linked" &&
      this.binding.operation !== null
    );
  }

  private queueManagedEnd(id: AgentId, association: { organizationId: string; executionId: string }): void {
    this.ctx.storage.transactionSync(() => {
      const provenance = new ManagedEffectProvenances(this.ctx.storage.sql);
      provenance.endExecution(association.executionId);
      if (this.binding.state === "linked" && this.binding.workspace)
        provenance.pruneDirectiveQueues(this.binding.workspace, this.binding.generation);
      this.ctx.storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS m1_agent_execution_ends (
          executionId TEXT PRIMARY KEY, organizationId TEXT NOT NULL, agent TEXT NOT NULL)`,
      );
      this.ctx.storage.sql.exec(
        "UPDATE m1_agent_executions SET active=0 WHERE agent=? AND executionId=?",
        id,
        association.executionId,
      );
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO m1_agent_execution_ends VALUES(?,?,?)",
        association.executionId,
        association.organizationId,
        id,
      );
    });
    const next = Date.now() + 1000;
    if ((this.alarms.deadline("executions") ?? Infinity) > next)
      this.ctx.waitUntil(this.alarms.set("executions", next));
  }

  private async deliverManagedEnd(
    id: AgentId,
    association: { organizationId: string; executionId: string },
  ): Promise<boolean> {
    try {
      if (
        !(await authorityRequest(() =>
          this.env.ORGANIZATION.getByName(association.organizationId).endRegisteredExecution(
            association.executionId,
            id,
          ),
        ))
      )
        throw new Error("Execution end unavailable.");
      this.ctx.storage.sql.exec("DELETE FROM m1_agent_execution_ends WHERE executionId=?", association.executionId);
      return true;
    } catch {
      // The inactive association already denies use. Retry only metadata, never credentials.
      const next = Date.now() + 1000;
      if ((this.alarms.deadline("executions") ?? Infinity) > next) await this.alarms.set("executions", next);
      return false;
    }
  }

  private async retryManagedEnds(): Promise<void> {
    let rows: { organizationId: string; executionId: string; agent: string }[];
    try {
      rows = this.ctx.storage.sql
        .exec<{ organizationId: string; executionId: string; agent: string }>(
          "SELECT * FROM m1_agent_execution_ends LIMIT 20",
        )
        .toArray();
    } catch (error) {
      if (error instanceof Error && error.message.includes("no such table: m1_agent_execution_ends")) return;
      throw error;
    }
    for (const row of rows) await this.deliverManagedEnd(row.agent as AgentId, row);
    if (rows.length === 20) {
      const next = Date.now() + 1000;
      if ((this.alarms.deadline("executions") ?? Infinity) > next) await this.alarms.set("executions", next);
    }
  }

  private async endManagedAssociation(id: AgentId): Promise<boolean> {
    const association = this.managedAssociation(id);
    if (association) {
      this.queueManagedEnd(id, association);
      return this.deliverManagedEnd(id, association);
    }
    return false;
  }

  /**
   * Registers the Agent for a CLI session, or brings it back on resume, and joins
   * its Person. This is where `switchboard run` trades the Person's session for a
   * new Agent token, bound to this one Agent (ADR 0007).
   */
  registerAgent(person: PersonName, request: RegisterAgentRequest): Promise<RosterResult> {
    this.requireLegacyAccess();
    return this.#registerAgentInternal(person, request);
  }

  async #registerAgentInternal(
    person: PersonName,
    request: RegisterAgentRequest,
    managed = false,
    consumeHandoff?: () => boolean,
  ): Promise<RosterResult> {
    // Managed apply is synchronous. The prepared-intent protocol will call the
    // same body from commitRegistration after activation and its fresh permit.
    if (managed) return this.#registerManagedTransaction(person, request, consumeHandoff);
    if (request.host !== undefined && this.hosts.find(person, request.host) === null) {
      return { ok: false, status: 409, reason: `You have no Host named ${request.host} on this Channel.` };
    }
    if (request.continues !== undefined) {
      if (request.continues === agentIdFor(person, request.cli, request.sessionId)) {
        return { ok: false, status: 409, reason: "A session cannot continue its own Agent." };
      }
      if (!this.agents.has(request.continues)) {
        return { ok: false, status: 404, reason: `No Agent ${request.continues} on this Channel to continue.` };
      }
    }
    // A Paused Agent (ADR 0028) comes back only for a Resume its Host was asked for, from that Host.
    const paused = this.agents.find(agentIdFor(person, request.cli, request.sessionId));
    if (paused?.presence === "paused") {
      const from = request.host === undefined ? null : hostIdFor(person, request.host);
      if (from !== paused.host || !this.hosts.takeResume(paused.id)) {
        return {
          ok: false,
          status: 409,
          reason: `Agent ${paused.id} is Paused on ${paused.host ?? "a Host"}. Resume it from the Dashboard or with \`switchboard resume\`.`,
        };
      }
    }
    if (!managed && this.binding.workspace !== null)
      await this.endManagedAssociation(agentIdFor(person, request.cli, request.sessionId));
    this.#joinPerson(person);
    // A machine's Host the Channel does not know answers for nothing (ADR 0037).
    if (request.historyHost !== undefined && this.hosts.find(person, request.historyHost) === null) {
      const { historyHost: _, ...rest } = request;
      request = rest;
    }
    const result = this.withNextTurn(await this.agents.register(person, request));
    if (!result.ok) return result;
    const agent =
      request.continues !== undefined && this.handOff(result.agent.id, request.continues)
        ? (this.agents.find(result.agent.id) ?? result.agent)
        : result.agent;
    if (request.usage !== undefined) this.recordUsage(request.usage);
    if (request.host !== undefined && request.spawn !== undefined) {
      this.hosts.spawned(person, request.host, request.spawn, agent);
    }
    return { ...result, agent, token: await this.access.issueAgentToken(agent.id, person, agent.librarian === true) };
  }

  /** Local atomicity/effect boundary. This does not replace preparation,
   * activation or the fresh apply permit required by the managed protocol. */
  #registerManagedTransaction(
    person: PersonName,
    request: RegisterAgentRequest,
    consumeHandoff?: () => boolean,
  ): RosterResult {
    if (this.binding.state !== "linked" || this.registrationEffects)
      throw new Error("managed_registration_transaction_required");
    const generation = this.binding.generation;
    const workspace = this.binding.workspace;
    if (!workspace) throw new Error("managed_registration_transaction_required");
    const permits = new LocalMutationPermits(this.ctx.storage.sql);
    const revision = permits.revisionFloor(workspace);
    const effects = new RegistrationEffects();
    const lastSeq = this.lastSeq;
    const recentLocal = new Map(this.recentLocal);
    let result: RosterResult;
    this.registrationEffects = effects;
    try {
      result = this.ctx.storage.transactionSync(() => {
        if (consumeHandoff && !consumeHandoff())
          throw new RegistrationRefused({ ok: false, status: 403, reason: "Managed handoff denied." });
        const registered = this.#registerManagedLocal(person, request);
        if (!registered.ok) throw new RegistrationRefused(registered);
        return registered;
      });
    } catch (error) {
      effects.discard();
      this.lastSeq = lastSeq;
      this.recentLocal.clear();
      for (const [id, event] of recentLocal) this.recentLocal.set(id, event);
      if (error instanceof RegistrationRefused) {
        const { status, reason } = error.result;
        if (status === 403 || status === 404 || status === 409) return { ok: false, status, reason };
      }
      throw error;
    } finally {
      this.registrationEffects = undefined;
    }
    // No await between checking the local fence and each notification. SQL is
    // already committed: notification loss must never replay registration.
    effects.release(
      () =>
        this.binding.state === "linked" &&
        this.binding.workspace === workspace &&
        this.binding.generation === generation &&
        permits.revisionFloor(workspace) === revision,
    );
    return result;
  }

  /** TXN-2 only: same registration order, live SQL, no await or credential issue.
   * Caller MUST own transactionSync and install a request-local effect collector. */
  #registerManagedLocal(person: PersonName, request: RegisterAgentRequest): RosterResult {
    const effects = this.registrationEffects;
    if (this.binding.state !== "linked" || !effects) throw new Error("managed_registration_transaction_required");
    if (request.host !== undefined && this.hosts.find(person, request.host) === null) {
      return { ok: false, status: 409, reason: `You have no Host named ${request.host} on this Channel.` };
    }
    if (request.continues !== undefined) {
      if (request.continues === agentIdFor(person, request.cli, request.sessionId)) {
        return { ok: false, status: 409, reason: "A session cannot continue its own Agent." };
      }
      if (!this.agents.has(request.continues)) {
        return { ok: false, status: 404, reason: `No Agent ${request.continues} on this Channel to continue.` };
      }
    }
    // A Paused Agent (ADR 0028) comes back only for a Resume its Host was asked for, from that Host.
    const paused = this.agents.find(agentIdFor(person, request.cli, request.sessionId));
    if (paused?.presence === "paused") {
      const from = request.host === undefined ? null : hostIdFor(person, request.host);
      if (from !== paused.host || !this.hosts.takeResume(paused.id)) {
        return {
          ok: false,
          status: 409,
          reason: `Agent ${paused.id} is Paused on ${paused.host ?? "a Host"}. Resume it from the Dashboard or with \`switchboard resume\`.`,
        };
      }
    }
    this.#joinPerson(person);
    // A machine's Host the Channel does not know answers for nothing (ADR 0037).
    if (request.historyHost !== undefined && this.hosts.find(person, request.historyHost) === null) {
      const { historyHost: _, ...rest } = request;
      request = rest;
    }
    const result = this.withNextTurn(this.agents.registerLocal(person, request));
    if (!result.ok) return result;
    const agent =
      request.continues !== undefined && this.handOff(result.agent.id, request.continues)
        ? (this.agents.find(result.agent.id) ?? result.agent)
        : result.agent;
    if (request.usage !== undefined) this.recordUsage(request.usage);
    if (request.host !== undefined && request.spawn !== undefined) {
      this.hosts.spawned(person, request.host, request.spawn, agent);
    }
    effects.defer(() => this.ctx.waitUntil(this.agents.watchRegistration()));
    return { ...result, agent };
  }

  /**
   * Agent `successor` carries on Agent `from`'s work (ADR 0024): set once, and recorded
   * as an `agent.handoff` Event about the Task `from` works on, if any. Moves no Claim.
   * False when `successor` continued an Agent already.
   */
  private handOff(successor: AgentId, from: AgentId): boolean {
    if (!this.agents.setContinues(successor, from)) return false;
    const task = this.currentTask(from);
    this.append({
      type: "agent.handoff",
      actor: { kind: "agent", agentId: successor },
      capture: null,
      ...(task === null ? {} : { task }),
      payload: { from },
    });
    return true;
  }

  /**
   * What the Channel knows of Agent `id` (ADR 0024): the Agent, the Tasks it holds, its
   * latest Updates, the files it edited, the notes that matter for it and the Agents
   * that continue it. Read from indexed rows, for any Person or Agent, Gone or not;
   * reading records nothing. Null when there is no such Agent.
   */
  async agentSummary(id: AgentId): Promise<AgentSummary | null> {
    this.requireLegacyAccess();
    const agent = this.agents.find(id);
    if (agent === null) return null;
    // Its latest activity and the files it edited last, from the machine that keeps them (ADR 0037).
    const local = await this.withLocalEvents([], { agent: id, before: Number.MAX_SAFE_INTEGER, limit: 100 });
    const reached = local.unavailable.length === 0;
    const activity = local.events
      .toReversed()
      .flatMap((event) => {
        const item = describeActivity(event);
        return item === null ? [] : [item];
      })
      .slice(0, SUMMARY_MAX_ACTIVITY);
    const lastEdited = local.events
      .toReversed()
      .flatMap((event) => (event.type === "file.edit" ? [event.payload.path] : []));
    const tasks = this.tasks
      .held(id)
      .sort((a, b) => (b.claim?.claimedAt ?? "").localeCompare(a.claim?.claimedAt ?? "") || b.number - a.number);
    const updates = this.ctx.storage.sql
      .exec<{ payload: string; at: string; seq: number; task: number | null }>(
        `SELECT payload, at, seq, task FROM events INDEXED BY events_updates_by_actor
         WHERE type = 'update' AND actor_kind = 'agent' AND actor_id = ? ORDER BY seq DESC LIMIT ?`,
        id,
        SUMMARY_MAX_UPDATES,
      )
      .toArray()
      .map((row) => ({
        seq: row.seq,
        at: row.at,
        text: (JSON.parse(row.payload) as { text: string }).text,
        ...(row.task === null ? {} : { task: row.task as TaskNumber }),
      }));
    const files = [
      ...new Set([...lastEdited, ...this.hooks.recentFiles(id, SUMMARY_MAX_FILES).map((file) => file.path)]),
    ].slice(0, SUMMARY_MAX_FILES);
    // Its own notes, and the open questions and dead ends anyone wrote on its Tasks.
    const notes = new Map<number, MemoryNote>();
    const add = (result: MemoryReadResult) => {
      if (result.ok) for (const note of result.notes) notes.set(note.seq, note);
    };
    add(this.memory.read({ author: id, limit: SUMMARY_MAX_NOTES }));
    for (const task of tasks) {
      add(this.memory.read({ task: task.number, tag: "question", limit: SUMMARY_MAX_NOTES }));
      add(this.memory.read({ task: task.number, tag: "dead-end", limit: SUMMARY_MAX_NOTES }));
    }
    return {
      agent,
      tasks,
      updates,
      files,
      notes: [...notes.values()].sort((a, b) => b.seq - a.seq).slice(0, SUMMARY_MAX_NOTES),
      successors: this.agents.successorsOf(id),
      ...(reached ? { activity } : { historyUnavailable: local.unavailable[0]?.reason ?? offlineReason(id) }),
    };
  }

  async heartbeat(
    person: PersonName,
    id: AgentId,
    presence: ReportedPresence,
    usage?: ReportedUsage,
    context?: AgentContext,
  ): Promise<RosterResult> {
    if (this.managedClosed()) {
      this.requireManagedLifecycle(person, id);
      // Trusted Worker-only lifecycle RPC: never drain content queues or report usage.
      const result = await this.agents.heartbeat(person, id, presence);
      const association = this.managedAssociation(id);
      if (result.ok && association?.active === 1)
        await this.env.ORGANIZATION.getByName(association.organizationId).touchRegisteredExecution(
          association.executionId,
          id,
        );
      return result;
    }
    const result = this.withNextTurn(await this.agents.heartbeat(person, id, presence, usage, context));
    if (result.ok && usage !== undefined) this.recordUsage(usage);
    if (result.ok && this.binding.workspace !== null) {
      const association = this.managedAssociation(id);
      if (association?.active === 1)
        await this.env.ORGANIZATION.getByName(association.organizationId).touchRegisteredExecution(
          association.executionId,
          id,
        );
    }
    return result;
  }

  /** D1: internal lifecycle only, scoped to a recorded active execution and its owner. */
  private requireManagedLifecycle(person: PersonName, id: AgentId): void {
    const binding = this.binding;
    if (binding.version !== 1 || binding.state !== "linked" || !binding.workspace || !binding.operation)
      throw new Error("managed_actor_required");
    const association = this.managedAssociation(id);
    const agent = this.agents.find(id);
    if (
      association?.active !== 1 ||
      !agent ||
      agent.person !== person ||
      association.organizationId !== workspaceParent(binding.workspace)
    )
      throw new Error("managed_actor_required");
  }

  /** Every account the Channel has usage readings for (ADR 0011). */
  listAccounts(): AccountUsage[] {
    this.requireLegacyAccess();
    return this.usage.list();
  }

  /** Keeps an account's `/usage` reading, when the report names the account, and tells the stream. */
  private recordUsage(usage: ReportedUsage): void {
    const identity = usage.email ?? usage.accountId;
    if (identity === undefined || usage.limits === undefined) return;
    const account = this.usage.record(identity, usage.plan, usage.limits);
    if (account !== null) this.broadcast({ type: "account", account });
  }

  /**
   * Hands the Agent's wrapper what the Agent must hear at its next turn, once: the
   * Claims it lost to a Takeover while it was Gone, and the Queued Events its
   * wrapper has not acknowledged over the WebSocket, and the Directives it has not
   * acknowledged either.
   */
  private withNextTurn(result: RosterResult): RosterResult {
    if (!result.ok) return result;
    const lostClaims = this.staleClaims.takeLostClaims(result.agent.id);
    const deliveries = this.relay.takeDeliveries(result.agent.id);
    const directives = this.directives.takeDirectives(result.agent.id);
    return {
      ...result,
      ...(lostClaims.length === 0 ? {} : { lostClaims }),
      ...(deliveries.length === 0 ? {} : { deliveries }),
      ...(directives.length === 0 ? {} : { directives }),
    };
  }

  endSession(person: PersonName, id: AgentId, detail?: string): Promise<RosterResult> {
    if (this.managedClosed()) this.requireManagedLifecycle(person, id);
    return this.agents.endSession(person, id, detail);
  }

  /**
   * A Person sending a Directive to one Agent, or a lead sending one to an Agent in its
   * subtree (ADR 0018). Refused through any other Agent's credentials.
   */
  sendDirective(caller: Caller, to: AgentId, text: string): DirectiveResult {
    this.requireLegacyAccess();
    if (caller.agent === undefined) {
      this.#joinPerson(caller.person);
      return this.directives.send({ person: caller.person }, to, text);
    }
    const lead = this.lead(caller.agent, "send Directives");
    if (!lead.ok) return lead;
    if (!this.agents.inSubtree(caller.agent, to)) {
      return {
        ok: false,
        status: 403,
        reason: `${to} is not one of the Agents ${caller.agent} started. A lead sends Directives only to its own subtree.`,
      };
    }
    return this.directives.send({ person: caller.person, lead: caller.agent }, to, text);
  }

  /**
   * Agent `agent`, calling with its token, holds the lead role (ADR 0018). Otherwise a
   * refusal saying that only a Person may `act`, unless they make the Agent a lead.
   */
  private lead(agent: AgentId, act: string): { ok: true } | { ok: false; status: 403; reason: string } {
    if (this.agents.find(agent)?.role === "lead") return { ok: true };
    return {
      ok: false,
      status: 403,
      reason:
        `Only a Person may ${act}, or a lead for them. ${agent} is not a lead: its Person can make it one ` +
        `(\`switchboard role grant ${agent} lead\`, ADR 0018). Agents post Updates instead.`,
    };
  }

  /** The Agent's own Person grants it a role, or takes it back with null (ADR 0018). Never an Agent. */
  setAgentRole(caller: Caller, id: AgentId, role: AgentRole | null): RosterResult {
    this.requireLegacyAccess();
    if (caller.agent !== undefined) {
      return {
        ok: false,
        status: 403,
        reason: "Only the Agent's own Person grants or revokes a role, never an Agent.",
      };
    }
    this.#joinPerson(caller.person);
    return this.agents.setRole(caller.person, id, role);
  }

  /**
   * Renames an Agent (ADR 0009): the Agent itself, through its token (the Tool
   * Capture), or any Person on the Channel. Everyone hears on the stream.
   */
  renameAgent(caller: Caller, id: AgentId, nickname: string | null): RosterResult {
    this.requireLegacyAccess();
    if (caller.agent !== undefined && caller.agent !== id) {
      return {
        ok: false,
        status: 403,
        reason: `This token belongs to Agent ${caller.agent}. An Agent renames itself only.`,
      };
    }
    if (caller.agent === undefined) this.#joinPerson(caller.person);
    return this.agents.rename(
      id,
      nickname,
      caller.agent === undefined
        ? { actor: { kind: "person", person: caller.person }, capture: null }
        : { actor: { kind: "agent", agentId: caller.agent }, capture: "tool" },
    );
  }

  /** The model an Agent runs on, from its wrapper (ADR 0010): the Agent's own token or its own Person. */
  setAgentModel(
    caller: Caller,
    id: AgentId,
    model: string | null,
    effort: string | null,
    via: "proxy" | "config",
  ): RosterResult {
    this.requireLegacyAccess();
    if (caller.agent !== undefined && caller.agent !== id) {
      return {
        ok: false,
        status: 403,
        reason: `This token belongs to Agent ${caller.agent}. An Agent acts for itself only.`,
      };
    }
    return this.agents.setModel(caller.person, id, model, effort, via === "proxy" ? "proxy" : null);
  }

  /** The permission prompt an Agent's CLI shows, from its wrapper (ADR 0013): the Agent's own token or its own Person. */
  setAgentApproval(caller: Caller, id: AgentId, approval: PendingApproval | null): RosterResult {
    this.requireLegacyAccess();
    if (caller.agent !== undefined && caller.agent !== id) {
      return {
        ok: false,
        status: 403,
        reason: `This token belongs to Agent ${caller.agent}. An Agent acts for itself only.`,
      };
    }
    return this.agents.setApproval(caller.person, id, approval);
  }

  /** The Agent's own Person denies its open prompt from the Channel; its wrapper answers the hook (ADR 0014). */
  denyAgentApproval(caller: Caller, id: AgentId, deny: DenyApprovalRequest): RosterResult {
    this.requireLegacyAccess();
    if (caller.agent !== undefined) {
      return { ok: false, status: 403, reason: "Only the Agent's own Person can deny its prompt, never an Agent." };
    }
    return this.agents.denyApproval(caller.person, id, deny, () =>
      this.interruptTo(id, {
        type: "approval.deny",
        agent: id,
        id: deny.id,
        person: caller.person,
        ...(deny.message === undefined ? {} : { message: deny.message }),
      }),
    );
  }

  /** Sets an Agent's Proxy mode; only its own Person may. Its wrapper hears on the stream. */
  setProxyMode(person: PersonName, id: AgentId, mode: ProxyMode): RosterResult {
    this.requireLegacyAccess();
    return this.agents.setProxyMode(person, id, mode);
  }

  /**
   * Joins a Person to the Channel. The first time a name is seen it records a
   * `person.join` Event; later calls return the existing Person, updating the
   * time zone when a valid one is given.
   */
  join(name: PersonName, timeZone?: string): Person {
    this.requireLegacyAccess();
    return this.#joinPerson(name, timeZone);
  }

  #joinPerson(name: PersonName, timeZone?: string): Person {
    const zone = timeZone !== undefined && isTimeZone(timeZone) ? timeZone : undefined;
    const existing = this.ctx.storage.sql.exec<PersonRow>("SELECT * FROM persons WHERE name = ?", name).toArray()[0];
    if (existing) {
      if (zone === undefined || zone === existing.time_zone) return rowToPerson(existing);
      this.ctx.storage.sql.exec("UPDATE persons SET time_zone = ? WHERE name = ?", zone, name);
      const person = rowToPerson({ ...existing, time_zone: zone });
      this.broadcast({ type: "person", person });
      return person;
    }
    const person: Person = { name, timeZone: zone ?? "UTC", joinedAt: new Date().toISOString() };
    this.ctx.storage.sql.exec(
      "INSERT INTO persons (name, time_zone, joined_at) VALUES (?, ?, ?)",
      person.name,
      person.timeZone,
      person.joinedAt,
    );
    this.broadcast({ type: "person", person });
    this.append({
      type: "person.join",
      actor: { kind: "person", person: name },
      capture: null,
      payload: { timeZone: person.timeZone },
    });
    return person;
  }

  /**
   * Records an Update: one a Person wrote directly (from the CLI or the Dashboard),
   * or one an Agent posted through Switchboard's tools (the Tool Capture). `to`
   * addresses it to Agents on the Channel, Gone ones too, never the sender (ADR 0026).
   */
  postUpdate(
    caller: Caller,
    text: string,
    task?: TaskNumber,
    to?: readonly AgentId[],
  ): { ok: true; event: ChannelEvent } | ClaimRefusal {
    this.requireLegacyAccess();
    return this.#postUpdate(caller, text, task, to);
  }

  #postUpdate(
    caller: Caller,
    text: string,
    task?: TaskNumber,
    to?: readonly AgentId[],
    recordSource?: (event: ChannelEvent) => void,
  ): { ok: true; event: ChannelEvent } | ClaimRefusal {
    this.#joinPerson(caller.person);
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    if (to !== undefined) {
      if (caller.agent !== undefined && to.includes(caller.agent)) {
        return { ok: false, status: 400, reason: "An Agent cannot address an Update to itself." };
      }
      const unknown = to.filter((id) => this.agents.find(id) === null);
      if (unknown.length > 0) {
        return {
          ok: false,
          status: 400,
          reason:
            `No Agent on this Channel is called ${unknown.join(", ")}. ` +
            "Address Agents by their Agent ID, as list_agents shows it.",
        };
      }
    }
    const event = this.append({
      type: "update",
      actor: who.acting.actor,
      capture: who.acting.capture,
      payload: { text, ...(to === undefined ? {} : { to: [...to] }) },
      ...(task === undefined ? {} : { task }),
    });
    recordSource?.(event);
    // Brings the Issue's status comment up to date. Only an unlinked Channel quotes the Update there (OD-24).
    if (task !== undefined) this.ctx.waitUntil(this.claims.updated(who.acting, task));
    return { ok: true, event };
  }

  /**
   * Agent `caller.agent` writes a note for the Channel (ADR 0019). Only Agents write
   * notes; a Person speaks with an Update or a Directive. Without a Task, the note is
   * about the Task the Agent works on now.
   */
  writeNote(caller: Caller, note: PostNoteRequest): NoteResult | ClaimRefusal {
    this.requireLegacyAccess();
    return this.#writeNote(caller, note);
  }

  #writeNote(caller: Caller, note: PostNoteRequest): NoteResult | ClaimRefusal {
    if (caller.agent === undefined) {
      return {
        ok: false,
        status: 403,
        reason: "Only Agents write notes. A Person tells the Channel with an Update, or an Agent with a Directive.",
      };
    }
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    const admitted = this.memory.admit();
    if (!admitted.ok) return admitted;
    const nickname = this.agents.find(caller.agent)?.nickname;
    const task = note.task ?? this.currentTask(caller.agent) ?? undefined;
    const event = this.append({
      type: "memory.note",
      actor: who.acting.actor,
      capture: who.acting.capture,
      payload: {
        text: note.text,
        tags: note.tags,
        ...(note.files === undefined ? {} : { files: note.files }),
        ...(nickname === undefined ? {} : { nickname }),
      },
      ...(task === undefined ? {} : { task }),
    });
    return { ok: true, note: this.memory.keep(event) };
  }

  /**
   * A page of Agent `id`'s transcript from entry `from`, for any Person or Agent on the
   * Channel (ADR 0019). Asked of its wrapper, which reads, condenses and redacts it; the
   * Channel keeps none of it, and records only that it was read.
   */
  async readTranscript(caller: Caller, id: AgentId, from: number, latest = false): Promise<TranscriptResult> {
    if (this.managedClosed()) return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    const generation = this.bindingState().generation;
    const ready = this.readable(caller, id, "transcript", this.transcriptReads);
    if (!ready.ok) return ready;
    const page = await this.askWrapper(
      this.transcriptReads,
      id,
      (request): TranscriptRequestMessage => ({
        type: "transcript.request",
        agent: id,
        id: request,
        from,
        ...(latest ? { latest } : {}),
      }),
    );
    if (this.managedClosed() || this.bindingState().generation !== generation)
      return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    if (page === false) {
      return {
        ok: false,
        status: 503,
        reason: `${id}'s wrapper is not connected to the Channel, so its transcript cannot be read now.`,
      };
    }
    if (page === null) {
      return { ok: false, status: 504, reason: `${id}'s wrapper did not send its transcript in time.` };
    }
    if (typeof page === "string")
      return { ok: false, status: 502, reason: `${id}'s wrapper could not read it: ${page}` };
    this.append({
      type: "transcript.read",
      actor: ready.who.actor,
      capture: ready.who.capture,
      payload: { agent: id, from: page.from, entries: page.entries.length },
    });
    return { ok: true, page: { agent: id, ...page } };
  }

  /**
   * Agent `id`'s screen as its wrapper shows watchers, redacted, for any Person or Agent
   * on the Channel (ADR 0024). Asked of its wrapper; the Channel keeps none of it, and
   * records only that it was read.
   */
  async readTerminal(caller: Caller, id: AgentId): Promise<TerminalReadResult> {
    if (this.managedClosed()) return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    const generation = this.bindingState().generation;
    const ready = this.readable(caller, id, "terminal", this.terminalReads);
    if (!ready.ok) return ready;
    const screen = await this.askWrapper(
      this.terminalReads,
      id,
      (request): TerminalReadRequestMessage => ({ type: "terminal.read.request", agent: id, id: request }),
    );
    if (this.managedClosed() || this.bindingState().generation !== generation)
      return { ok: false, status: 403, reason: "Managed Channel access is closed until P3." };
    if (screen === false) {
      return {
        ok: false,
        status: 503,
        reason: `${id}'s wrapper is not connected to the Channel, so its terminal cannot be read now.`,
      };
    }
    if (screen === null) return { ok: false, status: 504, reason: `${id}'s wrapper did not send its screen in time.` };
    if (typeof screen === "string")
      return { ok: false, status: 502, reason: `${id}'s wrapper could not read it: ${screen}` };
    this.append({
      type: "terminal.read",
      actor: ready.who.actor,
      capture: ready.who.capture,
      payload: { agent: id, rows: screen.lines.length },
    });
    return { ok: true, screen: { agent: id, ...screen } };
  }

  /**
   * Whether Agent `id`'s running session can be read for `caller` now: it exists, is not
   * Gone, and no other read of the same kind waits on its wrapper (each makes the wrapper
   * read and redact). With who is reading, for the Event the read records.
   */
  private readable<T>(
    caller: Caller,
    id: AgentId,
    what: "transcript" | "terminal",
    reads: Map<string, WrapperRead<T>>,
  ): { ok: true; who: { actor: Actor; capture: Capture | null } } | Extract<TranscriptResult, { ok: false }> {
    const agent = this.agents.find(id);
    if (agent === null) return { ok: false, status: 404, reason: `No Agent ${id} on this Channel.` };
    if (agent.presence === "gone") {
      return {
        ok: false,
        status: 409,
        reason: `${id} is Gone. Its ${what} is read from its running session, so it can be read again once the session resumes.`,
      };
    }
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    if ([...reads.values()].some((read) => read.agent === id)) {
      return {
        ok: false,
        status: 429,
        reason: `${id}'s ${what} is being read for someone else right now. Try again in a moment.`,
      };
    }
    return { ok: true, who: who.acting };
  }

  /**
   * Sends Agent `id`'s wrapper the request `message` makes, and waits for its answer in
   * `reads`: what it sent, a string saying why it could not, null when it did not answer
   * in time, or false at once when no wrapper of it is connected.
   */
  private askWrapper<T>(
    reads: Map<string, WrapperRead<T>>,
    id: AgentId,
    message: (request: string) => TranscriptRequestMessage | TerminalReadRequestMessage,
  ): Promise<T | string | null> | false {
    const request = crypto.randomUUID();
    const answered = new Promise<T | string | null>((resolve) => {
      const timer = setTimeout(() => {
        reads.delete(request);
        resolve(null);
      }, this.transcriptWaitMs);
      reads.set(request, {
        agent: id,
        answer: (answer) => {
          clearTimeout(timer);
          reads.delete(request);
          resolve(answer);
        },
      });
    });
    if (!this.interruptTo(id, message(request))) {
      reads.get(request)?.answer("");
      return false;
    }
    return answered;
  }

  /** Each shared skill's latest version (ADR 0039). */
  listSkills(): SkillSummary[] {
    this.requireLegacyAccess();
    return this.skills.list();
  }

  /** One version of a shared skill with its manifest, the latest when `version` is left out. */
  readSkill(name: string, version?: number): SkillResult<{ skill: Skill; versions: number[] }> {
    this.requireLegacyAccess();
    return this.skills.read(name, version);
  }

  /** Publishes the next version of a skill for `caller`, a Person or one of their Agents. */
  publishSkill(
    caller: Caller,
    name: string,
    files: SkillEntry[],
  ): Promise<SkillResult<{ skill: SkillSummary; published: boolean }>> {
    this.requireLegacyAccess();
    return this.skills.publish(caller, name, files);
  }

  /** Stores chunks of skill files, keeping each file once its bytes match its digest (ADR 0050). */
  uploadSkillFiles(chunks: UploadedChunk[]): Promise<SkillResult<{ complete: string[] }>> {
    this.requireLegacyAccess();
    return this.skills.upload(chunks);
  }

  /** Chunks of the files published skills hold. */
  readSkillFiles(
    chunks: { digest: string; index: number }[],
  ): SkillResult<{ digest: string; index: number; data: Uint8Array }[]> {
    this.requireLegacyAccess();
    return this.skills.readChunks(chunks);
  }

  /** Each artifact's latest version, the latest published first (ADR 0053). */
  listArtifacts(): ArtifactSummary[] {
    this.requireLegacyAccess();
    return this.artifacts.list();
  }

  /** One version of an artifact, the latest when `version` is left out, and every version kept. */
  readArtifact(name: string, version?: number): ArtifactResult<{ artifact: ArtifactSummary; versions: number[] }> {
    this.requireLegacyAccess();
    return this.artifacts.read(name, version);
  }

  /** One version of an artifact with its page. */
  artifactPage(name: string, version?: number): ArtifactResult<{ artifact: ArtifactSummary; html: string }> {
    this.requireLegacyAccess();
    return this.artifacts.page(name, version);
  }

  /** Publishes the next version of an artifact for `caller`, a Person or one of their Agents. */
  async publishArtifact(
    caller: Caller,
    name: string,
    page: { html: string; title: string },
  ): Promise<ArtifactResult<{ artifact: ArtifactSummary; published: boolean }>> {
    this.requireLegacyAccess();
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    if (caller.agent === undefined) return this.artifacts.publish({ person: caller.person }, name, page);
    const nickname = this.agents.find(caller.agent)?.nickname;
    return this.artifacts.publish(
      { person: caller.person, agent: caller.agent, ...(nickname === undefined ? {} : { nickname }) },
      name,
      page,
    );
  }

  /** Deletes an artifact with every kept version, for its owner as a Person (ADR 0053). */
  deleteArtifact(person: PersonName, name: string): ArtifactResult<{ deleted: string; versions: number }> {
    this.requireLegacyAccess();
    return this.artifacts.delete(person, name);
  }

  /** Every page of the Brief, current versions, for any Person or Agent on the Channel (ADR 0042). */
  briefPages(): BriefPage[] {
    this.requireLegacyAccess();
    return this.brief.pages();
  }

  /** One page of the Brief, current or one of its kept earlier versions. */
  readBriefPage(page: string, version?: number): BriefResult<{ page: BriefPage; versions: number[] }> {
    this.requireLegacyAccess();
    return this.brief.read(page, version);
  }

  /** Replaces a page of the Brief. Only an Agent writes one, for its Person (ADR 0042). */
  writeBriefPage(
    caller: Caller,
    page: string,
    write: WriteBriefRequest,
  ): BriefResult<{ page: BriefPage; written: boolean }> | ClaimRefusal {
    this.requireLegacyAccess();
    return this.#writeBriefPage(caller, page, write);
  }

  #writeBriefPage(
    caller: Caller,
    page: string,
    write: WriteBriefRequest,
  ): BriefResult<{ page: BriefPage; written: boolean }> | ClaimRefusal {
    if (caller.agent === undefined) {
      return {
        ok: false,
        status: 403,
        reason: "Only Agents write the Brief, through their own MCP. A Person asks their Agent to.",
      };
    }
    const who = this.claims.resolve(caller);
    if (!who.ok) return who;
    const nickname = this.agents.find(caller.agent)?.nickname;
    return this.brief.write(
      { agent: caller.agent, person: caller.person, ...(nickname === undefined ? {} : { nickname }) },
      page,
      write,
      caller.librarian === true,
    );
  }

  /**
   * The Librarian Feed (ADR 0045): what changed after the Librarian Cursor that may
   * change a Brief page, the Quiet Claims now, and the Brief's budget today. Only reads.
   */
  librarianFeed(): LibrarianFeedResponse {
    this.requireLegacyAccess();
    return librarianFeed({
      sql: this.ctx.storage.sql,
      toEvent: rowToEvent,
      quiet: () => {
        const answer = this.askChannel({ since: new Date().toISOString() });
        return answer.tasks.flatMap((task): QuietClaim[] => {
          const since = answer.quiet[task.number];
          const holder = task.claim?.holder;
          if (since === undefined || holder === undefined) return [];
          return [
            {
              task: task.number,
              title: task.title,
              holder: holder.kind === "agent" ? holder.agentId : holder.person,
              since,
            },
          ];
        });
      },
      briefPages: () => this.brief.count(),
      briefBudget: () => this.brief.budget(),
    });
  }

  /** Moves the Librarian Cursor: the librarian's token only (ADR 0045). */
  moveLibrarianCursor(
    caller: Caller,
    request: MoveLibrarianCursorRequest,
  ): { ok: true; cursor: number } | { ok: false; status: number; reason: string } {
    this.requireLegacyAccess();
    if (caller.agent === undefined || caller.librarian !== true) {
      return { ok: false, status: 403, reason: "Only the Channel's librarian moves its cursor." };
    }
    return moveLibrarianCursor(this.ctx.storage.sql, caller.agent, request.through, request.quiet);
  }

  /**
   * The Connector's `brief` tool (ADR 0042): one page and, for the overview or a page
   * there is none of, the list of pages. Bounded by the Brief's page cap, and no write.
   */
  askBrief(page: string, generation = this.binding.generation): { page: BriefPage | null; pages?: BriefPageSummary[] } {
    if (!this.bindingCurrent(generation)) throw new Error("Managed Channel access is closed until P3.");
    return this.brief.ask(page);
  }

  /** Whether `person` is the Channel's owner, an admin of its repo, asked of GitHub now (ADR 0044). */
  isOwner(person: PersonName, dev: boolean): Promise<{ ok: true; owner: boolean } | { ok: false; reason: string }> {
    return this.access.isOwner(person, dev);
  }

  /**
   * The Channel's Langfuse project with its secret key still sealed, for the Worker
   * alone: the settings route shows only `connection(...)` of it, and the Connector's
   * costs tool opens the key for its calls to Langfuse (ADR 0044). One row read.
   */
  langfuseProject(generation = this.binding.generation): StoredLangfuse | null {
    if (!this.bindingCurrent(generation)) throw new Error("Managed Channel access is closed until P3.");
    return this.langfuse.get();
  }

  /** Connects the Channel's Langfuse project, or replaces it. The Worker checked the owner and the keys. */
  setLangfuseProject(stored: StoredLangfuse): void {
    this.requireLegacyAccess();
    this.langfuse.set(stored);
  }

  /** Removes the Channel's Langfuse project. True when there was one. */
  removeLangfuseProject(): boolean {
    this.requireLegacyAccess();
    return this.langfuse.remove();
  }

  /** The Channel's notes, for any Person or Agent on it (ADR 0019). */
  /**
   * The `channel` tool of the read-only connector (ADR 0040): what is in progress,
   * what is stuck, what was said since `since`, narrowed by `about`. Bounded reads
   * through indexes, and no write.
   */
  askChannel(question: ChannelQuestion, generation = this.binding.generation): ChannelAnswer {
    if (!this.bindingCurrent(generation)) throw new Error("Managed Channel access is closed until P3.");
    const sql = this.ctx.storage.sql;
    return askChannel(
      {
        sql,
        claimedTasks: (limit) => this.tasks.claimed(limit),
        task: (number) => this.tasks.read(number),
        agent: (id) => this.agents.find(id),
        liveAgents: (limit) => this.agents.live(limit),
        isPerson: (name) => sql.exec("SELECT name FROM persons WHERE name = ?", name).toArray().length > 0,
        notes: (query) => this.memory.read(query),
        indexed: (name) => this.historyIndexes.built.has(name),
        toEvent: rowToEvent,
        quietAfterMs: this.quietAfterMs,
      },
      question,
    );
  }

  /**
   * Admits a call to the read-only connector (ADR 0040): its access token's grant must
   * still be live (one read by key), and its Person a Member, as for every Channel call.
   */
  admitConnector(
    repo: string,
    person: PersonName,
    grant: string,
    dev: boolean,
  ): Promise<AdmitResult & { generation?: number }> {
    if (!this.mcpGrants.live(grant)) {
      return Promise.resolve({ ok: false, status: 401, reason: "This sign-in ended. Connect the app again." });
    }
    return this.admit(repo, { kind: "session", person }, dev);
  }

  /** Starts the grant of a connector sign-in whose code was redeemed (ADR 0040). */
  startMcpGrant(id: string, person: PersonName, client: string, expiresAt: number): GrantResult {
    this.requireLegacyAccess();
    return this.mcpGrants.start(id, person, client, expiresAt);
  }

  /** Rotates a connector sign-in's grant for a refresh (ADR 0040). */
  rotateMcpGrant(id: string, generation: number, client: string, expiresAt: number): GrantResult {
    this.requireLegacyAccess();
    return this.mcpGrants.rotate(id, generation, client, expiresAt);
  }

  readMemory(query: MemoryQuery): MemoryReadResult {
    this.requireLegacyAccess();
    return this.memory.read(query);
  }

  /** Events with `seq` greater than `after`, oldest first. */
  history(after: number, limit: number): ChannelEvent[] {
    this.requireLegacyAccess();
    return this.ctx.storage.sql
      .exec<EventRow>("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?", after, limit)
      .toArray()
      .map(rowToEvent);
  }

  /**
   * The latest `count` Events with `seq` below `before`, oldest first: the stored ones and
   * the Local Events every reachable machine keeps (ADR 0037), with the Hosts it could not reach.
   */
  async latestEvents(count: number, before = Number.MAX_SAFE_INTEGER): Promise<HistoryPage> {
    if (this.managedClosed()) throw new Error("Managed Channel access is closed until P3.");
    const stored = this.ctx.storage.sql
      .exec<EventRow>("SELECT * FROM events WHERE seq < ? ORDER BY seq DESC LIMIT ?", before, count)
      .toArray()
      .map(rowToEvent);
    return this.withLocalEvents(stored, { before, limit: count });
  }

  /**
   * The latest `count` Events about Agent `agent` with `seq` below `before`, oldest
   * first: what it did, the Directives to it and its renames by others.
   */
  async latestEventsOfAgent(
    agent: AgentId,
    count: number,
    before = Number.MAX_SAFE_INTEGER,
  ): Promise<HistoryPage | IndexPending | IndexTooLarge> {
    this.requireLegacyAccess();
    const pending = this.pendingIndex("events_by_agent", "events_directives_to", "events_about_agent");
    if (pending) return pending;
    const sql = this.ctx.storage.sql;
    const rows = [
      ...sql.exec<EventRow>(
        `SELECT * FROM events INDEXED BY events_by_agent
         WHERE actor_kind = 'agent' AND actor_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
        agent,
        before,
        count,
      ),
      ...sql.exec<EventRow>(
        `SELECT * FROM events INDEXED BY events_directives_to
         WHERE type = 'directive' AND json_extract(payload, '$.to') = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
        agent,
        before,
        count,
      ),
      ...sql.exec<EventRow>(
        `SELECT * FROM events INDEXED BY events_about_agent
         WHERE type IN ('agent.rename', 'agent.stop') AND json_extract(payload, '$.agent') = ? AND seq < ?
         ORDER BY seq DESC LIMIT ?`,
        agent,
        before,
        count,
      ),
    ];
    // An Agent that renamed itself is in two of the reads: merging keeps each Event once.
    return this.withLocalEvents(rows.map(rowToEvent), { agent, before, limit: count });
  }

  /**
   * The latest `count` Events on Task `task` with `seq` below `before`, oldest first.
   * Verdicts are left out, as from the index: there may be several per Event, and the
   * Dashboard reads them with the Events they judge.
   */
  async latestEventsOfTask(
    task: TaskNumber,
    count: number,
    before = Number.MAX_SAFE_INTEGER,
  ): Promise<HistoryPage | IndexPending | IndexTooLarge> {
    this.requireLegacyAccess();
    const pending = this.pendingIndex("events_by_task");
    if (pending) return pending;
    const stored = this.ctx.storage.sql
      .exec<EventRow>(
        `SELECT * FROM events INDEXED BY events_by_task
         WHERE task = ? AND type <> 'verdict' AND seq < ? ORDER BY seq DESC LIMIT ?`,
        task,
        before,
        count,
      )
      .toArray()
      .map(rowToEvent);
    const page = await this.withLocalEvents(stored, { task, before, limit: count });
    // As from the index: a Task's history leaves its Verdicts out.
    return { ...page, events: page.events.filter((event) => event.type !== "verdict") };
  }

  /**
   * `stored`, merged with the Local Events the machines that keep them answer with for
   * `asked` (ADR 0037), cut to its limit, and what could not be read. Machines are asked
   * at once, each waited for at most the history wait.
   */
  private async withLocalEvents(stored: ChannelEvent[], asked: HistoryAsk): Promise<HistoryPage> {
    if (this.managedClosed()) throw new Error("Managed Channel access is closed until P3.");
    const generation = this.bindingState().generation;
    const { holders, unavailable } = this.historyHolders(asked);
    const pages = await Promise.all(
      holders.map(async (holder) => {
        const events = await this.askHistory(holder);
        return { holder, events };
      }),
    );
    if (this.managedClosed() || this.bindingState().generation !== generation)
      throw new Error("Managed Channel access is closed until P3.");
    for (const { holder, events } of pages) {
      if (events !== null) continue;
      const [person, tag] = this.socketIdentityTags(holder.ws);
      const who = tag?.startsWith(HOST_TAG) ? tag.slice(HOST_TAG.length) : (holder.asked.agent ?? person ?? "");
      unavailable.push({
        ...(tag?.startsWith(HOST_TAG) ? { host: who as HostId } : {}),
        agents: holder.asked.agent === undefined ? [] : [holder.asked.agent],
        reason: `history unavailable: ${who} did not answer in time`,
      });
    }
    return {
      events: mergePages([stored, ...pages.map((page) => page.events ?? [])], asked.limit),
      unavailable,
    };
  }

  /**
   * Which sockets to ask for `asked`, and which history is out of reach (ADR 0037). For one
   * Agent: its wrapper while attached, else its Host. For the feed or a Task: every attached
   * Host, and every attached wrapper whose machine has no attached Host.
   */
  private historyHolders(asked: HistoryAsk): { holders: HistoryHolder[]; unavailable: HistoryGap[] } {
    const holders: HistoryHolder[] = [];
    const unavailable: HistoryGap[] = [];
    if (asked.agent !== undefined) {
      const agent = this.agents.find(asked.agent);
      if (agent === null) return { holders, unavailable };
      const wrapper = this.wrapperSocket(agent.id, true);
      const host = agent.historyHost === undefined ? null : this.hostSocket(agent.historyHost, true);
      if (wrapper !== null) holders.push({ ws: wrapper, asked });
      else if (host !== null) holders.push({ ws: host, asked });
      else {
        unavailable.push({
          ...(agent.historyHost === undefined ? {} : { host: agent.historyHost }),
          agents: [agent.id],
          reason:
            agent.historyHost !== undefined
              ? this.unreachable(agent.historyHost)
              : this.wrapperSocket(agent.id) !== null
                ? oldSwitchboard(agent.id)
                : offlineReason(agent.id),
        });
      }
      return { holders, unavailable };
    }
    const hosts = new Set<HostId>();
    for (const host of this.hosts.list()) {
      const ws = this.hostSocket(host.id, true);
      if (ws !== null) {
        hosts.add(host.id);
        holders.push({ ws, asked });
      } else {
        unavailable.push({ host: host.id, agents: [], reason: this.unreachable(host.id) });
      }
    }
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) continue;
      const attached = ws.deserializeAttachment() as WrapperAttachment | null;
      if (attached?.agent === undefined || attached.history !== true) continue;
      if (this.wrapperSocket(attached.agent, true) !== ws) continue;
      const agent = this.agents.find(attached.agent);
      if (agent === null || (agent.historyHost !== undefined && hosts.has(agent.historyHost))) continue;
      holders.push({ ws, asked: { ...asked, agent: agent.id } });
    }
    return { holders, unavailable };
  }

  /** Why Host `id`'s Local Events cannot be read: it is away, or it runs a switchboard that keeps none. */
  private unreachable(id: HostId): string {
    return this.hostSocket(id) === null ? offlineReason(id) : oldSwitchboard(id);
  }

  /** Asks one socket for a page of the Local Events it keeps: its page, or null when it does not answer in time. */
  private askHistory(holder: HistoryHolder): Promise<ChannelEvent[] | null> {
    const [person, tag] = this.socketIdentityTags(holder.ws);
    if (person === undefined || tag === undefined) return Promise.resolve(null);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.historyReads.delete(id);
        resolve(null);
      }, this.historyWaitMs);
      this.historyReads.set(id, {
        person,
        tag,
        asked: holder.asked,
        answer: (events) => {
          clearTimeout(timer);
          this.historyReads.delete(id);
          resolve(events);
        },
      });
      const request: HistoryRequestMessage = { type: "history.request", id, ...holder.asked };
      if (!this.send(holder.ws, request)) this.historyReads.get(id)?.answer(null);
    });
  }

  /** `history.page` from a wrapper's or a Host's socket: the answer to a read asked of that socket. */
  private historyAnswered(ws: WebSocket, body: Record<string, unknown>): void {
    const read = typeof body.id === "string" ? this.historyReads.get(body.id) : undefined;
    if (read === undefined) return;
    const [person, tag] = this.socketIdentityTags(ws);
    if (person !== read.person || tag !== read.tag) return;
    if (typeof body.error === "string") {
      read.answer(null);
      return;
    }
    // Only its own Person's Agents' Local Events, inside what was asked.
    read.answer(cleanHistoryPage(body.events, person, read.asked));
  }

  /** The first named index not built, after trying once more if a new day's budget has begun. */
  private pendingIndex(...names: HistoryIndex[]): IndexPending | IndexTooLarge | undefined {
    const today = utcDay();
    if (today !== this.historyIndexesDay && names.some((name) => !this.historyIndexes.built.has(name))) {
      this.historyIndexesDay = today;
      this.historyIndexes = buildHistoryIndexes(this.ctx.storage.sql, today);
    }
    const tooLarge = names.find((name) => this.historyIndexes.tooLarge.has(name));
    if (tooLarge !== undefined) return { tooLarge };
    const pending = names.find((name) => !this.historyIndexes.built.has(name));
    return pending === undefined ? undefined : { pending };
  }

  /** The Events with these IDs, oldest first; IDs the Channel does not know are left out. */
  eventsById(ids: readonly string[]): ChannelEvent[] {
    this.requireLegacyAccess();
    if (ids.length === 0) return [];
    const stored = this.ctx.storage.sql
      .exec<EventRow>(`SELECT * FROM events WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY seq`, ...ids)
      .toArray()
      .map(rowToEvent);
    // A recent Local Event is still known here; older ones are only on their machine.
    const recent = ids.flatMap((id) => this.recentLocal.get(id) ?? []);
    return recent.length === 0 ? stored : mergePages([stored, recent], Number.MAX_SAFE_INTEGER);
  }

  /** The first `count` Wakes with `seq` above `after`, oldest first. */
  wakesAfter(after: number, count: number): ChannelEvent[] | IndexPending | IndexTooLarge {
    this.requireLegacyAccess();
    const pending = this.pendingIndex("events_wakes");
    if (pending) return pending;
    return this.ctx.storage.sql
      .exec<EventRow>(
        "SELECT * FROM events INDEXED BY events_wakes WHERE type = 'wake' AND seq > ? ORDER BY seq LIMIT ?",
        after,
        count,
      )
      .toArray()
      .map(rowToEvent);
  }

  /** Every Person who has joined the Channel. */
  listPersons(): Person[] {
    this.requireLegacyAccess();
    return this.ctx.storage.sql.exec<PersonRow>("SELECT * FROM persons ORDER BY name").toArray().map(rowToPerson);
  }

  /**
   * Upgrades an already-admitted request to the live stream. The Worker passes the
   * admitted Person as `?person=`, the Agent when the stream was opened with an
   * Agent token as `?agent=`, and the resume cursor as `?after=`. An Agent's stream
   * is its wrapper's: only it may send that Agent's Hook and Proxy Events.
   * A cursor more than `MAX_STREAM_REPLAY` Events behind is not replayed: the client
   * is told to reload its snapshot instead.
   */
  override async fetch(request: Request): Promise<Response> {
    if (this.binding.state === "linked" && new URL(request.url).pathname === POLICY_INVALIDATION_PATH)
      return this.invalidateManagedFetch(request);
    const url = new URL(request.url);
    const managedRepo = MANAGED_STREAM_PATH.exec(url.pathname)?.[1];
    if (managedRepo !== undefined) return this.#admitManagedStream(request, url, managedRepo);
    if (this.managedClosed()) return new Response("Managed Channel access is closed until P3.", { status: 403 });
    const generation = this.binding.generation;
    if (url.searchParams.has("generation") && Number(url.searchParams.get("generation")) !== generation)
      return new Response("Binding changed", { status: 403 });
    const name = url.searchParams.get("person");
    const agent = url.searchParams.get("agent");
    const host = url.searchParams.get("host");
    const after = url.searchParams.get("after");
    if (name === null) return new Response("Missing person", { status: 400 });

    if (host !== null) {
      // A Host's socket only carries what the Channel asks of that Host: no stream.
      if (this.hosts.find(name, host) === null) {
        return Response.json({ error: `You have no Host named ${host} on this Channel.` }, { status: 404 });
      }
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server, this.socketTags([name, hostTag(hostIdFor(name, host))], generation));
      server.serializeAttachment({
        at: Date.now(),
        ...(url.searchParams.get("history") === "1" ? { history: true } : {}),
      } satisfies HostAttachment);
      this.hosts.attach(name, host);
      await this.watchMembers();
      if (!this.bindingCurrent(generation)) return new Response("Binding changed", { status: 403 });
      return new Response(null, { status: 101, webSocket: client });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(
      server,
      this.socketTags(agent === null ? [name] : [name, agentTag(agent as AgentId)], generation),
    );
    // Everything below is synchronous, so no other Event can be appended
    // between the backlog and the live stream: none is missed or sent twice.
    if (after !== null) {
      // `seq` is a time, not a count (ADR 0037): one Event more than a replay holds
      // says the stream is too far behind.
      const missed = this.history(Number(after), MAX_STREAM_REPLAY + 1);
      if (missed.length > MAX_STREAM_REPLAY) this.send(server, { type: "reload" });
      else for (const event of missed) this.send(server, { type: "event", event });
    }
    for (const agent of this.agents.list()) this.send(server, { type: "agent", agent });
    this.#joinPerson(name);
    await this.watchMembers();
    if (!this.bindingCurrent(generation)) return new Response("Binding changed", { status: 403 });
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * B4a-2: admits a WebSocket to a linked Channel. Who it is comes only from the credential
   * verified here (a native session by header or same-origin cookie, or an agent credential by
   * header), never from the query, a header naming someone, or a frame. The Organization decides
   * `channel.subscribe`, and the socket holds the lease it issued, which the alarm renews.
   *
   * This is eligibility only. Each frame from the socket gets its own decision (`#managedFrame`), and
   * so does everything sent to it, at the send (`#sendManaged`): the answers to its own frames, and
   * what the pump sends (`managedPump`) from the Event after `after` on. It is not sent the roster,
   * its Person does not join, and its attachment names no Agent, which would start Directive delivery.
   */
  async #admitManagedStream(request: Request, url: URL, repo: string): Promise<Response> {
    const denied = () => managedError(404, "resource_denied");
    const unavailable = () => managedError(503, "authority_unavailable");
    const binding = this.bindingState();
    const { workspace, generation } = binding;
    const organizationId = workspace ? workspaceParent(workspace) : null;
    if (
      request.method !== "GET" ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
      !this.bindingCurrent(generation, true) ||
      !workspace ||
      !binding.operation ||
      !organizationId ||
      !this.env.CHANNEL.idFromName(repo).equals(this.ctx.id)
    )
      return denied();
    // `after` alone. A credential in the URL, a named identity and `host` are refused like any other
    // parameter.
    const query = [...url.searchParams];
    if (
      query.length > 1 ||
      query.some(([key, value]) => key !== "after" || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    )
      return denied();

    const authorization = request.headers.get("Authorization");
    let actor: ChannelAuthorization["actor"];
    let login: PersonName | null = null;
    let credentialExpiresAt: number | undefined;
    if (authorization?.startsWith("Bearer m1.")) actor = { token: authorization.slice("Bearer ".length).trim() };
    else {
      // A browser sends the cookie on a cross-site upgrade too, so it needs this very origin.
      if (authorization === null && request.headers.get("Origin") !== url.origin) return denied();
      let claims: NativeSessionClaims | null;
      try {
        claims = await authorityRequest(() => readNativeClaims(request, url, this.env));
      } catch {
        return unavailable();
      }
      if (claims === null) return denied();
      actor = claims.actor;
      login = claims.login;
      credentialExpiresAt = claims.expiresAt;
    }

    const org = this.env.ORGANIZATION.getByName(organizationId);
    let issued: Awaited<ReturnType<typeof org.issueChannelLease>>;
    try {
      issued = await authorityRequest(
        async () =>
          await org.issueChannelLease({
            actor,
            ...(credentialExpiresAt === undefined ? {} : { credentialExpiresAt }),
            action: "channel.subscribe",
            generation,
            requestId: crypto.randomUUID(),
            resource: {
              kind: "workspace",
              organizationId,
              id: workspace,
              channel: repo,
              targetId: "stream",
              operation: "stream.subscribe",
            },
          }),
      );
    } catch {
      return unavailable();
    }
    if (!issued.ok) return denied();
    const { value: lease, subject } = issued;

    let agent: Agent | null = null;
    if (subject.kind === "execution") {
      agent = this.#admittedAgent(subject.executionId);
      if (agent === null) return denied();
    }
    const person = agent?.person ?? login;
    if (person === null) return denied();
    // Everything that may have changed across an await, read again at this moment. The binding
    // comes first: only a linked Channel gets the permit tables this constructor creates.
    const eligible = (held: StreamLease | undefined): boolean =>
      this.bindingCurrent(generation, true) &&
      this.binding.workspace === workspace &&
      this.binding.operation === binding.operation &&
      streamLeaseCurrent(held, this.binding, new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace)) &&
      (subject.kind !== "execution" ||
        (agent !== null && this.registeredExecutionActive(agent.id, subject.executionId)));
    if (!eligible(lease)) return denied();

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(
      server,
      this.socketTags(agent === null ? [person] : [person, agentTag(agent.id)], generation),
    );
    const newest = this.#newestEvent();
    const [after] = query.map(([, value]) => Math.min(Number(value), newest));
    server.serializeAttachment({
      managedLease: lease,
      managedSubject: subject,
      managedChannel: repo,
      managedStream: { after: after ?? newest },
    } satisfies SocketNotes);
    if (after !== undefined && after < newest) this.managedPump?.wake();
    let scheduled = true;
    try {
      // Only ever sooner: new sockets must not put off a renewal the others are waiting for.
      await this.alarms.wakeBy("stream-leases", leaseWake(server) ?? Date.now());
      // An earlier deadline that stands may have lost its alarm to a failed arm.
      await this.alarms.arm();
    } catch {
      scheduled = false;
    }
    // The lease it holds now: the renewal job may have replaced the one issued above.
    if (scheduled && eligible(heldLease(server)?.lease)) return new Response(null, { status: 101, webSocket: client });
    this.#reclaimManaged(server);
    try {
      // A failed arm leaves the deadline's row behind. With no lease left it goes; otherwise it
      // stays, at worst early for the others, and is armed again.
      if (this.ctx.getWebSockets().some((ws) => heldLease(ws) !== undefined)) await this.alarms.arm();
      else await this.alarms.set("stream-leases", null);
    } catch {
      /* Best effort: a stray deadline only wakes the job, which finds nothing to renew. */
    }
    return scheduled ? denied() : unavailable();
  }

  /** The one local Agent an execution is registered to, or null: also when none was ever registered here. */
  #admittedAgent(executionId: string): Agent | null {
    let rows: { agent: AgentId }[];
    try {
      rows = this.ctx.storage.sql
        .exec<{ agent: AgentId }>(
          "SELECT agent FROM m1_agent_executions WHERE executionId=? AND active=1 LIMIT 2",
          executionId,
        )
        .toArray();
    } catch (error) {
      // The table is made by the first managed registration.
      if (error instanceof Error && error.message.includes("no such table: m1_agent_executions")) return null;
      throw error;
    }
    const [row] = rows;
    return row !== undefined && rows.length === 1 ? (this.agents.find(row.agent) ?? null) : null;
  }

  /** Generation zero is implicit for legacy and never-linked sockets. */
  private socketTags(identity: string[], generation: number): string[] {
    return generation === 0 ? identity : [...identity, `binding:${generation}`];
  }

  /** Binding metadata must not occupy the legacy Person/Agent/Host identity slots. */
  private socketIdentityTags(ws: WebSocket, tags = this.ctx.getTags(ws)): string[] {
    // Generation zero sockets use precisely the legacy identity tags. Once a
    // transition has occurred, also handle old sockets still completing close.
    return this.binding.generation === 0 && !tags.includes("binding:0")
      ? tags
      : tags.filter((tag) => !tag.startsWith("binding:"));
  }

  /**
   * The stream is receive-only except for what a wrapper says about its own Agent: its Hook
   * and Proxy Events (with the reply on the same socket), what it holds for the next turn,
   * whether it typed an Interrupt or Directive, and its Wakes. Clients do everything else
   * over HTTP.
   */
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> | undefined {
    // An admitted managed socket: each frame has its own checks and permit (B4a-3), and nothing below runs.
    if (this.binding.state === "linked" && this.binding.workspace !== null) {
      const held = heldLease(ws);
      if (held !== undefined) {
        const floor = new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(this.binding.workspace);
        if (!streamLeaseCurrent(held.lease, this.binding, floor)) {
          this.#reclaimManaged(ws);
          return;
        }
        // Its sender pays for every frame, before it is read.
        if (!this.frameLimits.takeSender(held.subject)) return;
        const frame = parseManagedFrame(message);
        return frame === null ? undefined : this.frameQueues.push(ws, frame);
      }
    }
    // No transition has ever occurred at generation zero. Missing tags remain
    // generation zero after a restart; a later transition checks them as stale.
    if (
      this.managedClosed() ||
      (this.binding.generation !== 0 &&
        (this.ctx.getTags(ws).find((tag) => tag.startsWith("binding:")) ?? "binding:0") !==
          `binding:${this.binding.generation}`)
    ) {
      ws.close(1008, "Managed Channel access is closed until P3.");
      return;
    }
    if (typeof message !== "string") return;
    let frame: unknown;
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof frame !== "object" || frame === null) return;
    const type = (frame as { type?: unknown }).type;
    if (
      type !== "hook" &&
      type !== "proxy" &&
      type !== "delivery.ack" &&
      type !== "directive.ack" &&
      type !== "interrupt.attach" &&
      type !== "interrupt.result" &&
      type !== "directive.result" &&
      type !== "wake" &&
      type !== "wake.capped" &&
      type !== "transcript.page" &&
      type !== "terminal.text" &&
      type !== "host.spawn.failed" &&
      type !== "host.control.failed" &&
      type !== "host.paused" &&
      type !== "host.allow.result" &&
      type !== "terminal.watch" &&
      type !== "terminal.input" &&
      type !== "terminal.screen" &&
      type !== "terminal.refused" &&
      type !== "terminal.attached" &&
      type !== "history.page"
    ) {
      return;
    }
    const [person, tag] = this.socketIdentityTags(ws);
    if (person === undefined) return;
    if (type === "history.page") {
      this.historyAnswered(ws, frame as Record<string, unknown>);
      return;
    }
    if (type === "host.spawn.failed") {
      // Only a Host's own socket answers for its spawns.
      const host = tag?.startsWith(HOST_TAG) ? tag.slice(HOST_TAG.length + person.length + 1) : null;
      const { spawn, reason } = frame as { spawn?: unknown; reason?: unknown };
      if (host === null || typeof spawn !== "string" || typeof reason !== "string") return;
      this.hosts.hostFailed(person, host, spawn, reason.slice(0, MAX_SPAWN_FAILURE_LENGTH) || "no reason given");
      return;
    }
    if (type === "host.allow.result") {
      const host = tag?.startsWith(HOST_TAG) ? tag.slice(HOST_TAG.length + person.length + 1) : null;
      const { id, ok, reason } = frame as Record<string, unknown>;
      if (host === null || typeof id !== "string" || typeof ok !== "boolean") return;
      const why = typeof reason === "string" ? reason.slice(0, MAX_SPAWN_FAILURE_LENGTH) : undefined;
      this.hosts.allowAnswered(hostIdFor(person, host), id, ok, why);
      return;
    }
    if (type === "host.control.failed" || type === "host.paused") {
      // Only a Host's own socket answers for its Agents (ADR 0028).
      const host = tag?.startsWith(HOST_TAG) ? tag.slice(HOST_TAG.length + person.length + 1) : null;
      if (host === null) return;
      const { action, agent, by, reason } = frame as Record<string, unknown>;
      if (typeof agent !== "string" || agent.split("/").length !== 3) return;
      if (type === "host.paused") {
        this.hosts.hostPaused(person, host, agent as AgentId);
        return;
      }
      if ((action !== "stop" && action !== "pause" && action !== "resume") || typeof by !== "string") return;
      if (typeof reason !== "string") return;
      this.hosts.controlFailed(person, host, {
        action,
        agent: agent as AgentId,
        by,
        reason: reason.slice(0, MAX_SPAWN_FAILURE_LENGTH) || "no reason given",
      });
      return;
    }
    // The Agent whose token opened this socket; a Person's socket speaks for no Agent.
    const socketAgent = tag?.startsWith(AGENT_TAG) ? (tag.slice(AGENT_TAG.length) as AgentId) : null;
    const body = frame as Record<string, unknown>;
    if (type === "terminal.watch" || type === "terminal.input") {
      // Only a Person's own socket, the Dashboard's, watches and types (ADR 0021).
      if (tag !== undefined) return;
      if (type === "terminal.watch") this.terminalWatch(ws, body);
      else this.terminalInput(ws, person, body);
      return;
    }
    if (type === "terminal.screen" || type === "terminal.refused" || type === "terminal.attached") {
      // Only the Agent's own wrapper speaks for its terminal.
      if (socketAgent === null || body.agent !== socketAgent) return;
      if (type === "terminal.attached") {
        const attached = parseAttached(body, socketAgent);
        if (attached === null) return;
        const { type: _, ...payload } = attached;
        this.append({
          type: "terminal.attached",
          actor: { kind: "agent", agentId: socketAgent },
          capture: null,
          payload,
        });
        return;
      }
      const out = type === "terminal.screen" ? parseScreen(body, socketAgent) : parseRefused(body, socketAgent);
      if (out === null) return;
      for (const watcher of this.watchersOf(socketAgent)) this.send(watcher, out);
      return;
    }
    if (type === "interrupt.attach" || type === "interrupt.result" || type === "directive.result") {
      // Only the Agent's own wrapper may speak for it.
      const agent = body.agent;
      if (typeof agent !== "string" || agent !== socketAgent) return;
      if (type === "interrupt.attach") {
        // Kept on the socket itself, so it survives hibernation and goes when the socket does.
        // A wrapper that keeps its Agent's Local Events says so (ADR 0037).
        const attached: WrapperAttachment = {
          agent: agent as AgentId,
          at: Date.now(),
          ...(body.history === true ? { history: true } : {}),
        };
        note(ws, attached);
        // Tells the wrapper its Agent's Interrupts and Directives come here from now on.
        this.send(ws, { type: "interrupt.attached", agent: agent as AgentId });
        // And whether anyone watches its terminal, so a new run of the wrapper starts streaming.
        this.send(ws, this.watchersMessage(agent as AgentId));
        // Directives sent before it attached are typed now (ADR 0025).
        this.directives.attached(agent as AgentId);
        return;
      }
      const result = parseInterruptResult(body);
      if (result === null) return;
      if (type === "interrupt.result") this.relay.interruptAnswered(result);
      else this.directives.answered(result.agent, result.id, result.typed ? "typed" : result.reason);
      return;
    }
    if (type === "transcript.page") {
      // Only the read Agent's own wrapper answers for its transcript, and only what was asked of it.
      const read = typeof body.id === "string" ? this.transcriptReads.get(body.id) : undefined;
      if (read === undefined || body.agent !== read.agent || body.agent !== socketAgent) return;
      if (typeof body.error === "string") {
        read.answer(body.error.slice(0, 300) || "no reason given");
        return;
      }
      const page = cleanTranscriptPage(body.page);
      read.answer(page ?? "its page was not one the Channel can read");
      return;
    }
    if (type === "terminal.text") {
      // Only the read Agent's own wrapper answers for its screen, and only what was asked of it.
      const read = typeof body.id === "string" ? this.terminalReads.get(body.id) : undefined;
      if (read === undefined || body.agent !== read.agent || body.agent !== socketAgent) return;
      if (typeof body.error === "string") {
        read.answer(body.error.slice(0, 300) || "no reason given");
        return;
      }
      read.answer(cleanTerminalText(body) ?? "its screen was not one the Channel can read");
      return;
    }
    if (type === "wake" || type === "wake.capped") {
      // The wrapper woke its idle Agent, or stopped at the cap. Only the Agent's own wrapper may say so.
      const agent = body.agent;
      if (typeof agent !== "string" || agent !== socketAgent) return;
      if (type === "wake.capped") {
        this.wakes.capped(agent as AgentId);
        return;
      }
      const strings = (value: unknown) =>
        Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
      this.wakes.woke(agent as AgentId, strings(body.deliveries), strings(body.directives));
      return;
    }
    if (type === "delivery.ack" || type === "directive.ack") {
      // The wrapper holds these for its Agent's next turn. Only the Agent's own Person may say so.
      const agent = body.agent;
      if (typeof agent !== "string" || !Array.isArray(body.ids)) return;
      if (agent !== socketAgent) return;
      const ids = body.ids.filter((id): id is string => typeof id === "string");
      if (type === "delivery.ack") this.relay.acknowledge(agent as AgentId, ids);
      else this.directives.acknowledge(agent as AgentId, ids);
      return;
    }
    this.send(
      ws,
      type === "hook" ? this.hooks.receive(person, socketAgent, body) : this.proxy.receive(person, socketAgent, body),
    );
  }

  /**
   * The execution whose socket this is, over the link this Channel has now: its one active local
   * Agent, on that Agent's own socket. Null when there is none. It does not look at the lease,
   * which `#frameSender` and `#sendManaged` each check for themselves.
   */
  #socketExecution(ws: WebSocket): FrameSender | null {
    const held = heldLease(ws);
    const { workspace, operation, generation } = this.binding;
    const organizationId = workspace ? workspaceParent(workspace) : null;
    if (held === undefined || !workspace || !operation || !organizationId) return null;
    const { subject, channel } = held;
    if (subject.kind !== "execution") return null;
    const agent = this.#admittedAgent(subject.executionId);
    if (agent === null || !this.registeredExecutionActive(agent.id, subject.executionId)) return null;
    const [person, tag] = this.socketIdentityTags(ws);
    if (person !== agent.person || tag !== agentTag(agent.id)) return null;
    return { agent, subject, organizationId, workspace, operation, generation, channel };
  }

  /**
   * Who sent `frame`, or null when it may have no effect now. The sender is the socket's verified
   * subject (`#socketExecution`); the frame only has to agree. With `before`, an earlier answer,
   * everything must still be as it was then; a renewed lease is fine. A lapsed lease ends the socket.
   */
  #frameSender(ws: WebSocket, frame: ManagedFrame, before?: FrameSender): FrameSender | null {
    const held = heldLease(ws);
    if (held === undefined || ws.readyState !== WebSocket.READY_STATE_OPEN) return null;
    const { workspace } = this.binding;
    if (!this.bindingCurrent(held.lease.generation, true) || !workspace) return null;
    const floor = new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace);
    if (!streamLeaseCurrent(held.lease, this.binding, floor)) {
      this.#reclaimManaged(ws);
      return null;
    }
    const sender = this.#socketExecution(ws);
    if (sender === null || frame.agent !== sender.agent.id) return null;
    return before === undefined || sameSender(before, sender) ? sender : null;
  }

  /**
   * Runs one frame of a managed socket: check the sender, ask the Organization for a permit for
   * this frame alone, check again, commit it all in one transaction, then acknowledge it. A frame
   * that is refused at any point has no effect, not even a sign of life, and no answer unless the
   * sender may not write at all (`#refuseFrame`). Never rejects.
   */
  async #managedFrame(ws: WebSocket, frame: ManagedFrame): Promise<void> {
    try {
      const sender = this.#frameSender(ws, frame);
      // The shared budget last: only a frame about to ask for a permit may spend it, and only
      // within its owner's share. No known owner, no share.
      const owner = sender?.subject.ownerPersonId;
      if (sender === null || owner === undefined || !this.frameLimits.takeHook(owner)) return;
      const org = this.env.ORGANIZATION.getByName(sender.organizationId);
      const request = {
        action: "channel.update.write",
        resource: {
          kind: "workspace" as const,
          organizationId: sender.organizationId,
          id: sender.workspace,
          channel: sender.channel,
          targetId: sender.subject.executionId,
          operation: `frame.${frame.type}`,
        },
        generation: sender.generation,
        requestId: crypto.randomUUID(),
      };
      // The answer's time starts before the question: the decision may be as old as that.
      const until = Date.now() + ANSWER_MS;
      const issued = await authorityRequest(
        async () => await org.issueStreamPermit({ ...request, subject: sender.subject }),
      );
      if (issued.ok) this.#commitFrame(ws, frame, sender, request, issued.value, until);
      else this.#refuseFrame(ws, frame, sender, issued, until);
    } catch {
      // Refused, or the authority or local storage is unavailable: the frame has no effect.
    }
  }

  /** The synchronous end of `#managedFrame`. Throws, with memory as it was, when the frame may not commit. */
  #commitFrame(
    ws: WebSocket,
    frame: ManagedFrame,
    sender: FrameSender,
    request: Omit<PermitBinding, "actor" | "policyRevision">,
    permit: MutationPermit,
    until: number,
  ): void {
    const current = () => this.#frameSender(ws, frame, sender) !== null;
    if (!current()) return;
    const permits = new LocalMutationPermits(this.ctx.storage.sql);
    permits.observeRevision(sender.workspace, permit.policyRevision);
    const { agent, subject } = sender;
    const recentLocal = new Map(this.recentLocal);
    const files = this.hooks.remembered(agent.id);
    // An Event sent before is given back only to the Agent and the execution that sent it.
    const known = (id: string): ChannelEvent | null => {
      const event = this.recentLocal.get(id);
      return event?.actor.kind === "agent" &&
        event.actor.agentId === agent.id &&
        this.#localMadeBy.get(event) === subject.executionId
        ? event
        : null;
    };
    let acks: (HookCaptureReply | ProxyCaptureReply)[] = [];
    let recorded: ChannelEvent[] = [];
    try {
      this.ctx.storage.transactionSync(() => {
        // Again: the permit's own revision may just have ended the lease. And a lease renewed under a
        // newer policy, whose push has not arrived, outdates a permit decided before that policy.
        if (!current() || permit.actor.kind !== "execution") throw new AuthorityUnavailable();
        if (permit.policyRevision < (heldLease(ws)?.lease.policyRevision ?? Number.POSITIVE_INFINITY))
          throw new AuthorityUnavailable();
        permits.install(permit);
        const actor = { ...permit.actor, executionId: subject.executionId, workspaceId: sender.workspace };
        const { policyRevision } = permit;
        if (!permits.consume(permit.id, { ...request, actor, policyRevision })) throw new AuthorityUnavailable();
        const { action, resource, requestId } = request;
        const outcome = (outcome: string) =>
          appendManagedOutcome(this.ctx.storage.sql, "managed_outcome_outbox", permit.id, {
            requestId,
            actor,
            action,
            resource,
            policyRevision,
            outcome,
          });
        // Reserves room for the evidence before anything is recorded.
        outcome("pending_commit");
        if (frame.type === "hook") {
          recorded = this.hooks.record(agent.id, frame.events, known, MANAGED_TOUCHED_FILES);
          acks = [{ type: "hook.ack", recorded: frame.events.map(({ id }) => id), events: recorded }];
        } else {
          const digests = this.proxy.record(agent.id, frame.events, known);
          recorded = digests.flatMap(({ event }) => event ?? []);
          acks = digests.map(({ id, event }) => ({ type: "proxy.ack", id, ...(event === null ? {} : { event }) }));
        }
        outcome("committed");
        this.#queueManagedOutcomes();
      });
    } catch (error) {
      // SQL rolled back; memory does not by itself. (`lastSeq` only has to grow.)
      this.recentLocal.clear();
      for (const [id, event] of recentLocal) this.recentLocal.set(id, event);
      this.hooks.restore(agent.id, files);
      throw error;
    }
    for (const event of recorded) this.#localMadeBy.set(event, subject.executionId);
    // Only now: a frame that is rolled back forgets nothing.
    if (frame.type === "proxy") forgetOldProxyText(this.recentLocal);
    this.ctx.waitUntil(this.alarms.arm());
    // A sign of life changes the roster's memory and every attachment of the Agent, which no
    // rollback undoes: so it counts only once the frame is committed.
    this.agents.touch(agent.person, agent.id);
    this.#answerFrame(ws, sender, until, acks);
  }

  /**
   * Tells the sender of `frame` that it may not write, when that is what the Organization decided
   * under the policy the socket's lease was issued under. A client drops a refused Event for good, so
   * for every other refusal, and for one of an older or a newer policy, it hears nothing and
   * tries again. The reason is never more than `resource_denied`.
   */
  #refuseFrame(
    ws: WebSocket,
    frame: ManagedFrame,
    sender: FrameSender,
    refusal: { reason: string; policyRevision: number },
    until: number,
  ): void {
    if (refusal.reason !== STREAM_ACTION_DENIED) return;
    if (refusal.policyRevision !== heldLease(ws)?.lease.policyRevision) return;
    const reason = "resource_denied";
    const ids = frame.events.map(({ id }) => id);
    this.#answerFrame(
      ws,
      sender,
      until,
      frame.type === "hook"
        ? [{ type: "hook.refused", ids, reason }]
        : ids.map((id) => ({ type: "proxy.refused", id, reason })),
    );
  }

  /** Sends `answers` to `sender` on its own socket, each checked on its own, up to the first that cannot be sent. */
  #answerFrame(
    ws: WebSocket,
    sender: FrameSender,
    until: number,
    answers: readonly (HookCaptureReply | ProxyCaptureReply)[],
  ): void {
    for (const answer of answers)
      if (!this.#sendManaged(ws, answer, until, () => this.#stillSender(ws, sender))) return;
  }

  /** Whether the socket is still that execution's, whose run is active here, over the same link. */
  #stillSender(ws: WebSocket, sender: FrameSender): boolean {
    const now = this.#socketExecution(ws);
    return now !== null && sameSender(sender, now);
  }

  /** The highest stored `seq`, or 0. */
  #newestEvent(): number {
    return this.ctx.storage.sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events").one().seq ?? 0;
  }

  /**
   * What the pump reads, asks and sends with. It learns of a socket only here. `recipient` gives what
   * `#sendManaged` asks at every send: whether the socket is open and still belongs to whom it
   * belonged to when the Organization was asked. It must not look at the lease (`#sendManaged`).
   */
  #pumpHost(): PumpHost<WebSocket> {
    const isOpen = (ws: WebSocket) => ws.readyState === WebSocket.READY_STATE_OPEN;
    return {
      now: () => Date.now(),
      later: (ms, work) => {
        const timer = setTimeout(() => void work(), ms);
        return () => clearTimeout(timer);
      },
      workspace: () => (this.binding.state === "linked" ? this.binding.workspace : null),
      sockets: () => this.ctx.getWebSockets().filter((ws) => isOpen(ws) && heldLease(ws) !== undefined),
      held: (ws, now) => {
        const held = heldLease(ws);
        const { workspace } = this.binding;
        if (!held || !workspace || !isOpen(ws)) return null;
        const floor = new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace);
        return {
          subject: held.subject,
          channel: held.channel,
          revision: held.lease.policyRevision,
          current: streamLeaseCurrent(held.lease, this.binding, floor, now),
        };
      },
      recipient: (ws) => {
        const subject = heldLease(ws)?.subject;
        if (subject?.kind === "execution") {
          const asked = this.#socketExecution(ws);
          return asked && (() => isOpen(ws) && this.#stillSender(ws, asked));
        }
        if (!subject) return null;
        const { workspace, operation, generation } = this.binding;
        const same = JSON.stringify(subject);
        return () =>
          isOpen(ws) &&
          this.binding.operation === operation &&
          this.binding.workspace === workspace &&
          this.binding.generation === generation &&
          JSON.stringify(heldLease(ws)?.subject) === same;
      },
      notes: (ws) => notes(ws).managedStream,
      note: (ws, managedStream) => note(ws, { managedStream }),
      newest: () => this.#newestEvent(),
      events: (after) => {
        const read = managedEventWindow<EventRow>({
          sql: this.ctx.storage.sql,
          indexes: this.historyIndexes,
          workspace: this.binding.workspace ?? "",
          forward: true,
          start: after,
          page: PUMP_PAGE,
          wakes: false,
          // Sockets share a window, and who was refused for one of them must not hide a row from another.
          refusedAuthors: () => [],
          refusedAgents: () => [],
        });
        return (position, limit) => {
          const { rows, nextInternal, exhausted } = read(position, limit);
          return { events: rows.map(({ value }) => rowToEvent(value as EventRow)), next: nextInternal, exhausted };
        };
      },
      stamps: (events) => updateSources(this.ctx.storage.sql, events),
      run: (id) => {
        const association = this.managedAssociation(id);
        return association?.active === 1 ? association.executionId : undefined;
      },
      agent: (id) => this.agents.find(id),
      // `GET /api/tasks/:n` answers with this very value (`Tasks.get`), the claimer's login included (OD-26).
      task: (number) => this.tasks.read(number),
      ask: async ({ channel, ...question }) => {
        const { workspace, generation } = this.binding;
        const organizationId = workspace ? workspaceParent(workspace) : null;
        if (!workspace || !organizationId) return null;
        const org = this.env.ORGANIZATION.getByName(organizationId);
        const answer = await authorityRequest(
          async () =>
            await org.authorizeStreamFlush({
              ...question,
              generation,
              requestId: crypto.randomUUID(),
              resource: {
                kind: "workspace",
                organizationId,
                id: workspace,
                channel,
                targetId: "stream",
                operation: "stream.flush",
              },
            }),
        );
        return answer.ok ? { revision: answer.policyRevision, value: answer.value } : null;
      },
      observe: (workspace, revision) => {
        // The floor has one row: an answer about another Workspace must not replace it.
        if (this.binding.workspace !== workspace) return false;
        const permits = new LocalMutationPermits(this.ctx.storage.sql);
        if (revision < permits.revisionFloor(workspace)) return false;
        permits.observeRevision(workspace, revision);
        return true;
      },
      fits,
      send: (ws, message, until, recipient) => this.#sendManaged(ws, message, until, recipient),
    };
  }

  /**
   * The only way to send on a linked Channel's socket: its lease must be current for this link and
   * this policy revision, the answer it carries no older than `until`, and `recipient` must still
   * hold. `recipient` says who the socket belongs to and must not check the lease again, so that a
   * missing check here shows. Synchronous, so nothing can change between the checks and the send.
   * A failed check sends nothing and leaves the socket to its renewal, its next frame or the push.
   */
  #sendManaged(ws: WebSocket, message: Parameters<typeof send>[1], until: number, recipient: () => boolean): boolean {
    const { workspace } = this.binding;
    if (workspace === null) return false;
    const floor = new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace);
    if (!streamLeaseCurrent(notes(ws).managedLease, this.binding, floor)) return false;
    if (Date.now() >= until || !recipient()) return false;
    return send(ws, message);
  }

  /**
   * Sends an Interrupt to the wrapper of Agent `id`: the socket that most recently
   * said it belongs to that wrapper. False when there is none.
   */
  private interruptTo(
    id: AgentId,
    message:
      | InterruptMessage
      | DirectiveInterruptMessage
      | ApprovalDenyMessage
      | TranscriptRequestMessage
      | TerminalReadRequestMessage
      | TerminalWatchersMessage
      | TerminalInputFrame,
  ): boolean {
    const person = this.agents.find(id)?.person;
    if (person === undefined) return false;
    let target: { ws: WebSocket; at: number } | null = null;
    for (const ws of this.ctx.getWebSockets(person)) {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) continue;
      const attached = ws.deserializeAttachment() as WrapperAttachment | null;
      if (attached?.agent !== id) continue;
      if (target === null || attached.at > target.at) target = { ws, at: attached.at };
    }
    if (this.binding.state === "linked") {
      if (target === null || message.type !== "directive.interrupt") return false;
      const ws = target.ws;
      // Eligibility is not established by the old interrupt.attach message.
      if (!this.managedRecipientLease(ws, id)) return false;
      this.ctx.waitUntil(
        Promise.resolve()
          .then(() => this.dispatchManagedDirective(ws, message))
          .then((sent) => {
            if (!sent) this.directives.answered(id, message.directive.id, "wrapper-offline");
          }),
      );
      return true;
    }
    return target !== null && this.send(target.ws, message);
  }

  /** A managed recipient must be pinned by authenticated transport, never by a frame. */
  private managedRecipientLease(ws: WebSocket, agent: AgentId): StreamLease | undefined {
    if (this.binding.state !== "linked" || !this.binding.workspace) return undefined;
    const attached = ws.deserializeAttachment() as ManagedRecipientAttachment | null;
    const association = this.managedAssociation(agent);
    const tags = this.socketIdentityTags(ws);
    if (
      !attached ||
      attached.agent !== agent ||
      attached.executionId !== association?.executionId ||
      association?.active !== 1 ||
      tags[1] !== agentTag(agent) ||
      !this.ctx.getTags(ws).includes(`binding:${this.binding.generation}`) ||
      !streamLeaseCurrent(
        attached.managedLease,
        this.binding,
        new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(this.binding.workspace),
      )
    )
      return undefined;
    return attached.managedLease;
  }

  /** All delayed Directive callbacks resolve native evidence through one boundary.
   * No admitted socket names its Agent yet, so none is a recipient (B4a-4).
   */
  private async dispatchManagedDirective(
    ws: WebSocket,
    message: DirectiveMessage | DirectiveInterruptMessage,
  ): Promise<boolean> {
    if (this.binding.state !== "linked" || !this.binding.workspace) return false;
    const agent = message.agent;
    const lease = this.managedRecipientLease(ws, agent);
    const association = this.managedAssociation(agent);
    if (!lease || !association || association.active !== 1) return false;
    const directives = message.type === "directive.interrupt" ? [message.directive] : message.directives;
    // Never release a mixed batch on a single target/permit.
    if (directives.length !== 1) return false;
    const directive = directives[0];
    if (!directive || directive.to !== agent) return false;
    const org = this.env.ORGANIZATION.getByName(association.organizationId);
    let until = 0;
    const sent = await dispatchManagedEffect({
      sql: this.ctx.storage.sql,
      transaction: (write) => this.ctx.storage.transactionSync(write),
      binding: () => this.binding,
      lease: () => this.managedRecipientLease(ws, agent),
      id: directive.id,
      targetExecutionId: association.executionId,
      issue: (input) => {
        until = Date.now() + ANSWER_MS;
        return org.issueMutationPermit(input);
      },
      current: (source) => {
        const target = this.agents.find(agent);
        if (
          source.action !== "agent.directive.send" ||
          source.resource.targetId !== agent ||
          target === null ||
          target.presence === "gone" ||
          ws.readyState !== WebSocket.READY_STATE_OPEN
        )
          return false;
        const stored = this.ctx.storage.sql
          .exec<EventRow>("SELECT * FROM events WHERE id=? AND type='directive'", directive.id)
          .toArray()[0];
        if (!stored) return false;
        const event = rowToEvent(stored);
        if (
          event.type !== "directive" ||
          event.seq !== directive.seq ||
          event.payload.to !== agent ||
          event.payload.text !== directive.text
        )
          return false;
        if (message.type === "directive.interrupt")
          return (
            target.canReceiveInterrupts === true &&
            target.presence !== "paused" &&
            this.directives.pending(agent, directive.id)
          );
        const row = this.ctx.storage.sql
          .exec<{ data: string }>("SELECT data FROM directive_deliveries WHERE id=? AND agent=?", directive.id, agent)
          .toArray()[0];
        return !!row && row.data === JSON.stringify(directive);
      },
      // The one `recipient` that checks the lease again: `managedRecipientLease` has other callers, and
      // nothing reaches this yet. B4a-4b splits out who the recipient is before it opens W12.
      effect: () => this.#sendManaged(ws, message, until, () => this.managedRecipientLease(ws, agent) !== undefined),
    });
    this.#queueManagedOutcomes();
    this.ctx.waitUntil(this.alarms.arm());
    return sent;
  }

  /**
   * The Task Agent `id` works on now: its newest Claim not yet finished (#56), or null.
   * Its Hook and Proxy Events are about this Task as they arrive.
   */
  private currentTask(id: AgentId): TaskNumber | null {
    return workingTasks(this.tasks.held(id), id)[0]?.number ?? null;
  }

  /** The files Agent `id` has edited, most recently first, or null when the Channel has no such Agent. */
  touchedFiles(id: AgentId): TouchedFile[] | null {
    this.requireLegacyAccess();
    return this.agents.has(id) ? this.hooks.touchedFiles(id) : null;
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      // The close is answered, or the client's connection never ends (ADR 0052). A code the
      // client may not send back (1005 "no code", 1006, 1015) is answered with 1000.
      ws.close(answerableCode(code), reason);
    } catch {
      // Already closed.
    }
    this.frameQueues?.clear(ws);
    if (this.binding.state === "linked") this.managedHistoryAdapter?.disconnect(ws);
    const [person, tag] = this.socketIdentityTags(ws);
    if (person !== undefined && tag?.startsWith(HOST_TAG)) {
      await this.hosts.detached(person, tag.slice(HOST_TAG.length + person.length + 1));
    }
    if (tag === undefined) {
      // A watcher left: each Agent it watched is told how many are left.
      const watched = (ws.deserializeAttachment() as WatchAttachment | null)?.watch ?? [];
      for (const agent of watched) this.tellWatchers(agent);
    }
  }

  /** `terminal.watch` from a Person's socket: start or stop watching an Agent's terminal. */
  private terminalWatch(ws: WebSocket, body: Record<string, unknown>): void {
    const { agent, on } = body;
    if (typeof agent !== "string" || typeof on !== "boolean" || !this.agents.has(agent as AgentId)) return;
    const id = agent as AgentId;
    const watch = (ws.deserializeAttachment() as WatchAttachment | null)?.watch ?? [];
    const next = on ? (watch.includes(id) ? watch : [...watch, id]) : watch.filter((a) => a !== id);
    if (next.length > MAX_WATCHED) return;
    note(ws, { watch: next } satisfies WatchAttachment);
    this.tellWatchers(id);
  }

  /** `terminal.input` from a Person's socket: carried to the Agent's wrapper, which decides. */
  private terminalInput(ws: WebSocket, person: string, body: Record<string, unknown>): void {
    const input = parseInput(body, person);
    if (input === null) return;
    const refuse = (reason: string) =>
      this.send(ws, { type: "terminal.refused", agent: input.agent, fingerprint: "", seq: input.seq, reason });
    if (!this.inputRate.take(ws)) {
      refuse("too many keystrokes a second; this one was dropped");
      return;
    }
    if (!this.agents.has(input.agent) || !this.interruptTo(input.agent, input)) {
      refuse("the Agent's wrapper is not connected");
    }
  }

  /** Every open Person's socket watching Agent `id`. A closing one is not open. */
  private watchersOf(id: AgentId): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) return false;
      if (this.socketIdentityTags(ws)[1] !== undefined) return false;
      return (ws.deserializeAttachment() as WatchAttachment | null)?.watch?.includes(id) === true;
    });
  }

  /** Tells Agent `id`'s wrapper who watches it, so it streams only while someone does. */
  private tellWatchers(id: AgentId): void {
    this.interruptTo(id, this.watchersMessage(id));
  }

  private watchersMessage(id: AgentId): TerminalWatchersMessage {
    const watchers = this.watchersOf(id);
    const persons = [...new Set(watchers.map((ws) => this.socketIdentityTags(ws)[0] ?? ""))]
      .filter((p) => p !== "")
      .sort();
    return { type: "terminal.watchers", agent: id, count: watchers.length, persons };
  }

  /** Every Host on the Channel, with whether it is Live. */
  listHosts(): { hosts: Host[]; cap: number; running: number } {
    this.requireLegacyAccess();
    return { hosts: this.hosts.list(), cap: this.hostCap(), running: this.hosts.running() };
  }

  private leadCap(): number {
    const cap = Number(this.env.LEAD_AGENTS_LIVE_CAP);
    return Number.isInteger(cap) && cap >= 0 ? cap : DEFAULT_LEAD_AGENTS_LIVE_CAP;
  }

  private hostCap(): number {
    const cap = Number(this.env.HOST_AGENTS_LIVE_CAP);
    return Number.isInteger(cap) && cap >= 0 ? cap : DEFAULT_HOST_AGENTS_LIVE_CAP;
  }

  /** Registers one of `person`'s Hosts, or updates its folders and mode, and joins them. */
  registerHost(person: PersonName, request: RegisterHostRequest): Host {
    this.requireLegacyAccess();
    this.#joinPerson(person);
    return this.hosts.register(person, request);
  }

  /** A signed allow-list change for one of `person`'s Hosts, passed on to the Host to judge (ADR 0028). */
  setHostAllow(person: PersonName, name: string, request: SetHostAllowRequest) {
    this.requireLegacyAccess();
    this.#joinPerson(person);
    return this.hosts.setAllow(person, name, request);
  }

  removeHost(person: PersonName, name: string): boolean {
    this.requireLegacyAccess();
    return this.hosts.remove(person, name);
  }

  /** Starts an Agent on one of the caller's Person's Hosts (ADR 0015), for the Person or their lead (ADR 0018). */
  async spawnAgent(caller: Caller, request: SpawnAgentRequest): Promise<SpawnResult> {
    this.requireLegacyAccess();
    // A hand-off names an Agent the Channel knows (ADR 0024); the new session reads its summary.
    if (request.from !== undefined && !this.agents.has(request.from)) {
      return { ok: false, status: 404, reason: `No Agent ${request.from} on this Channel to continue.` };
    }
    if (caller.agent === undefined) {
      this.#joinPerson(caller.person);
      return this.hosts.spawn({ person: caller.person }, request);
    }
    const lead = this.lead(caller.agent, "start Agents");
    if (!lead.ok) return lead;
    return this.hosts.spawn({ person: caller.person, lead: caller.agent }, request);
  }

  /**
   * Stops an Agent a Host runs: for the Person (their own, or on a Host that allows them,
   * ADR 0028), or their lead over it.
   */
  stopAgent(caller: Caller, id: AgentId): ControlResult {
    this.requireLegacyAccess();
    if (caller.agent === undefined) {
      this.#joinPerson(caller.person);
      return this.hosts.control({ person: caller.person }, id, "stop");
    }
    const lead = this.lead(caller.agent, "stop Agents");
    if (!lead.ok) return lead;
    return this.hosts.control({ person: caller.person, lead: caller.agent }, id, "stop");
  }

  /** Pauses (ends the process of, keeping the session of) or resumes an Agent a Host runs: for a Person only (ADR 0028). */
  controlAgent(person: PersonName, id: AgentId, action: "pause" | "resume"): ControlResult {
    this.requireLegacyAccess();
    this.#joinPerson(person);
    return this.hosts.control({ person }, id, action);
  }

  /** Host `id`'s newest open socket, or null when it is Offline; with `history`, only one that answers history reads. */
  private hostSocket(id: HostId, history = false): WebSocket | null {
    let newest: { ws: WebSocket; at: number } | null = null;
    for (const ws of this.ctx.getWebSockets(hostTag(id))) {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) continue;
      const attached = ws.deserializeAttachment() as HostAttachment | null;
      const at = attached?.at ?? 0;
      if (newest === null || at > newest.at) newest = { ws, at };
    }
    if (newest === null) return null;
    if (history && (newest.ws.deserializeAttachment() as HostAttachment | null)?.history !== true) return null;
    return newest.ws;
  }

  /**
   * The socket that most recently said it is Agent `id`'s wrapper, or null; with
   * `history`, only when that wrapper answers history reads (ADR 0037).
   */
  private wrapperSocket(id: AgentId, history = false): WebSocket | null {
    const person = id.split("/")[0];
    if (person === undefined) return null;
    let target: { ws: WebSocket; attached: WrapperAttachment } | null = null;
    for (const ws of this.ctx.getWebSockets(person)) {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) continue;
      const attached = ws.deserializeAttachment() as WrapperAttachment | null;
      if (attached?.agent !== id) continue;
      if (target === null || attached.at > target.attached.at) target = { ws, attached };
    }
    if (target === null || (history && target.attached.history !== true)) return null;
    return target.ws;
  }

  /** `person`'s sockets that carry the stream: theirs and their wrappers', not their Hosts'. */
  private personSockets(person: PersonName): WebSocket[] {
    return this.ctx.getWebSockets(person).filter((ws) => !this.socketIdentityTags(ws)[1]?.startsWith(HOST_TAG));
  }

  private append<K extends EventType>(event: NewEvent<K>): ChannelEvent {
    const stored = this.insert(crypto.randomUUID(), event);
    if (!stored) throw new Error("Event ID collision");
    return stored;
  }

  /**
   * Records an Event under `id` and broadcasts it, or returns null when the Channel
   * already has that ID. A Local Event is given its place and broadcast but not stored:
   * its machine keeps it (ADR 0037).
   */
  private insert<K extends EventType>(id: string, event: NewEvent<K>): ChannelEvent | null {
    const at = new Date().toISOString();
    let recorded: ChannelEvent;
    if (isLocalEvent(event)) {
      // Only whether the ID is taken: the Event itself needs its own read check on a linked Channel.
      if (
        this.recentLocal.has(id) ||
        this.ctx.storage.sql.exec("SELECT 1 FROM events WHERE id = ?", id).toArray().length > 0
      )
        return null;
      recorded = JSON.parse(
        JSON.stringify({
          id,
          seq: this.nextSeq(),
          at,
          type: event.type,
          actor: event.actor,
          capture: event.capture,
          ...(event.task === undefined ? {} : { task: event.task }),
          ...(event.turn === undefined ? {} : { turn: event.turn }),
          payload: event.payload,
        }),
      ) as ChannelEvent;
      this.recentLocal.set(id, recorded);
      for (const oldest of this.recentLocal.keys()) {
        if (this.recentLocal.size <= RECENT_LOCAL_EVENTS) break;
        this.recentLocal.delete(oldest);
      }
    } else {
      const row = this.ctx.storage.sql
        .exec<EventRow>(
          `INSERT INTO events (seq, id, at, type, actor, capture, task, turn, payload, actor_kind, actor_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING *`,
          this.peekSeq(),
          id,
          at,
          event.type,
          JSON.stringify(event.actor),
          event.capture,
          event.task ?? null,
          event.turn ?? null,
          JSON.stringify(event.payload),
          ...actorColumns(event.actor),
        )
        .toArray()[0];
      if (!row) return null;
      this.lastSeq = row.seq;
      recorded = rowToEvent(row);
    }
    this.broadcast({ type: "event", event: recorded });
    // The Relay decides who hears about it, after this request.
    if (this.binding.workspace !== null && this.registrationEffects) {
      const event = recorded;
      this.registrationEffects.defer(() => this.relay.consider(event));
    } else this.relay.consider(recorded);
    return recorded;
  }

  /** The next `seq`, taken: see `peekSeq`. */
  private nextSeq(): number {
    const seq = this.peekSeq();
    this.lastSeq = seq;
    return seq;
  }

  /**
   * The `seq` the next Event gets: the time in microseconds, or one more than the last
   * `seq` given, whichever is larger (ADR 0037). It only grows and needs no stored
   * counter, and leaves room between stored Events for the Local Events made between them.
   */
  private peekSeq(): number {
    if (this.lastSeq === null) {
      this.lastSeq =
        this.ctx.storage.sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events").one().seq ?? 0;
    }
    return Math.max(this.lastSeq + 1, Date.now() * 1000);
  }

  /** Every callback dispatch uses this fence, including callbacks outside broadcast.
   * It sends nothing to a linked Channel's sockets: only `#sendManaged` does, and it checks each recipient.
   * The legacy branch does not deserialize attachments or touch storage.
   */
  private send(ws: WebSocket, message: Parameters<typeof send>[1]): boolean {
    if (this.binding.state !== "unlinked" || this.binding.version !== 1 || this.binding.workspace !== null)
      return false;
    if (
      this.binding.generation !== 0 &&
      (this.ctx.getTags(ws).find((tag) => tag.startsWith("binding:")) ?? "binding:0") !==
        `binding:${this.binding.generation}`
    )
      return false;
    return send(ws, message);
  }

  private broadcast(message: StreamMessage): void {
    if (this.binding.workspace !== null && this.registrationEffects) {
      this.registrationEffects.defer(() => this.broadcast(message));
      return;
    }
    if (this.binding.state === "linked") {
      this.managedPump?.mark(message);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(ws);
      if ((tags.find((tag) => tag.startsWith("binding:")) ?? "binding:0") !== `binding:${this.binding.generation}`)
        continue;
      if (!this.socketIdentityTags(ws, tags)[1]?.startsWith(HOST_TAG)) this.send(ws, message);
    }
  }
}

/**
 * What retention deletes with a pruned Agent (ADR 0031), each table naming it in `agent`
 * through an index: the files it edited, its Agent Tokens, and what waited for its next
 * turn or its next Interrupt. Its Events stay: they are the Channel's history.
 */
const AGENT_TABLES = [
  "touched_files",
  "agent_tokens",
  "deliveries",
  "directive_deliveries",
  "lost_claims",
  "interrupts",
] as const;

/**
 * The most rows one retention pass deletes for the Agents it prunes, so a pass stays
 * bounded however much they left: deleting a row also reads and writes its index
 * entries. An Agent with more is pruned on a later pass.
 */
const PRUNE_ROWS = 50;

/** How many stored Events the pump wants in one window of the history. */
const PUMP_PAGE = 1000;

/** How many Local Events the Channel remembers by ID (`recentLocal`). */
const RECENT_LOCAL_EVENTS = 5000;

/** Why a machine that is attached keeps no history to read: its switchboard is from before ADR 0037. */
function oldSwitchboard(holder: string): string {
  return `history unavailable: ${holder} runs a switchboard from before local history; update it to read its history`;
}

/** Where the Worker forwards a managed WebSocket upgrade: the route it came in on, with the canonical repo. */
const MANAGED_STREAM_PATH = /^\/r\/([^/]+\/[^/]+)\/api\/stream$/;

/** An agent credential to verify and nothing beside it, so no caller can name a Person (B1R-1). */
function credentialActor(actor: unknown): actor is { token: string } {
  if (!actor || typeof actor !== "object" || Object.keys(actor).join() !== "token") return false;
  const { token } = actor as { token: unknown };
  return typeof token === "string" && token.length <= 4096;
}

/** The tag on a WebSocket opened with an Agent's token. */
const AGENT_TAG = "agent:";

function agentTag(id: AgentId): string {
  return `${AGENT_TAG}${id}`;
}

/** The tag on a Host's WebSocket: `host:<person>/<name>`. */
const HOST_TAG = "host:";

function hostTag(id: HostId): string {
  return `${HOST_TAG}${id}`;
}

/** What a Host's socket carries: when it attached, so the newest one gets the Host's requests, and whether it answers history reads (ADR 0037). */
interface HostAttachment {
  at: number;
  history?: true;
}

/** What a wrapper's socket carries: the Agent whose Interrupts it types, since when, and whether it answers history reads. */
interface WrapperAttachment {
  agent: AgentId;
  at: number;
  history?: true;
}

/**
 * What the Channel keeps on a socket so it outlives this object's memory through
 * hibernation, beside what the socket's kind carries.
 */
interface SocketNotes {
  /** On an Agent's wrapper socket: what the roster heard from the Agent and may not have written. */
  heard?: Heard;
  /** On any of a Person's sockets: when the Person's access to the repo was last checked with GitHub. */
  checkedAt?: number;
  /**
   * On an admitted managed socket (B4a-1): its eligibility lease (the one every send checks),
   * the non-secret reference that renews it, and the Channel (repo) it was issued for.
   * Attachments survive hibernation, so a woken Channel renews or reclaims from these alone.
   * Never a token, cookie or digest.
   */
  managedLease?: StreamLease;
  managedSubject?: LeaseSubject;
  managedChannel?: string;
  /** How far the pump has come with this socket, and what it was refused. */
  managedStream?: StreamNotes;
  /** The deadline of a held lease the authority would not extend: reclaimed then, not renewed. */
  managedCapped?: number;
}

/** Who sent a managed frame, and the link it came over (`Channel.#frameSender`). */
interface FrameSender {
  agent: Agent;
  subject: Extract<LeaseSubject, { kind: "execution" }>;
  organizationId: string;
  workspace: string;
  operation: string;
  generation: number;
  channel: string;
}

/** Whether `now` is the sender `before` was, over the same link. A renewed lease or credential is fine. */
function sameSender(before: FrameSender, now: FrameSender): boolean {
  return (
    before.operation === now.operation &&
    before.workspace === now.workspace &&
    before.generation === now.generation &&
    before.agent.id === now.agent.id &&
    before.subject.executionId === now.subject.executionId
  );
}

/** The lease a managed socket holds, or undefined for every legacy or unadmitted socket. */
function heldLease(ws: WebSocket): (HeldLease & { channel: string }) | undefined {
  try {
    const { managedLease, managedSubject, managedChannel } = notes(ws);
    return managedLease && managedSubject && managedChannel
      ? { lease: managedLease, subject: managedSubject, channel: managedChannel }
      : undefined;
  } catch {
    return undefined;
  }
}

/** When the renewal job must next look at `ws`, or null when it holds no lease. */
function leaseWake(ws: WebSocket): number | null {
  const held = heldLease(ws);
  if (!held) return null;
  // At least LEASE_RETRY_MS away, so an unavailable authority is retried, not spun on; a capped
  // lease is only reclaimed, at its deadline.
  return notes(ws).managedCapped === held.lease.leaseExpiresAt
    ? held.lease.leaseExpiresAt
    : Math.max(Date.now() + LEASE_RETRY_MS, held.lease.leaseExpiresAt - LEASE_RENEW_AHEAD_MS);
}

/** What `ws` carries. */
function notes(ws: WebSocket): SocketNotes {
  return (ws.deserializeAttachment() as SocketNotes | null) ?? {};
}

/** Adds `part` to what `ws` carries, keeping the rest. */
function note(ws: WebSocket, part: SocketNotes | WrapperAttachment | WatchAttachment): void {
  try {
    ws.serializeAttachment({ ...notes(ws), ...part });
  } catch {
    // The socket is closing; what it carried goes with it.
  }
}

interface ManagedRecipientAttachment extends WrapperAttachment {
  executionId: string;
  managedLease: StreamLease;
}

const WRAPPER_DOWNGRADES: ReadonlySet<string> = new Set(["person-typing", "dialog-open", "session-not-ready"]);

/** A wrapper's `interrupt.result` (or `directive.result`, the same shape), or null when it is not one. */
function parseInterruptResult(body: Record<string, unknown>): InterruptResult | null {
  const { agent, id, typed, reason } = body;
  if (typeof agent !== "string" || typeof id !== "string") return null;
  if (typed === true) return { type: "interrupt.result", agent: agent as AgentId, id, typed: true };
  if (typed === false && typeof reason === "string" && WRAPPER_DOWNGRADES.has(reason)) {
    return {
      type: "interrupt.result",
      agent: agent as AgentId,
      id,
      typed: false,
      reason: reason as Extract<InterruptResult, { typed: false }>["reason"],
    };
  }
  return null;
}

/** Sends `message` on `ws`. False when the socket is closing. */
function send(
  ws: WebSocket,
  message:
    | StreamMessage
    | ManagedStreamMessage
    | HookCaptureReply
    | ProxyCaptureReply
    | DeliveryMessage
    | InterruptAttached
    | InterruptMessage
    | DirectiveMessage
    | DirectiveInterruptMessage
    | ApprovalDenyMessage
    | TranscriptRequestMessage
    | TerminalReadRequestMessage
    | HistoryRequestMessage
    | HostSpawnMessage
    | HostSpawnedMessage
    | HostStopMessage
    | HostPauseMessage
    | HostResumeMessage
    | HostAllowMessage
    | TerminalWatchersMessage
    | TerminalInputFrame
    | TerminalScreenFrame
    | TerminalRefusedFrame,
): boolean {
  try {
    ws.send(JSON.stringify(message));
    return true;
  } catch {
    // The socket is closing; its close handler cleans up.
    return false;
  }
}

/**
 * The code to answer a client's close with: its own, unless no endpoint may send it (RFC
 * 6455 7.4): 1005 and 1006 stand for a close without a code or without a frame, and 1004
 * and 1015 are reserved. Answering with one of those throws, the close is never answered,
 * and the client's connection stays open until the client process ends (ADR 0052).
 */
export function answerableCode(code: number): number {
  const sendable = (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
  return sendable ? code : 1000;
}
