// The history page of a busy linked Channel (OD-23): what a page asks the Organization about running
// agents, whose wakes, presence Events and Updates without a stamp show only while their run is active.
// A real Organization, directory and Channel, unless a test says that it uses a stub.
import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentId } from "../../shared/src/index";
import type { QueryPlan } from "../src/managed-query";
import { runManagedQuery } from "../src/managed-query";
import { createManagedQuery } from "../src/managed-query-registry";
import { ManagedUpdateSources } from "../src/managed-update-sources";
import { type ChannelAuthorization, canonical, MAX_UPDATE_AUTHORS, type RunEvents } from "../src/organization";
import { M1_ORIGIN, nativeIdentity } from "./m1-helpers";
import { bareChannel } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";
import { type Fixture, insideFrames } from "./managed-stream-cases";

beforeEach(reset);

const DENIED = { ok: false, reason: "resource_denied" };
/** Any name: a real Agent ID has only the first few characters of its session. */
const named = (name: string) => `alice/codex/${name}` as AgentId;
const numbered = (index: number) => named(`agent-${index}`);
type Page = { events: { id: string; seq: number }[]; cursor: unknown; more?: boolean };

// Runs of agents, written straight into storage: how a run starts is not under test, and a test may
// need a state that no command leaves behind.

interface Run {
  agent: AgentId;
  executionId: string;
  /** When its grant ends. */
  expiresAt: number;
}
interface RunPart {
  agent?: AgentId;
  startedAt?: unknown;
  expiresAt?: number;
  /** Other facts of the stored execution and principal. */
  execution?: Record<string, unknown>;
  principal?: Record<string, unknown>;
}
/** How long ago every run here started, unless a test says otherwise. */
const RUNNING_FOR = 60_000;
/** Stores one run for each part, each by its own registered agent, copied from the fixture's. */
async function runs(f: Fixture, parts: RunPart[]): Promise<Run[]> {
  const made = parts.map(({ agent, expiresAt = Date.now() + 600_000 }, index) => ({
    agent: agent ?? numbered(index),
    executionId: `${f.organizationId}:${crypto.randomUUID()}`,
    principalId: `${f.organizationId}:${crypto.randomUUID()}`,
    expiresAt,
  }));
  await runInDurableObject(f.org, (_object, { storage: { sql } }) => {
    const body = (table: string, id: string) =>
      JSON.parse(sql.exec<{ body: string }>(`SELECT body FROM ${table} WHERE id=?`, id).one().body);
    const execution = body("executions", f.executionId);
    const principal = body("principals", f.principalId);
    const grant = body("grants", canonical([f.principalId, f.workspaceId]));
    for (const [index, { agent, executionId, principalId, expiresAt }] of made.entries()) {
      const part = parts[index];
      sql.exec(
        "INSERT INTO principals VALUES(?,?)",
        principalId,
        JSON.stringify({ ...principal, id: principalId, ...part?.principal }),
      );
      sql.exec(
        "INSERT INTO grants VALUES(?,?)",
        canonical([principalId, f.workspaceId]),
        JSON.stringify({ ...grant, principalId, expiresAt }),
      );
      sql.exec(
        "INSERT INTO executions VALUES(?,?,?)",
        executionId,
        JSON.stringify({
          ...execution,
          id: executionId,
          principalId,
          legacyAgentId: agent,
          startedAt: part && "startedAt" in part ? part.startedAt : Date.now() - RUNNING_FOR,
          ...part?.execution,
        }),
        "{}",
      );
    }
  });
  return made;
}
/** The Channel holds each run as its agent's current one. */
const associate = (f: Fixture, list: readonly Run[], active = 1) =>
  insideFrames(f, (_object, state) => {
    for (const { agent, executionId } of list)
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO m1_agent_executions VALUES(?,?,?,?)",
        agent,
        f.organizationId,
        executionId,
        active,
      );
  });
async function running(f: Fixture, parts: RunPart[]): Promise<Run[]> {
  const made = await runs(f, parts);
  await associate(f, made);
  return made;
}
/** A linked Channel without the presence Event that the fixture's own agent wrote. */
async function channel(): Promise<Fixture> {
  const f = await queryExecutionFixture();
  await insideFrames(f, (_object, state) => void state.storage.sql.exec("DELETE FROM events"));
  return f;
}

interface Stored {
  id: string;
  agent: AgentId;
  /** Milliseconds from now, or the stored text itself. */
  at?: number | string;
  type?: keyof typeof payloads;
  to?: AgentId[];
  /** The run that an Update's stamp names. Without one it is an Update from before stamps existed. */
  stamp?: Run | undefined;
}
const payloads = {
  wake: {},
  presence: { presence: "live" },
  update: { text: "words" },
  directive: { text: "words", to: "alice/codex/wake" },
};
/** Events as they are stored. */
const store = (f: Fixture, events: Stored[]) =>
  insideFrames(f, (_object, state) => {
    for (const { id, agent, at = 0, type = "wake", to, stamp } of events) {
      state.storage.sql.exec(
        "INSERT INTO events (id,at,type,actor,payload,actor_kind,actor_id) VALUES(?,?,?,?,?,'agent',?)",
        id,
        typeof at === "string" ? at : new Date(Date.now() + at).toISOString(),
        type,
        JSON.stringify({ kind: "agent", agentId: agent }),
        JSON.stringify({ ...payloads[type], ...(to ? { to } : {}) }),
        agent,
      );
      if (!stamp) continue;
      new ManagedUpdateSources(state.storage.sql);
      state.storage.sql.exec(
        "INSERT INTO managed_update_sources VALUES(?,?,'execution',?)",
        id,
        f.workspaceId,
        stamp.executionId,
      );
    }
  });
/** `count` presence Events by these agents in turn, all at one time. */
const fill = (f: Fixture, list: readonly Run[], count: number, at = Date.now()) =>
  insideFrames(f, (_object, state) => {
    state.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1 < ?)
       INSERT INTO events (id,at,type,actor,payload,actor_kind,actor_id)
       SELECT 'fill-' || i, ?, 'presence', json_object('kind','agent','agentId',a.value), '{"presence":"live"}', 'agent', a.value
       FROM n JOIN json_each(?) a ON a.key = n.i % ?`,
      count,
      new Date(at).toISOString(),
      JSON.stringify(list.map((run) => run.agent)),
      list.length,
    );
  });

// Requests.

const get = (f: Fixture, token: string, query: string) =>
  f.channel.managedRequest(
    new Request(`${M1_ORIGIN}/r/${f.repo}/api/events?${query}`, { headers: { Authorization: `Bearer ${token}` } }),
    f.repo,
  );
async function page(f: Fixture, token = f.token, query = "source=stored&tail=100"): Promise<Page> {
  const response = await get(f, token, query);
  expect(response.status, query).toBe(200);
  return response.json<Page>();
}
const ids = (result: Page) => result.events.map((event) => event.id);

const resource = (f: Fixture, targetId: string, operation: string): ChannelAuthorization["resource"] => ({
  kind: "workspace",
  organizationId: f.organizationId,
  id: f.workspaceId,
  channel: f.repo,
  targetId,
  operation,
});
/** Today's question about one Event. */
const single = (f: Fixture, { agent, executionId }: Run, eventAt: number): ChannelAuthorization => ({
  actor: f.actor,
  action: "agent.view",
  generation: 1,
  requestId: "single",
  targetExecutionId: executionId,
  eventAt,
  resource: resource(f, agent, "history.author"),
});
/** One question about the Events of several agents. */
const question = (f: Fixture, list: readonly RunEvents[], all = false): ChannelAuthorization => ({
  actor: f.actor,
  action: "agent.view",
  generation: 1,
  requestId: "question",
  resource: resource(f, "agents", "history.runs"),
  runs: { list, all },
});
const range = ({ agent, executionId }: Run, from: number, until = from): RunEvents => ({
  agentId: agent,
  executionId,
  from,
  until,
});

/** Stands between the Channel and the Organization: runs `before`, inside the Channel, ahead of each check. */
const intercept = (f: Fixture, before: (input: ChannelAuthorization, state: DurableObjectState) => void) =>
  insideFrames(f, (object, state) => {
    const original = object.env;
    type Rpc = Record<string, (...args: unknown[]) => unknown>;
    const getByName = (name: string) => {
      const org = original.ORGANIZATION.getByName(name) as unknown as Rpc;
      return new Proxy(
        {},
        {
          get:
            (_target, key) =>
            (...args: unknown[]) => {
              if (key === "authorizeChannelRead") before(args[0] as ChannelAuthorization, state);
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
const audits = (f: Fixture, reason?: string) =>
  runInDurableObject(f.org, (_object, state) =>
    state.storage.sql
      .exec<{ body: string; count: number }>("SELECT body,count FROM audit ORDER BY timestamp,id")
      .toArray()
      .map((row) => ({ ...JSON.parse(row.body), count: row.count }))
      .filter((row) => (reason === undefined ? row.decision === "deny" : row.reason === reason)),
  );

describe("the unstamped rows of a page", () => {
  it("B3 shows exactly those that one question per row admits", async () => {
    const f = await channel();
    const start = Date.now() - RUNNING_FOR;
    // Two members who left: one the Organization, one only the Workspace.
    const [left, leftWorkspace] = [crypto.randomUUID(), crypto.randomUUID()];
    await runInDurableObject(f.org, (_object, { storage: { sql } }) => {
      const state = JSON.parse(sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body);
      for (const personId of [left, leftWorkspace]) {
        const status = (gone: boolean) => (gone ? "revoked" : "active");
        const { personId: _, ...member } = state.members[f.actor.personId];
        state.members[personId] = { ...member, personId, role: "member", status: status(personId === left) };
        const { personId: __, ...placed } = state.workspaceMembers[f.workspaceId][f.actor.personId];
        state.workspaceMembers[f.workspaceId][personId] = {
          ...placed,
          personId,
          status: status(personId === leftWorkspace),
        };
      }
      sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(state));
    });
    const elsewhere = { legacyChannel: "shlok1806/switchboard" };
    const stored = await runs(f, [
      { agent: named("one") },
      { agent: named("ended"), execution: { status: "ended" } },
      { agent: named("ended-here") },
      { agent: named("names-later"), startedAt: start - 5000 },
      { agent: named("names-later") },
      { agent: named("names-older"), startedAt: start - 5000 },
      { agent: named("names-older") },
      { agent: named("elsewhere"), execution: elsewhere },
      { agent: named("later-elsewhere"), startedAt: start - 5000 },
      { agent: named("later-elsewhere"), execution: elsewhere },
      { agent: named("owner-left"), execution: { ownerPersonId: left } },
      { agent: named("owner-left-workspace"), execution: { ownerPersonId: leftWorkspace } },
      { agent: named("grant-ended"), expiresAt: Date.now() - 1000 },
      { agent: named("disabled"), principal: { status: "disabled" } },
      { agent: named("no-start"), startedAt: null },
      { agent: named("text-start"), startedAt: "yesterday" },
    ]);
    // The run the Channel holds: of two runs of "names-older" and "later-elsewhere" it is the older one.
    const held = stored.filter((_, index) => ![3, 6, 9].includes(index));
    await associate(f, held);
    await associate(
      f,
      held.filter((run) => run.agent === named("ended-here")),
      0,
    );
    const now = Date.now();
    const at = (offset: number) => new Date(now + offset).toISOString();
    const times = {
      "of this run": at(-1000),
      "of an earlier run": at(-RUNNING_FOR - 30_000),
      "after the clock": at(3_600_000),
      "at no time": "not a date",
    };
    const events = held.flatMap((run) =>
      Object.entries(times).map(([when, time]) => ({ id: `${run.agent} ${when}`, run, at: time })),
    );
    await store(
      f,
      events.map(({ id: event, run, at: time }) => ({ id: event, agent: run.agent, at: time })),
    );
    const visible = ["names-later", "one"].map((name) => `${named(name)} of this run`);
    for (const [reader, actor] of [
      [f.token, f.actor],
      [f.credential, { token: f.credential }],
    ] as const) {
      const alone: string[] = [];
      for (const { id: event, run, at: time } of events) {
        const answer = await f.org.authorizeChannelRead({ ...single(f, run, Date.parse(time)), actor });
        if (answer.ok && run.agent !== named("ended-here")) alone.push(event);
      }
      expect(alone.sort()).toEqual(visible);
      expect(ids(await page(f, reader)).sort()).toEqual(visible);
    }
  });

  it.each([
    ["alone", false],
    ["beside another agent", true],
  ])("B4 shows a resumed agent's Events from this run and not from its earlier one: %s", async (_how, beside) => {
    const f = await channel();
    const agent = named("resumed");
    await runs(f, [{ agent, startedAt: Date.now() - 200_000, execution: { status: "ended" } }]);
    await running(f, [{ agent }, ...(beside ? [{}] : [])]);
    const other = numbered(1);
    await store(f, [
      { id: "earlier update", agent, at: -100_000, type: "update" },
      { id: "earlier wake", agent, at: -90_000 },
      ...(beside ? [{ id: "another's", agent: other, at: -30_000 }] : []),
      { id: "wake", agent, at: -20_000 },
      { id: "update", agent, at: -10_000, type: "update" },
    ]);
    const asked: ChannelAuthorization[] = [];
    await intercept(f, (input) => void (input.runs && asked.push(input)));
    const expected = [...(beside ? ["another's"] : []), "wake", "update"];
    expect(ids(await page(f))).toEqual(expected);
    // One question covered both runs, and one the page.
    expect(asked.map((input) => input.runs?.all)).toEqual([false, true]);
    expect(ids(await page(f, f.credential, "after=0"))).toEqual(expected);
  });

  it.each([
    ["alone", 0],
    ["beside another agent", 1],
  ])(
    "B5 still shows an agent's Events, reading forward, when its whole first window is from before its run: %s",
    async (_how, others) => {
      const f = await channel();
      const [agent, other] = await running(f, others ? [{}, {}] : [{}]);
      if (!agent) throw new Error("no agent");
      if (other) await store(f, [{ id: "another's", agent: other.agent, at: -10 }]);
      await fill(f, [agent], 1000 - others, Date.now() - 2 * RUNNING_FOR);
      await store(
        f,
        ["one", "two", "three"].map((id) => ({ id, agent: agent.agent })),
      );
      const expected = [...(other ? ["another's"] : []), "one", "two", "three"];
      expect(ids(await page(f, f.token, "after=0&limit=10"))).toEqual(expected);
      expect(ids(await page(f, f.token, "source=stored&after=0&limit=10"))).toEqual(expected);
    },
  );

  it.each([
    ["alone on it", 1, "ends", 404],
    ["beside another agent", 2, "ends", 404],
    // Only the agents on the page hold it back, and the one of its lookahead row.
    ["not on it", 2, "off", 200],
  ] as const)(
    "B7 withholds the page when the run of an author on it ends after its release check: one %s",
    async (_which, tail, name, status) => {
      const f = await channel();
      const agents = ["off", "lookahead", "stays", "ends"].map((agent) => ({ agent: named(agent) }));
      const list = await running(f, agents);
      await store(
        f,
        list.map(({ agent }) => ({ id: `by ${agent}`, agent })),
      );
      const query = `source=stored&tail=${tail}`;
      const expected = list.slice(-tail).map(({ agent }) => `by ${agent}`);
      expect(ids(await page(f, f.token, query))).toEqual(expected);
      // In the Channel's table only: no policy change hides the fault.
      let released = false;
      await intercept(f, (input, state) => {
        if (released) state.storage.sql.exec("UPDATE m1_agent_executions SET active=0 WHERE agent=?", named(name));
        if (input.runs?.all) released = true;
      });
      const response = await get(f, f.token, query);
      expect(released).toBe(true);
      expect(response.status).toBe(status);
      if (status === 200) expect(ids(await response.json<Page>())).toEqual(expected);
      else expect(await response.json()).toEqual(DENIED);
    },
  );
});

describe("what a busy page asks", () => {
  it.each([3, 100])(
    "B2 makes the same number of checks for a full page of two windows by %i running agents",
    async (count) => {
      const f = await channel();
      await fill(
        f,
        await running(
          f,
          Array.from({ length: count }, () => ({})),
        ),
        2500,
      );
      const asked: ChannelAuthorization[] = [];
      await intercept(f, (input) => void asked.push(input));
      const result = await page(f, f.token, "source=stored&tail=1000");
      expect(result.events).toHaveLength(1000);
      expect(result.more).toBe(true);
      const lists = asked.filter((input) => input.resource.operation === "history.runs");
      expect(lists.map((input) => [input.runs?.list.length, input.runs?.all])).toEqual([
        [count, false],
        [count, false],
        [count, true],
      ]);
      // Beside these, the read itself and its two parts, each at the start and at release.
      expect(asked).toHaveLength(9);
    },
  );
});

describe("which rows a busy page asks about", () => {
  it("asks only about those that match the request and that nothing but their agent's run can show", async () => {
    const f = await channel();
    const names = ["wake", "presence", "update", "addressed", "directive", "stamped", "ended"].map(named);
    const list = await running(
      f,
      names.map((agent) => ({ agent })),
    );
    await associate(f, list.slice(-1), 0);
    const by = (name: string) => ({ agent: named(name) });
    await store(f, [
      { id: "1", ...by("wake"), type: "wake" },
      { id: "2", ...by("presence"), type: "presence" },
      { id: "3", ...by("update"), type: "update" },
      { id: "4", ...by("addressed"), type: "update", to: [named("wake")] },
      { id: "5", ...by("directive"), type: "directive" },
      { id: "6", ...by("stamped"), type: "update", stamp: list[5] },
      { id: "7", ...by("ended"), type: "wake" },
    ]);
    const asked: string[][] = [];
    await intercept(f, (input) => {
      if (input.runs && !input.runs.all) asked.push(input.runs.list.map((run) => run.agentId).sort());
    });
    expect(ids(await page(f))).toEqual(["1", "2", "3", "6"]);
    expect(asked).toEqual([["presence", "update", "wake"].map(named)]);
    expect(ids(await page(f, f.token, "type=wake"))).toEqual(["1"]);
    expect(asked.slice(1)).toEqual([[named("wake")]]);
    expect(ids(await page(f, f.token, `source=stored&agent=${encodeURIComponent(named("update"))}`))).toEqual(["3"]);
    expect(asked.slice(2)).toEqual([[named("update")]]);
  });
});

describe("the Organization's answer about running agents", () => {
  const start = () => Date.now() - RUNNING_FOR;

  it("B9 returns each admitted agent's range, whole or cut to its run and to the clock", async () => {
    const f = await channel();
    const startedAt = start();
    const [whole, cut] = await runs(f, [{ startedAt }, { startedAt }]);
    if (!whole || !cut) throw new Error("no runs");
    const before = Date.now();
    const answer = await f.org.authorizeChannelRead(
      question(f, [range(whole, startedAt, before), range(cut, startedAt - 5000, before + 3_600_000)]),
    );
    if (!answer.ok || !("runs" in answer.value)) throw new Error("refused");
    const [first, second] = answer.value.runs;
    expect(answer.value.runs).toHaveLength(2);
    expect(first).toEqual({ position: 0, from: startedAt, until: before });
    expect(second).toEqual({ position: 1, from: startedAt, until: expect.any(Number) });
    expect(second?.until).toBeGreaterThanOrEqual(before);
    expect(second?.until).toBeLessThanOrEqual(Date.now());
    // One agent is asked about under the operation it always had, and gets the same answer.
    const alone = await f.org.authorizeChannelRead({
      ...single(f, cut, startedAt - 5000),
      runs: { list: [range(cut, startedAt - 5000, before)], all: false },
    });
    expect(alone).toMatchObject({ ok: true, value: { runs: [{ position: 0, from: startedAt, until: before }] } });
  });

  it("B9 still returns an admitted run with a range, `from` after `until`, when none of it is inside", async () => {
    const f = await channel();
    const startedAt = start();
    const [early, late, never] = await runs(f, [{ startedAt }, { startedAt }, { startedAt: null }]);
    if (!early || !late || !never) throw new Error("no runs");
    const later = Date.now() + 3_600_000;
    const list = [
      range(early, startedAt - 5000, startedAt - 4000),
      range(late, later, later + 1000),
      range(never, startedAt, startedAt + 1000),
    ];
    const answer = await f.org.authorizeChannelRead(question(f, list));
    if (!answer.ok || !("runs" in answer.value)) throw new Error("refused");
    expect(answer.value.runs.map((run) => run.position)).toEqual([0, 1, 2]);
    expect(answer.value.runs.map((run) => run.from > run.until)).toEqual([true, true, true]);
    expect(answer.value.runs[0]).toEqual({ position: 0, from: startedAt, until: startedAt - 4000 });
    expect(answer.value.runs[1]).toMatchObject({ position: 1, from: later });
    expect(answer.value.runs[1]?.until).toBeLessThanOrEqual(Date.now());
  });

  it("B9 leaves out a refused agent, and refuses the whole check for it when all are needed", async () => {
    const f = await channel();
    const [one, ended, three] = await runs(f, [{}, { execution: { status: "ended" } }, {}]);
    if (!one || !ended || !three) throw new Error("no runs");
    const now = Date.now();
    const list = [one, ended, three].map((run) => range(run, now - 1000, now));
    const some = await f.org.authorizeChannelRead(question(f, list));
    if (!some.ok || !("runs" in some.value)) throw new Error("refused");
    expect(some.value.runs.map((run) => run.position)).toEqual([0, 2]);
    expect(await f.org.authorizeChannelRead(question(f, list, true))).toEqual({
      ok: false,
      status: 403,
      reason: "target_enrollment_required",
      policyRevision: some.policyRevision,
    });
    const rest = list.filter((entry) => entry.agentId !== ended.agent);
    expect(await f.org.authorizeChannelRead(question(f, rest, true))).toMatchObject({ ok: true });
  });

  it("B9 refuses a cut range when all of it is needed", async () => {
    const f = await channel();
    const startedAt = start();
    const [one, two] = await runs(f, [{ startedAt }, { startedAt }]);
    if (!one || !two) throw new Error("no runs");
    const refusal = { ok: false, status: 403, reason: "historical_enrollment_required" };
    const now = Date.now();
    const whole = range(one, now - 1000, now);
    for (const cut of [range(two, startedAt - 1, now), range(two, startedAt, now + 3_600_000)]) {
      expect(await f.org.authorizeChannelRead(question(f, [whole, cut], true))).toMatchObject(refusal);
      expect(
        await f.org.authorizeChannelRead({ ...single(f, two, cut.from), runs: { list: [cut], all: true } }),
      ).toMatchObject(refusal);
      expect(await f.org.authorizeChannelRead(question(f, [whole, cut]))).toMatchObject({ ok: true });
    }
  });

  it("B9 gives a refused reader its own refusal and nothing about any agent", async () => {
    const f = await channel();
    const [run, ended] = await runs(f, [{}, { execution: { status: "ended" } }]);
    if (!run || !ended) throw new Error("no runs");
    const stranger = await nativeIdentity("5550001", "mallory");
    const now = Date.now();
    const agents = await f.org.authorizeChannelRead({
      ...question(f, []),
      actor: stranger.actor,
      runs: undefined,
      resource: resource(f, "agents", "agents.list"),
    });
    expect(agents.ok).toBe(false);
    for (const all of [false, true]) {
      const asked = question(f, [range(run, now - 1000, now), range(ended, 0, now)], all);
      expect(await f.org.authorizeChannelRead({ ...asked, actor: stranger.actor })).toEqual(agents);
    }
    // Nor does the record of refusals name one.
    for (const reason of ["target_enrollment_required", "historical_enrollment_required"])
      expect(await audits(f, reason)).toEqual([]);
  });

  it.each([
    ["first", 1500, 1900],
    ["second", 1900, 1500],
  ])("B9 holds no longer than the first grant to end of the admitted agents: the %s", async (_which, one, two) => {
    const f = await channel();
    const now = Date.now();
    const made = await runs(f, [
      { expiresAt: now + one },
      { expiresAt: now + two },
      // Not admitted, so its grant does not count.
      { expiresAt: now + 1000, execution: { status: "ended" } },
    ]);
    const list = made.map((run) => range(run, now - 1000, now));
    const answer = await f.org.authorizeChannelRead(question(f, list));
    if (!answer.ok || !("runs" in answer.value)) throw new Error("refused");
    expect(answer.value.runs).toHaveLength(2);
    expect(answer.value.deadline).toBe(now + 1500);
    // The reader's own deadline when every grant outlasts it.
    const [long] = await runs(f, [{ agent: named("long") }]);
    if (!long) throw new Error("no run");
    const own = await f.org.authorizeChannelRead(question(f, [range(long, now - 1000, now)]));
    if (!own.ok) throw new Error("refused");
    expect(own.value.deadline).toBeLessThanOrEqual(Date.now() + 2000);
  });

  it("B10 refuses a malformed list, a list on any other check, and `history.runs` without one", async () => {
    const f = await channel();
    const [run, other] = await runs(f, [{}, {}]);
    if (!run || !other) throw new Error("no runs");
    const now = Date.now();
    const good = range(run, now - 1000, now);
    const second = range(other, now - 1000, now);
    const asked = question(f, [good]);
    const listed = (list: unknown, all: unknown = false) => ({ ...asked, runs: { list, all } });
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...good, agentId: `alice/codex/${index}` }));
    const hole: unknown[] = [good];
    hole[2] = second;
    const alone = { ...single(f, run, now), runs: { list: [good], all: false } };
    const refused: Record<string, unknown> = {
      "no list": { ...asked, runs: undefined },
      "null for a list": { ...asked, runs: null },
      "an empty list": listed([]),
      "a list that is no array": listed({ 0: good, length: 1 }),
      "a hole": listed(hole),
      "a null entry": listed([null]),
      "too many": listed(many(MAX_UPDATE_AUTHORS + 1)),
      "`all` that is no boolean": listed([good], "false"),
      "no `all`": { ...asked, runs: { list: [good] } },
      "an empty Agent ID": listed([{ ...good, agentId: " " }]),
      "a long Agent ID": listed([{ ...good, agentId: "a".repeat(501) }]),
      "no execution ID": listed([{ ...good, executionId: undefined }]),
      "a time that is no number": listed([{ ...good, from: String(good.from) }]),
      "an endless range": listed([{ ...good, until: Number.POSITIVE_INFINITY }]),
      "no time": listed([{ ...good, from: Number.NaN }]),
      "a range that ends before it starts": listed([{ ...good, until: good.from - 1 }]),
      "one agent twice": listed([good, { ...good, executionId: other.executionId }]),
      "another target": { ...asked, resource: resource(f, run.agent, "history.runs") },
      "another action": { ...asked, action: "channel.update.read" },
      "another operation": { ...asked, resource: resource(f, "agents", "agents.list") },
      "the authors' operation": {
        ...asked,
        action: "channel.update.read",
        resource: resource(f, "authors", "history.authors"),
        authors: { list: [{ kind: "person", personId: f.actor.personId }], all: false },
      },
      "one target and two agents": { ...alone, runs: { list: [good, second], all: false } },
      "one target and another agent": { ...alone, runs: { list: [{ ...good, agentId: other.agent }], all: false } },
      "one target and another run": { ...alone, runs: { list: [{ ...good, executionId: "another" }], all: false } },
      "one target and `null` for a list": { ...alone, runs: null },
      "one target under another action": { ...alone, action: "channel.history.read" },
    };
    const before = await audits(f);
    for (const [what, input] of Object.entries(refused))
      expect(await f.org.authorizeChannelRead(input as ChannelAuthorization), what).toEqual({
        ok: false,
        status: 403,
        reason: "invalid_runs",
        policyRevision: 0,
      });
    // Refused before any decision, so without a record.
    expect(await audits(f)).toEqual(before);
    for (const input of [asked, alone, listed(many(MAX_UPDATE_AUTHORS))])
      expect(await f.org.authorizeChannelRead(input as ChannelAuthorization)).toMatchObject({ ok: true });
  });

  it("B11 writes one `historical_enrollment_required` row for a cut range, and none for a whole one", async () => {
    const f = await channel();
    const [whole, cut] = await running(f, [{}, {}]);
    if (!whole || !cut) throw new Error("no runs");
    await store(f, [{ id: "whole", agent: whole.agent }]);
    expect(ids(await page(f))).toEqual(["whole"]);
    expect(await audits(f)).toEqual([]);
    await store(f, [
      ...["a", "b", "c"].map((id) => ({ id, agent: cut.agent, at: -2 * RUNNING_FOR })),
      { id: "inside", agent: cut.agent },
    ]);
    expect(ids(await page(f))).toEqual(["whole", "inside"]);
    const rows = await audits(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      count: 1,
      decision: "deny",
      reason: "historical_enrollment_required",
      actor: { kind: "person", personId: f.actor.personId },
      action: "agent.view",
      resource: { targetId: cut.agent, operation: "history.runs" },
    });
  });

  it("B11 writes one row for each reason in a check, naming the first agent it is about", async () => {
    const f = await channel();
    const ended = { execution: { status: "ended" } };
    const [one, two, three, four] = await runs(f, [{}, ended, {}, ended]);
    if (!one || !two || !three || !four) throw new Error("no runs");
    const list = [one, two, three, four].map((run) => range(run, 0, Date.now()));
    expect(await f.org.authorizeChannelRead(question(f, list))).toMatchObject({ ok: true });
    const rows = (await audits(f)).map((row) => [row.reason, row.resource.targetId, row.count]);
    expect(rows.sort()).toEqual([
      ["historical_enrollment_required", one.agent, 1],
      ["target_enrollment_required", two.agent, 1],
    ]);
  });
});

// A stub from here on: the number and the order of the questions, and answers that the real Organization
// never gives, or gives only at a moment that a test cannot choose.

/** Whether the stub allows a check, and which agent, if any, its answer leaves out. */
type Said = boolean | "without runs" | { without: AgentId };
interface Asked {
  asked: ChannelAuthorization[];
}
const time = (index: number) => Date.parse("2026-12-29T00:00:00.000Z") + index * 1000;
/** A Channel over `count` wakes by `agents` in turn, one a second, whose Organization is `answer`: false refuses. */
function stub(
  count: number,
  agents: number,
  answer: (input: ChannelAuthorization) => Said = () => true,
  /** The run that the Channel holds for an agent, at its nth look at that agent in one read. */
  association: (agent: string, look: number) => { executionId: string; active: number } = (agent) => ({
    executionId: `run of ${agent}`,
    active: 1,
  }),
) {
  const organizationId = crypto.randomUUID();
  const workspace = `${organizationId}:${crypto.randomUUID()}`;
  const repo = "shlok1806/other";
  const object = bareChannel({ version: 1, state: "linked", workspace, generation: 1, operation: "binding" });
  const log: Asked = { asked: [] };
  const table = Array.from({ length: count }, (_, index) => ({
    id: `event-${index + 1}`,
    seq: index + 1,
    at: new Date(time(index)).toISOString(),
    type: "wake",
    actor: JSON.stringify({ kind: "agent", agentId: numbered(index % agents) }),
    payload: "{}",
    capture: null,
    turn: null,
    task: null,
  }));
  const looks = new Map<string, number>();
  const exec = (sql: string, ...args: unknown[]) => {
    if (sql.includes("managed_")) return { toArray: () => [] };
    if (sql.includes("m1_agent_executions")) {
      const agent = String(args[0]);
      const look = (looks.get(agent) ?? 0) + 1;
      looks.set(agent, look);
      return { toArray: () => [{ organizationId, ...association(agent, look) }] };
    }
    const backward = sql.includes("seq <");
    const found = table
      .filter((row) => (backward ? row.seq < Number(args[0]) : row.seq > Number(args[0])))
      .sort((a, b) => (backward ? b.seq - a.seq : a.seq - b.seq))
      .slice(0, Number(args[1]));
    return { toArray: () => found };
  };
  const authorizeChannelRead = async (input: ChannelAuthorization) => {
    log.asked.push(input);
    const said = answer(input);
    if (!said) return { ok: false, status: 403, reason: "refused", policyRevision: 1 };
    const left = typeof said === "object" ? said.without : undefined;
    const ranges = input.runs?.list.flatMap(({ agentId, from, until }, position) =>
      agentId === left ? [] : [{ position, from, until }],
    );
    return {
      ok: true,
      policyRevision: 1,
      value: { deadline: Date.now() + 60_000, ...(ranges && said !== "without runs" ? { runs: ranges } : {}) },
    };
  };
  Object.assign(object, {
    ctx: { id: env.CHANNEL.idFromName(repo), storage: { sql: { exec } } },
    env: { CHANNEL: env.CHANNEL, ORGANIZATION: { getByName: () => ({ authorizeChannelRead }) } },
  });
  const read = (query: string) =>
    object.managedRequest(
      new Request(`${M1_ORIGIN}/r/${repo}/api/events?${query}`, { headers: { Authorization: "Bearer m1.stub" } }),
      repo,
    );
  return { log, read };
}
const asks = (log: Asked, operation: string) => log.asked.filter((input) => input.resource.operation === operation);

describe("a page over a stubbed Organization", () => {
  it("B1 asks one question per window and one at release for 1,000 rows by 40 agents", async () => {
    const { read, log } = stub(1000, 40);
    const response = await read("source=stored&tail=1000");
    expect(response.status).toBe(200);
    expect((await response.json<Page>()).events).toHaveLength(1000);
    expect(asks(log, "history.author")).toHaveLength(0);
    const questions = asks(log, "history.runs");
    expect(questions.map((input) => input.runs?.all)).toEqual([false, true]);
    const expected = Array.from({ length: 40 }, (_, index) => ({
      agentId: numbered(index),
      executionId: `run of ${numbered(index)}`,
      from: time(index),
      until: time(960 + index),
    }));
    for (const input of questions) {
      expect(input).toMatchObject({ action: "agent.view", resource: { targetId: "agents" } });
      expect(input.targetExecutionId).toBeUndefined();
      const list = [...(input.runs?.list ?? [])].sort((a, b) => a.from - b.from);
      expect(list).toEqual(expected);
    }
    // And one for each window when there are more.
    const longer = stub(2500, 40);
    expect((await longer.read("source=stored&tail=1000")).status).toBe(200);
    expect(asks(longer.log, "history.runs").map((input) => input.runs?.all)).toEqual([false, false, true]);
  });

  it("B1 asks `history.author` when there is one agent, about its oldest row", async () => {
    const { read, log } = stub(1000, 1);
    expect((await read("source=stored&tail=1000")).status).toBe(200);
    expect(asks(log, "history.runs")).toHaveLength(0);
    const run = { agentId: numbered(0), executionId: `run of ${numbered(0)}` };
    const questions = asks(log, "history.author");
    expect(questions).toHaveLength(2);
    for (const [index, input] of questions.entries())
      expect(input).toMatchObject({
        action: "agent.view",
        targetExecutionId: run.executionId,
        eventAt: time(0),
        resource: { targetId: run.agentId },
        runs: { list: [{ ...run, from: time(0), until: time(999) }], all: index === 1 },
      });
  });

  it("B1 admits nobody when `history.runs` is allowed without its answer about the agents", async () => {
    const { read, log } = stub(6, 3, (input) => (input.runs ? "without runs" : true));
    const response = await read("source=stored&tail=10");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ events: [], cursor: null, more: false });
    expect(asks(log, "history.runs")).toHaveLength(1);
  });

  it("asks once in a read about an agent that is refused, and again about the others", async () => {
    const [out, stays] = [numbered(0), numbered(1)];
    const agents = (log: Asked) =>
      log.asked.flatMap((input) => (input.runs ? [input.runs.list.map((run) => run.agentId)] : []));
    const { read, log } = stub(2500, 2, (input) => (input.runs?.all ? true : { without: out }));
    const result = await (await read("source=stored&tail=1000")).json<Page>();
    expect(result.events).toHaveLength(1000);
    expect(result.events.every((event) => event.seq % 2 === 0)).toBe(true);
    // Three windows, and the page.
    expect(agents(log)).toEqual([[stays, out], [stays], [stays], [stays]]);
    // The same for the check of one agent, which refuses as a whole.
    const alone = stub(2500, 1, (input) => !input.runs);
    expect(ids(await (await alone.read("source=stored&tail=1000")).json<Page>())).toEqual([]);
    expect(agents(alone.log)).toEqual([[out]]);
  });

  it("takes a refused `history.runs` as no word about any agent, and asks again for the next window", async () => {
    let refusals = 0;
    const { read, log } = stub(1500, 3, (input) => !(input.runs && refusals++ === 0));
    const result = await (await read("source=stored&tail=1000")).json<Page>();
    // The first window, 501 to 1,500, is left out whole.
    expect(result.events.map((event) => event.seq)).toEqual(Array.from({ length: 500 }, (_, index) => index + 1));
    expect(asks(log, "history.runs").map((input) => input.runs?.list.length)).toEqual([3, 3, 3]);
  });

  it("B6 withholds the page when one running author is refused at release", async () => {
    const allowed = stub(6, 3);
    expect(ids(await (await allowed.read("source=stored&tail=10")).json<Page>())).toHaveLength(6);
    for (const agents of [1, 3]) {
      const last = numbered(agents - 1);
      const refused = stub(6, agents, (input) => {
        const names = input.runs?.list.some((run) => run.agentId === last);
        return !(input.runs?.all && names);
      });
      const response = await refused.read("source=stored&tail=10");
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(DENIED);
    }
  });

  it("B6 withholds the page when `history.runs` is allowed at release without its answer about the agents", async () => {
    const { read } = stub(6, 3, (input) => (input.runs?.all ? "without runs" : true));
    const response = await read("source=stored&tail=10");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
  });

  it.each([
    ["ends", { executionId: `run of ${numbered(1)}`, active: 0 }],
    ["is replaced by another", { executionId: "another run", active: 1 }],
  ])("B8 drops the rows of a run that %s after the answer and before its rows are prepared", async (_what, later) => {
    // The looks at an agent: for the question, after the answer, and then one before each of its rows.
    const readWith = (looks: number) =>
      stub(6, 2, undefined, (agent, look) =>
        agent === numbered(1) && look > looks ? later : { executionId: `run of ${agent}`, active: 1 },
      );
    for (const looks of [1, 2]) {
      const { read, log } = readWith(looks);
      const response = await read("source=stored&tail=10");
      expect(response.status, `after look ${looks}`).toBe(200);
      expect(ids(await response.json<Page>())).toEqual(["event-1", "event-3", "event-5"]);
      // Only the other agent is on the page, and asked about again.
      expect(asks(log, "history.author").map((input) => input.resource.targetId)).toEqual([numbered(0)]);
    }
    // One of its rows is already on the page: then the page cannot go out.
    const response = await readWith(3).read("source=stored&tail=10");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
  });

  // The plan puts this one with the other tests of the executor, in a file that this half may not change.
  it.each([true, false])(
    "E1 settles once, after the last release check and before the final fence: allowed %s",
    async (allowed) => {
      const organizationId = crypto.randomUUID();
      const workspaceId = `${organizationId}:${crypto.randomUUID()}`;
      const authorization: ChannelAuthorization = {
        actor: { token: "m1.stub" },
        action: "workspace.read",
        generation: 1,
        requestId: "reader",
        resource: {
          kind: "workspace",
          organizationId,
          id: workspaceId,
          channel: "shlok1806/other",
          targetId: "persons",
          operation: "persons.read",
        },
      };
      const run = async (currentAfterSettling: boolean) => {
        const log: string[] = [];
        let current = true;
        const plan: QueryPlan<unknown> = {
          scope: {
            id: "persons",
            authorization,
            binding: { organizationId, workspaceId, channel: "shlok1806/other", generation: 1, operation: "binding" },
          },
          constituents: [
            {
              id: "persons",
              authorization,
              page: { source: "stored", selector: { kind: "tail" }, wakesOnly: false, limit: 1 },
              projection: { id: "row", project: async (row) => row.value },
              shared: {
                admit: async () => void log.push("admit"),
                release: () => {
                  log.push("release");
                  return [{ ...authorization, requestId: "repeated" }];
                },
                settle: () => {
                  log.push("settle");
                  current = currentAfterSettling;
                },
              },
              readWindow: async () => ({ rows: [{ key: "a", value: "row" }], nextInternal: null, exhausted: true }),
            },
          ],
          assemble: () => {
            log.push("assemble");
            return "page";
          },
        };
        const check = async (input: ChannelAuthorization) => {
          log.push(`check ${input.requestId}`);
          // The last check of all, the reader's own at release, is the one that may refuse.
          return allowed || log.filter((entry) => entry === "check reader").length === 1
            ? { ok: true as const, policyRevision: 1, value: { deadline: Date.now() + 60_000 } as never }
            : { ok: false as const, status: 403 as const, reason: "refused", policyRevision: 1 };
        };
        const result = await runManagedQuery(
          createManagedQuery(plan),
          { check },
          { bindingCurrent: () => current, revisionFloor: () => 0, now: () => Date.now() },
        );
        return { log, result };
      };
      const checks = ["check reader", "admit", "release", "check repeated", "check reader"];
      const kept = await run(true);
      expect(kept.log).toEqual([...checks, ...(allowed ? ["settle", "assemble"] : [])]);
      expect(kept.result.ok).toBe(allowed);
      // What it pinned is no longer current: the fence after it sees that.
      const lost = await run(false);
      expect(lost.log).toEqual([...checks, ...(allowed ? ["settle"] : [])]);
      expect(lost.result).toEqual({ ok: false, error: { status: 404, reason: "resource_denied" } });
    },
  );
});
