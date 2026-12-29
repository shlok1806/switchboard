import type { AgentId, ChannelEvent } from "../../shared/src/index";
import { MAX_EVENT_IDS, MAX_HISTORY_LIMIT } from "../../shared/src/index";
import type { HistoryIndex, HistoryIndexes } from "./channel";
import { ManagedReadFailure } from "./managed-channel";
import { safeSharedEvent } from "./managed-projection";
import type { CandidateWindow } from "./managed-query";

/** Shipped forward/ID/Wake parser; extended selectors use managed-history-selectors. */
export type ManagedHistoryQuery =
  | { ids: string[]; after: 0; limit: number; wakes: false }
  | { ids?: undefined; after: number; limit: number; wakes: boolean };

export function managedHistoryQuery(params: URLSearchParams): ManagedHistoryQuery {
  // Do not silently turn a merged/scoped request into a different query.
  for (const key of params.keys())
    if (!["ids", "after", "limit", "type"].includes(key) || params.getAll(key).length !== 1)
      throw new ManagedReadFailure(404);
  const ids = params.get("ids");
  if (ids !== null) {
    if (["after", "limit", "type"].some((key) => params.has(key))) throw new ManagedReadFailure(404);
    const values = ids.split(",");
    if (!values.length || values.length > MAX_EVENT_IDS || values.some((id) => !id || id.length > 200))
      throw new ManagedReadFailure(404);
    return { ids: [...new Set(values)], after: 0, limit: values.length, wakes: false };
  }
  const integer = (key: string, fallback: number) => {
    const text = params.get(key);
    const value = text === null ? fallback : /^\d{1,16}$/.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(value) || value < 0) throw new ManagedReadFailure(404);
    return value;
  };
  const after = integer("after", 0);
  const limit = integer("limit", MAX_HISTORY_LIMIT);
  if (limit < 1 || limit > MAX_HISTORY_LIMIT || (params.has("type") && params.get("type") !== "wake"))
    throw new ManagedReadFailure(404);
  return { after, limit, wakes: params.get("type") === "wake" };
}

/** Project before pagination/cursors. No delivery/Directive reference IDs in Wakes. */
export function managedStoredEvent(event: ChannelEvent) {
  // Only for Events without a stamp (managed-update-sources.ts). A Person's is known by login alone
  // and system actors have no enrolled execution, so both stay hidden (OD-10, OD-17, ADR 0055).
  if (event.actor.kind !== "agent") return null;
  if (event.type === "wake")
    return {
      id: event.id,
      seq: event.seq,
      at: event.at,
      actor: { kind: "agent" as const, agentId: event.actor.agentId },
      type: "wake" as const,
      payload: { verdicts: [], events: [], directives: [] },
    };
  return safeSharedEvent(event);
}

/** The Events with these IDs. The executor authorizes constituents before invoking this. */
export function managedEventsById<T extends { id: string; seq: number }>(
  sql: SqlStorage,
  ids: readonly string[],
): CandidateWindow {
  const rows = ids
    .flatMap((id) => sql.exec<T>("SELECT * FROM events WHERE id = ?", id).toArray())
    .sort((a, b) => a.seq - b.seq);
  return { ...candidates(rows), exhausted: true };
}
function candidates<T extends { id: string; seq: number }>(rows: readonly T[]): CandidateWindow {
  return {
    rows: rows.map((row) => ({ key: row.id, value: row })),
    nextInternal: rows.length ? String(rows.at(-1)?.seq) : null,
    // Short windows are not exhaustion evidence; reads continue to empty.
    exhausted: rows.length === 0,
  };
}

export interface EventWindowOptions {
  sql: SqlStorage;
  /** Which history indexes this Channel has, and which it never will have. */
  indexes: HistoryIndexes;
  /** The Workspace the Channel is linked to now. */
  workspace: string;
  forward: boolean;
  /** Where the first window starts, itself left out. */
  start: number;
  agent?: string | undefined;
  task?: number | undefined;
  wakes: boolean;
  /** Who the Organization refused so far in this read (`UpdateReads`, `RunningAuthors`). */
  refusedAuthors(): readonly string[];
  refusedAgents(): readonly AgentId[];
}

// The values of a window's SQL, by number, so that each may be named where it is needed.
const RUNNING = "e.actor_kind = 'agent' AND e.actor_id IN (SELECT value FROM json_each(?3))";
const AUTHOR = "json_array(s.kind, s.author, CASE s.kind WHEN 'execution' THEN e.actor_id END)";
const ADMITTED = `s.workspace = ?1 AND ${AUTHOR} NOT IN (SELECT value FROM json_each(?2))`;
const STAMPS = "LEFT JOIN managed_update_sources AS s ON s.event = e.id";

/**
 * The windows of one read of the stored history, except by ID. It leaves out only rows that stored
 * facts already hide from every reader, or whose author was refused earlier in this read, so that they
 * do not use up the executor's limits. It admits nobody: the projection decides about every row it
 * returns. The executor authorizes constituents before invoking this. Reads create nothing.
 */
export function managedEventWindow<T extends { id: string; seq: number }>(
  options: EventWindowOptions,
): (position: string | null, limit: number) => CandidateWindow {
  const { sql, indexes, forward, agent, task, wakes } = options;
  const [after, order] = forward ? [">", ""] : ["<", " DESC"];
  const needed: HistoryIndex[] = wakes
    ? ["events_wakes"]
    : agent !== undefined
      ? ["events_by_agent"]
      : task !== undefined
        ? ["events_by_task"]
        : ["events_said", "events_by_agent"];
  const filter = [
    ...(wakes ? ["e.type = 'wake'"] : []),
    ...(agent !== undefined ? ["e.actor_kind = 'agent' AND e.actor_id = ?4"] : []),
    ...(task !== undefined ? ["e.task = ?5 AND e.type <> 'verdict'"] : []),
  ];
  // Decided once, at the first window. An index that is still to be built leaves today's read.
  let indexed: "pending" | "too large" | "built" | undefined;
  const state = () =>
    needed.some((name) => !indexes.built.has(name) && !indexes.tooLarge.has(name))
      ? "pending"
      : needed.every((name) => indexes.built.has(name))
        ? "built"
        : "too large";
  // A table that is missing is looked for again: the first commit that needs it may come during this read.
  const tables = new Set<string>();
  const exists = (name: string) => {
    if (!tables.has(name))
      for (const table of sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('managed_update_sources','m1_agent_executions')",
        )
        .toArray())
        tables.add(table.name);
    return tables.has(name);
  };

  /** The SQL that finds the visible rows. Several statements need a merge. */
  const statements = (stamps: boolean, running: boolean): string[] => {
    const select = (source: string, ...conditions: string[]) =>
      `SELECT e.* FROM events AS e ${source} WHERE ${[...filter, ...conditions].join(" AND ")} AND e.seq ${after} ?6 ORDER BY e.seq${order} LIMIT ?7`;
    const join = stamps ? ` ${STAMPS}` : "";
    // Only an Update can have a stamp, and then nothing but its author counts.
    const update = stamps ? `CASE WHEN s.event IS NULL THEN ${RUNNING} ELSE ${ADMITTED} END` : RUNNING;
    const other = `e.type IN ('wake','presence') AND ${RUNNING}`;
    if (indexed === "too large" || needed.length === 1) {
      const source = indexed === "too large" ? "NOT INDEXED" : `INDEXED BY ${needed[0]}`;
      if (wakes) return [select(source, other)];
      // Conditions of `e` alone come in terms of their own: SQLite tests those before it looks up a stamp.
      return [select(source + join, `(e.type = 'update' OR (${other}))`, `(e.type <> 'update' OR ${update})`)];
    }
    return [
      select(`INDEXED BY events_said${join}`, "e.type IN ('update','directive') AND e.type = 'update'", update),
      ...(running ? [select("INDEXED BY events_by_agent", other)] : []),
    ];
  };

  return (position, limit) => {
    const from = position === null ? options.start : Number(position);
    indexed ??= state();
    if (indexed === "pending")
      return candidates(
        sql.exec<T>(`SELECT * FROM events WHERE seq ${after} ? ORDER BY seq${order} LIMIT ?`, from, limit).toArray(),
      );
    const refused = new Set(options.refusedAgents());
    const running = exists("m1_agent_executions")
      ? sql
          .exec<{ agent: AgentId }>("SELECT agent FROM m1_agent_executions WHERE active=1")
          .toArray()
          .flatMap((row) => (refused.has(row.agent) ? [] : [row.agent]))
      : [];
    const stamps = exists("managed_update_sources");
    if (!stamps && running.length === 0) return candidates([]);
    const rows = statements(stamps, running.length > 0).map((statement) =>
      sql
        .exec<T>(
          statement,
          options.workspace,
          JSON.stringify(options.refusedAuthors()),
          JSON.stringify(running),
          agent ?? null,
          task ?? null,
          from,
          limit,
        )
        .toArray(),
    );
    // Each scan stops at the limit, so the end of one says nothing about the other: the next window starts
    // after the last row kept.
    const merged = rows.length === 1 ? rows[0] : rows.flat().sort((a, b) => (forward ? a.seq - b.seq : b.seq - a.seq));
    return candidates((merged ?? []).slice(0, limit));
  };
}
