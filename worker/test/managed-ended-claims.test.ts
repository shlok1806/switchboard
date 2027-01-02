// An agent's run that ends normally on a linked Channel: its Claims turn Stale with it (OD-30), and it may
// end itself without the right to view agents (OD-34). A real Organization and Channel with real permits;
// GitHub is replaced. The clock stands still unless a test says otherwise, so no permit and no deadline
// runs out on a slow machine.
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentId, agentIdFor, type EventType, type Holder, type Task } from "../../shared/src/index";
import type { PersonActor, WorkspaceRole } from "../../shared/src/m1";
import { FakeGitHub } from "./fake-github";
import { nativeIdentity } from "./m1-helpers";
import { closeClients, command, type Fixture, rows, SUBSCRIBE } from "./managed-stream-cases";
import {
  call,
  type Human,
  type Inside,
  issue,
  NO_TASKS,
  newest,
  organization,
  post,
  type Run as StreamRun,
  said,
  stage,
  within,
} from "./managed-stream-stage";

/** The real one: the tests stop the clock, and with it `setTimeout`. */
const realTimeout = globalThis.setTimeout;

beforeEach(reset);
afterEach(() => {
  closeClients();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The rights of the agent in OD-34. It may not view agents. */
const THREE = ["task.read", "task.claim", "channel.update.write"];
const RIGHTS = [...SUBSCRIBE, "task.claim", "task.update"];
const DENIED = '{"ok":false,"reason":"resource_denied"}';
const UNAVAILABLE = '{"ok":false,"reason":"authority_unavailable"}';
const OK = '{"ok":true}';
const SECOND_RUN = { cli: "codex", resumed: true, cwd: "/repo" } as const;

// The stage.

type Inner = Omit<Inside, "insert"> & {
  agents: { expireSilent(now: number): Promise<void> };
  binding: { generation: number };
  insert(id: string, event: { type: EventType }): unknown;
  tasks: { exclusive(work: () => Promise<void>): Promise<void> };
};
const channel = <T>(f: Fixture, work: (object: Inner, state: DurableObjectState) => T | Promise<T>) =>
  within(f, (object, state) => work(object as unknown as Inner, state));

/** A linked Channel with five open Tasks. Its own alarm never runs by itself. */
async function setup(clock: "still" | "running" = "still") {
  const s = await stage();
  const { f } = s;
  for (const workspaceId of [undefined, f.workspaceId])
    await command(f, { kind: "identity.policy", workspaceId, actions: RIGHTS });
  const github = new FakeGitHub();
  for (let number = 1; number <= 5; number++) github.open({ title: `Task ${number}`, body: "- [ ] one" });
  await channel(f, (object) => void Object.assign(object, { gitHub: () => github }));
  if (clock === "still") vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
  return { s, f, github };
}

/** Whether this comes true. It counts tries, not time, and leaves the verdict to an assertion. */
async function comes(done: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let tries = 0; tries < 200; tries++) {
    if (await done()) return true;
    await new Promise((resolve) => realTimeout(resolve, 10));
  }
  return false;
}
/** Every end has reached the Organization, and the push of every policy change has reached the Channel. */
async function landed(f: Fixture) {
  const ends = () => channel(f, (_object, state) => rows(state, "m1_agent_execution_ends").length === 0);
  const pushes = () =>
    runInDurableObject(
      f.org,
      async (_object, state) =>
        rows(state, "policy_invalidations").length === 0 && (await state.storage.getAlarm()) !== null,
    );
  expect(await comes(async () => (await ends()) && (await pushes())), "every end and push has arrived").toBe(true);
}

/** Someone signed in, with this role in `workspaceId`, or a member of nothing without one. */
async function person(f: Fixture, login: string, role?: WorkspaceRole, workspaceId = f.workspaceId): Promise<Human> {
  const human = await nativeIdentity(String(1_000_000 + Math.floor(Math.random() * 1e9)), login);
  if (!role) return human;
  const { personId } = human.actor;
  await runInDurableObject(f.org, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE aggregate SET body=json_set(body, ?, json(?)) WHERE id=1",
      `$.members."${personId}"`,
      JSON.stringify({
        personId,
        role: "member",
        status: "active",
        grantedBy: f.actor.personId,
        grantedAt: Date.now(),
      }),
    );
  });
  await setRole(f, human, role, workspaceId);
  return human;
}
const setRole = (f: Fixture, { actor }: { actor: PersonActor }, role: WorkspaceRole, workspaceId = f.workspaceId) =>
  organization(f, {
    kind: "workspace.member",
    workspaceId,
    personId: actor.personId,
    role,
    status: "active",
    reason: "ended claims test",
  });
interface Owner {
  login: string;
  actor: PersonActor;
}
/** A run, and the session it is named after: a new run of the same session is the same agent. */
type Run = StreamRun & { session: string };
/** The fixture's own Person, who owns every agent unless a test says otherwise. */
const alice = (f: Fixture): Owner => ({ login: "alice", actor: f.actor });
/** A principal with these rights, and no run yet. */
async function principal(f: Fixture, displayName: string, actions: string[], owner = alice(f)) {
  const sponsor = { kind: "person", id: owner.actor.personId } as const;
  const by = { ...f, actor: owner.actor };
  const made = await command(by, { kind: "principal.create", sponsor, displayName, capabilities: [] });
  const principalId = made.value.principal?.id ?? "";
  const { workspaceId } = f;
  const expiresAt = Date.now() + 3_600_000;
  await command(by, { kind: "grant.put", principalId, workspaceId, actions, constraints: {}, expiresAt });
  return principalId;
}
/** Starts a run of a registered agent of this principal. */
async function startRun(f: Fixture, session: string, principalId: string, owner = alice(f)): Promise<Run> {
  const named = agentIdFor(owner.login, "codex", session);
  const { value } = await command(
    { ...f, actor: owner.actor },
    {
      kind: "execution.start",
      principalId,
      workspaceId: f.workspaceId,
      cli: "codex",
      registration: { agentId: named, sessionId: session, channel: f.repo },
    },
  );
  const { execution, secret } = value;
  if (!execution || !secret) throw new Error("no execution");
  await channel(f, (_object, { storage: { sql } }) => {
    const row = sql.exec<Record<string, SqlStorageValue>>("SELECT * FROM agents WHERE id=?", f.targetId).one();
    const made: Record<string, SqlStorageValue> = { ...row, id: named, person: owner.login, session_id: session };
    const columns = Object.keys(made);
    sql.exec(
      `INSERT INTO agents (${columns.join()}) VALUES(${columns.map(() => "?").join()})`,
      ...columns.map((name) => made[name] ?? null),
    );
    sql.exec("INSERT INTO m1_agent_executions VALUES(?,?,?,1)", named, f.organizationId, execution.id);
  });
  return { session, agent: named, principalId, executionId: execution.id, token: secret };
}
/** A registered agent of its own with exactly these rights, and its run. */
const agent = async (f: Fixture, session: string, actions: string[], owner = alice(f)) =>
  startRun(f, session, await principal(f, session, actions, owner), owner);
/** The same agent starts again, through the real registration, and everything that follows from it has arrived. */
async function resume(f: Fixture, run: Run): Promise<Run> {
  const response = await f.channel.registerManagedAgent(
    new Request(`https://switchboard.test/r/${f.repo}/api/agents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.token}`, "Idempotency-Key": crypto.randomUUID() },
    }),
    { ...SECOND_RUN, sessionId: run.session },
    { principalId: run.principalId, workspaceId: f.workspaceId },
  );
  const body = await response.json<{ agent: { id: AgentId }; execution: { id: string }; token: string }>();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.agent.id).toBe(run.agent);
  expect(body.execution.id).not.toBe(run.executionId);
  await landed(f);
  return { ...run, executionId: body.execution.id, token: body.token };
}

/** What the Channel asks of the Organization: the method, and the first thing it is given. */
interface Asked {
  method: string;
  input: { requestId?: string; resource?: { operation?: string } };
}
/** Stands between the Channel and the Organization from now on. `work` runs inside the Channel. */
const between = (
  f: Fixture,
  work: (asked: Asked, ask: () => Promise<unknown>, object: Inner, state: DurableObjectState) => Promise<unknown>,
) =>
  channel(f, (object, state) => {
    const { env } = object;
    const getByName = (name: string) => {
      const org = env.ORGANIZATION.getByName(name) as unknown as Record<string, (...a: unknown[]) => unknown>;
      return new Proxy(
        {},
        {
          get:
            (_target, key) =>
            async (...args: unknown[]) =>
              await work(
                { method: String(key), input: (args[0] ?? {}) as Asked["input"] },
                async () => await org[String(key)]?.(...args),
                object,
                state,
              ),
        },
      );
    };
    Object.assign(object, {
      env: {
        ...env,
        CHANNEL: env.CHANNEL,
        IDENTITY_DIRECTORY: env.IDENTITY_DIRECTORY,
        ORGANIZATION: { getByName, idFromName: (name: string) => env.ORGANIZATION.idFromName(name) },
      },
    });
  });
/** Tells the permit that an end commits with from the one that only releases the owner's answer after it. */
function commitPermits() {
  const seen = new Set<string>();
  return ({ method, input }: Asked) => {
    if (method !== "issueMutationPermit" || input.resource?.operation !== "agent.end") return false;
    const id = input.requestId ?? "";
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  };
}
/** Holds whatever waits at it until the test lets all of them go. */
function gate(f: Fixture) {
  const waiting: (() => void)[] = [];
  return {
    wait: () => new Promise<void>((resolve) => void waiting.push(resolve)),
    count: () => waiting.length,
    // Inside the Channel, where the promises were made.
    open: () => channel(f, () => waiting.splice(0).forEach((resolve) => void resolve())),
  };
}

// Requests, and what is stored.

const path = (id: string, what: string) => `/api/agents/${encodeURIComponent(id)}/${what}`;
const end = (f: Fixture, token: string, id: string) => call(f, token, path(id, "end"), {});
const take = (f: Fixture, token: string, number: number, to: Holder) =>
  call(f, token, `/api/tasks/${number}/takeover`, { to });
const me = (login: string): Holder => ({ kind: "person", person: login });
const answer = async (response: Response) => ({ status: response.status, body: await response.text() });
async function expectDenied(response: Response, what = "the request") {
  expect(await answer(response), what).toEqual({ status: 404, body: DENIED });
}
async function act(f: Fixture, token: string, number: number, action: string, body: unknown = {}) {
  const response = await call(f, token, `/api/tasks/${number}/${action}`, body);
  expect(response.status, `${action} #${number}: ${await response.clone().text()}`).toBe(200);
}
const claim = (f: Fixture, token: string, number: number) => act(f, token, number, "claim");

const task = (f: Fixture, number: number): Promise<Task> =>
  channel(f, (object) => {
    const found = object.tasks.read(number);
    if (!found) throw new Error("no Task");
    return found;
  });
const stale = async (f: Fixture, number: number) => (await task(f, number)).claim?.stale;
/** Everything an end or a Takeover writes on the Channel. */
const stored = (f: Fixture) =>
  channel(f, (_object, state) =>
    Object.fromEntries(
      [
        "tasks",
        "events",
        "agents",
        "m1_agent_executions",
        "m1_agent_execution_ends",
        "lost_claims",
        "managed_outcome_outbox",
      ].map((table) => [table, rows(state, table)]),
    ),
  );
const events = (f: Fixture, after = 0) =>
  channel(f, (_object, state) =>
    state.storage.sql
      .exec<{ type: string; task: number | null }>("SELECT type,task FROM events WHERE seq>? ORDER BY seq", after)
      .toArray()
      .map(({ type, task: number }) => (number === null ? type : `${type} #${number}`)),
  );
/** The agent as the Channel has it: its presence, and the run it belongs to. */
const roster = (f: Fixture, id: AgentId) =>
  channel(f, (_object, { storage: { sql } }) => ({
    ...sql.exec<{ presence: string }>("SELECT presence FROM agents WHERE id=?", id).one(),
    ...sql
      .exec<{ executionId: string; active: number }>(
        "SELECT executionId,active FROM m1_agent_executions WHERE agent=?",
        id,
      )
      .one(),
  }));
const gone = ({ executionId }: Run) => ({ presence: "gone", executionId, active: 0 });
const live = ({ executionId }: Run) => ({ presence: "live", executionId, active: 1 });
const runStatus = (f: Fixture, { executionId }: Run) =>
  runInDurableObject(
    f.org,
    (_object, state) =>
      JSON.parse(
        state.storage.sql.exec<{ body: string }>("SELECT body FROM executions WHERE id=?", executionId).one().body,
      ).status as string,
  );
const revokeGrant = (f: Fixture, { principalId }: Run) =>
  command(f, { kind: "grant.revoke", principalId, workspaceId: f.workspaceId });
/** Waits for all GitHub work that is queued by now. */
const mirrored = (f: Fixture) => channel(f, (object) => object.tasks.exclusive(async () => {}));

describe("an agent's own end", () => {
  it("O1 ends the run with three rights, answers only ok, and frees its Task at once", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "contributor");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    expect(await stale(f, 1)).toBe(false);

    const response = await end(f, run.token, run.agent);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await answer(response)).toEqual({ status: 200, body: OK });
    expect(await roster(f, run.agent)).toEqual(gone(run));
    expect(await runStatus(f, run)).toBe("ended");
    expect(await stale(f, 1)).toBe(true);

    await landed(f);
    expect((await take(f, bob.token, 1, me("bob"))).status).toBe(200);
    expect((await task(f, 1)).claim).toMatchObject({ holder: me("bob"), stale: false });
  });

  it("O2 cannot end a second run of its principal or another owner's run, with the bytes of an unknown ID", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "manager");
    const run = await agent(f, "ender", THREE);
    const twin = await startRun(f, "twin", run.principalId);
    const others = await agent(f, "others", THREE, { login: "bob", actor: bob.actor });
    await claim(f, twin.token, 1);
    await claim(f, others.token, 2);
    await landed(f);
    const before = await stored(f);
    const bytes = async (id: string) => {
      const response = await end(f, run.token, id);
      return { ...(await answer(response)), headers: [...response.headers] };
    };
    const unknown = await bytes("alice/codex/nobody");
    expect(unknown).toMatchObject({ status: 404, body: DENIED });
    expect(await bytes(twin.agent)).toEqual(unknown);
    expect(await bytes(others.agent)).toEqual(unknown);
    expect(await stored(f)).toEqual(before);
    expect(await runStatus(f, twin)).toBe("active");
    expect(await runStatus(f, others)).toBe("active");
  });

  it("O3 (a) the credential of an earlier run cannot end the run that replaced it", async () => {
    const { f } = await setup();
    const old = await agent(f, "ender", THREE);
    await claim(f, old.token, 1);
    const now = await resume(f, old);
    const before = await stored(f);
    await expectDenied(await end(f, old.token, old.agent));
    expect(await stored(f)).toEqual(before);
    expect(await roster(f, now.agent)).toEqual(live(now));
    expect(await stale(f, 1)).toBe(false);
  });

  it("O3 (b) an end whose run is replaced between its permit and its commit writes nothing", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    // Only the Channel's own record of the run changes: no policy does, so the revision floor cannot refuse.
    const next = { ...run, executionId: `${f.organizationId}:${crypto.randomUUID()}` };
    const isCommit = commitPermits();
    const permits: unknown[] = [];
    await between(f, async (asked, ask, _object, { storage: { sql } }) => {
      const permit = await ask();
      if (isCommit(asked)) {
        permits.push(permit);
        sql.exec("UPDATE m1_agent_executions SET executionId=? WHERE agent=?", next.executionId, run.agent);
      }
      return permit;
    });
    const { m1_agent_executions: _runs, ...before } = await stored(f);
    await expectDenied(await end(f, run.token, run.agent));
    expect(permits).toEqual([expect.objectContaining({ ok: true })]);
    expect(await roster(f, run.agent)).toEqual(live(next));
    expect(await stale(f, 1)).toBe(false);
    expect(await stored(f)).toMatchObject(before);
  });

  /** Everything the ended agent might still try with its credential. */
  const tries = async (f: Fixture, run: Run) => {
    await expectDenied(await end(f, run.token, run.agent), "end");
    await expectDenied(await call(f, run.token, path(run.agent, "heartbeat"), { presence: "live" }), "heartbeat");
    await expectDenied(await call(f, run.token, "/api/updates", { text: "after the end" }), "Update");
    await expectDenied(await call(f, run.token, "/api/tasks/2/claim", {}), "claim");
    await expectDenied(await call(f, run.token, "/api/tasks"), "Task read");
  };
  it("O4 accepts its credential for nothing after the end", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    expect((await call(f, run.token, "/api/tasks")).status).toBe(200);
    expect(await answer(await end(f, run.token, run.agent))).toEqual({ status: 200, body: OK });
    const before = await stored(f);
    await tries(f, run);
    expect(await stored(f)).toEqual(before);
  });
  it("O4 accepts it for nothing either while the Organization has not been told of the end", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await between(f, async ({ method }, ask) => {
      if (method === "endRegisteredExecution") throw new Error("the Organization is not there");
      return ask();
    });
    expect(await answer(await end(f, run.token, run.agent))).toEqual({ status: 503, body: UNAVAILABLE });
    expect(await runStatus(f, run)).toBe("active");
    expect(await roster(f, run.agent)).toEqual(gone(run));
    const before = await stored(f);
    await tries(f, run);
    expect(await stored(f)).toEqual(before);
  });

  it("O5 needs the right to post Updates (OD-38)", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", ["task.read", "task.claim"]);
    await claim(f, run.token, 1);
    const before = await stored(f);
    await expectDenied(await end(f, run.token, run.agent));
    expect(await stored(f)).toEqual(before);
    expect(await roster(f, run.agent)).toEqual(live(run));
  });
  it("O5 gives the same answer to an agent that may view agents", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", [...THREE, "agent.view"]);
    expect(await answer(await end(f, run.token, run.agent))).toEqual({ status: 200, body: OK });
    expect(await roster(f, run.agent)).toEqual(gone(run));
  });

  it("O6 writes nothing when its grant is revoked before the permit", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const hold = gate(f);
    const isCommit = commitPermits();
    await between(f, async (asked, ask) => {
      if (isCommit(asked)) await hold.wait();
      return ask();
    });
    const before = await stored(f);
    const ending = end(f, run.token, run.agent);
    expect(await comes(() => hold.count() === 1)).toBe(true);
    await revokeGrant(f, run);
    await hold.open();
    await expectDenied(await ending);
    expect(await stored(f)).toEqual(before);
  });
  it("O6 writes nothing when the Channel is linked anew between its permit and its commit", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const isCommit = commitPermits();
    const permits: unknown[] = [];
    await between(f, async (asked, ask, object) => {
      const permit = await ask();
      if (isCommit(asked)) {
        permits.push(permit);
        Object.assign(object, { binding: { ...object.binding, generation: object.binding.generation + 2 } });
      }
      return permit;
    });
    const before = await stored(f);
    await expectDenied(await end(f, run.token, run.agent));
    expect(permits).toEqual([expect.objectContaining({ ok: true })]);
    expect(await stored(f)).toEqual(before);
  });

  for (const what of ["a revocation", "a relink"] as const)
    it(`O7 still answers ok after ${what} while the end is delivered, because it did happen`, async () => {
      const { f } = await setup();
      const run = await agent(f, "ender", THREE);
      await claim(f, run.token, 1);
      await landed(f);
      const hold = gate(f);
      await between(f, async ({ method }, ask) => {
        if (method === "endRegisteredExecution") await hold.wait();
        return ask();
      });
      const ending = end(f, run.token, run.agent);
      expect(await comes(() => hold.count() === 1)).toBe(true);
      if (what === "a revocation") {
        await revokeGrant(f, run);
        // Its push has arrived too. The end itself is still held, so only the push is waited for.
        expect(
          await comes(() =>
            runInDurableObject(f.org, (_object, state) => rows(state, "policy_invalidations").length === 0),
          ),
        ).toBe(true);
      } else
        await channel(f, (object) => {
          const binding = object as unknown as {
            prepareBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
            finishBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
          };
          expect(binding.prepareBinding(f.workspaceId, "unlink", 1, true)).toBe(true);
          expect(binding.finishBinding(f.workspaceId, "unlink", 2, true)).toBe(true);
          expect(binding.prepareBinding(f.workspaceId, "again", 2, false)).toBe(true);
          expect(binding.finishBinding(f.workspaceId, "again", 3, false)).toBe(true);
          expect(object.binding).toMatchObject({ state: "linked", generation: 3 });
        });
      await hold.open();
      expect(await answer(await ending)).toEqual({ status: 200, body: OK });
      expect(await roster(f, run.agent)).toEqual(gone(run));
      expect(await runStatus(f, run)).toBe("ended");
      expect(await stale(f, 1)).toBe(true);
    });
});

describe("the Claims of an agent that ended", () => {
  it("E1 the owner's end marks every open Task of the agent, one in review too, and no other", async () => {
    const { f, github } = await setup();
    const run = await agent(f, "ender", RIGHTS);
    const other = await agent(f, "other", THREE);
    await claim(f, run.token, 1);
    await claim(f, run.token, 2);
    await act(f, run.token, 2, "steps/0/complete");
    await act(f, run.token, 2, "branch", { branch: "task/2-work" });
    await act(f, run.token, 2, "finish", { summary: "Done" });
    await claim(f, f.token, 3);
    await claim(f, other.token, 4);
    await claim(f, run.token, 5);
    // As the Channel keeps a Task whose Issue was closed: done, with its Claim.
    await channel(f, (object) => object.tasks.write({ ...issue(5), ...object.tasks.read(5), status: "done" }));
    await mirrored(f);
    const before = await Promise.all([1, 2, 3, 4, 5].map((number) => task(f, number)));
    expect(before.map(({ status }) => status)).toEqual(["claimed", "review", "claimed", "claimed", "done"]);
    expect(before[4]?.claim).toMatchObject({ holder: { kind: "agent", agentId: run.agent }, stale: false });
    const since = await newest(f);
    github.calls.length = 0;

    const response = await end(f, f.token, run.agent);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      agent: { id: run.agent, executionId: run.executionId, ownerPersonId: f.actor.personId, presence: "gone" },
    });
    const marked = ({ claim: held, ...rest }: Task) => ({
      ...rest,
      updatedAt: expect.any(String),
      claim: { ...held, stale: true },
    });
    const [one, two, ...others] = before as [Task, Task, ...Task[]];
    expect(await Promise.all([1, 2, 3, 4, 5].map((number) => task(f, number)))).toEqual([
      marked(one),
      marked(two),
      ...others,
    ]);
    expect(await events(f, since)).toEqual(["session.end", "claim.stale #1", "claim.stale #2"]);
    await mirrored(f);
    expect(github.calls).toEqual([]);
  });

  it("E2 another member reads the mark", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "viewer");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const read = async () => {
      const response = await call(f, bob.token, "/api/tasks");
      expect(response.status).toBe(200);
      const { tasks } = await response.json<{ tasks: Task[] }>();
      return tasks.find(({ number }) => number === 1)?.claim;
    };
    const holder = { kind: "agent", agentId: run.agent };
    expect(await read()).toMatchObject({ holder, stale: false });
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await landed(f);
    expect(await read()).toMatchObject({ holder, stale: true });
  });

  it("E3 the status comment records the Takeover, and holds no Update text", async () => {
    const { f, github } = await setup();
    const bob = await person(f, "bob", "contributor");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await post(f, run.token, "marker-last-words", { task: 1 });
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await landed(f);
    const taken = await take(f, bob.token, 1, me("bob"));
    expect(taken.status, await taken.clone().text()).toBe(200);
    await mirrored(f);
    const { comments } = github.issue(1);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain("Held by Person `bob` since");
    expect(comments[0]).toContain("Taken over by Person `bob`");
    expect(comments[0]).not.toContain("marker-");
    expect(comments[0]).not.toContain("Last Update");
  });

  it("E4 a contributor who does not own the agent cannot end it", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "contributor");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const before = await stored(f);
    await expectDenied(await end(f, bob.token, run.agent));
    expect(await stored(f)).toEqual(before);
    expect(await stale(f, 1)).toBe(false);
  });

  it("E5 refuses a Takeover by everyone who may not make one", async () => {
    const { f, github } = await setup();
    const other = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const elsewhere = (other as { id: string }).id;
    const people = {
      nonmember: await person(f, "nonmember"),
      "member of another Workspace": await person(f, "elsewhere", "contributor", elsewhere),
      viewer: await person(f, "viewer", "viewer"),
    };
    const run = await agent(f, "ender", THREE);
    const reading = await agent(f, "reading", THREE);
    const writing = await agent(f, "writing", RIGHTS);
    const blind = await agent(f, "blind", ["task.claim", "task.update", "channel.update.write"]);
    await claim(f, run.token, 1);
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await landed(f);
    await mirrored(f);
    github.calls.length = 0;
    const before = await stored(f);
    for (const [who, human] of Object.entries(people)) {
      const login = who === "member of another Workspace" ? "elsewhere" : who;
      await expectDenied(await take(f, human.token, 1, me(login)), who);
    }
    for (const taker of [writing, reading]) {
      const response = await take(f, taker.token, 1, { kind: "agent", agentId: taker.agent });
      expect(await answer(response), taker.agent).toEqual({
        status: 403,
        body: '{"ok":false,"reason":"takeover_denied"}',
      });
    }
    await expectDenied(await take(f, blind.token, 1, { kind: "agent", agentId: blind.agent }), "without task.read");
    await mirrored(f);
    expect(await stored(f)).toEqual(before);
    expect(github.calls).toEqual([]);
  });
  it("E5 refuses a nonmember, and a member of another Workspace, who tries to end the agent", async () => {
    const { f } = await setup();
    const other = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const people = [
      await person(f, "nonmember"),
      await person(f, "elsewhere", "manager", (other as { id: string }).id),
    ];
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const before = await stored(f);
    for (const { token } of people) await expectDenied(await end(f, token, run.agent));
    expect(await stored(f)).toEqual(before);
  });

  it("E6 the owner cannot end an agent whose grant is revoked", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await revokeGrant(f, run);
    await landed(f);
    const before = await stored(f);
    await expectDenied(await end(f, f.token, run.agent));
    expect(await stored(f)).toEqual(before);
    expect(await roster(f, run.agent)).toEqual(live(run));
  });
  it("E6 an owner who is now only a viewer cannot end their agent", async () => {
    const { f } = await setup();
    const carol = await person(f, "carol", "manager");
    const owner = { login: "carol", actor: carol.actor };
    const first = await agent(f, "first", THREE, owner);
    const second = await agent(f, "second", THREE, owner);
    await claim(f, second.token, 1);
    await landed(f);
    // As a manager she can.
    expect((await end(f, carol.token, first.agent)).status).toBe(200);
    await setRole(f, carol, "viewer");
    await landed(f);
    const before = await stored(f);
    await expectDenied(await end(f, carol.token, second.agent));
    expect(await stored(f)).toEqual(before);
    expect(await roster(f, second.agent)).toEqual(live(second));
    // She still reads, and the run is still good: only her right to write is gone.
    expect((await call(f, carol.token, "/api/tasks")).status).toBe(200);
    expect((await call(f, second.token, "/api/tasks")).status).toBe(200);
  });

  it("E7 of two ends by the owner, one takes effect and the other is refused", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await claim(f, run.token, 2);
    await landed(f);
    const since = await newest(f);
    const permits = gate(f);
    const deliveries = gate(f);
    const isCommit = commitPermits();
    await between(f, async (asked, ask) => {
      if (isCommit(asked)) {
        const permit = await ask();
        await permits.wait();
        return permit;
      }
      if (asked.method === "endRegisteredExecution") await deliveries.wait();
      return ask();
    });
    const answers: { status: number; body: string }[] = [];
    const ends = [1, 2].map(async () => answers.push(await answer(await end(f, f.token, run.agent))));
    expect(await comes(() => permits.count() === 2), "both permits are issued").toBe(true);
    await permits.open();
    // No delivery has arrived, so no new revision can have refused the second one.
    expect(await comes(() => answers.length + deliveries.count() === 2)).toBe(true);
    expect(deliveries.count()).toBe(1);
    expect(answers).toEqual([{ status: 404, body: DENIED }]);
    await deliveries.open();
    await Promise.all(ends);
    expect(answers.map(({ status }) => status)).toEqual([404, 200]);
    expect(await events(f, since)).toEqual(["session.end", "claim.stale #1", "claim.stale #2"]);
  });

  it("E8 an end that was meant for an earlier run does not end the new one", async () => {
    const { f } = await setup();
    const old = await agent(f, "ender", THREE);
    await claim(f, old.token, 1);
    const hold = gate(f);
    const isCommit = commitPermits();
    const permits: unknown[] = [];
    await between(f, async (asked, ask) => {
      if (!isCommit(asked)) return ask();
      await hold.wait();
      const permit = await ask();
      permits.push(permit);
      return permit;
    });
    const ending = end(f, f.token, old.agent);
    expect(await comes(() => hold.count() === 1), "the end has passed its checks").toBe(true);
    // The old run's end and its policy push have arrived: nothing newer can refuse the permit issued now.
    const now = await resume(f, old);
    expect(await runStatus(f, old)).toBe("ended");
    const before = await stored(f);
    await hold.open();
    await expectDenied(await ending);
    expect(permits).toEqual([expect.objectContaining({ ok: true })]);
    expect(await roster(f, now.agent)).toEqual(live(now));
    expect(await runStatus(f, now)).toBe("active");
    expect(await stale(f, 1)).toBe(false);
    expect(await stored(f)).toEqual(before);
  });

  it("E9 a failure at the second Task takes everything back, and a retry works", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await claim(f, run.token, 2);
    const before = await stored(f);
    const since = await newest(f);
    await channel(f, (object) => {
      const real = object.insert.bind(object);
      let marks = 0;
      object.insert = (id, event) => {
        if (event.type === "claim.stale" && ++marks === 2) throw new Error("the second mark fails");
        return real(id, event);
      };
    });
    const failed = await end(f, f.token, run.agent);
    expect(failed.status).toBe(503);
    expect(await stored(f)).toEqual(before);
    await channel(f, (object) => void delete (object as { insert?: unknown }).insert);
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    expect(await roster(f, run.agent)).toEqual(gone(run));
    expect(await events(f, since)).toEqual(["session.end", "claim.stale #1", "claim.stale #2"]);
    expect([await stale(f, 1), await stale(f, 2)]).toEqual([true, true]);
  });

  it("E10 the agent that comes back before a Takeover has its Task again", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    expect(await answer(await end(f, run.token, run.agent))).toEqual({ status: 200, body: OK });
    expect(await stale(f, 1)).toBe(true);
    const since = await newest(f);
    await resume(f, run);
    expect((await task(f, 1)).claim).toMatchObject({ holder: { kind: "agent", agentId: run.agent }, stale: false });
    expect((await events(f, since)).filter((event) => event.startsWith("claim."))).toEqual(["claim.recovered #1"]);
  });
  it("E10 the agent that comes back after a Takeover does not", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "contributor");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    expect(await answer(await end(f, run.token, run.agent))).toEqual({ status: 200, body: OK });
    await landed(f);
    expect((await take(f, bob.token, 1, me("bob"))).status).toBe(200);
    const held = await task(f, 1);
    expect(held.claim).toMatchObject({ holder: me("bob"), stale: false });
    const since = await newest(f);
    await resume(f, run);
    expect(await task(f, 1)).toEqual(held);
    expect((await events(f, since)).filter((event) => event.startsWith("claim."))).toEqual([]);
  });

  for (const by of ["the agent", "its owner"] as const)
    it(`E11 an end by ${by} that cannot be delivered is 503, and the alarm delivers it without a second mark`, async () => {
      const { f } = await setup();
      const run = await agent(f, "ender", THREE);
      await claim(f, run.token, 1);
      const since = await newest(f);
      let down = true;
      await between(f, async ({ method }, ask) => {
        if (down && method === "endRegisteredExecution") throw new Error("the Organization is not there");
        return ask();
      });
      const token = by === "the agent" ? run.token : f.token;
      expect(await answer(await end(f, token, run.agent))).toEqual({ status: 503, body: UNAVAILABLE });
      expect(await roster(f, run.agent)).toEqual(gone(run));
      expect(await runStatus(f, run)).toBe("active");
      const marked = ["session.end", "claim.stale #1"];
      expect(await events(f, since)).toEqual(marked);
      await expectDenied(await end(f, token, run.agent), "the same end again");
      down = false;
      vi.setSystemTime(Date.now() + 1000);
      await channel(f, (object) => object.alarm());
      expect(await runStatus(f, run)).toBe("ended");
      expect(await channel(f, (_object, state) => rows(state, "m1_agent_execution_ends"))).toEqual([]);
      expect(await events(f, since)).toEqual(marked);
      expect(await stale(f, 1)).toBe(true);
    });

  it("E12 refuses the ended agent's claim, a Takeover to it, and a Takeover before the end", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "contributor");
    const run = await agent(f, "ender", THREE);
    const holder: Holder = { kind: "agent", agentId: run.agent };
    await claim(f, run.token, 1);
    await landed(f);
    const early = await stored(f);
    expect(await answer(await take(f, bob.token, 1, me("bob")))).toEqual({
      status: 409,
      body: JSON.stringify({
        ok: false,
        status: 409,
        reason: `Task #1 is held by ${run.agent}, which is not Gone. Only a Stale Claim can be taken over.`,
        heldBy: holder,
      }),
    });
    const { managed_outcome_outbox: _early, ...untouched } = early;
    expect(await stored(f)).toMatchObject(untouched);
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await landed(f);
    await expectDenied(await call(f, run.token, "/api/tasks/2/claim", {}));
    expect((await task(f, 2)).claim).toBeUndefined();
    expect(await answer(await take(f, f.token, 1, holder))).toEqual({
      status: 409,
      body: JSON.stringify({
        ok: false,
        status: 409,
        reason: `Agent ${run.agent} is Gone: its Claim would be Stale at once.`,
      }),
    });
    expect((await task(f, 1)).claim).toMatchObject({ holder, stale: true });
  });

  it("E13 silence still marks the Claims", async () => {
    const { f } = await setup();
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const since = await newest(f);
    await channel(f, (object) => object.agents.expireSilent(Date.now() + 3_600_000));
    await landed(f);
    expect(await stale(f, 1)).toBe(true);
    expect(await roster(f, run.agent)).toEqual(gone(run));
    expect((await events(f, since)).filter((event) => event === "claim.stale #1")).toHaveLength(1);
  });

  it("E14 the history shows a linked reader neither the mark nor its removal", async () => {
    const { f } = await setup();
    const bob = await person(f, "bob", "viewer");
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    await post(f, run.token, "marker-update");
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await resume(f, run);
    const all = await events(f);
    expect(all).toContain("claim.stale #1");
    expect(all).toContain("claim.recovered #1");
    const response = await call(f, bob.token, "/api/events");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("marker-update");
    expect(text).not.toContain("claim.");
  });

  it("E15 the Librarian's feed shows the removal and not the mark, and only with the right to read Tasks", async () => {
    // The feed compares times with the start of the run, so this clock runs.
    const { f } = await setup("running");
    const bob = await person(f, "bob", "viewer");
    const blind = await agent(f, "blind", NO_TASKS);
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    const since = await newest(f);
    await channel(
      f,
      (_object, state) =>
        void state.storage.sql.exec(
          "INSERT INTO librarian_cursor VALUES(1,?,'[]','alice/codex/librarian','now')",
          since,
        ),
    );
    const changes = async () => {
      const response = await call(f, bob.token, "/api/librarian");
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return (JSON.parse(text) as { changes: { kind: string }[] }).changes;
    };
    expect((await end(f, f.token, run.agent)).status).toBe(200);
    await landed(f);
    expect((await events(f, since)).filter((event) => event.startsWith("claim."))).toEqual(["claim.stale #1"]);
    expect((await changes()).filter(({ kind }) => kind.startsWith("claim-"))).toEqual([]);
    await resume(f, run);
    expect((await changes()).filter(({ kind }) => kind.startsWith("claim-"))).toEqual([
      expect.objectContaining({ kind: "claim-recovered", task: 1, holder: run.agent }),
    ]);
    await expectDenied(await call(f, blind.token, "/api/librarian"));
  });
});

describe("an open stream when an agent ends", () => {
  /** A reader of Tasks and one without that right, each with an open stream, and an agent that holds Task 1. */
  async function watched() {
    const { s, f } = await setup("running");
    const bob = await person(f, "bob", "viewer");
    const blind = await agent(f, "blind", NO_TASKS);
    const run = await agent(f, "ender", THREE);
    await claim(f, run.token, 1);
    // From the first open stream on the clock stands still, and only the test runs the pump.
    const [reading, other] = [await s.open(bob.token), await s.open(blind.token)];
    await s.advance(20_000);
    s.clear();
    return { s, f, bob, blind, run, reading, other };
  }
  const CLOSED = { code: 4403 };

  for (const by of ["the agent", "its owner"] as const)
    it(`L1 an end by ${by} closes every stream, and each reader then reads what it may`, async () => {
      const { s, f, bob, blind, run, reading, other } = await watched();
      const token = by === "the agent" ? run.token : f.token;
      expect((await end(f, token, run.agent)).status).toBe(200);
      await landed(f);
      // The push of the end has closed both. Whether a frame came before that depends on the clock of the
      // pump, which stands still here: it is neither shown nor asserted.
      await comes(() => reading.client.closed() !== null && other.client.closed() !== null);
      expect([reading.client.closed(), other.client.closed()]).toEqual([
        expect.objectContaining(CLOSED),
        expect.objectContaining(CLOSED),
      ]);
      await s.expectOpen(await s.open(bob.token));
      await s.expectOpen(await s.open(blind.token));
      const read = await call(f, bob.token, "/api/tasks/1");
      expect(read.status).toBe(200);
      const body = await read.json<{ task: Task }>();
      expect(body.task.claim).toMatchObject({ holder: { kind: "agent", agentId: run.agent }, stale: true });
      await expectDenied(await call(f, blind.token, "/api/tasks/1"));
    });

  // This order is forced. In the ordinary one the end reaches the Organization at once, and its push closes
  // the streams long before the pump's next flush (L1). Here the delivery waits until the pump has flushed,
  // as if the Organization were slow: the mark then does go out, and only to who may read Tasks.
  it("L2 an end whose delivery is held until the pump has flushed sends the mark to the readers of Tasks", async () => {
    const { s, f, run, reading, other } = await watched();
    const hold = gate(f);
    await between(f, async ({ method }, ask) => {
      if (method === "endRegisteredExecution") await hold.wait();
      return ask();
    });
    const ending = end(f, run.token, run.agent);
    expect(await comes(() => hold.count() === 1)).toBe(true);
    await post(f, f.token, "for everybody");
    await s.advance(300);
    const marked = await task(f, 1);
    expect(marked.claim?.stale).toBe(true);
    expect(s.frames(reading).filter(({ type }) => type === "task")).toEqual([{ type: "task", task: marked }]);
    // The same flush reached this one too.
    expect(said(s.frames(other))).toEqual(["for everybody"]);
    await s.expectOpen(reading);
    await s.expectOpen(other);
    await hold.open();
    expect(await answer(await ending)).toEqual({ status: 200, body: OK });
    await landed(f);
    await comes(() => reading.client.closed() !== null && other.client.closed() !== null);
    expect([reading.client.closed(), other.client.closed()]).toEqual([
      expect.objectContaining(CLOSED),
      expect.objectContaining(CLOSED),
    ]);
  });
});
