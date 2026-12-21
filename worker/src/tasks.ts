// Tasks mirror GitHub Issues (ADR 0001). GitHub owns title, description, labels,
// blockers, sub-issues and the checklist Steps; this module copies them into the
// Channel's SQLite and records every change as an Event. Switchboard-owned fields
// (status other than done, Claim, branch, PR) are never overwritten by a sync.
//
// Changes arrive three ways: a Person creating a Task through the Channel API, a
// GitHub webhook naming the Issues that changed, and a periodic reconcile (a Durable
// Object alarm) that re-reads every open Issue to repair missed webhooks. A reconcile
// that finds GitHub as the last one left it, with no sync since, reads no Task.

import type {
  AgentId,
  ChannelEvent,
  EventType,
  PersonName,
  StreamMessage,
  Task,
  TaskField,
  TaskNumber,
  TaskSyncVia,
} from "../../shared/src/index";
import type { NewEvent } from "./channel";
import type { GitHub, GitHubIssue, IssueRef, WebhookChange } from "./github/index";
import { APP_NOT_CONFIGURED, parseSteps } from "./github/index";

/**
 * The Tasks Agent `agent` works on now: claimed by it and not finished, newest
 * Claim first. A finished Task (in review) keeps its Claim until its pull request
 * merges (ADR 0006), but its work is done.
 */
export function workingTasks(tasks: readonly Task[], agent: AgentId): Task[] {
  return tasks
    .filter((t) => t.status === "claimed" && t.claim?.holder.kind === "agent" && t.claim.holder.agentId === agent)
    .sort((a, b) => (b.claim?.claimedAt ?? "").localeCompare(a.claim?.claimedAt ?? "") || b.number - a.number);
}

/** Which Task rows hold a Claim, as the `tasks_claimed` index and its reads say it. */
const CLAIMED = "json_extract(data, '$.claim') IS NOT NULL";

/** How often the reconcile re-reads GitHub. */
export const RECONCILE_INTERVAL_MS = 5 * 60 * 1000;

/** How many Issues a reconcile reads at once, to stay clear of GitHub's secondary rate limits. */
const RECONCILE_CONCURRENCY = 8;

export type TaskResult<T> = { ok: true; value: T } | { ok: false; status: 404 | 502 | 503; reason: string };

export interface NewTask {
  title: string;
  description: string;
  labels: string[];
}

/** What the Channel Durable Object lends this module. */
export type MirrorOperation = "github.mirror" | "github.code" | "github.coordination";
export type MirrorPreparation = Promise<{ commit(write: () => void): void }> | undefined;
export interface TaskHost {
  /** Undefined synchronously on legacy Channels. Applies only GitHub-owned mirror effects. */
  mirror?(target: string, operation: MirrorOperation): MirrorPreparation;
  storage: DurableObjectStorage;
  /** The GitHub to sync with, or null when sync is not configured. */
  gitHub(): GitHub | null;
  /** When the reconcile next runs, or null when it is not scheduled. */
  nextReconcile(): number | null;
  /** Schedules the next reconcile on the Channel's shared alarm. */
  scheduleReconcile(at: number): Promise<void>;
  append<K extends EventType>(event: NewEvent<K>): ChannelEvent;
  broadcast(message: StreamMessage): void;
  /** Called after a sync changed a Task's GitHub-owned fields, so its Claim can follow them. */
  changed?(task: Task): void;
}

/** An Issue with the relationships a Task shows, read from GitHub. */
interface Mirror {
  issue: GitHubIssue;
  subtasks: IssueRef[];
  blockedBy: TaskNumber[];
}

type TaskRow = { number: number; data: string };

/** A GitHub login, as the Person name an Event names (ADR 0001: a close on GitHub is done by a Person). */
function personFromLogin(login: string): PersonName {
  return login.toLowerCase();
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

async function readMirror(gitHub: GitHub, issue: GitHubIssue): Promise<Mirror> {
  const [subtasks, blockers] = await Promise.all([
    issue.subIssueCount > 0 ? gitHub.listSubIssues(issue.number) : [],
    issue.openBlockerCount > 0 ? gitHub.listBlockedBy(issue.number) : [],
  ]);
  const blockedBy = blockers.filter((ref) => ref.state === "open").map((ref) => ref.number);
  return { issue, subtasks, blockedBy: blockedBy.sort((a, b) => a - b) };
}

/** The GitHub-owned fields of a Task. */
function mirroredFields(mirror: Mirror): Omit<Task, "number" | "status" | "claim" | "branch" | "pr" | "updatedAt"> {
  const { issue } = mirror;
  const steps = parseSteps(issue.body);
  return {
    title: issue.title,
    description: issue.body,
    labels: issue.labels,
    blockedBy: mirror.blockedBy,
    ...(issue.parent === undefined ? {} : { parent: issue.parent }),
    subtasks: mirror.subtasks.map((ref) => ref.number),
    subtasksDone: mirror.subtasks.filter((ref) => ref.state === "closed").length,
    steps,
    stepsDone: steps.filter((step) => step.done).length,
    url: issue.url,
  };
}

function changedFields(before: Task, after: Task): TaskField[] {
  const fields: TaskField[] = [];
  if (before.title !== after.title) fields.push("title");
  if (before.description !== after.description) fields.push("description");
  if (!sameList(before.labels, after.labels)) fields.push("labels");
  if (!sameList(before.blockedBy, after.blockedBy)) fields.push("blockedBy");
  if (before.parent !== after.parent) fields.push("parent");
  if (!sameList(before.subtasks, after.subtasks) || before.subtasksDone !== after.subtasksDone) {
    fields.push("subtasks");
  }
  if (JSON.stringify(before.steps) !== JSON.stringify(after.steps)) fields.push("steps");
  return fields;
}

export class Tasks {
  /** Serializes every sync, so an older read of GitHub never lands after a newer one. */
  private tail: Promise<unknown> = Promise.resolve();
  /** How many times a Task was written or removed, so a reconcile can tell whether any was while it ran. */
  private writes = 0;

  constructor(private readonly host: TaskHost) {
    host.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        number INTEGER PRIMARY KEY,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_sync (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // The Agent holding the Task's Claim, so the hot paths (every Hook Event, the
    // Relay) read only the Tasks Agents hold instead of every Task.
    const columns = host.storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('tasks')").toArray();
    if (!columns.some((c) => c.name === "holder_agent")) {
      host.storage.sql.exec("ALTER TABLE tasks ADD COLUMN holder_agent TEXT");
      host.storage.sql.exec(
        "UPDATE tasks SET holder_agent = json_extract(data, '$.claim.holder.agentId') WHERE json_extract(data, '$.claim.holder.kind') = 'agent'",
      );
    }
    host.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS tasks_by_holder_agent ON tasks (holder_agent) WHERE holder_agent IS NOT NULL",
    );
    // A done Task keeps its Claim, and so its holder_agent, so the Tasks Agents hold only
    // grow. The ones still being worked on are what the hot paths read.
    host.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS tasks_working_by_holder_agent ON tasks (holder_agent)
       WHERE holder_agent IS NOT NULL AND json_extract(data, '$.status') <> 'done'`,
    );
    // The Tasks not done, so a reconcile looks for closed Issues among them and not every Task there ever was.
    host.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS tasks_not_done ON tasks (number) WHERE json_extract(data, '$.status') <> 'done'",
    );
    // The Tasks with a Claim, whoever holds it, so "what is in progress" (ADR 0040)
    // reads only those. A Claim is a few rows of a Channel's Tasks at any time.
    host.storage.sql.exec(`CREATE INDEX IF NOT EXISTS tasks_claimed ON tasks (number) WHERE ${CLAIMED}`);
    // A done Task's Claim is history, never Stale: nothing is left to take over. Tasks
    // closed before `write` cleared it keep the flag; this clears them. A done Task keeps
    // its Claim, so the claimed Tasks only grow: it reads only the Stale ones, a few.
    host.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS tasks_stale ON tasks (number) WHERE json_extract(data, '$.claim.stale') = 1",
    );
    host.storage.sql.exec(
      `UPDATE tasks INDEXED BY tasks_stale SET data = json_set(data, '$.claim.stale', json('false'))
       WHERE json_extract(data, '$.claim.stale') = 1 AND json_extract(data, '$.status') = 'done'`,
    );
  }

  /** Every Task, lowest Issue number first. Runs the first reconcile if there has never been one. */
  async list(): Promise<TaskResult<Task[]>> {
    const synced = await this.ensureSynced();
    if (!synced.ok) return synced;
    const rows = this.host.storage.sql.exec<TaskRow>("SELECT * FROM tasks ORDER BY number").toArray();
    return { ok: true, value: rows.map((row) => JSON.parse(row.data) as Task) };
  }

  async get(number: TaskNumber): Promise<TaskResult<Task>> {
    const synced = await this.ensureSynced();
    if (!synced.ok) return synced;
    const task = this.read(number);
    return task === null ? { ok: false, status: 404, reason: `No Task #${number}.` } : { ok: true, value: task };
  }

  /** Creates the GitHub Issue, then its Task, recording a `task.create` Event by the Person. */
  create(person: PersonName, input: NewTask): Promise<TaskResult<Task>> {
    return this.withGitHub(async (gitHub) => {
      const issue = await gitHub.createIssue({ title: input.title, body: input.description, labels: input.labels });
      this.apply(await readMirror(gitHub, issue), "channel", { createdBy: person });
      const task = this.read(issue.number);
      if (task === null) throw new Error(`Issue #${issue.number} did not become a Task.`);
      return task;
    });
  }

  /** Managed creation stays in the same sync queue; all mirror reads precede the final permit. */
  async createManaged(
    person: PersonName,
    input: NewTask,
    hooks: {
      intent(): Promise<{ commit(write: () => void): void }>;
      external(number: number | null): void;
      prepare(number: number): Promise<{ commit(write: () => void): void }>;
    },
  ): Promise<TaskResult<Task>> {
    const gitHub = this.host.gitHub();
    if (!gitHub) return { ok: false, status: 503, reason: APP_NOT_CONFIGURED };
    await this.schedule();
    return this.exclusive(async () => {
      const intent = await hooks.intent();
      intent.commit(() => {});
      let issue: GitHubIssue;
      try {
        issue = await gitHub.createIssue({ title: input.title, body: input.description, labels: input.labels });
      } catch {
        hooks.external(null);
        return { ok: false, status: 502, reason: "managed_external_unavailable" };
      }
      // Persist success even if mirror preparation or the final authorization fails.
      hooks.external(issue.number);
      let mirror: Mirror;
      try {
        mirror = await readMirror(gitHub, issue);
      } catch {
        return { ok: false, status: 502, reason: "managed_external_unavailable" };
      }
      const prepared = await hooks.prepare(issue.number);
      prepared.commit(() => this.apply(mirror, "channel", { createdBy: person }));
      const task = this.read(issue.number);
      return task ? { ok: true, value: task } : { ok: false, status: 503, reason: "managed_external_unavailable" };
    });
  }

  /** Re-reads the Issues a webhook delivery names. */
  webhook(change: WebhookChange): Promise<TaskResult<null>> {
    return this.withGitHub(async (gitHub) => {
      await this.refresh(gitHub, change.issues, "webhook", change.closed);
      return null;
    });
  }

  /** The reconcile alarm. It always schedules the next run, even when GitHub fails. */
  async alarm(): Promise<void> {
    const gitHub = this.host.gitHub();
    if (gitHub === null) return;
    try {
      await this.exclusive(() => this.reconcile(gitHub));
    } catch (error) {
      console.error("Task reconcile failed", error);
    } finally {
      await this.host.scheduleReconcile(Date.now() + RECONCILE_INTERVAL_MS);
    }
  }

  /** Makes sure the first reconcile has run, so every open Issue is a Task. */
  async ensureSynced(): Promise<TaskResult<null>> {
    if (this.syncedAt() !== null) {
      await this.schedule();
      return { ok: true, value: null };
    }
    return this.withGitHub(async (gitHub) => {
      if (this.syncedAt() === null) await this.reconcile(gitHub);
      return null;
    });
  }

  /** Runs one sync against GitHub, serialized, and keeps the reconcile alarm scheduled. */
  private async withGitHub<T>(work: (gitHub: GitHub) => Promise<T>): Promise<TaskResult<T>> {
    const gitHub = this.host.gitHub();
    if (gitHub === null) return { ok: false, status: 503, reason: APP_NOT_CONFIGURED };
    await this.schedule();
    try {
      return { ok: true, value: await this.exclusive(() => work(gitHub)) };
    } catch (error) {
      console.error("GitHub sync failed", error);
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, status: 502, reason: `Could not reach GitHub: ${detail}` };
    }
  }

  /** Runs `work` after every earlier sync and GitHub write, so writes to one Issue never interleave. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async schedule(): Promise<void> {
    if (this.host.nextReconcile() === null) {
      await this.host.scheduleReconcile(Date.now() + RECONCILE_INTERVAL_MS);
    }
  }

  /** When the first reconcile ran: only whether it has is read, so it is written once. */
  private syncedAt(): string | null {
    return this.sync("syncedAt");
  }

  private sync(key: "syncedAt" | "reconciled"): string | null {
    return (
      this.host.storage.sql.exec<{ value: string }>("SELECT value FROM task_sync WHERE key = ?", key).toArray()[0]
        ?.value ?? null
    );
  }

  /**
   * Re-reads every open Issue, plus every Task GitHub no longer lists as open. A reconcile
   * during which no Task was written, by it or anything else, found every Task saying what
   * it read: it keeps what it read (`reconciled`). Until a Task is written (`write` and
   * `remove` forget it), a reconcile that reads the same has nothing to repair, and reads
   * no Task.
   */
  private async reconcile(gitHub: GitHub): Promise<void> {
    const admission = this.host.mirror?.("reconcile", "github.mirror");
    if (admission) (await admission).commit(() => {});
    const writes = this.writes;
    const open = (await gitHub.listOpenIssues()).sort((a, b) => a.number - b.number);
    const openNumbers = new Set(open.map((issue) => issue.number));
    const mirrors = await mapPooled(open, (issue) => readMirror(gitHub, issue));
    const read = await fingerprint(mirrors);
    if (read === this.sync("reconciled")) return;
    for (const mirror of mirrors) {
      const pending = this.host.mirror?.(String(mirror.issue.number), "github.mirror");
      if (pending) (await pending).commit(() => this.apply(mirror, "reconcile"));
      else this.apply(mirror, "reconcile");
    }

    const vanished = this.host.storage.sql
      .exec<{ number: number }>(
        "SELECT number FROM tasks INDEXED BY tasks_not_done WHERE json_extract(data, '$.status') <> 'done' ORDER BY number",
      )
      .toArray()
      .map((row) => row.number)
      .filter((number) => !openNumbers.has(number));
    await this.refresh(gitHub, vanished, "reconcile");

    const pending = this.host.mirror?.("task-sync", "github.mirror");
    const prepared = pending ? await pending : undefined;
    const write = () => {
      if (this.syncedAt() === null) {
        this.host.storage.sql.exec(
          "INSERT INTO task_sync (key, value) VALUES ('syncedAt', ?)",
          new Date().toISOString(),
        );
      }
      if (this.writes === writes) {
        this.host.storage.sql.exec("INSERT OR REPLACE INTO task_sync (key, value) VALUES ('reconciled', ?)", read);
      }
    };
    if (prepared) prepared.commit(write);
    else write();
  }

  /**
   * A Task was written, so it may no longer say what the last reconcile read: the next
   * one reads them all. Claims write some GitHub-owned fields too (the body's Steps,
   * the claimed label), not only syncs.
   */
  private forgetReconciled(): void {
    this.writes += 1;
    this.host.storage.sql.exec("DELETE FROM task_sync WHERE key = 'reconciled'");
  }

  /**
   * Re-reads the given Issues. It also re-reads a sub-issue's parent, whose Subtask
   * count may have moved, and, when an Issue opened or closed, the Issues it blocks.
   */
  private async refresh(
    gitHub: GitHub,
    numbers: TaskNumber[],
    via: TaskSyncVia,
    closed?: WebhookChange["closed"],
  ): Promise<void> {
    const queue = [...numbers];
    const seen = new Set<TaskNumber>();
    for (let number = queue.shift(); number !== undefined; number = queue.shift()) {
      if (seen.has(number)) continue;
      seen.add(number);
      const before = this.read(number);
      const issue = await gitHub.getIssue(number);
      if (issue === null) {
        if (before !== null) {
          const pending = this.host.mirror?.(String(number), "github.mirror");
          if (pending) (await pending).commit(() => this.remove(number, via));
          else this.remove(number, via);
        }
        continue;
      }
      if (issue.parent !== undefined) queue.push(issue.parent);
      const wasDone = before?.status === "done";
      if (before !== null && wasDone !== (issue.state === "closed")) {
        queue.push(...(await gitHub.listBlocking(number)).map((ref) => ref.number));
      }
      const closedBy = closed?.issue === number ? closed.by : undefined;
      const mirror = await readMirror(gitHub, issue);
      const pending = this.host.mirror?.(String(number), "github.mirror");
      if (pending) (await pending).commit(() => this.apply(mirror, via, closedBy === undefined ? {} : { closedBy }));
      else this.apply(mirror, via, closedBy === undefined ? {} : { closedBy });
    }
  }

  /**
   * Writes one Issue into its Task and records what changed. A closed Issue the
   * Channel never saw open is not a Task.
   */
  private apply(mirror: Mirror, via: TaskSyncVia, who: { createdBy?: PersonName; closedBy?: string } = {}): void {
    const { issue } = mirror;
    const before = this.read(issue.number);
    const closed = issue.state === "closed";
    const now = new Date().toISOString();

    if (before === null) {
      if (closed) return;
      const task: Task = { number: issue.number, ...mirroredFields(mirror), status: "open", updatedAt: now };
      this.write(task);
      this.host.append({
        type: "task.create",
        actor: who.createdBy === undefined ? { kind: "github" } : { kind: "person", person: who.createdBy },
        capture: null,
        task: task.number,
        payload: { title: task.title, url: task.url, via },
      });
      return;
    }

    const { parent: _dropped, ...rest } = before;
    const status = closed ? "done" : before.status === "done" ? "open" : before.status;
    const after: Task = { ...rest, ...mirroredFields(mirror), status, updatedAt: before.updatedAt };
    const fields = changedFields(before, after);
    const done = before.status !== "done" && closed;
    const reopened = before.status === "done" && !closed;
    if (fields.length === 0 && !done && !reopened) return;

    after.updatedAt = now;
    this.write(after);
    if (fields.length > 0) {
      this.host.append({
        type: "task.change",
        actor: { kind: "github" },
        capture: null,
        task: after.number,
        payload: { fields, via },
      });
    }
    if (done) {
      const login = who.closedBy ?? issue.closedBy ?? issue.author;
      this.host.append({
        type: "task.done",
        actor: { kind: "person", person: personFromLogin(login) },
        capture: null,
        task: after.number,
        payload: { ...(after.pr === undefined ? {} : { pr: after.pr }), closedOnGitHub: true },
      });
    }
    if (reopened) {
      this.host.append({
        type: "task.reopen",
        actor: { kind: "github" },
        capture: null,
        task: after.number,
        payload: { via },
      });
    }
    if (fields.length > 0) this.host.changed?.(after);
  }

  private remove(number: TaskNumber, via: TaskSyncVia): void {
    this.forgetReconciled();
    this.host.storage.sql.exec("DELETE FROM tasks WHERE number = ?", number);
    this.host.append({ type: "task.remove", actor: { kind: "github" }, capture: null, task: number, payload: { via } });
  }

  /**
   * Every stored Task not done whose Claim an Agent holds, or only Agent `agent`'s,
   * without syncing first. A done Task keeps its Claim but is left out: its work is
   * over. Synchronous, like `read`.
   */
  held(agent?: AgentId): Task[] {
    const rows =
      agent === undefined
        ? this.host.storage.sql.exec<TaskRow>(
            `SELECT * FROM tasks INDEXED BY tasks_working_by_holder_agent
             WHERE holder_agent IS NOT NULL AND json_extract(data, '$.status') <> 'done' ORDER BY number`,
          )
        : this.host.storage.sql.exec<TaskRow>(
            `SELECT * FROM tasks INDEXED BY tasks_working_by_holder_agent
             WHERE holder_agent = ? AND json_extract(data, '$.status') <> 'done' ORDER BY number`,
            agent,
          );
    return rows.toArray().map((row) => JSON.parse(row.data) as Task);
  }

  /** The stored Task, or null. Synchronous, so a caller can check and write it atomically. */
  /**
   * The Tasks with a Claim, newest Issue first, at most `limit`: claimed, in review, or
   * Stale. Reads what the Channel holds and never syncs with GitHub, so a reader
   * never writes (ADR 0040).
   */
  claimed(limit: number): Task[] {
    return this.host.storage.sql
      .exec<TaskRow>(
        `SELECT number, data FROM tasks INDEXED BY tasks_claimed WHERE ${CLAIMED} ORDER BY number DESC LIMIT ?`,
        limit,
      )
      .toArray()
      .map((row) => JSON.parse(row.data) as Task);
  }

  read(number: TaskNumber): Task | null {
    const row = this.host.storage.sql.exec<TaskRow>("SELECT * FROM tasks WHERE number = ?", number).toArray()[0];
    return row === undefined ? null : (JSON.parse(row.data) as Task);
  }

  /** Stores a Task and tells every client. Callers own only the Switchboard fields (ADR 0001). */
  write(written: Task): void {
    this.forgetReconciled();
    // A done Task's Claim is history, never Stale: nothing is left to take over.
    const task =
      written.status === "done" && written.claim?.stale === true
        ? { ...written, claim: { ...written.claim, stale: false } }
        : written;
    this.host.storage.sql.exec(
      "INSERT OR REPLACE INTO tasks (number, data, holder_agent) VALUES (?, ?, ?)",
      task.number,
      JSON.stringify(task),
      task.claim?.holder.kind === "agent" ? task.claim.holder.agentId : null,
    );
    this.host.broadcast({ type: "task", task });
  }
}

/** What a reconcile read of the open Issues, as one value: their GitHub-owned fields, hashed. */
async function fingerprint(mirrors: Mirror[]): Promise<string> {
  const read = JSON.stringify(mirrors.map((mirror) => [mirror.issue.number, mirroredFields(mirror)]));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(read));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Maps with at most RECONCILE_CONCURRENCY calls in flight, keeping the input order. */
async function mapPooled<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(RECONCILE_CONCURRENCY, items.length) }, worker));
  return results;
}
