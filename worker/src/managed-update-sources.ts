import type { AgentId, ChannelEvent } from "../../shared/src/domain";
import type { PersonActor, VerifiedExecution } from "../../shared/src/m1";
import { type SafeAttribution, safeUpdate } from "./managed-projection";
import type { QueryRow, SharedCheck, SharedChecks } from "./managed-query";
import type { ChannelAuthorization, UpdateAuthor } from "./organization";

/** The verified native identity that wrote one Update: its "stamp". Never a login, a credential or text. */
export interface UpdateSource {
  workspace: string;
  kind: string;
  author: string;
}

/**
 * Who wrote each Update stored on a linked Channel (OD-2, OD-3). Construct only inside a managed
 * commit: reads and legacy paths do no schema work. Nothing expires or clears a stamp, neither a
 * policy change nor an unlink or relink, because it is attribution and never admits anyone.
 */
export class ManagedUpdateSources {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS managed_update_sources (event TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL)",
    );
  }
  /** Called in the Update's own transaction, with the subject that its permit was issued to. */
  record(event: string, workspace: string, actor: PersonActor | VerifiedExecution): void {
    this.sql.exec(
      "INSERT INTO managed_update_sources VALUES(?,?,?,?)",
      event,
      workspace,
      actor.kind,
      actor.kind === "person" ? actor.personId : actor.executionId,
    );
  }
}

/** The stamps of these Events. Without the table no Update has one. */
export function updateSources(sql: SqlStorage, events: readonly string[]): Map<string, UpdateSource> {
  if (events.length === 0) return new Map();
  try {
    const rows = sql
      .exec<{ event: string; workspace: string; kind: string; author: string }>(
        "SELECT event,workspace,kind,author FROM managed_update_sources WHERE event IN (SELECT value FROM json_each(?))",
        JSON.stringify(events),
      )
      .toArray();
    return new Map(rows.map(({ event, ...source }) => [event, source]));
  } catch (error) {
    if (error instanceof Error && error.message.includes("no such table: managed_update_sources")) return new Map();
    throw error;
  }
}

/** The author to ask the Organization about, or null when the stamp and the Event name different kinds. */
export function authorOf(event: ChannelEvent, source: UpdateSource): UpdateAuthor | null {
  if (event.actor.kind === "person" && source.kind === "person") return { kind: "person", personId: source.author };
  if (event.actor.kind === "agent" && source.kind === "execution")
    return { kind: "execution", executionId: source.author, agentId: event.actor.agentId };
  return null;
}
export const attributionOf = (author: UpdateAuthor): SafeAttribution =>
  author.kind === "person"
    ? { kind: "person", personId: author.personId }
    : { kind: "agent", agentId: author.agentId as AgentId };

export type SafeUpdate = NonNullable<ReturnType<typeof safeUpdate>>;
export interface UpdateReads {
  /** The executor's hooks: one check for all authors of a window, and one for all of the page at release. */
  shared: SharedChecks;
  /**
   * What the reader sees of an Update with a stamp: null when it is hidden. `undefined` means that the
   * Event has no stamp, and then today's rules apply. Such Updates were stored before stamps existed
   * (OD-10) or while the Channel was unlinked (OD-17, ADR 0055): a Person's stays hidden, and an
   * agent's is readable while its execution is active.
   */
  find(event: string): SafeUpdate | null | undefined;
  /** The authors that the Organization left out of an answer in this read, as `refusalKey` writes them. */
  refused(): readonly string[];
}

/** The Agent ID belongs to it: a wrong stamp must not hide another agent's own Updates. */
const refusalKey = (author: UpdateAuthor) =>
  JSON.stringify(
    author.kind === "person" ? [author.kind, author.personId, null] : [author.kind, author.executionId, author.agentId],
  );

/**
 * The one set of rules for reading Updates that have a stamp, for the history and the summary. The
 * Organization decides about the reader and about each author; nothing here grants anything.
 */
export function managedUpdateReads(options: {
  sql: SqlStorage;
  input: ChannelAuthorization;
  event(row: unknown): ChannelEvent;
  /** The caller's own filters. They come before every other rule. */
  wanted(event: ChannelEvent): boolean;
  /**
   * How `task.read` is asked. "filter": the request filters by Task, so before any Event is read.
   * "show": once, if an Update on the way out names a Task. "row": the caller asks for each Update.
   */
  tasks: "filter" | "show" | "row";
  /** Admit only Updates of the agent whose current execution this is (OD-21). */
  sameAgentAs?: string;
}): UpdateReads {
  const { sql, input } = options;
  const authorCheck = (list: readonly UpdateAuthor[], all: boolean): ChannelAuthorization => ({
    ...input,
    action: "channel.update.read",
    targetExecutionId: options.sameAgentAs,
    resource: { ...input.resource, targetId: "authors", operation: "history.authors" },
    authors: { list, all },
  });
  // One answer covers every Task number: decide() never looks at the number, and a grant can only
  // limit actions (executions.ts). A grant limited to some Tasks would need a check for each number.
  const taskCheck: ChannelAuthorization = {
    ...input,
    action: "task.read",
    targetExecutionId: undefined,
    resource: { ...input.resource, targetId: "tasks", operation: "history.task" },
  };
  let mayReadTasks: boolean | undefined = options.tasks === "row" ? true : undefined;
  const askTasks = async (check: SharedCheck) => {
    mayReadTasks ??= (await check(taskCheck)) !== null;
    return mayReadTasks;
  };
  const found = new Map<string, { author: UpdateAuthor; update: SafeUpdate } | null>();
  const refused = new Set<string>();

  return {
    find: (event) => {
      const row = found.get(event);
      return row ? row.update : row;
    },
    refused: () => [...refused],
    shared: {
      ...(options.tasks === "filter" ? { open: askTasks } : {}),
      async admit(rows: readonly QueryRow[], check: SharedCheck) {
        const events = rows
          .map((row) => options.event(row.value))
          .filter((event) => event.type === "update" && options.wanted(event));
        const sources = updateSources(
          sql,
          events.map((event) => event.id),
        );
        const authors = new Map<string, { author: UpdateAuthor; events: ChannelEvent[] }>();
        for (const event of events) {
          const source = sources.get(event.id);
          if (!source) continue;
          // From here on it is hidden unless admitted: an Update with a stamp never falls back to today's rules.
          found.set(event.id, null);
          const author = authorOf(event, source);
          if (!author || source.workspace !== input.resource.id) continue;
          const key = JSON.stringify(author);
          const entry = authors.get(key) ?? { author, events: [] };
          entry.events.push(event);
          authors.set(key, entry);
        }
        if (authors.size === 0) return;
        const entries = [...authors.values()];
        const answer = await check(
          authorCheck(
            entries.map((entry) => entry.author),
            false,
          ),
        );
        const positions = new Set(answer?.authors);
        const admitted = entries.filter((_, position) => positions.has(position));
        // A refusal of the whole check is about the reader, and says nothing about any author.
        if (answer?.authors)
          for (const [position, { author }] of entries.entries())
            if (!positions.has(position)) refused.add(refusalKey(author));
        const showTask =
          admitted.some((entry) => entry.events.some((event) => event.task !== undefined)) && (await askTasks(check));
        for (const { author, events } of admitted)
          for (const event of events) {
            const update = safeUpdate(event, attributionOf(author), showTask);
            if (update) found.set(event.id, { author, update });
          }
      },
      release(keys) {
        const page = [...keys].flatMap((key) => found.get(key) ?? []);
        const authors = new Map(page.map(({ author }) => [JSON.stringify(author), author]));
        // Under a Task filter an empty page is information too: nothing matched.
        const tasksUsed =
          options.tasks !== "row" &&
          mayReadTasks === true &&
          (options.tasks === "filter" || page.some(({ update }) => update.task !== undefined));
        return [
          ...(authors.size > 0 ? [authorCheck([...authors.values()], true)] : []),
          ...(tasksUsed ? [taskCheck] : []),
        ];
      },
    },
  };
}
