// The Hook Capture on the Channel side. The laptop wrapper sends the Events its
// Agent's hooks saw over its WebSocket; this module checks them, records each as
// an Event labelled with the Hook Capture, and keeps every Agent's touched-files
// list from its `file.edit` Events (the Relay reads it later).
//
// - Only an Agent's own wrapper may send its Events: on a socket opened with that
//   Agent's token.
// - Each Event carries an ID the wrapper picked, so a message sent again after a
//   reconnect is recorded once, and a file edit is counted once.
// - Payloads stay small: text is cut to the shared limits here too, whatever the
//   wrapper did, and a `tool.call` never carries output.

import type {
  AgentId,
  ChannelEvent,
  EventPayloads,
  HookCaptureReply,
  HookEvent,
  HookEventType,
  PersonName,
  TaskNumber,
  TouchedFile,
} from "../../shared/src/index";
import {
  HOOK_EVENT_TYPES,
  MAX_HOOK_ARG_LENGTH,
  MAX_HOOK_COMMAND_LENGTH,
  MAX_HOOK_EVENTS_PER_MESSAGE,
  MAX_HOOK_TEXT_LENGTH,
  truncate,
} from "../../shared/src/index";
import type { Refusal } from "./agents";

export const HOOK_CAPTURE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS touched_files (
    agent TEXT NOT NULL,
    path TEXT NOT NULL,
    edits INTEGER NOT NULL,
    first_edited_at TEXT NOT NULL,
    last_edited_at TEXT NOT NULL,
    last_seq INTEGER NOT NULL,
    PRIMARY KEY (agent, path)
  );
  CREATE INDEX IF NOT EXISTS touched_files_by_recency ON touched_files (agent, last_seq);
`;

type TouchedFileRow = {
  agent: string;
  path: string;
  edits: number;
  first_edited_at: string;
  last_edited_at: string;
  last_seq: number;
};

/**
 * The most files one Agent keeps on a linked Channel; past it, the one edited longest ago goes
 * (owner decision, B4a-4a). An unlinked Channel has no such cap.
 */
export const MANAGED_TOUCHED_FILES = 5000;

/** What the Hook Capture needs from the Channel that hosts it. */
export interface HookCaptureHost {
  sql: SqlStorage;
  /**
   * Checks that `person` may act for Agent `id`, and counts the Event as a sign of
   * life for Presence.
   */
  touchAgent(person: PersonName, id: AgentId): { ok: true } | Refusal;
  /** The Task Agent `id` works on now (its newest Claim not yet finished), or null. */
  currentTask(id: AgentId): TaskNumber | null;
  /** Records an Event with the given ID, or returns null when the Channel already has it. */
  appendOnce<K extends HookEventType>(
    id: string,
    event: {
      type: K;
      actor: { kind: "agent"; agentId: AgentId };
      capture: "hook";
      task?: TaskNumber;
      payload: EventPayloads[K];
    },
  ): ChannelEvent | null;
  /** The Event the Channel recorded under `id` before, for a message sent again, or null. */
  recorded(id: string): ChannelEvent | null;
}

/** Hook Event IDs are UUIDs picked by the wrapper. */
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? truncate(value, max) : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Checks one Event's payload and cuts its text to size. */
function parsePayload(type: HookEventType, raw: Record<string, unknown>): Parsed<HookEvent["payload"]> {
  const bad = (what: string): Parsed<never> => ({ ok: false, reason: `A "${type}" Event needs ${what}.` });
  switch (type) {
    case "session.start": {
      const cwd = text(raw.cwd, MAX_HOOK_TEXT_LENGTH);
      const source = text(raw.source, 40);
      if (cwd === undefined || typeof raw.resumed !== "boolean") return bad('"cwd" and "resumed"');
      return { ok: true, value: { cwd, resumed: raw.resumed, ...(source === undefined ? {} : { source }) } };
    }
    case "session.end": {
      if (raw.reason !== "exit" && raw.reason !== "timeout") return bad('"reason" of "exit" or "timeout"');
      const detail = text(raw.detail, 40);
      return { ok: true, value: { reason: raw.reason, ...(detail === undefined ? {} : { detail }) } };
    }
    case "tool.call": {
      const tool = text(raw.tool, 100);
      const arg = text(raw.arg, MAX_HOOK_ARG_LENGTH);
      if (!tool || arg === undefined || typeof raw.ok !== "boolean") return bad('"tool", "arg" and "ok"');
      const durationMs = count(raw.durationMs);
      // Tool output is never recorded: it can hold file contents.
      return { ok: true, value: { tool, arg, ok: raw.ok, ...(durationMs === undefined ? {} : { durationMs }) } };
    }
    case "file.edit": {
      const path = text(raw.path, MAX_HOOK_TEXT_LENGTH);
      const additions = count(raw.additions);
      const deletions = count(raw.deletions);
      if (!path || additions === undefined || deletions === undefined) {
        return bad('"path", "additions" and "deletions"');
      }
      return { ok: true, value: { path, additions, deletions } };
    }
    case "command": {
      const command = text(raw.command, MAX_HOOK_COMMAND_LENGTH);
      if (!command) return bad('"command"');
      const exitCode = typeof raw.exitCode === "number" && Number.isInteger(raw.exitCode) ? raw.exitCode : undefined;
      return { ok: true, value: { command, ...(exitCode === undefined ? {} : { exitCode }) } };
    }
    case "turn.end": {
      const turn = count(raw.turn);
      if (turn === undefined) return bad('"turn"');
      return { ok: true, value: { turn } };
    }
  }
}

/** Checks a message's Events and cuts their text to size. One bad Event refuses them all. */
export function parseHookEvents(raw: unknown): Parsed<HookEvent[]> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_HOOK_EVENTS_PER_MESSAGE) {
    return { ok: false, reason: `"events" must hold 1 to ${MAX_HOOK_EVENTS_PER_MESSAGE} Events.` };
  }
  const events: HookEvent[] = [];
  for (const item of raw) {
    const { id, type, payload } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof id !== "string" || !EVENT_ID.test(id)) return { ok: false, reason: 'Each Event needs a UUID "id".' };
    if (!HOOK_EVENT_TYPES.includes(type as HookEventType)) {
      return { ok: false, reason: `"type" must be one of ${HOOK_EVENT_TYPES.join(", ")}.` };
    }
    if (typeof payload !== "object" || payload === null) return { ok: false, reason: 'Each Event needs a "payload".' };
    const parsed = parsePayload(type as HookEventType, payload as Record<string, unknown>);
    if (!parsed.ok) return parsed;
    events.push({ id, type, payload: parsed.value } as HookEvent);
  }
  return { ok: true, value: events };
}

function rowToTouchedFile(row: TouchedFileRow): TouchedFile {
  return {
    path: row.path,
    edits: row.edits,
    firstEditedAt: row.first_edited_at,
    lastEditedAt: row.last_edited_at,
  };
}

export class HookCapture {
  /**
   * Each Agent's touched files once read, kept in step by `touch`, the table's only
   * writer. The Relay reads every live Agent's files for nearly every Event it
   * considers, so they come from memory, not from `touched_files`, while this object lives.
   * Edit counts and recency after a file's first edit live only here (ADR 0037).
   * Anything else that writes or deletes an Agent's rows must update this too: pruning
   * Gone Agents (ADR 0031) must `forget` theirs with their rows.
   */
  private readonly touched = new Map<AgentId, TouchedFile[]>();

  constructor(private readonly host: HookCaptureHost) {}

  /** Handles one message from a wrapper's WebSocket, sent by `person`. */
  receive(person: PersonName, socketAgent: AgentId | null, message: Record<string, unknown>): HookCaptureReply {
    const ids = Array.isArray(message.events)
      ? message.events.flatMap((e) => (typeof e?.id === "string" ? [e.id as string] : []))
      : [];
    const refuse = (reason: string): HookCaptureReply => ({ type: "hook.refused", ids, reason });

    const agent = message.agent;
    if (typeof agent !== "string" || agent.split("/").length !== 3) return refuse('"agent" must be an Agent ID.');
    if (agent !== socketAgent) return refuse(`Only Agent ${agent}'s own token may send its Events.`);
    const parsed = parseHookEvents(message.events);
    if (!parsed.ok) return refuse(parsed.reason);
    const allowed = this.host.touchAgent(person, agent as AgentId);
    if (!allowed.ok) return refuse(allowed.reason);

    // As recorded, so the wrapper keeps them in its machine's local store (ADR 0037).
    const events = this.record(agent as AgentId, parsed.value, (id) => this.host.recorded(id));
    return { type: "hook.ack", recorded: parsed.value.map((event) => event.id), events };
  }

  /**
   * Records checked Events of Agent `agent` and gives them as recorded. One the Channel
   * already had is looked up with `known`; on a linked Channel that gives only what the same
   * Agent and execution sent, since the ID may be someone else's Event. `maxFiles` caps the Agent's touched files, which a linked Channel does.
   * Synchronous, so it can run inside a transaction: one that rolls back must then `restore` what
   * `remembered` gave before.
   */
  record(
    agent: AgentId,
    parsed: readonly HookEvent[],
    known: (id: string) => ChannelEvent | null = () => null,
    maxFiles = Number.POSITIVE_INFINITY,
  ): ChannelEvent[] {
    // What the Agent did is about the Task it works on as the Events arrive (#56).
    const task = this.host.currentTask(agent);
    const events: ChannelEvent[] = [];
    for (const event of parsed) {
      // A session starts and ends once (#54): the wrapper records both, with what these said.
      // An older wrapper still sends them: acknowledged, not recorded twice.
      if (event.type === "session.start" || event.type === "session.end") continue;
      const stored = this.host.appendOnce(event.id, {
        type: event.type,
        actor: { kind: "agent", agentId: agent },
        capture: "hook",
        ...(task === null ? {} : { task }),
        payload: event.payload,
      } as Parameters<HookCaptureHost["appendOnce"]>[1]);
      if (stored?.type === "file.edit") this.touch(stored.actor, stored, maxFiles);
      // Null means the Channel already had it: recorded either way.
      const kept = stored ?? known(event.id);
      if (kept !== null) events.push(kept);
    }
    return events;
  }

  /** What memory holds of Agent `id`'s files, for `restore`. */
  remembered(id: AgentId): TouchedFile[] | undefined {
    return this.touched.get(id);
  }

  /** Puts back what `remembered` gave, after a rollback: edit counts live only in memory (ADR 0037). */
  restore(id: AgentId, files: TouchedFile[] | undefined): void {
    if (files === undefined) this.touched.delete(id);
    else this.touched.set(id, files);
  }

  /** Forgets Agent `id`'s files kept in memory: retention is deleting its rows (ADR 0031). */
  forget(id: AgentId): void {
    this.touched.delete(id);
  }

  /** The files Agent `id` has edited, most recently edited first. */
  touchedFiles(id: AgentId): TouchedFile[] {
    const known = this.touched.get(id);
    if (known !== undefined) return known;
    const files = this.host.sql
      .exec<TouchedFileRow>("SELECT * FROM touched_files WHERE agent = ? ORDER BY last_seq DESC", id)
      .toArray()
      .map(rowToTouchedFile);
    this.touched.set(id, files);
    return files;
  }

  /**
   * At most `count` of the files Agent `id` has edited, in `touchedFiles`' order: from
   * memory when its files are there, else only those rows, never every file it ever edited.
   */
  recentFiles(id: AgentId, count: number): TouchedFile[] {
    const known = this.touched.get(id);
    if (known !== undefined) return known.slice(0, count);
    return this.host.sql
      .exec<TouchedFileRow>(
        "SELECT * FROM touched_files INDEXED BY touched_files_by_recency WHERE agent = ? ORDER BY last_seq DESC LIMIT ?",
        id,
        count,
      )
      .toArray()
      .map(rowToTouchedFile);
  }

  /**
   * Counts a file edit. The row is written once per file per Agent, at its first edit,
   * since other machines need only which files (ADR 0037); its edit count and recency
   * are kept in memory while this object lives.
   *
   * Past `maxFiles`, those edited longest ago go from the table and from memory, however many an
   * Agent already had. After an eviction the order is that of first edits, all the table knows.
   */
  private touch(
    actor: ChannelEvent["actor"],
    event: Extract<ChannelEvent, { type: "file.edit" }>,
    maxFiles: number,
  ): void {
    if (actor.kind !== "agent") return;
    const known = this.touchedFiles(actor.agentId);
    const { path } = event.payload;
    const before = known.find((f) => f.path === path);
    if (before === undefined) {
      this.host.sql.exec(
        `INSERT INTO touched_files (agent, path, edits, first_edited_at, last_edited_at, last_seq)
         VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT (agent, path) DO NOTHING`,
        actor.agentId,
        path,
        event.at,
        event.at,
        event.seq,
      );
    }
    const file: TouchedFile = before
      ? { ...before, edits: before.edits + 1, lastEditedAt: event.at }
      : { path, edits: 1, firstEditedAt: event.at, lastEditedAt: event.at };
    const files = [file, ...known.filter((f) => f.path !== path)];
    for (const { path: dropped } of files.splice(maxFiles))
      this.host.sql.exec("DELETE FROM touched_files WHERE agent = ? AND path = ?", actor.agentId, dropped);
    this.touched.set(actor.agentId, files);
  }
}
