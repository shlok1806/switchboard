// Shared by the tests of the live streams (managed-stream-live, -backlog and -parity): a real Organization
// and Channel with real sockets, whose clock and flushes only the test moves. Nothing waits for real time:
// the clock stands still from the first open socket on, so a slow machine changes nothing. Whatever changes
// the policy comes before that, because the first `open` waits until every change has reached the Channel.
import { runInDurableObject } from "cloudflare:test";
import { expect, vi } from "vitest";
import { type AgentId, agentIdFor, type ChannelEvent, type Task } from "../../shared/src/index";
import type { OrganizationCommand, PersonActor } from "../../shared/src/m1";
import { HISTORY_INDEXES, type HistoryIndex } from "../src/channel";
import type { ManagedPump, StreamNotes } from "../src/managed-pump";
import { ManagedUpdateSources } from "../src/managed-update-sources";
import { canonical, type StreamFlush, type StreamFlushAnswer } from "../src/organization";
import { LocalMutationPermits } from "../src/policy-permits";
import type { StreamLease } from "../src/stream-lease";
import { M1_ORIGIN, nativeFetch, nativeIdentity } from "./m1-helpers";
import {
  type Ask,
  ask,
  attached,
  clients,
  command,
  type Fixture,
  type Frames,
  insideFrames,
  open,
  pushesLanded,
  SUBSCRIBE,
  setLease,
  storeBinding,
  subscribed,
} from "./managed-stream-cases";

export const READING = ["workspace.read", "channel.history.read", "channel.update.read", "agent.view"];
/** Every reading right, without `task.read`. */
export const NO_TASKS = [...READING, "channel.update.write", "channel.subscribe"];
export const without = (...actions: string[]) => SUBSCRIBE.filter((action) => !actions.includes(action));

export type Inside = Frames & {
  managedPump: ManagedPump<WebSocket>;
  tasks: { write(task: Task): void; read(number: number): Task | null; remove(number: number, via: string): void };
  staleClaims: { presenceChanged(id: AgentId, presence: string): void };
  broadcast(message: unknown): void;
};
export const within = <T>(f: Fixture, work: (object: Inside, state: DurableObjectState) => T | Promise<T>) =>
  insideFrames(f, (object, state) => work(object as Inside, state));

/** A frame as a client reads it. */
export interface Frame {
  type: string;
  event?: {
    id: string;
    seq: number;
    type: string;
    actor: Record<string, unknown>;
    payload: { text?: string };
    task?: number;
  };
  agent?: { id: string; presence: string; [key: string]: unknown };
  task?: Task;
}
type Reply = { ok: true; value: StreamFlushAnswer; policyRevision: number } | { ok: false; reason: string };
type Around = (
  ask: () => Promise<Reply>,
  question: StreamFlush,
  object: Inside,
  state: DurableObjectState,
) => Promise<unknown>;
/** An open socket: the client's end, and the server's, which may be used only inside the Channel. */
export interface Stream {
  client: Awaited<ReturnType<typeof open>>;
  server: WebSocket;
}

export type Stage = Awaited<ReturnType<typeof stage>>;
/** A linked Channel without Events, whose pump and lease alarm run only when the test says so. */
export async function stage() {
  const f = await subscribed();
  let events = false;
  await storeBinding(f);
  const timers: { at: number; run: () => Promise<void> }[] = [];
  const sent: { ws: WebSocket; frame: Frame; bytes: number }[] = [];
  const questions: StreamFlush[] = [];
  const hooks = {
    around: ((ask) => ask()) as Around,
    sending: (_ws: WebSocket, _frame: Frame, _bytes: number) => {},
    /** Before any other call of the Channel to the Organization, inside the Channel. */
    before: async (_method: string) => {},
  };
  const real = WebSocket.prototype.send;
  vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (this: WebSocket, message) {
    // The test runner's own socket sends arrays, and the Channel only objects.
    if (typeof message !== "string" || !message.startsWith("{")) return real.call(this, message);
    const frame = JSON.parse(message) as Frame;
    const bytes = new TextEncoder().encode(message).length;
    // Before it is handed on: a try on a closed socket, which throws, counts too.
    sent.push({ ws: this, frame, bytes });
    real.call(this, message);
    hooks.sending(this, frame, bytes);
  });
  const prepare = () =>
    within(f, async (object, state) => {
      if (!events) state.storage.sql.exec("DELETE FROM events");
      object.alarms.arm = async () => {};
      await state.storage.deleteAlarm();
      Object.assign(object.managedPump.host, {
        later: (ms: number, run: () => Promise<void>) => {
          const timer = { at: Date.now() + ms, run };
          timers.push(timer);
          return () => void timers.splice(timers.indexOf(timer) >>> 0, 1);
        },
      });
      const original = object.env;
      const getByName = (name: string) => {
        const org = original.ORGANIZATION.getByName(name) as unknown as Record<string, (...a: unknown[]) => unknown>;
        const authorizeStreamFlush = async (question: StreamFlush) => {
          questions.push(structuredClone(question));
          return hooks.around(
            async () => (await org.authorizeStreamFlush?.(question)) as Reply,
            question,
            object,
            state,
          );
        };
        return new Proxy(
          {},
          {
            get: (_target, key) =>
              key === "authorizeStreamFlush"
                ? authorizeStreamFlush
                : async (...args: unknown[]) => {
                    await hooks.before(String(key));
                    return org[String(key)]?.(...args);
                  },
          },
        );
      };
      Object.assign(object, {
        env: {
          ...original,
          CHANNEL: original.CHANNEL,
          IDENTITY_DIRECTORY: original.IDENTITY_DIRECTORY,
          ORGANIZATION: { getByName, idFromName: (name: string) => original.ORGANIZATION.idFromName(name) },
        },
      });
    });
  await prepare();
  let frozen = false;
  const freeze = () => {
    if (!frozen) vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
    frozen = true;
  };

  return {
    f,
    questions,
    hooks,
    timers,
    /** Puts the stage around a Channel that was rebuilt after an eviction. */
    async rebuilt() {
      timers.length = 0;
      events = true;
      await prepare();
    },
    /** Opens a socket whose lease outlives every clock of a test, so that only the pump decides what it gets. */
    async open(token: string, query = ""): Promise<Stream> {
      const known = await within(f, (_object, state) => new Set(state.getWebSockets()));
      const client = frozen ? await openNow(f, { token, query }) : await open(f, { token, query });
      freeze();
      return within(f, (_object, state) => {
        const server = state.getWebSockets().find((ws) => !known.has(ws));
        if (!server) throw new Error("no socket");
        setLease(server, { leaseExpiresAt: Date.now() + 3_600_000 });
        return { client, server };
      });
    },
    /** Many sockets of one reader at once. */
    async openMany(token: string, count: number): Promise<Stream[]> {
      await pushesLanded(f);
      const clientEnds = await Promise.all(Array.from({ length: count }, () => openNow(f, { token })));
      freeze();
      return within(f, (_object, state) => {
        const servers = state.getWebSockets();
        for (const ws of servers) setLease(ws, { leaseExpiresAt: Date.now() + 3_600_000 });
        return servers.map((server, index) => ({ client: clientEnds[index] as Stream["client"], server }));
      });
    },
    /** Further sockets of the same reader, accepted by the Channel itself: a handshake for each takes seconds. */
    copies: (stream: Stream, count: number): Promise<Stream[]> =>
      within(f, (_object, state) =>
        Array.from({ length: count }, () => {
          const { 0: ws, 1: server } = new WebSocketPair();
          state.acceptWebSocket(server, state.getTags(stream.server));
          server.serializeAttachment(stream.server.deserializeAttachment());
          return { client: { ws, messages: [], closed: () => null }, server };
        }),
      ),
    /** Moves the clock, and runs each flush that falls due on the way, one after the other. */
    async advance(ms: number) {
      const end = Date.now() + ms;
      for (;;) {
        const next = timers.reduce<(typeof timers)[number] | undefined>(
          (a, b) => (a && a.at <= b.at ? a : b),
          undefined,
        );
        if (!next || next.at > end) break;
        timers.splice(timers.indexOf(next), 1);
        vi.setSystemTime(Math.max(Date.now(), next.at));
        await within(f, () => next.run());
      }
      vi.setSystemTime(Math.max(Date.now(), end));
    },
    /**
     * Hands these messages on to `#sendManaged` with a deadline that has passed, so that it refuses them
     * while the socket stays open.
     */
    refuse: (when: (stream: WebSocket, frame: Frame) => boolean) =>
      within(f, (object) => {
        const { host } = object.managedPump;
        const { send } = host;
        const refused: Frame[] = [];
        host.send = (ws, message, until, recipient) => {
          const refuse = when(ws, message as unknown as Frame);
          if (refuse) refused.push(message as unknown as Frame);
          return send(ws, message, refuse ? Date.now() : until, recipient);
        };
        return refused;
      }),
    /** What was sent on this socket, or on any. */
    frames: (stream?: Stream) => sent.filter(({ ws }) => !stream || ws === stream.server).map(({ frame }) => frame),
    sent: (stream: Stream) => sent.filter(({ ws }) => ws === stream.server),
    /** Forgets what was sent and asked so far. */
    clear() {
      sent.length = 0;
      questions.length = 0;
    },
    /** Runs the alarm by hand, as the runtime would for a renewal. */
    renew: () =>
      within(f, async (object, state) => {
        state.storage.sql.exec("INSERT OR REPLACE INTO alarm_deadlines VALUES('stream-leases',?)", Date.now() - 1);
        await object.alarm();
      }),
    /**
     * The socket is as open as at the start, and its lease has neither ended nor come near its end: so
     * whatever was not sent was held back by the pump.
     */
    expectOpen: (stream: Stream) =>
      within(f, (_object, state) => {
        const lease = attached(stream.server).managedLease as StreamLease;
        const floor = new LocalMutationPermits(state.storage.sql).revisionFloor(f.workspaceId);
        expect(stream.server.readyState).toBe(WebSocket.READY_STATE_OPEN);
        expect(lease.leaseExpiresAt).toBeGreaterThan(Date.now());
        expect(lease.policyRevision).toBeGreaterThanOrEqual(floor);
      }),
  };
}
/** `open` without its wait for real time, for a clock that stands still. */
async function openNow(f: Fixture, input: Ask): Promise<Awaited<ReturnType<typeof open>>> {
  const response = await ask(f, input);
  expect(response.status).toBe(101);
  const ws = response.webSocket;
  if (!ws) throw new Error("no socket");
  const messages: unknown[] = [];
  let closed: { code: number; at: number } | null = null;
  ws.addEventListener("message", (event) => messages.push(event.data));
  ws.addEventListener("close", (event) => {
    closed = { code: event.code, at: Date.now() };
  });
  ws.accept();
  clients.push(ws);
  return { ws, messages, closed: () => closed };
}

export const notesOf = (stream: Stream) =>
  (attached(stream.server) as { managedStream?: StreamNotes }).managedStream as StreamNotes;
/** What the attachment of a socket says of its stream. */
export const cursor = (f: Fixture, stream: Stream) => within(f, () => notesOf(stream));
export const newest = (f: Fixture) =>
  within(
    f,
    (_object, state) =>
      state.storage.sql.exec<{ seq: number }>("SELECT coalesce(max(seq),0) AS seq FROM events").one().seq,
  );
/** The texts of the Updates, or what any other frame is about, in the order they were sent. */
export const said = (frames: readonly Frame[]) =>
  frames.map(
    ({ type, event, agent, task }) =>
      event?.payload.text ?? event?.type ?? agent?.id ?? (task ? `#${task.number}` : type),
  );

// People and agents.

export interface Human {
  actor: PersonActor;
  token: string;
}
export async function organization(f: Fixture, change: OrganizationCommand) {
  const result = await f.org.mutate({
    actor: f.actor,
    command: change,
    key: crypto.randomUUID(),
    requestId: "stream-live",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`${change.kind} denied: ${result.reason}`);
  return result.value;
}
/** A member of the Workspace, with this role, who owns no agent. */
export async function member(f: Fixture, login: string, role: "manager" | "viewer" = "viewer"): Promise<Human> {
  const human = await nativeIdentity(String(1_000_000 + Math.floor(Math.random() * 1e9)), login);
  await runInDurableObject(f.org, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE aggregate SET body=json_set(body, ?, json(?)) WHERE id=1",
      `$.members."${human.actor.personId}"`,
      JSON.stringify({
        personId: human.actor.personId,
        role: "member",
        status: "active",
        grantedBy: f.actor.personId,
        grantedAt: Date.now(),
      }),
    );
  });
  await organization(f, {
    kind: "workspace.member",
    workspaceId: f.workspaceId,
    personId: human.actor.personId,
    role,
    status: "active",
    reason: "stream live test",
  });
  return human;
}
export interface Run {
  agent: AgentId;
  principalId: string;
  executionId: string;
  token: string;
}
/** The fixture's own agent, which has every reading right and `channel.subscribe`. */
export const first = (f: Fixture): Run => ({
  agent: f.targetId,
  principalId: f.principalId,
  executionId: f.executionId,
  token: f.credential,
});
/** A registered agent of its own with these rights, its credential and its run. */
export async function agent(f: Fixture, session: string, actions: string[] = SUBSCRIBE): Promise<Run> {
  const named = agentIdFor("alice", "codex", session);
  const created = await command(f, {
    kind: "principal.create",
    sponsor: { kind: "person", id: f.actor.personId },
    displayName: session,
    capabilities: [],
  });
  const principalId = created.value.principal?.id ?? "";
  await command(f, {
    kind: "grant.put",
    principalId,
    workspaceId: f.workspaceId,
    actions,
    constraints: {},
    expiresAt: Date.now() + 3_600_000,
  });
  const started = await command(f, {
    kind: "execution.start",
    principalId,
    workspaceId: f.workspaceId,
    cli: "codex",
    registration: { agentId: named, sessionId: session, channel: f.repo },
  });
  const { execution, secret } = started.value;
  if (!execution || !secret) throw new Error("no execution");
  await roster(f, [{ agent: named, executionId: execution.id }]);
  return { agent: named, principalId, executionId: execution.id, token: secret };
}
/** Rows of the Channel's roster, copied from the fixture's agent, each with its active run. */
export const roster = (f: Fixture, list: readonly { agent: AgentId; executionId: string }[]) =>
  within(f, (_object, { storage: { sql } }) => {
    const row = sql.exec<Record<string, SqlStorageValue>>("SELECT * FROM agents WHERE id=?", f.targetId).one();
    const columns = Object.keys(row);
    for (const { agent: id, executionId } of list) {
      sql.exec(
        `INSERT OR REPLACE INTO agents (${columns.join()}) VALUES(${columns.map(() => "?").join()})`,
        ...columns.map((name) => (name === "id" ? id : name === "session_id" ? id : (row[name] ?? null))),
      );
      sql.exec("INSERT OR REPLACE INTO m1_agent_executions VALUES(?,?,?,1)", id, f.organizationId, executionId);
    }
  });
/** Many agents at once, written straight into both sides: how a run starts is not under test. */
export async function crowd(f: Fixture, count: number, name = "crowd"): Promise<Omit<Run, "token">[]> {
  const made = await runInDurableObject(f.org, (_object, { storage: { sql } }) => {
    const body = (table: string, id: string) =>
      JSON.parse(sql.exec<{ body: string }>(`SELECT body FROM ${table} WHERE id=?`, id).one().body);
    const run = body("executions", f.executionId);
    const principal = body("principals", f.principalId);
    const grant = body("grants", canonical([f.principalId, f.workspaceId]));
    return Array.from({ length: count }, (_, index) => {
      const executionId = `${f.organizationId}:${crypto.randomUUID()}`;
      const principalId = `${f.organizationId}:${crypto.randomUUID()}`;
      const named = `alice/codex/${name}-${index}` as AgentId;
      sql.exec("INSERT INTO principals VALUES(?,?)", principalId, JSON.stringify({ ...principal, id: principalId }));
      sql.exec(
        "INSERT INTO grants VALUES(?,?)",
        canonical([principalId, f.workspaceId]),
        JSON.stringify({ ...grant, principalId, expiresAt: Date.now() + 3_600_000 }),
      );
      const facts = { id: executionId, principalId, legacyAgentId: named, startedAt: Date.now() - 60_000 };
      sql.exec("INSERT INTO executions VALUES(?,?,'{}')", executionId, JSON.stringify({ ...run, ...facts }));
      return { agent: named, principalId, executionId };
    });
  });
  await roster(f, made);
  return made;
}
/** Changes one stored fact of a run, a grant or a principal without a policy change, as no command could. */
export const rewrite = (
  f: Fixture,
  table: "executions" | "grants" | "principals",
  id: string,
  path: string,
  value: unknown,
) =>
  runInDurableObject(f.org, (_object, state) => {
    const changed = state.storage.sql
      .exec(
        `UPDATE ${table} SET body=json_set(body,?,json(?)) WHERE id=? RETURNING id`,
        path,
        JSON.stringify(value),
        id,
      )
      .toArray();
    expect(changed).toHaveLength(1);
  });
export const grantOf = (f: Fixture, { principalId }: { principalId: string }) =>
  canonical([principalId, f.workspaceId]);
/** Ends the run in the Channel's table alone, as `queueManagedEnd` does before any revision rises. */
export const endHere = (state: DurableObjectState, id: AgentId) =>
  void state.storage.sql.exec("UPDATE m1_agent_executions SET active=0 WHERE agent=?", id);

// What is stored, and what happens on the Channel.

export const call = (f: Fixture, token: string, path: string, body?: unknown) =>
  f.channel.managedRequest(
    new Request(`${M1_ORIGIN}/r/${f.repo}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    f.repo,
  );
/** Posts an Update as its author would, which gives it its stamp. */
export async function post(f: Fixture, token: string, text: string, part: Record<string, unknown> = {}) {
  const response = await call(f, token, "/api/updates", { text, ...part });
  expect(response.status).toBe(201);
  return (await response.json<{ event: ChannelEvent }>()).event;
}
/** Lets the Channel see an answer, a frame or a push that says a newer policy is in force. No socket closes. */
export const raiseFloor = (f: Fixture, state: DurableObjectState, by = 1) => {
  const permits = new LocalMutationPermits(state.storage.sql);
  permits.observeRevision(f.workspaceId, permits.revisionFloor(f.workspaceId) + by);
};
export const heartbeat = async (f: Fixture, run: { agent: AgentId; token: string }, presence: "live" | "idle") => {
  const response = await call(f, run.token, `/api/agents/${encodeURIComponent(run.agent)}/heartbeat`, { presence });
  expect(response.status).toBe(200);
};
/** Sets an agent's presence as the roster does, and broadcasts it. */
export const presence = (object: Inside, state: DurableObjectState, id: AgentId, value: string) => {
  state.storage.sql.exec("UPDATE agents SET presence=? WHERE id=?", value, id);
  rebroadcast(object, id);
};
/** An `agent` broadcast, whatever changed. */
export const rebroadcast = (object: Inside, id: AgentId) => {
  const inner = object as unknown as {
    agents: { find(id: AgentId): unknown };
    broadcast(message: unknown): void;
  };
  inner.broadcast({ type: "agent", agent: inner.agents.find(id) });
};
/** Flips the presence of these agents, so that each has a real change. */
export const change = (f: Fixture, ids: readonly AgentId[], value: string) =>
  within(f, (object, state) => {
    for (const id of ids) presence(object, state, id, value);
  });

/** A Task as a sync with GitHub makes it. */
export const issue = (number: number, part: Partial<Task> = {}): Task => ({
  number,
  title: `Task ${number}`,
  description: "",
  labels: [],
  blockedBy: [],
  subtasks: [],
  subtasksDone: 0,
  steps: [],
  stepsDone: 0,
  url: `https://example.test/issues/${number}`,
  status: "open",
  updatedAt: new Date().toISOString(),
  ...part,
});
/** One whose frame has exactly this many bytes. */
export function sized(number: number, bytes: number): Task {
  const size = (task: Task) => new TextEncoder().encode(JSON.stringify({ type: "task", task })).length;
  const task = issue(number, { description: "x".repeat(bytes - size(issue(number))) });
  expect(size(task)).toBe(bytes);
  return task;
}
/** These numbers, each as `make` gives it. */
export const many = (from: number, count: number, make: (number: number) => Task = issue) =>
  Array.from({ length: count }, (_, index) => make(from + index));
/** Stores Tasks by the one method that every change of a Task goes through, and which broadcasts it. */
export const writeTasks = (f: Fixture, tasks: readonly Task[]) =>
  within(f, (object) => {
    for (const task of tasks) object.tasks.write(task);
  });
/** As if GitHub had been read before: only then do the routes of Tasks answer without it. */
export const synced = (f: Fixture) =>
  within(
    f,
    (_object, state) =>
      void state.storage.sql.exec("INSERT OR REPLACE INTO task_sync VALUES('syncedAt',?)", new Date().toISOString()),
  );

export interface Kind {
  type?: string;
  /** Who the Event names. Without either, the Channel itself. */
  agent?: AgentId | undefined;
  person?: string;
  task?: number;
  to?: AgentId[];
  /** Milliseconds from now, or the stored text itself. */
  at?: number | string;
  stamp?: { workspace?: string; kind?: string; author: string };
  count?: number;
}
/**
 * Stores these in turn without telling the pump: for each, `count` equal Events, whose text is their name,
 * with the columns that `insert` always writes. As in managed-history-busy.test.ts.
 */
export const store = (f: Fixture, list: readonly (readonly [name: string, kind: Kind])[]) =>
  within(f, (object, { storage: { sql } }) => {
    for (const [name, { type = "update", agent: by, person, task, to, at = 0, stamp, count = 1 }] of list) {
      const actor = by ? { kind: "agent", agentId: by } : person ? { kind: "person", person } : { kind: "relay" };
      const before = sql.exec<{ seq: number }>("SELECT coalesce(max(seq),0) AS seq FROM events").one().seq;
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
         INSERT INTO events (id,at,type,actor,task,payload,actor_kind,actor_id)
         SELECT ? || '-' || i,?,?,?,?,?,?,? FROM n`,
        count,
        name,
        typeof at === "string" ? at : new Date(Date.now() + at).toISOString(),
        type,
        JSON.stringify(actor),
        task ?? null,
        JSON.stringify(type === "presence" ? { presence: "live" } : { text: name, ...(to ? { to } : {}) }),
        actor.kind,
        by ?? person ?? null,
      );
      if (!stamp) continue;
      new ManagedUpdateSources(sql);
      sql.exec(
        "INSERT INTO managed_update_sources SELECT id,?,?,? FROM events WHERE seq > ?",
        stamp.workspace ?? f.workspaceId,
        stamp.kind ?? "execution",
        stamp.author,
        before,
      );
    }
    // The next Event that the Channel stores comes after these.
    Object.assign(object, { lastSeq: null });
  });
/** Tells the pump that something is stored, as a broadcast would. */
export const wake = (f: Fixture) => within(f, (object) => object.managedPump.wake());

/** Marks history indexes as never to be built, or as still to be, and drops them: only then is that so. */
export const indexes = (
  f: Fixture,
  { tooLarge = [], pending = [] }: { tooLarge?: HistoryIndex[]; pending?: HistoryIndex[] },
) =>
  within(f, (object, { storage: { sql } }) => {
    const gone = [...tooLarge, ...pending];
    for (const name of gone) sql.exec(`DROP INDEX ${name}`);
    const built = new Set(HISTORY_INDEXES.map(({ name }) => name).filter((name) => !gone.includes(name)));
    Object.assign(object, { historyIndexes: { built, tooLarge: new Set(tooLarge) } });
  });
/** The rows that the statements on Events read while `work` lasts. A copy of `metered` in managed-history-busy.test.ts. */
export async function eventRows(f: Fixture, work: () => Promise<unknown>): Promise<number> {
  const ran: { statement: string; cursor: { rowsRead: number } }[] = [];
  type Sql = { exec: (statement: string, ...args: unknown[]) => { rowsRead: number } };
  const swap = (exec: (original: Sql["exec"]) => Sql["exec"]) =>
    within(f, (_object, state) => {
      const sql = state.storage.sql as unknown as Sql;
      const original = sql.exec;
      sql.exec = exec(original.bind(sql));
      return original;
    });
  const original = await swap((exec) => (statement, ...args) => {
    const cursor = exec(statement, ...args);
    ran.push({ statement, cursor });
    return cursor;
  });
  await work();
  await swap(() => original);
  return ran
    .filter(({ statement }) => /\bevents\b/.test(statement))
    .reduce((sum, { cursor }) => sum + cursor.rowsRead, 0);
}
export const read = (f: Fixture, token: string, path: string) => nativeFetch(`/r/${f.repo}${path}`, token);
