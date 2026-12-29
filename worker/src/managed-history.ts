import type { AgentId, ChannelEvent } from "../../shared/src/index";
import { MAX_EVENT_IDS, MAX_HISTORY_LIMIT } from "../../shared/src/index";
import type { HistoryIndex, HistoryIndexes } from "./channel";
import { ManagedReadFailure } from "./managed-channel";
import { safeSharedEvent } from "./managed-projection";
import { type CandidateWindow, QUERY_CANDIDATE_CAP } from "./managed-query";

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
    // All that a caller may conclude which does not know how many rows its query found: a read while an
    // index is pending. The windows below say for themselves when they reached the end.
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
  /** How many rows the read wants on its page, its lookahead included. */
  page: number;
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
// The same for the near walk, which passes Events of every type: it looks up no stamp for the others.
const NEAR_STAMPS = "LEFT JOIN managed_update_sources AS s ON s.event = CASE e.type WHEN 'update' THEN e.id END";
/** With less room than this in a window, the near walk leaves the next slice to the next window. */
const MIN_ROOM = 500;

/**
 * The windows of one read of the stored history, except by ID. It leaves out only rows that stored
 * facts already hide from every reader, or whose author was refused earlier in this read, so that they
 * do not use up the executor's limits. It admits nobody: the projection decides about every row it
 * returns. The executor authorizes constituents before invoking this. Reads create nothing.
 *
 * It has two parts. The near walk passes the nearest 10,000 Events, or entries of the request's own
 * index, in slices, and keeps the visible ones: most pages need no more, and then read little. The far
 * search goes on from there and looks for visible rows only, however far away they are.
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
  // Of the near walk in this read: the rows it passed, and those it gave to the executor.
  let walked = 0;
  let returned = 0;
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

  /** What makes a row visible, as far as the SQL can tell. Without a filter each index has only a part. */
  const visibility = (stamps: boolean) => {
    // Only an Update can have a stamp, and then nothing but its author counts.
    const update = stamps ? `CASE WHEN s.event IS NULL THEN ${RUNNING} ELSE ${ADMITTED} END` : RUNNING;
    const other = `e.type IN ('wake','presence') AND ${RUNNING}`;
    // Conditions of `e` alone come in terms of their own: SQLite tests those before it looks up a stamp.
    const all = wakes ? [other] : [`(e.type = 'update' OR (${other}))`, `(e.type <> 'update' OR ${update})`];
    return { update, other, all };
  };
  /**
   * The near walk's SQL. Hidden rows come too, so that its limit bounds the rows it passes. With `iif`
   * SQLite stops at the first condition that settles a row; without it, every row costs every lookup.
   */
  const nearStatement = (stamps: boolean): string => {
    const shown = [...filter, ...visibility(stamps).all].join(" AND ");
    // The first filter is what the request's own index holds. Without that index the walk passes the table.
    const own = indexed === "built" && needed.length === 1;
    const source = own ? `INDEXED BY ${needed[0]}` : "NOT INDEXED";
    const terms = [...(own ? filter.slice(0, 1) : []), `e.seq ${after} ?6`].join(" AND ");
    return `SELECT e.*, iif(${shown}, 1, 0) AS shown FROM events AS e ${source}${stamps && !wakes ? ` ${NEAR_STAMPS}` : ""} WHERE ${terms} ORDER BY e.seq${order} LIMIT ?7`;
  };
  /** The far search's SQL, which finds the visible rows. Several statements need a merge. */
  const farStatements = (stamps: boolean, running: boolean): string[] => {
    const { update, other, all } = visibility(stamps);
    const select = (source: string, ...conditions: string[]) =>
      `SELECT e.* FROM events AS e ${source} WHERE ${[...filter, ...conditions].join(" AND ")} AND e.seq ${after} ?6 ORDER BY e.seq${order} LIMIT ?7`;
    const join = stamps ? ` ${STAMPS}` : "";
    if (indexed === "too large" || needed.length === 1) {
      const source = indexed === "too large" ? "NOT INDEXED" : `INDEXED BY ${needed[0]}`;
      return [select(wakes ? source : source + join, ...all)];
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
    const read = <R extends T>(statement: string, start: number, size: number) =>
      sql
        .exec<R>(
          statement,
          options.workspace,
          JSON.stringify(options.refusedAuthors()),
          JSON.stringify(running),
          agent ?? null,
          task ?? null,
          start,
          size,
        )
        .toArray();

    if (walked < QUERY_CANDIDATE_CAP) {
      const statement = nearStatement(stamps);
      // As many rows as the page still needs. Once those were returned and some were dropped, as many again
      // as all windows before, so that a read whose rows are dropped takes few windows.
      const wanted = Math.min(limit, options.page > returned ? options.page - returned : returned);
      const held: T[] = [];
      let next = from;
      let short = false;
      do {
        const size = Math.min(limit - held.length, QUERY_CANDIDATE_CAP - walked);
        const slice = read<T & { shown: number }>(statement, next, size);
        walked += slice.length;
        held.push(...slice.filter((row) => row.shown === 1));
        next = slice.at(-1)?.seq ?? next;
        short = slice.length < size;
      } while (!short && walked < QUERY_CANDIDATE_CAP && held.length < wanted && limit - held.length >= MIN_ROOM);
      returned += held.length;
      // The next window starts after the last row walked, returned or not.
      return { ...candidates(held), nextInternal: String(next), exhausted: short };
    }

    const rows = farStatements(stamps, running.length > 0).map((statement) => read<T>(statement, from, limit));
    // Each scan stops at the limit, so the end of one says nothing about the other: the next window starts
    // after the last row kept. Only when all together found fewer rows than fit did every scan end.
    const merged = (rows.length === 1 ? (rows[0] ?? []) : rows.flat())
      .sort((a, b) => (forward ? a.seq - b.seq : b.seq - a.seq))
      .slice(0, limit);
    return { ...candidates(merged), exhausted: merged.length < limit };
  };
}
