// B4a-2: a linked Channel admits a WebSocket only for a credential verified at the upgrade, holds
// it on a renewing lease, and closes it with 4403 when eligibility ends. Every case goes through
// the real Worker route with real Organization and directory objects, unless it must place a
// failure or a race inside one authority call. No data flows yet (B4a-3, B4a-4).
import { env, evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdentityCommand, PersonActor } from "../../shared/src/m1";
import { type GitHubApp, installGitHubApp } from "../src/github/index";
import worker from "../src/index";
import { SESSION_TTL_SECONDS, signNativeSession, signSession } from "../src/session";
import type { LeaseSubject, StreamLease } from "../src/stream-lease";
import { bearer, OTHER_REPO, streamQuery, url } from "./client";
import { M1_ORIGIN, M1_SECRET, nativeFetch, nativeIdentity } from "./m1-helpers";
import { denyB2 } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";

const SUBSCRIBE = [
  "workspace.read",
  "task.read",
  "channel.history.read",
  "channel.update.read",
  "agent.view",
  "channel.update.write",
  "channel.subscribe",
];
type Fixture = Awaited<ReturnType<typeof queryExecutionFixture>>;
type Attachment = { managedLease?: StreamLease; managedSubject?: LeaseSubject; managedChannel?: string };
/** What the tests reach inside the Channel for: its alarm, its jobs and its environment. */
type Inside = {
  alarm(): Promise<void>;
  env: Env;
  alarms: { arm(): Promise<void> };
  tasks: { alarm(): Promise<void> };
  prepareBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  invalidateManagedPolicy(workspace: string, revision: number): unknown;
};

const clients: WebSocket[] = [];
beforeEach(reset);
afterEach(() => {
  // Every socket closes before the next reset.
  for (const ws of clients.splice(0)) {
    try {
      ws.close(1000, "test over");
    } catch {
      // Already closed.
    }
  }
  installGitHubApp(null);
  vi.restoreAllMocks();
});

async function command(f: Fixture, c: IdentityCommand) {
  const result = await f.org.mutateIdentity({
    actor: f.actor,
    command: c,
    key: crypto.randomUUID(),
    requestId: "stream-admission",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`fixture command ${c.kind} denied: ${result.reason}`);
  return result;
}

async function subscribed(): Promise<Fixture> {
  const f = await queryExecutionFixture();
  await command(f, { kind: "identity.policy", actions: SUBSCRIBE });
  await command(f, { kind: "identity.policy", workspaceId: f.workspaceId, actions: SUBSCRIBE });
  await command(f, {
    kind: "grant.put",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    actions: SUBSCRIBE,
    constraints: {},
    expiresAt: Date.now() + 600_000,
  });
  return f;
}

interface Ask {
  token?: string;
  headers?: Record<string, string>;
  query?: string;
}
const ask = (f: Fixture, { token, headers = {}, query = "" }: Ask = {}) =>
  nativeFetch(`/r/${f.repo}/api/stream${query}`, token, { headers: { Upgrade: "websocket", ...headers } });
const cookie = (token: string, origin: string | null = M1_ORIGIN) => ({
  Cookie: `other=1; sb_session=${token}`,
  ...(origin === null ? {} : { Origin: origin }),
});

/** An admitted socket as its client sees it. */
async function open(f: Fixture, input: Ask) {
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
  return { ws, messages, closed: () => closed as { code: number; at: number } | null };
}

const inside = <T>(f: Fixture, work: (object: Inside, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(f.channel, (object, state) => work(object as unknown as Inside, state));
const leaseRow = (state: DurableObjectState) =>
  state.storage.sql.exec<{ at: number }>("SELECT at FROM alarm_deadlines WHERE job='stream-leases'").toArray()[0]?.at;
const openSockets = (state: DurableObjectState) =>
  state.getWebSockets().filter((ws) => ws.readyState === WebSocket.READY_STATE_OPEN);
const attached = (ws: WebSocket) => (ws.deserializeAttachment() ?? {}) as Attachment;

/** The sockets, leases, schedule and stored effects a refusal must leave alone. */
const snapshot = (f: Fixture) =>
  inside(f, (_object, state) => ({
    open: openSockets(state).length,
    leases: state.getWebSockets().filter((ws) => attached(ws).managedLease !== undefined).length,
    row: leaseRow(state),
    events: state.storage.sql.exec("SELECT id FROM events").toArray(),
    persons: state.storage.sql.exec("SELECT name FROM persons").toArray(),
  }));
async function expectRefused(f: Fixture, input: Ask, status: number) {
  const before = await snapshot(f);
  expect(before).toMatchObject({ open: 0, leases: 0, row: undefined });
  const accepted = vi.spyOn(WebSocket.prototype, "serializeAttachment");
  const response = await ask(f, input);
  const text = await response.text();
  expect(response.status, text).toBe(status);
  // Not accepted and then closed: never accepted. Admission writes the attachment right after it.
  expect(accepted).not.toHaveBeenCalled();
  accepted.mockRestore();
  expect(response.webSocket ?? null).toBeNull();
  if (status === 404) expect(JSON.parse(text)).toEqual({ ok: false, reason: "resource_denied" });
  expect(await snapshot(f)).toEqual(before);
}

async function until(what: string, done: () => boolean | Promise<boolean>, ms: number) {
  const start = Date.now();
  while (!(await done())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

type Org = ReturnType<typeof env.ORGANIZATION.getByName>;
/** Replaces parts of the authority as this Channel sees it; the rest stays real. */
const authority = (f: Fixture, calls: Record<string, (org: Org, ...args: never[]) => unknown>) =>
  inside(f, (object) => {
    const original = object.env;
    Object.assign(object, {
      env: {
        ...original,
        CHANNEL: original.CHANNEL,
        IDENTITY_DIRECTORY: original.IDENTITY_DIRECTORY,
        ORGANIZATION: {
          getByName: (name: string) => {
            const org = original.ORGANIZATION.getByName(name);
            return {
              issueChannelLease: (input: never) => org.issueChannelLease(input),
              renewChannelLease: (input: never) => org.renewChannelLease(input),
              ...Object.fromEntries(
                Object.entries(calls).map(([key, call]) => [key, (...args: never[]) => call(org, ...args)]),
              ),
            };
          },
        },
      },
    });
  });
/** Runs `change` inside the Channel after the Organization issued the lease, before the Channel has the reply. */
const duringIssue = (f: Fixture, change: (object: Inside, state: DurableObjectState) => void) =>
  inside(f, (object, state) => {
    const original = object.env;
    Object.assign(object, {
      env: {
        ...original,
        ORGANIZATION: {
          getByName: (name: string) => ({
            issueChannelLease: async (input: never) => {
              const reply = await original.ORGANIZATION.getByName(name).issueChannelLease(input);
              if (!(reply as { ok: boolean }).ok) throw new Error("the race needs an issued lease");
              change(object, state);
              return reply;
            },
          }),
        },
      },
    });
  });

describe("admission of a verified credential", () => {
  it.each(["header", "cookie"])("admits a Person by %s, as exactly who the session names", async (by) => {
    const f = await subscribed();
    const { open: _, ...before } = await snapshot(f);
    const token = await signNativeSession(M1_SECRET, M1_ORIGIN, f.actor, "Alice");
    const stream = await open(f, by === "header" ? { token } : { headers: cookie(token) });
    await inside(f, (_object, state) => {
      const [ws, ...others] = state.getWebSockets();
      if (!ws) throw new Error("no socket");
      expect(others).toEqual([]);
      expect(state.getTags(ws)).toEqual(["alice", "binding:1"]);
      const notes = attached(ws);
      expect(Object.keys(notes).sort()).toEqual(["managedChannel", "managedLease", "managedSubject"]);
      expect(notes.managedChannel).toBe(f.repo);
      expect(notes.managedSubject).toMatchObject({
        kind: "person",
        personId: f.actor.personId,
        githubId: f.actor.githubId,
      });
      expect(notes.managedLease).toMatchObject({ workspace: f.workspaceId, generation: 1 });
      const stored = JSON.stringify(notes);
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(token.split(".")[2]);
    });
    // Eligibility only: no backlog, no roster, and the Person did not join.
    expect(stream.messages).toEqual([]);
    const after = await snapshot(f);
    expect({ events: after.events, persons: after.persons }).toEqual({
      events: before.events,
      persons: before.persons,
    });
  });

  it("admits an agent by its credential, tagged with its Person and Agent and never as a wrapper", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential, query: "?after=0" });
    await inside(f, (_object, state) => {
      const [ws] = state.getWebSockets();
      if (!ws) throw new Error("no socket");
      expect(state.getTags(ws)).toEqual(["alice", `agent:${f.targetId}`, "binding:1"]);
      const notes = attached(ws);
      // Exactly these: an `agent` or `executionId` here would start Directive delivery.
      expect(Object.keys(notes).sort()).toEqual(["managedChannel", "managedLease", "managedSubject"]);
      expect(notes.managedSubject).toMatchObject({ kind: "execution", executionId: f.executionId });
      const stored = JSON.stringify(notes);
      expect(stored).not.toContain(f.credential);
      expect(stored).not.toContain(f.credential.split(".")[3]);
    });
    expect(stream.messages).toEqual([]);
  });

  it("never becomes whoever the request names: Alice's credential is Alice's stream", async () => {
    const f = await subscribed();
    for (const query of ["?person=bob", `?personId=${f.recipient.personId}`, "?agent=bob/codex/session"])
      await expectRefused(f, { token: f.token, query }, 404);
    const named = {
      "X-Person": "bob",
      "X-Switchboard-Person": "bob",
      "X-Switchboard-Actor": JSON.stringify(f.recipient),
    };
    const stream = await open(f, { token: f.token, headers: named });
    stream.ws.send(JSON.stringify({ type: "hook", person: "bob", personId: f.recipient.personId }));
    await new Promise((r) => setTimeout(r, 100));
    await inside(f, (_object, state) => {
      const [ws] = openSockets(state);
      if (!ws) throw new Error("no socket");
      expect(state.getTags(ws)).toEqual(["alice", "binding:1"]);
      expect(attached(ws).managedSubject).toMatchObject({ personId: f.actor.personId });
      expect(JSON.stringify(attached(ws))).not.toContain(f.recipient.personId);
    });
  });
});

describe("renewal of an admitted socket", () => {
  it("is scheduled before the lease expires, with the real alarm armed, and renews by itself", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const first = await inside(f, async (_object, state) => {
      const lease = attached(state.getWebSockets()[0] as WebSocket).managedLease as StreamLease;
      const row = leaseRow(state);
      expect(row).toBeLessThan(lease.leaseExpiresAt);
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(row as number);
      return lease;
    });
    // Nothing runs the alarm here but the runtime. Past the first lease's end, the stream lives on.
    await until("the first lease to end", () => Date.now() > first.leaseExpiresAt + 200, 6000);
    await inside(f, (_object, state) => {
      const [ws] = openSockets(state);
      expect(ws && attached(ws).managedLease?.leaseExpiresAt).toBeGreaterThan(Date.now());
    });
    expect(stream.closed()).toBeNull();
  }, 15_000);

  it("keeps the earliest deadline when a second socket arrives", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const first = await inside(f, (_object, state) => leaseRow(state));
    await new Promise((r) => setTimeout(r, 300));
    await open(f, { token: f.token });
    await inside(f, async (_object, state) => {
      expect(openSockets(state)).toHaveLength(2);
      expect(leaseRow(state)).toBe(first);
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(first as number);
    });
  });

  // Review finding 1: a new socket must not push back a renewal that is nearly due.
  it("never moves a nearly due renewal later when another socket is admitted", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const due = await inside(f, async (object, state) => {
      // The real alarm would run the job meanwhile: only the schedule is under test.
      object.alarms.arm = async () => {};
      await state.storage.deleteAlarm();
      const ws = state.getWebSockets()[0] as WebSocket;
      const notes = attached(ws);
      const managedLease = { ...(notes.managedLease as StreamLease), leaseExpiresAt: Date.now() + 2400 };
      ws.serializeAttachment({ ...notes, managedLease });
      const at = Date.now() + 50;
      state.storage.sql.exec("INSERT OR REPLACE INTO alarm_deadlines VALUES('stream-leases',?)", at);
      return at;
    });
    await open(f, { token: f.token });
    expect(await inside(f, (_object, state) => leaseRow(state))).toBe(due);
  });

  it("arms the alarm for a deadline that was left without one", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    // What a failed arm leaves behind: the row, earlier than the next socket needs, and no alarm.
    const row = await inside(f, async (_object, state) => {
      const at = Date.now() + 1500;
      state.storage.sql.exec("UPDATE alarm_deadlines SET at=? WHERE job='stream-leases'", at);
      await state.storage.deleteAlarm();
      return at;
    });
    await open(f, { token: f.token });
    await inside(f, async (_object, state) => {
      expect(leaseRow(state)).toBe(row);
      expect(await state.storage.getAlarm()).toBe(row);
    });
  });

  it("keeps the others' renewal armed when a socket that must wake sooner cannot be scheduled", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const arms = { count: 0 };
    const first = await inside(f, (object, state) => {
      const real = object.alarms.arm.bind(object.alarms);
      object.alarms.arm = async () => {
        if (++arms.count === 1) throw new Error("the alarm cannot be set");
        return real();
      };
      return leaseRow(state) as number;
    });
    // A session about to end needs its own, earlier run, so admission writes and arms a deadline.
    const now = Date.now() - SESSION_TTL_SECONDS * 1000 + 3000;
    const token = await signNativeSession(M1_SECRET, M1_ORIGIN, f.actor, "alice", now);
    expect((await ask(f, { token })).status).toBe(503);
    await inside(f, async (_object, state) => {
      expect(arms.count).toBeGreaterThan(1);
      expect(openSockets(state)).toHaveLength(1);
      expect(leaseRow(state)).toBeLessThanOrEqual(first);
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(first);
    });
  });

  it("survives eviction: a woken Channel renews from the socket's attachment", async () => {
    const f = await subscribed();
    // The fixture links the Channel in memory only; a real link is stored.
    await inside(f, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE m1_binding SET version=1,generation=1,workspace=?,operation='binding',state='linked' WHERE id=1",
        f.workspaceId,
      );
    });
    const stream = await open(f, { token: f.credential });
    const first = await inside(
      f,
      (_object, state) => attached(state.getWebSockets()[0] as WebSocket).managedLease as StreamLease,
    );
    await evictDurableObject(f.channel);
    await until("the first lease to end", () => Date.now() > first.leaseExpiresAt + 200, 6000);
    await inside(f, (_object, state) => {
      const [ws] = openSockets(state);
      expect(ws && attached(ws).managedLease?.leaseExpiresAt).toBeGreaterThan(Date.now());
    });
    expect(stream.closed()).toBeNull();
  }, 15_000);

  it("reclaims a Person's socket when their session ends", async () => {
    const f = await subscribed();
    const now = Date.now() - SESSION_TTL_SECONDS * 1000 + 3000;
    const token = await signNativeSession(M1_SECRET, M1_ORIGIN, f.actor, "alice", now);
    const expiresAt = (Math.floor(now / 1000) + SESSION_TTL_SECONDS) * 1000;
    const stream = await open(f, { token });
    await inside(f, (_object, state) => {
      expect(attached(state.getWebSockets()[0] as WebSocket).managedLease?.leaseExpiresAt).toBe(expiresAt);
    });
    await until("the session's end to close it", () => stream.closed() !== null, 6000);
    expect(stream.closed()?.code).toBe(4403);
    expect(stream.closed()?.at).toBeGreaterThanOrEqual(expiresAt);
    expect(await snapshot(f)).toMatchObject({ open: 0, leases: 0 });
  }, 15_000);
});

describe("the shared alarm keeps renewal and the other jobs apart", () => {
  /** Makes jobs due now, with the admitted socket's lease inside its renewal window. */
  function due(state: DurableObjectState, ...jobs: string[]) {
    for (const job of jobs)
      state.storage.sql.exec("INSERT OR REPLACE INTO alarm_deadlines VALUES(?,?)", job, Date.now() - 1);
    const ws = state.getWebSockets()[0] as WebSocket;
    const notes = attached(ws);
    const managedLease = { ...(notes.managedLease as StreamLease), leaseExpiresAt: Date.now() + 2000 };
    ws.serializeAttachment({ ...notes, managedLease });
    return { ws, seeded: managedLease.leaseExpiresAt };
  }

  it("renews although another due job throws, and the error still surfaces", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      object.tasks.alarm = async () => {
        throw new Error("tasks failed");
      };
      const { ws, seeded } = due(state, "tasks", "stream-leases");
      await expect(object.alarm()).rejects.toThrow("tasks failed");
      expect(attached(ws).managedLease?.leaseExpiresAt).toBeGreaterThan(seeded);
      expect(leaseRow(state)).toBeGreaterThan(Date.now());
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(leaseRow(state) as number);
    });
  });

  it("runs renewal before a slow job, not after it", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      const { ws, seeded } = due(state, "tasks", "stream-leases");
      let renewedBefore = false;
      object.tasks.alarm = async () => {
        renewedBefore = (attached(ws).managedLease?.leaseExpiresAt ?? 0) > seeded;
      };
      await object.alarm();
      expect(renewedBefore).toBe(true);
    });
  });

  it("runs the other due jobs although renewal throws, reschedules renewal, and surfaces the error", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      let ran = 0;
      object.tasks.alarm = async () => {
        ran++;
      };
      const original = object.env;
      const failing = () => {
        throw new Error("renewal failed");
      };
      Object.assign(object, { env: { ...original, ORGANIZATION: { getByName: failing } } });
      const { ws, seeded } = due(state, "tasks", "stream-leases");
      await expect(object.alarm()).rejects.toThrow("renewal failed");
      expect(ran).toBe(1);
      expect(attached(ws).managedLease?.leaseExpiresAt).toBe(seeded);
      const row = leaseRow(state) as number;
      expect(row).toBeLessThan(seeded);
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(row);
      // The rescheduled run renews once the fault is gone.
      Object.assign(object, { env: original });
      due(state, "stream-leases");
      await object.alarm();
      expect(attached(ws).managedLease?.leaseExpiresAt).toBeGreaterThan(seeded);
    });
  });

  // Review finding 2: with every lease gone, an unreachable authority leaves nothing to retry.
  it("stops once no lease is left, even while the authority cannot be named", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      const original = object.env;
      const failing = () => {
        throw new Error("renewal failed");
      };
      Object.assign(object, { env: { ...original, ORGANIZATION: { getByName: failing } } });
      const { ws } = due(state, "stream-leases");
      const notes = attached(ws);
      const managedLease = { ...(notes.managedLease as StreamLease), leaseExpiresAt: Date.now() - 1 };
      ws.serializeAttachment({ ...notes, managedLease });
      const outcome = await object.alarm().then(
        () => "done",
        (error: Error) => error.message,
      );
      Object.assign(object, { env: original });
      expect(outcome).toBe("done");
      expect(openSockets(state)).toHaveLength(0);
      expect(leaseRow(state)).toBeUndefined();
    });
  });

  it("keeps a live stream when the runtime's own renewal run fails once", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    let failed = 0;
    const first = await inside(f, (object, state) => {
      const original = object.env;
      const failOnce = () => {
        failed++;
        Object.assign(object, { env: original });
        throw new Error("renewal failed once");
      };
      Object.assign(object, { env: { ...original, ORGANIZATION: { getByName: failOnce } } });
      return attached(state.getWebSockets()[0] as WebSocket).managedLease as StreamLease;
    });
    await until("the first lease to end", () => Date.now() > first.leaseExpiresAt + 200, 6000);
    expect(failed).toBe(1);
    await inside(f, (_object, state) => {
      const [ws] = openSockets(state);
      expect(ws && attached(ws).managedLease?.leaseExpiresAt).toBeGreaterThan(Date.now());
    });
    expect(stream.closed()).toBeNull();
  }, 15_000);

  it("reports both errors when both fail", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      const original = object.env;
      const failing = () => {
        throw new Error("renewal failed");
      };
      object.tasks.alarm = async () => {
        throw new Error("tasks failed");
      };
      Object.assign(object, { env: { ...original, ORGANIZATION: { getByName: failing } } });
      due(state, "tasks", "stream-leases");
      const error = await object.alarm().then(
        () => null,
        (thrown: unknown) => thrown,
      );
      Object.assign(object, { env: original });
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors.map((e: Error) => e.message)).toEqual(["renewal failed", "tasks failed"]);
      expect(leaseRow(state)).toBeDefined();
    });
  });
});

describe("refused before accept, with no socket, lease, deadline or stored effect", () => {
  const session = (f: Fixture, now?: number, issuer = M1_ORIGIN, actor: PersonActor = f.actor) =>
    signNativeSession(M1_SECRET, issuer, actor, "alice", now);
  const forge = (token: string) => `${token.slice(0, -4)}${token.endsWith("AAAA") ? "BBBB" : "AAAA"}`;

  const credentials: [string, number, (f: Fixture) => Ask | Promise<Ask>][] = [
    ["no credential", 401, () => ({})],
    ["a forged native session", 404, async (f) => ({ token: forge(await session(f)) })],
    ["an expired native session", 404, async (f) => ({ token: await session(f, Date.now() - 31 * 86_400_000) })],
    ["a session of another issuer", 404, async (f) => ({ token: await session(f, undefined, "https://evil.test") })],
    [
      "a Person the directory does not know",
      404,
      async (f) => ({
        token: await session(f, undefined, undefined, { ...f.actor, personId: crypto.randomUUID() }),
      }),
    ],
    ["a Person outside the Workspace", 404, async () => ({ token: (await nativeIdentity("77001", "mallory")).token })],
    ["a forged legacy session", 401, async () => ({ token: forge(await signSession(M1_SECRET, "alice")) })],
    ["a legacy session", 403, async () => ({ token: await signSession(M1_SECRET, "alice") })],
    ["an Agent token", 403, () => ({ token: "sba_unknown" })],
    ["a forged agent credential", 404, (f) => ({ token: forge(f.credential) })],
    ["a malformed agent credential", 404, () => ({ token: "m1.nope" })],
    ["a cookie without an Origin", 404, (f) => ({ headers: cookie(f.token, null) })],
    ["a cookie from a foreign Origin", 404, (f) => ({ headers: cookie(f.token, "https://evil.test") })],
    ["an agent credential in the cookie", 404, (f) => ({ headers: cookie(f.credential) })],
    [
      "a non-Bearer Authorization beside a good cookie",
      404,
      (f) => ({ headers: { ...cookie(f.token), Authorization: "Basic YWxpY2U6eA==" } }),
    ],
    ["a native session in ?token=", 404, (f) => ({ query: `?token=${f.token}` })],
    ["an agent credential in ?token=", 404, (f) => ({ query: `?token=${f.credential}` })],
    ["?token= beside a managed header", 404, (f) => ({ token: f.credential, query: `?token=${f.credential}` })],
    [
      "a legacy ?token= beside a cookie",
      403,
      async (f) => ({ headers: cookie(f.token), query: `?token=${await signSession(M1_SECRET, "alice")}` }),
    ],
    ["an unrecognised ?token= beside a cookie", 401, (f) => ({ headers: cookie(f.token), query: "?token=nonsense" })],
  ];
  it.each(credentials)("%s: %i", async (_label, status, input) => {
    const f = await subscribed();
    await expectRefused(f, await input(f), status);
  });

  it("any query but one well-formed `after`: 404", async () => {
    const f = await subscribed();
    for (const query of [
      "?person=alice",
      `?agent=${encodeURIComponent(f.targetId)}`,
      "?generation=1",
      "?bindingGeneration=1",
      "?host=studio",
      "?host=studio&history=1",
      "?actor=x",
      "?after=1&after=1",
      "?after=1&person=alice",
      "?after=",
      "?after=-1",
      "?after=1.5",
      "?after=1e3",
      "?after=9007199254740992",
      "?AFTER=1",
    ])
      for (const token of [f.token, f.credential]) await expectRefused(f, { token, query }, 404);
  });

  it("a sign-in secret that is not configured, for anything but an agent credential: 503", async () => {
    const f = await subscribed();
    const before = await snapshot(f);
    const response = await worker.fetch(
      new Request(`${M1_ORIGIN}/r/${f.repo}/api/stream`, {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${f.token}` },
      }) as Parameters<typeof worker.fetch>[0],
      { ...env, SESSION_SECRET: "" } as Env,
    );
    expect(response.status).toBe(503);
    expect(await snapshot(f)).toEqual(before);
  });

  it.each([
    [
      "rotated",
      (f: Fixture) => command(f, { kind: "execution.rotate", executionId: f.executionId, expectedGeneration: 1 }),
    ],
    ["revoked", (f: Fixture) => command(f, { kind: "execution.revoke", executionId: f.executionId })],
    [
      "without its grant",
      (f: Fixture) => command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId }),
    ],
    ["expired", (f: Fixture) => denyB2(f, "expired_execution")],
  ])("an agent credential that is %s: 404", async (_label, change) => {
    const f = await subscribed();
    await change(f);
    await expectRefused(f, { token: f.credential }, 404);
  });

  it("an execution never granted channel.subscribe: 404", async () => {
    const f = await queryExecutionFixture();
    await expectRefused(f, { token: f.credential }, 404);
  });

  it.each(["non_member", "foreign_organization", "foreign_workspace", "wrong_generation", "insufficient_role"])(
    "a Person and an agent under %s: 404",
    async (denial) => {
      const f = await subscribed();
      await denyB2(f, denial, true);
      await expectRefused(f, { token: f.token }, 404);
      await expectRefused(f, { token: f.credential }, 404);
    },
  );

  it.each([
    ["pending", { state: "pending" }],
    ["pending unlink", { state: "pending_unlink" }],
    ["unlinked", { state: "unlinked", workspace: null, operation: null }],
    ["of an unknown version", { version: 2 }],
    ["without its operation", { operation: null }],
  ])("a binding that is %s: 404", async (_label, part) => {
    const f = await subscribed();
    await runInDurableObject(f.channel, (object) => {
      Object.assign(object, { binding: { ...object.bindingState(), ...part } });
    });
    await expectRefused(f, { token: f.token }, 404);
    await expectRefused(f, { token: f.credential }, 404);
  });

  // The Organization refuses these too, so the local check is reached only once a lease was issued.
  it.each([
    ["no executions table", (state: DurableObjectState) => state.storage.sql.exec("DROP TABLE m1_agent_executions")],
    [
      "an inactive row",
      (state: DurableObjectState) => state.storage.sql.exec("UPDATE m1_agent_executions SET active=0"),
    ],
    ["no row", (state: DurableObjectState) => state.storage.sql.exec("DELETE FROM m1_agent_executions")],
    [
      "two rows",
      (state: DurableObjectState) =>
        state.storage.sql.exec(
          "INSERT INTO m1_agent_executions SELECT 'alice/codex/other',organizationId,executionId,1 FROM m1_agent_executions",
        ),
    ],
    [
      "a row for an Agent that is not here",
      (state: DurableObjectState) => state.storage.sql.exec("UPDATE m1_agent_executions SET agent='alice/codex/other'"),
    ],
  ])("an agent whose local registration is %s: 404", async (_label, change) => {
    const f = await subscribed();
    await duringIssue(f, (_object, state) => void change(state));
    await expectRefused(f, { token: f.credential }, 404);
  });

  it("an authority call that throws: 503", async () => {
    const f = await subscribed();
    await authority(f, {
      issueChannelLease: async () => {
        throw new Error("unreachable");
      },
    });
    await expectRefused(f, { token: f.token }, 503);
    await expectRefused(f, { token: f.credential }, 503);
  });

  it("a directory that throws: 503", async () => {
    const f = await subscribed();
    await inside(f, (object) => {
      const failing = {
        associated: async () => {
          throw new Error("unreachable");
        },
      };
      Object.assign(object, { env: { ...object.env, IDENTITY_DIRECTORY: { getByName: () => failing } } });
    });
    await expectRefused(f, { token: f.token }, 503);
  });

  it("an authority call that never answers: 503 after its two seconds", async () => {
    const f = await subscribed();
    await authority(f, { issueChannelLease: () => new Promise(() => {}) });
    const start = Date.now();
    await expectRefused(f, { token: f.credential }, 503);
    expect(Date.now() - start).toBeLessThan(4000);
  });

  it("the old internal form that names a Person: 403", async () => {
    const f = await subscribed();
    const response = await f.channel.fetch("https://channel/stream?person=alice&generation=1", {
      headers: { Upgrade: "websocket" },
    });
    expect(response.status).toBe(403);
    expect(await snapshot(f)).toMatchObject({ open: 0, leases: 0 });
  });

  it("no upgrade: today's 404", async () => {
    const f = await subscribed();
    const response = await nativeFetch(`/r/${f.repo}/api/stream`, f.token);
    expect(response.status).toBe(404);
  });
});

describe("races while the Organization issues the lease", () => {
  const changes: [string, (f: Fixture) => (o: Inside) => void][] = [
    ["the binding changes", (f) => (o) => void o.prepareBinding(f.workspaceId, "unlink", 1, true)],
    ["policy is fenced", (f) => (o) => void o.invalidateManagedPolicy(f.workspaceId, 1000)],
  ];
  it.each(
    changes.flatMap(([label, change]) => (["token", "credential"] as const).map((as) => ({ label, change, as }))),
  )("refuses a $as when $label", async ({ change, as }) => {
    const f = await subscribed();
    await duringIssue(f, change(f));
    await expectRefused(f, { token: f[as] }, 404);
  });
  it.each([
    ["the agent's execution ends", "UPDATE m1_agent_executions SET active=0"],
    ["the Agent goes Gone", "UPDATE agents SET presence='gone'"],
  ])("refuses when %s", async (_label, change) => {
    const f = await subscribed();
    await duringIssue(f, (_object, state) => void state.storage.sql.exec(change));
    await expectRefused(f, { token: f.credential }, 404);
  });
});

describe("fails after accept: the socket closes, holds no lease and leaves no deadline", () => {
  /** Replaces the first arming of the alarm: by then the deadline's row is written. */
  async function atFirstArm(f: Fixture, work: (object: Inside, state: DurableObjectState) => void) {
    const seen: { row?: number; sockets?: number } = {};
    await inside(f, (object, state) => {
      const real = object.alarms.arm.bind(object.alarms);
      let first = true;
      object.alarms.arm = async () => {
        if (!first) return real();
        first = false;
        seen.row = leaseRow(state);
        seen.sockets = openSockets(state).length;
        work(object, state);
        return real();
      };
    });
    return seen;
  }
  it.each([
    [
      "renewal cannot be scheduled",
      503,
      4403,
      () => () => {
        throw new Error("the alarm cannot be set");
      },
    ],
    [
      "policy is fenced while scheduling",
      404,
      4403,
      (f: Fixture) => (o: Inside) => void o.invalidateManagedPolicy(f.workspaceId, 1000),
    ],
    [
      "the binding changes while scheduling",
      404,
      1008,
      (f: Fixture) => (o: Inside) => void o.prepareBinding(f.workspaceId, "unlink", 1, true),
    ],
  ] as [string, number, number, (f: Fixture) => (o: Inside) => void][])(
    "%s: %i, close %i",
    async (_label, status, code, work) => {
      const f = await subscribed();
      const seen = await atFirstArm(f, work(f));
      const close = vi.spyOn(WebSocket.prototype, "close");
      const response = await ask(f, { token: f.credential });
      expect(response.status).toBe(status);
      expect(response.webSocket ?? null).toBeNull();
      // The failure came after the socket was accepted and the row written.
      expect(seen.sockets).toBe(1);
      expect(seen.row).toBeDefined();
      expect(close.mock.calls[0]?.[0]).toBe(code);
      expect(await snapshot(f)).toMatchObject({ open: 0, leases: 0, row: undefined });
    },
  );
});

describe("closing an admitted stream", () => {
  it("closes the client with 4403 within two seconds of revoking the grant", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const committing = Date.now();
    await command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId });
    await until("the revocation to close it", () => stream.closed() !== null, 4000);
    expect(stream.closed()?.code).toBe(4403);
    expect((stream.closed()?.at ?? Infinity) - committing).toBeLessThanOrEqual(2000);
  });

  it("closes the client with 4403 when renewal is refused, though the revocation push was lost", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    await inside(f, (object) => {
      Object.assign(object, { invalidateManagedFetch: async () => new Response(null, { status: 503 }) });
    });
    await denyB2(f, "revoked_execution");
    await until("the refused renewal to close it", () => stream.closed() !== null, 6000);
    expect(stream.closed()?.code).toBe(4403);
    expect(await snapshot(f)).toMatchObject({ open: 0, leases: 0 });
  }, 15_000);
});

describe("nothing flows yet", () => {
  it("sends no frame for a posted Update or a Directive", async () => {
    const f = await subscribed();
    const agent = await open(f, { token: f.credential, query: "?after=0" });
    const person = await open(f, { token: f.token });
    const post = (path: string, body: unknown) =>
      nativeFetch(`/r/${f.repo}${path}`, f.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post("/api/updates", { text: "to everyone" })).status).toBe(201);
    const directive = await post("/api/directives", { to: f.targetId, text: "do this" });
    expect(directive.status).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 300));
    expect(agent.messages).toEqual([]);
    expect(person.messages).toEqual([]);
    expect(agent.closed()).toBeNull();
  });

  it("ignores every inbound frame while the lease is current, without closing", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const before = await snapshot(f);
    for (const frame of [
      { type: "hook", agent: f.targetId, id: "h1", event: "Stop", payload: {} },
      { type: "terminal.input", agent: f.targetId, seq: 1, data: "x" },
      { type: "interrupt.attach", agent: f.targetId, history: true },
      { type: "wake", agent: f.targetId, deliveries: [], directives: [] },
    ])
      stream.ws.send(JSON.stringify(frame));
    stream.ws.send("not json");
    stream.ws.send(new Uint8Array([1, 2, 3]));
    await new Promise((r) => setTimeout(r, 200));
    expect(await snapshot(f)).toEqual({ ...before, row: expect.any(Number) });
    await inside(f, (_object, state) => {
      expect(Object.keys(attached(openSockets(state)[0] as WebSocket)).sort()).toEqual([
        "managedChannel",
        "managedLease",
        "managedSubject",
      ]);
    });
    expect(stream.messages).toEqual([]);
    expect(stream.closed()).toBeNull();
  });

  it("closes with 4403 on the next frame once the lease lapsed", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    await inside(f, async (_object, state) => {
      // The alarm would reclaim it too: only the frame may do it here.
      state.storage.sql.exec("DELETE FROM alarm_deadlines");
      await state.storage.deleteAlarm();
      const ws = state.getWebSockets()[0] as WebSocket;
      const notes = attached(ws);
      ws.serializeAttachment({
        ...notes,
        managedLease: { ...(notes.managedLease as StreamLease), leaseExpiresAt: Date.now() - 1 },
      });
    });
    stream.ws.send(JSON.stringify({ type: "hook" }));
    await until("the frame to close it", () => stream.closed() !== null, 2000);
    expect(stream.closed()?.code).toBe(4403);
    expect(await snapshot(f)).toMatchObject({ open: 0, leases: 0 });
  });
});

describe("legacy behaviour around it", () => {
  it("a members deadline left from before the link closes nothing, asks GitHub nothing and does not return", async () => {
    const f = await subscribed();
    let asked = 0;
    installGitHubApp({
      repo: () => ({
        call: async () => {
          asked++;
          return Response.json({ permission: "none" });
        },
      }),
    } as unknown as GitHubApp);
    const stream = await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO alarm_deadlines VALUES('members',?)", Date.now() - 1);
      await object.alarm();
      expect(state.storage.sql.exec("SELECT at FROM alarm_deadlines WHERE job='members'").toArray()).toEqual([]);
      expect(openSockets(state)).toHaveLength(1);
    });
    expect(asked).toBe(0);
    expect(stream.closed()).toBeNull();
  });

  it("a Channel that was never linked still streams, with its members check and no lease", async () => {
    const response = await worker.fetch(
      new Request(url(`/api/stream?${await streamQuery("shlok")}`, OTHER_REPO), {
        headers: { Upgrade: "websocket" },
      }) as Parameters<typeof worker.fetch>[0],
      env,
    );
    expect(response.status).toBe(101);
    const ws = response.webSocket as WebSocket;
    const messages: string[] = [];
    ws.addEventListener("message", (event) => messages.push(String(event.data)));
    ws.accept();
    clients.push(ws);
    const posted = await worker.fetch(
      new Request(url("/api/updates", OTHER_REPO), {
        method: "POST",
        headers: { Authorization: await bearer("shlok"), "Content-Type": "application/json" },
        body: JSON.stringify({ text: "legacy still flows" }),
      }) as Parameters<typeof worker.fetch>[0],
      env,
    );
    expect(posted.status).toBe(201);
    await until("the Update to arrive", () => messages.some((m) => m.includes("legacy still flows")), 2000);
    await runInDurableObject(env.CHANNEL.getByName(OTHER_REPO), (_object, state) => {
      expect(leaseRow(state)).toBeUndefined();
      expect(state.storage.sql.exec("SELECT at FROM alarm_deadlines WHERE job='members'").toArray()).toHaveLength(1);
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='managed_permits'").toArray()).toEqual(
        [],
      );
    });
  });
});
