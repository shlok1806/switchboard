// The Relay (ADR 0003, ADR 0005). For every new Event and every connected Agent,
// except the Agent that caused it, it gives one Verdict: Drop, Queue or Interrupt.
//
// 1. It works out overlap in code (see overlap.ts) and whether the Event is
//    addressed to the Agent: an Update naming it in `to` (ADR 0026), its Task or
//    its Claim changing. Directives never reach the Relay: they are addressed and
//    always delivered (directives.ts).
// 2. With neither, it Drops without asking Jev (source "rule"). All of one Event's
//    rule Drops are recorded together, as one `verdict` Event naming the Agents
//    (ADR 0030), so the rows it writes do not grow with the number of Agents.
// 3. Otherwise it asks Jev one choice question with structured state (issue #3).
//    An Interrupt below the threshold becomes a Queue. Jev failing or timing out
//    never loses the Event: it is Queued (source "fallback") and logged. An Update
//    addressed to the Agent in `to` is never Dropped: a Drop becomes a Queue.
// 4. An Interrupt is pushed to the Agent's wrapper right away, over its WebSocket,
//    and the wrapper types it into the session as a prompt. It becomes a Queue
//    instead, labelled as downgraded, when the Agent's CLI cannot receive
//    Interrupts, its wrapper is not connected, it had an Interrupt less than
//    `interruptIntervalMs` ago, or the wrapper could not type it (its Person was
//    typing, a dialog was open) or did not answer in time.
// 5. Every other Verdict is an Event of its own (`verdict`, actor `relay`) with its
//    probabilities, the state sent and how it was delivered. A Queue becomes a
//    Delivery for the Agent's next turn, and the Delivery and any Wake name the
//    Verdict by its Event's ID.
//
// The Relay runs after the Event is stored, off the request that stored it, so it
// never slows or breaks Event intake. It asks Jev about one Event's Agents
// together, a few calls at a time.

import type {
  Actor,
  Agent,
  AgentDeliverable,
  AgentId,
  ChannelEvent,
  Delivery,
  DeliveryMessage,
  DowngradeReason,
  EventType,
  FileChange,
  InterruptMessage,
  InterruptResult,
  PersonName,
  RelayConfig,
  RelayState,
  Task,
  TaskNumber,
  TouchedFile,
  Verdict,
} from "../../../shared/src/index";
import {
  agentDeliverable,
  DEFAULT_INTERRUPT_INTERVAL_SECONDS,
  DEFAULT_INTERRUPT_THRESHOLD,
  INTERRUPT_ANSWER_MS,
  isLocalEvent,
  truncate,
  UNRELAYED_EVENT_TYPES,
} from "../../../shared/src/index";
import type { NewEvent } from "../channel";
import { workingTasks } from "../tasks";
import { buildDelivery, diffText, summarizeEvent } from "./delivery";
import { JEV_MODEL, type Jev, type JevAnswer, jevFor } from "./jev";
import { corpusOf, eventFiles, overlapOf } from "./overlap";

const RELAY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    agent TEXT NOT NULL,
    seq INTEGER NOT NULL,
    data TEXT NOT NULL,
    place INTEGER
  );
  CREATE TABLE IF NOT EXISTS interrupts (
    agent TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  );
`;

/**
 * Creates the Relay's tables. Each Delivery keeps its `place` in its Agent's backlog:
 * one past the newest's when it was queued. The Queue keeps the newest
 * MAX_PENDING_DELIVERIES places, so trimming a full backlog reads only the rows it
 * deletes, not the whole backlog.
 */
function createRelayTables(sql: SqlStorage): void {
  sql.exec(RELAY_SCHEMA);
  const columns = sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('deliveries')").toArray();
  if (!columns.some((c) => c.name === "place")) {
    sql.exec("ALTER TABLE deliveries ADD COLUMN place INTEGER");
    // The backlogs kept before, placed in the order they are handed over.
    sql.exec(`
      UPDATE deliveries SET place = ranked.place
      FROM (SELECT rowid AS row, row_number() OVER (PARTITION BY agent ORDER BY seq, rowid) AS place FROM deliveries)
        AS ranked
      WHERE deliveries.rowid = ranked.row
    `);
  }
  sql.exec(`
    CREATE INDEX IF NOT EXISTS deliveries_by_place ON deliveries (agent, place);
    DROP INDEX IF EXISTS deliveries_by_agent;
  `);
}

/** How long the Relay waits for Jev before it falls back to Queue. */
export const JEV_TIMEOUT_MS = 5000;
/** The most Jev calls in flight at once, across Events. */
const MAX_JEV_CALLS = 4;
/** How many recent pushes and merges make up an Agent's code corpus. */
const RECENT_CODE_EVENTS = 50;
/** The most Deliveries kept for one Agent; the oldest go first. */
const MAX_PENDING_DELIVERIES = 200;
/** The longest Task description sent to Jev, in characters. */
const MAX_DESCRIPTION = 1000;
/** The most Tasks one Agent is described with, its newest Claims. */
const MAX_HELD_TASKS = 5;
/** The most touched files sent to Jev. */
const MAX_TOUCHED = 50;

/** What the Channel lends the Relay. */
export interface RelayHost {
  sql: SqlStorage;
  /** The Agents that are not Gone. */
  liveAgents(): Agent[];
  /** Agent `id`, Gone or not, or null when the Channel does not know it. */
  agent(id: AgentId): Agent | null;
  /** The Tasks not done whose Claim an Agent holds. */
  heldTasks(): Task[];
  task(number: TaskNumber): Task | null;
  touchedFiles(id: AgentId): TouchedFile[];
  /** The Jev to ask, or null when it is not configured. */
  jev(): Jev | null;
  /** An Interrupt below this probability becomes a Queue. */
  threshold: number;
  /** The fewest milliseconds between two Interrupts to one Agent. */
  interruptIntervalMs: number;
  /** Records a Verdict Event under `id`. */
  append(id: string, event: NewEvent<"verdict">): ChannelEvent;
  /** Sends a message to every WebSocket `person` has open. */
  sendTo(person: PersonName, message: DeliveryMessage): void;
  /** Sends an Interrupt to Agent `agent`'s wrapper. False when that wrapper is not connected. */
  interruptTo(agent: AgentId, message: InterruptMessage): boolean;
  /** Additional managed lifetime predicate; never replaces policy admission. */
  current?(eventId: string, agent: AgentId): boolean;
  /** Keeps the Durable Object working on `work` after the response. */
  waitUntil(work: Promise<unknown>): void;
}

type DeliveryRow = { id: string; agent: string; seq: number; data: string };

/** The Verdict for one Agent before it is recorded. */
type Decision = Omit<Verdict, "event" | "agent" | "at" | "overlap" | "addressed">;

/** An Interrupt sent to a wrapper, waiting for it to say whether it typed it. */
interface WaitingInterrupt {
  agent: AgentId;
  answer: (outcome: "typed" | DowngradeReason) => void;
}
type CodeRow = { type: string; task: number | null; payload: string };

/** A recent push or merge, for corpora and Task files. */
interface CodeEvent {
  type: "push" | "merge";
  task: TaskNumber | null;
  files: FileChange[];
}

/** One Agent the Relay is deciding for. */
interface Plan {
  agent: Agent;
  /** Who the Event came from, as the Agent is told. */
  sender: Actor;
  overlap: { files: string[]; symbols: string[] };
  addressed: string | null;
  /** Whether the Event is an Update naming the Agent in `to`, so it is never Dropped (ADR 0026). */
  named: boolean;
  /** Files it touched and its Task's files: the ones it gets hunks for. */
  mine: Set<string>;
  state: RelayState;
}

function actorName(actor: Actor): string {
  switch (actor.kind) {
    case "agent":
      return actor.agentId;
    case "person":
      return actor.person;
    case "github":
      return "github";
    case "relay":
      return "relay";
  }
}

/** Parses RELAY_INTERRUPT_INTERVAL_SECONDS into milliseconds, or the default when it is not a number of seconds. */
export function interruptIntervalMs(raw: string | undefined): number {
  const value = Number(raw);
  const seconds =
    raw !== undefined && raw.trim() !== "" && Number.isFinite(value) && value >= 0
      ? value
      : DEFAULT_INTERRUPT_INTERVAL_SECONDS;
  return seconds * 1000;
}

/** Parses RELAY_INTERRUPT_THRESHOLD, or the default when it is not a probability. */
export function interruptThreshold(raw: string | undefined): number {
  const value = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : DEFAULT_INTERRUPT_THRESHOLD;
}

/** The Relay's settings as Persons see them (`GET /api/relay`): the same values the Relay runs with, never a secret. */
export function relaySettings(
  env: Pick<Env, "JEV_API_KEY" | "JEV_API_URL"> & {
    RELAY_INTERRUPT_THRESHOLD?: string;
    RELAY_INTERRUPT_INTERVAL_SECONDS?: string;
  },
): RelayConfig {
  return {
    interruptThreshold: interruptThreshold(env.RELAY_INTERRUPT_THRESHOLD),
    interruptIntervalSeconds: interruptIntervalMs(env.RELAY_INTERRUPT_INTERVAL_SECONDS) / 1000,
    model: jevFor(env)?.model ?? JEV_MODEL,
  };
}

const CLAIM_EVENTS: ReadonlySet<EventType> = new Set([
  "claim",
  "claim.release",
  "claim.stale",
  "claim.recovered",
  "claim.blocked",
  "claim.unblocked",
]);

/** Whether `event` is an Update that names Agent `id` in `to` (ADR 0026). */
function namesAgent(event: ChannelEvent, id: AgentId): boolean {
  return event.type === "update" && event.payload.to?.includes(id) === true;
}

/** Why `event` is addressed to Agent `id`, which holds `held`, or null when it is not. */
export function addressedTo(event: ChannelEvent, id: AgentId, held: ReadonlySet<TaskNumber>): string | null {
  if (namesAgent(event, id)) return "it is addressed to you";
  const names = (holder: { kind: string; agentId?: string }) => holder.kind === "agent" && holder.agentId === id;
  const task = event.task === undefined ? "" : ` on Task #${event.task}`;
  if (CLAIM_EVENTS.has(event.type) && "holder" in event.payload && names(event.payload.holder)) {
    return `your Claim${task} changed`;
  }
  if (event.type === "takeover" && (names(event.payload.from) || names(event.payload.to))) {
    return `your Claim${task} changed`;
  }
  if (event.task !== undefined && held.has(event.task)) return `it is about Task #${event.task}, which you hold`;
  return null;
}

/** Runs `work` over `items`, at most `limit` at a time. */
class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running += 1;
    try {
      return await work();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }
}

export class Relay {
  private readonly calls = new Limiter(MAX_JEV_CALLS);
  /** Interrupts sent to wrappers that have not answered yet, by Verdict ID. */
  private readonly waiting = new Map<string, WaitingInterrupt>();

  private cancellationEpoch = 0;

  /** Managed invalidation cancels waiters and fences late Jev/interrupt completions. */
  cancelPending(): void {
    this.cancellationEpoch++;
    this.host.sql.exec("DELETE FROM deliveries");
    for (const waiting of this.waiting.values()) waiting.answer("wrapper-offline");
  }

  constructor(private readonly host: RelayHost) {
    createRelayTables(host.sql);
  }

  /** A new Event was stored. Gives its Verdicts after the current request, never in it. */
  consider(event: ChannelEvent): void {
    if (UNRELAYED_EVENT_TYPES.includes(event.type)) return;
    // Raw Proxy content never reaches an Agent (ADR 0005): the guard runs before anything else.
    const deliverable = agentDeliverable(event);
    if (deliverable === null) return;
    const epoch = this.cancellationEpoch;
    this.host.waitUntil(
      Promise.resolve()
        .then(() => {
          if (epoch === this.cancellationEpoch) return this.relay(deliverable);
        })
        .catch((error) => console.error(`Relay failed on Event ${event.id}: ${(error as Error).stack ?? error}`)),
    );
  }

  /** Deliveries waiting for Agent `id`, handed over once. */
  takeDeliveries(id: AgentId): Delivery[] {
    return this.host.sql
      .exec<DeliveryRow>("DELETE FROM deliveries INDEXED BY deliveries_by_place WHERE agent = ? RETURNING *", id)
      .toArray()
      .sort((a, b) => a.seq - b.seq)
      .map((row) => JSON.parse(row.data) as Delivery);
  }

  /** Agent `id`'s wrapper holds these Deliveries: stop handing them over. */
  acknowledge(id: AgentId, ids: readonly string[]): void {
    for (const delivery of ids) this.host.sql.exec("DELETE FROM deliveries WHERE agent = ? AND id = ?", id, delivery);
  }

  /** An Agent's wrapper says whether it typed an Interrupt. Only an answer from that Agent counts. */
  interruptAnswered(result: InterruptResult): void {
    const waiting = this.waiting.get(result.id);
    if (waiting === undefined || waiting.agent !== result.agent) return;
    waiting.answer(result.typed ? "typed" : result.reason);
  }

  private async relay(event: AgentDeliverable): Promise<void> {
    const epoch = this.cancellationEpoch;
    const plans = this.plan(event);
    const dropped: AgentId[] = [];
    const asked: Plan[] = [];
    for (const plan of plans) {
      if (this.host.current && !this.host.current(event.id, plan.agent.id)) continue;
      if (plan.overlap.files.length === 0 && plan.overlap.symbols.length === 0 && plan.addressed === null) {
        dropped.push(plan.agent.id);
      } else {
        asked.push(plan);
      }
    }
    if (dropped.length > 0) this.recordDrops(event, dropped);
    // Waiting on a wrapper to type an Interrupt does not hold up other Jev calls.
    await Promise.all(
      asked.map((plan) =>
        this.calls
          .run(() => (epoch === this.cancellationEpoch ? this.ask(event, plan) : Promise.resolve(undefined)))
          .then((decision) => {
            if (decision && epoch === this.cancellationEpoch) return this.deliver(event, plan, decision);
          }),
      ),
    );
  }

  /** Asks Jev for one Agent and applies the threshold. Never rejects: without an answer the Event is Queued. */
  private async ask(event: AgentDeliverable, plan: Plan): Promise<Decision | undefined> {
    if (this.host.current && !this.host.current(event.id, plan.agent.id)) return;
    const jev = this.host.jev();
    const started = Date.now();
    let answer: JevAnswer;
    try {
      if (jev === null) throw new Error("Jev is not configured: set the JEV_API_KEY Worker secret.");
      answer = await jev.verdict(plan.state, AbortSignal.timeout(JEV_TIMEOUT_MS));
    } catch (error) {
      const reason = truncate((error as Error).message || String(error), 300);
      console.warn(`Relay: Jev gave no Verdict on Event ${event.id} for ${plan.agent.id}, queued instead: ${reason}`);
      return {
        option: "queue",
        delivered: "queue",
        source: "fallback",
        state: plan.state,
        error: reason,
        latencyMs: Date.now() - started,
      };
    }
    let option = answer.choice;
    let downgraded: Verdict["downgraded"];
    let raised: Verdict["raised"];
    if (option === "interrupt" && answer.probabilities.interrupt < this.host.threshold) {
      option = "queue";
      downgraded = { from: "interrupt", reason: "below-threshold" };
    }
    if (option === "drop" && plan.named) {
      option = "queue";
      raised = { from: "drop", reason: "addressed" };
    }
    return {
      option,
      // How an Interrupt is delivered is settled in `deliver`.
      delivered: option,
      source: "jev",
      probabilities: answer.probabilities,
      confidence: answer.confidence,
      ...(downgraded === undefined ? {} : { downgraded }),
      ...(raised === undefined ? {} : { raised }),
      state: plan.state,
      latencyMs: Date.now() - started,
    };
  }

  /**
   * Delivers one Verdict and records it. An Interrupt is typed into the Agent's
   * session when it can be, else it becomes a Queue labelled with why.
   */
  private async deliver(event: AgentDeliverable, plan: Plan, decision: Decision): Promise<void> {
    if (this.host.current && !this.host.current(event.id, plan.agent.id)) return;
    if (decision.option !== "interrupt") {
      this.record(event, plan, decision);
      return;
    }
    const id = crypto.randomUUID();
    const epoch = this.cancellationEpoch;
    const outcome = await this.interrupt(plan.agent, this.delivery(id, event, plan, decision));
    if (epoch !== this.cancellationEpoch) return;
    this.record(
      event,
      plan,
      outcome === "typed"
        ? { ...decision, delivered: "interrupt" }
        : { ...decision, delivered: "queue", downgraded: { from: "interrupt", reason: outcome } },
      id,
    );
  }

  /**
   * Sends an Interrupt to the Agent's wrapper and waits for it to say whether it
   * typed it. Returns why not when it could not be sent or was not typed.
   */
  private async interrupt(agent: Agent, delivery: Delivery): Promise<"typed" | DowngradeReason> {
    if (this.host.current && !this.host.current(delivery.event, agent.id)) return "wrapper-offline";
    if (agent.presence === "paused") return "paused";
    if (!agent.canReceiveInterrupts) return "cli-cannot-interrupt";
    const { sql } = this.host;
    const now = Date.now();
    const last = sql.exec<{ at: number }>("SELECT at FROM interrupts WHERE agent = ?", agent.id).toArray()[0]?.at;
    if (last !== undefined && now - last < this.host.interruptIntervalMs) return "rate-limited";
    // Take the Agent's slot while the wrapper types, so a second Interrupt meanwhile is rate-limited.
    sql.exec(
      "INSERT INTO interrupts (agent, at) VALUES (?, ?) ON CONFLICT (agent) DO UPDATE SET at = excluded.at",
      agent.id,
      now,
    );
    const release = () => {
      if (last === undefined) sql.exec("DELETE FROM interrupts WHERE agent = ? AND at = ?", agent.id, now);
      else sql.exec("UPDATE interrupts SET at = ? WHERE agent = ? AND at = ?", last, agent.id, now);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = new Promise<"typed" | DowngradeReason>((resolve) => {
      this.waiting.set(delivery.id, { agent: agent.id, answer: resolve });
      timer = setTimeout(() => resolve("no-answer"), INTERRUPT_ANSWER_MS);
    });
    try {
      if (!this.host.interruptTo(agent.id, { type: "interrupt", agent: agent.id, delivery })) {
        release();
        return "wrapper-offline";
      }
      const outcome = await answered;
      // A wrapper that never answered may still have typed it, so only a clear "no" frees the slot.
      if (outcome !== "typed" && outcome !== "no-answer") release();
      return outcome;
    } finally {
      clearTimeout(timer);
      this.waiting.delete(delivery.id);
    }
  }

  /** The Delivery of `event` to the Agent in `plan`, under Verdict ID `id`. */
  private delivery(id: string, event: AgentDeliverable, plan: Plan, decision: Decision): Delivery {
    return buildDelivery(
      event,
      plan.sender,
      {
        id,
        option: decision.option,
        delivered: decision.delivered,
        overlap: plan.overlap,
        ...(plan.addressed === null ? {} : { addressed: plan.addressed }),
      },
      plan.mine,
      (n) => this.host.task(n),
    );
  }

  /** Records all of `event`'s rule Drops as one Verdict Event. Nothing reaches those Agents. */
  private recordDrops(event: AgentDeliverable, agents: AgentId[]): void {
    this.host.append(crypto.randomUUID(), {
      type: "verdict",
      actor: { kind: "relay" },
      capture: null,
      ...(event.task === undefined ? {} : { task: event.task }),
      payload: {
        event: event.id,
        agents,
        at: new Date().toISOString(),
        option: "drop",
        delivered: "drop",
        source: "rule",
        // Rule Drops about a Local Event stay with it, on its Agent's machine (ADR 0037).
        ...(isLocalEvent(event) ? { local: true as const } : {}),
      },
    });
  }

  private record(event: AgentDeliverable, plan: Plan, decision: Decision, id: string = crypto.randomUUID()): void {
    if (this.host.current && !this.host.current(event.id, plan.agent.id)) return;
    const verdict: Verdict = {
      event: event.id,
      agent: plan.agent.id,
      at: new Date().toISOString(),
      ...decision,
      overlap: plan.overlap,
      ...(plan.addressed === null ? {} : { addressed: plan.addressed }),
      // A rule Drop about a Local Event stays with it, on its Agent's machine (ADR 0037).
      ...(decision.source === "rule" && isLocalEvent(event) ? { local: true as const } : {}),
    };
    this.host.append(id, {
      type: "verdict",
      actor: { kind: "relay" },
      capture: null,
      ...(event.task === undefined ? {} : { task: event.task }),
      payload: verdict,
    });
    if (verdict.delivered !== "queue") return;
    this.queue(plan.agent, this.delivery(id, event, plan, decision));
  }

  /**
   * Keeps a Delivery until the Agent's wrapper has it, and pushes it there now. A
   * backlog past MAX_PENDING_DELIVERIES places loses its oldest.
   */
  private queue(agent: Agent, delivery: Delivery): void {
    if (this.host.current && !this.host.current(delivery.event, agent.id)) return;
    const { sql } = this.host;
    const queued = sql
      .exec<{ place: number }>(
        `INSERT INTO deliveries (id, agent, seq, data, place) VALUES (?, ?, ?, ?,
           coalesce((SELECT max(place) FROM deliveries INDEXED BY deliveries_by_place WHERE agent = ?), 0) + 1)
         ON CONFLICT (id) DO NOTHING RETURNING place`,
        delivery.id,
        agent.id,
        delivery.seq,
        JSON.stringify(delivery),
        agent.id,
      )
      .toArray()[0];
    if (queued !== undefined && queued.place > MAX_PENDING_DELIVERIES) {
      sql.exec(
        "DELETE FROM deliveries INDEXED BY deliveries_by_place WHERE agent = ? AND place <= ?",
        agent.id,
        queued.place - MAX_PENDING_DELIVERIES,
      );
    }
    this.host.sendTo(agent.person, { type: "delivery", agent: agent.id, deliveries: [delivery] });
  }

  /**
   * Works out, for every connected Agent but the one that caused the Event, and for
   * every Agent an Update is addressed to even when it is Gone, what the Relay knows.
   */
  private plan(event: AgentDeliverable): Plan[] {
    const sender = this.senderOf(event);
    const cause = sender.kind === "agent" ? sender.agentId : null;
    const live = this.host.liveAgents();
    const liveIds = new Set(live.map((agent) => agent.id));
    const gone = (event.type === "update" ? (event.payload.to ?? []) : [])
      .filter((id) => !liveIds.has(id))
      .map((id) => this.host.agent(id))
      .filter((agent) => agent !== null);
    // Whoever may not hear about it is left out before anything about them is loaded.
    const agents = [...live, ...gone].filter(
      (agent) => agent.id !== cause && (!this.host.current || this.host.current(event.id, agent.id)),
    );
    if (agents.length === 0) return [];
    const tasks = this.host.heldTasks();
    const recent = this.recentCode(event.seq);
    const files = eventFiles(event);
    const changes = event.type === "push" || event.type === "merge" ? event.payload.files : [];
    const eventTask = event.task === undefined ? null : this.host.task(event.task);

    return agents.map((agent): Plan => {
      const held = tasks.filter((t) => t.claim?.holder.kind === "agent" && t.claim.holder.agentId === agent.id);
      const heldNumbers = new Set(held.map((t) => t.number));
      // A done Task is not among the held ones, but an Event about it, such as its Issue
      // closing, is still about a Task the Agent holds.
      const holder = eventTask?.claim?.holder;
      if (eventTask && holder?.kind === "agent" && holder.agentId === agent.id) heldNumbers.add(eventTask.number);
      const touched = this.host.touchedFiles(agent.id).map((f) => f.path);
      const own = recent.filter((code) => code.type === "push" && code.task !== null && heldNumbers.has(code.task));
      const taskFiles = [...new Set(own.flatMap((code) => code.files.map((f) => f.path)))];
      const mine = new Set([...touched, ...taskFiles]);
      const corpus = corpusOf([
        ...own.flatMap((code) => code.files),
        ...recent.flatMap((code) => code.files.filter((f) => mine.has(f.path))),
      ]);
      const overlap = overlapOf(event, { touched, taskFiles, corpus });
      const addressed = addressedTo(event, agent.id, heldNumbers);
      const working = workingTasks(held, agent.id).slice(0, MAX_HELD_TASKS);
      const state: RelayState = {
        agent: {
          id: agent.id,
          tasks: working.map((task) => ({
            number: task.number,
            title: task.title,
            description: truncate(task.description, MAX_DESCRIPTION),
            currentStep: task.steps.find((step) => !step.done)?.text ?? null,
          })),
          filesTouched: touched.slice(0, MAX_TOUCHED),
        },
        event: {
          sender: actorName(sender),
          type: event.type,
          task: eventTask === null ? null : { number: eventTask.number, title: eventTask.title },
          summary: summarizeEvent(event),
          files,
          diff: diffText(changes, mine),
        },
        overlap: { sharedFiles: overlap.files, symbolsAgentUses: overlap.symbols, addressedToAgent: addressed },
      };
      return { agent, sender, overlap, addressed, named: namesAgent(event, agent.id), mine, state };
    });
  }

  /**
   * Who an Event came from: its actor, or for a push or merge GitHub reported on a
   * Task branch, the holder of that Task, who did the work.
   */
  private senderOf(event: ChannelEvent): Actor {
    if (
      event.actor.kind === "github" &&
      (event.type === "push" || event.type === "merge") &&
      event.task !== undefined
    ) {
      const holder = this.host.task(event.task)?.claim?.holder;
      if (holder?.kind === "agent") return { kind: "agent", agentId: holder.agentId };
      if (holder?.kind === "person") return { kind: "person", person: holder.person };
    }
    return event.actor;
  }

  /** The latest pushes and merges before `seq`, newest first. */
  private recentCode(seq: number): CodeEvent[] {
    return this.host.sql
      .exec<CodeRow>(
        "SELECT type, task, payload FROM events WHERE type IN ('push', 'merge') AND seq < ? ORDER BY seq DESC LIMIT ?",
        seq,
        RECENT_CODE_EVENTS,
      )
      .toArray()
      .map((row) => ({
        type: row.type as "push" | "merge",
        task: row.task,
        files: (JSON.parse(row.payload) as { files: FileChange[] }).files,
      }));
  }
}
