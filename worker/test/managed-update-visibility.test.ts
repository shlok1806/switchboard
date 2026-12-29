// Who can read an Update on a linked Channel, and which Task it is about (OD-2, OD-3, OD-10 to OD-21).
// A real Organization, directory and Channel, unless a test says that it uses a stub.
import { env, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentId, agentIdFor, type ChannelEvent } from "../../shared/src/index";
import type { IdentityCommand, OrganizationCommand, PersonActor } from "../../shared/src/m1";
import { HISTORY_INDEXES, type HistoryIndex } from "../src/channel";
import { runManagedQuery } from "../src/managed-query";
import { createManagedQuery } from "../src/managed-query-registry";
import { managedSummary } from "../src/managed-summary";
import { ManagedUpdateSources } from "../src/managed-update-sources";
import type { ChannelAuthorization, UpdateAuthor } from "../src/organization";
import { M1_ORIGIN, nativeIdentity } from "./m1-helpers";
import { bareChannel } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";
import { type Fixture, insideFrames, rows, storeBinding } from "./managed-stream-cases";

beforeEach(reset);
afterEach(() => void vi.useRealTimers());

const DENIED = { ok: false, reason: "resource_denied" };
const READ = ["workspace.read", "channel.history.read", "channel.update.read", "agent.view"];
const ALL = [...READ, "task.read", "channel.update.write"];
const NO_TASKS = [...READ, "channel.update.write"];
type Page = { events: Record<string, unknown>[]; cursor: unknown; more?: boolean };
interface Human {
  actor: PersonActor;
  token: string;
}

// People and agents.

async function organization(f: Fixture, command: OrganizationCommand, actor: PersonActor = f.actor) {
  const result = await f.org.mutate({
    actor,
    command,
    key: crypto.randomUUID(),
    requestId: "update-visibility",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`${command.kind} denied: ${result.reason}`);
  return result.value;
}
async function identity(f: Fixture, command: IdentityCommand, actor: PersonActor = f.actor) {
  const result = await f.org.mutateIdentity({
    actor,
    command,
    key: crypto.randomUUID(),
    requestId: "update-visibility",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`${command.kind} denied: ${result.reason}`);
  return result.value;
}
/** Signs `login` in and makes them an Organization member, as an accepted invitation would. */
async function person(f: Fixture, githubId: string, login: string): Promise<Human> {
  const human = await nativeIdentity(githubId, login);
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
  return human;
}
const place = (
  f: Fixture,
  human: Human,
  role: "manager" | "contributor" | "viewer",
  status: "active" | "revoked" = "active",
  workspaceId = f.workspaceId,
) =>
  organization(f, {
    kind: "workspace.member",
    workspaceId,
    personId: human.actor.personId,
    role,
    status,
    reason: "update visibility test",
  });
/** A member of the Workspace who owns no agent. */
async function member(f: Fixture, role: "manager" | "contributor" | "viewer" = "viewer", login = "bob") {
  const human = await person(f, String(1_000_000 + Math.floor(Math.random() * 1e9)), login);
  await place(f, human, role);
  return human;
}

interface Run {
  agent: AgentId;
  principalId: string;
  executionId: string;
  token: string;
}
/** A registered agent's run. With `principalId`, the same agent starts again. */
async function run(
  f: Fixture,
  {
    login = "alice",
    session = "session",
    owner = f.actor,
    actions = ALL,
    principalId,
  }: { login?: string; session?: string; owner?: PersonActor; actions?: string[]; principalId?: string } = {},
): Promise<Run> {
  const agent = agentIdFor(login, "codex", session);
  if (!principalId) {
    const created = await identity(
      f,
      {
        kind: "principal.create",
        sponsor: { kind: "person", id: owner.personId },
        displayName: "Update writer",
        capabilities: [],
      },
      owner,
    );
    principalId = created.principal?.id ?? "";
    await identity(
      f,
      {
        kind: "grant.put",
        principalId,
        workspaceId: f.workspaceId,
        actions,
        constraints: {},
        expiresAt: Date.now() + 600_000,
      },
      owner,
    );
  }
  const { execution, secret } = await identity(
    f,
    {
      kind: "execution.start",
      principalId,
      workspaceId: f.workspaceId,
      cli: "codex",
      registration: { agentId: agent, sessionId: session, channel: f.repo },
    },
    owner,
  );
  if (!execution || !secret) throw new Error("no execution");
  await insideFrames(f, async (object, state) => {
    const binding = object.bindingState();
    // The roster row only: registration itself is not under test.
    Object.assign(object, {
      binding: { version: 1, generation: 0, workspace: null, operation: null, state: "unlinked" },
    });
    const registered = await object.registerAgent(login, {
      cli: "codex",
      sessionId: session,
      resumed: false,
      cwd: "/",
    });
    if (!registered.ok) throw new Error("no roster row");
    Object.assign(object, { binding });
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO m1_agent_executions VALUES(?,?,?,1)",
      agent,
      f.organizationId,
      execution.id,
    );
  });
  return { agent, principalId, executionId: execution.id, token: secret };
}
const first = (f: Fixture): Run => ({
  agent: f.targetId,
  principalId: f.principalId,
  executionId: f.executionId,
  token: f.credential,
});
/** Its owner ends the run through the Channel, as the Dashboard does. */
async function end(f: Fixture, { agent }: Run, token = f.token) {
  const response = await call(f, token, `/api/agents/${encodeURIComponent(agent)}/end`, { detail: "done" });
  expect(response.status).toBe(200);
}
const revokeForGood = (f: Fixture, { principalId }: Run) =>
  identity(f, { kind: "principal.update", principalId, displayName: "Update writer", status: "revoked" });

// Requests.

const call = (f: Fixture, token: string, path: string, body?: unknown) =>
  f.channel.managedRequest(
    new Request(`${M1_ORIGIN}/r/${f.repo}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    f.repo,
  );
async function post(f: Fixture, token: string, body: Record<string, unknown>): Promise<ChannelEvent> {
  const response = await call(f, token, "/api/updates", body);
  expect(response.status).toBe(201);
  return (await response.json<{ event: ChannelEvent }>()).event;
}
async function page(f: Fixture, token: string, query = "source=stored&tail=100"): Promise<Page> {
  const response = await call(f, token, `/api/events?${query}`);
  expect(response.status, query).toBe(200);
  return response.json<Page>();
}
/** Without the presence Events that starting an agent writes. */
const updates = (result: Page) => result.events.filter((event) => event.type === "update");
const texts = (result: Page) => updates(result).map((event) => (event.payload as { text: string }).text);
const seen = async (f: Fixture, token: string, query?: string) => texts(await page(f, token, query));
const summaryPath = (agent: string) => `/api/agents/${encodeURIComponent(agent)}/summary`;
async function summary(f: Fixture, token: string, agent: string = f.targetId) {
  const response = await call(f, token, summaryPath(agent));
  expect(response.status).toBe(200);
  return response.json<{ updates: { text: string; to?: string[]; task?: number }[]; notes: { text: string }[] }>();
}

// What is stored.

interface Stored {
  text: string;
  actor?: unknown;
  task?: number;
  to?: string[];
  type?: string;
  payload?: unknown;
  at?: string;
  /** The stamp, or none: an Update stored before stamps existed. */
  stamp?: { workspace?: string; kind: string; author: string };
}
/** Puts an Event in the Channel's storage, with exactly this stamp. */
const store = (f: Fixture, { text, actor, task, to, type = "update", payload, at, stamp }: Stored) =>
  insideFrames(f, (_object, state) => {
    const { sql } = state.storage;
    const id = `stored-${crypto.randomUUID()}`;
    const by = (actor ?? { kind: "agent", agentId: f.targetId }) as { kind: string; agentId?: string; person?: string };
    sql.exec(
      "INSERT INTO events (id,at,type,actor,task,payload,actor_kind,actor_id) VALUES(?,?,?,?,?,?,?,?)",
      id,
      at ?? new Date().toISOString(),
      type,
      JSON.stringify(by),
      task ?? null,
      JSON.stringify(payload ?? { text, ...(to ? { to } : {}) }),
      by.kind,
      by.agentId ?? by.person ?? null,
    );
    if (stamp) {
      new ManagedUpdateSources(sql);
      sql.exec(
        "INSERT INTO managed_update_sources VALUES(?,?,?,?)",
        id,
        stamp.workspace ?? f.workspaceId,
        stamp.kind,
        stamp.author,
      );
    }
    return id;
  });
const stamps = (f: Fixture) => insideFrames(f, (_object, state) => rows(state, "managed_update_sources"));
const tables = (state: DurableObjectState) =>
  state.storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")
    .toArray()
    .map((row) => row.name);
/** Changes one stored execution or principal without any policy change, as no command could. */
const rewrite = (f: Fixture, table: "executions" | "principals", id: string, status: string) =>
  runInDurableObject(f.org, (_object, state) => {
    state.storage.sql.exec(`UPDATE ${table} SET body=json_set(body,'$.status',?) WHERE id=?`, status, id);
  });
/** Copies the fixture's execution under a new ID with some facts changed. */
const cloneExecution = (f: Fixture, part: Record<string, unknown>) =>
  runInDurableObject(f.org, (_object, state) => {
    const { sql } = state.storage;
    const body = JSON.parse(
      sql.exec<{ body: string }>("SELECT body FROM executions WHERE id=?", f.executionId).one().body,
    );
    const id = `${f.organizationId}:${crypto.randomUUID()}`;
    sql.exec("INSERT INTO executions VALUES(?,?,?)", id, JSON.stringify({ ...body, ...part, id }), "{}");
    return id;
  });

/** Leaves these history indexes still to be built, as `without` does in managed-history-busy.test.ts. */
const pending = (f: Fixture, names: HistoryIndex[]) =>
  insideFrames(f, (object, { storage: { sql } }) => {
    for (const name of names) sql.exec(`DROP INDEX ${name}`);
    const built = new Set(HISTORY_INDEXES.map(({ name }) => name).filter((name) => !names.includes(name)));
    Object.assign(object, { historyIndexes: { built, tooLarge: new Set() } });
  });

/** Stands between the Channel and the Organization: runs `before` ahead of each authority check. */
const intercept = (f: Fixture, before: (input: ChannelAuthorization) => Promise<void> | void) =>
  insideFrames(f, (object) => {
    const original = object.env;
    type Rpc = Record<string, (...args: unknown[]) => unknown>;
    const getByName = (name: string) => {
      const org = original.ORGANIZATION.getByName(name) as unknown as Rpc;
      return new Proxy(
        {},
        {
          get:
            (_target, key) =>
            async (...args: unknown[]) => {
              if (key === "authorizeChannelRead") await before(args[0] as ChannelAuthorization);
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
/** Does `change` when a read has its rows and is about to ask about their authors again. */
async function atRelease(f: Fixture, read: () => Promise<Response>, change: () => Promise<unknown>) {
  let resume: (() => void) | undefined;
  await intercept(f, (input) => {
    if (input.authors?.all && !resume)
      return new Promise<void>((resolve) => {
        resume = resolve;
      });
  });
  const pending = read();
  await vi.waitFor(() => expect(resume).toBeDefined(), { timeout: 1500, interval: 5 });
  await change();
  // Inside the Channel, where the promise was made.
  await insideFrames(f, () => resume?.());
  return pending;
}

const audits = (f: Fixture, reason: string) =>
  runInDurableObject(f.org, (_object, state) =>
    state.storage.sql
      .exec<{ body: string; count: number }>(
        "SELECT body,count FROM audit WHERE json_extract(body,'$.reason')=?",
        reason,
      )
      .toArray()
      .map((row) => ({ ...JSON.parse(row.body), count: row.count })),
  );

const authorInput = (f: Fixture, actor: ChannelAuthorization["actor"], list: UpdateAuthor[]): ChannelAuthorization => ({
  actor,
  action: "channel.update.read",
  generation: 1,
  requestId: "authors",
  authors: { list, all: false },
  resource: {
    kind: "workspace",
    organizationId: f.organizationId,
    id: f.workspaceId,
    channel: f.repo,
    targetId: "authors",
    operation: "history.authors",
  },
});

describe("who sees an Update on a linked Channel", () => {
  it("shows a Person's Update to its author, a viewer and an agent by personId, with no login", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const event = await post(f, f.token, { text: "a Person's words" });
    for (const reader of [f.token, bob.token, f.credential])
      for (const query of ["source=stored&tail=10", "after=0", `ids=${event.id}`]) {
        const { events } = await page(f, reader, query);
        expect(events.find((row) => row.id === event.id)).toEqual({
          id: event.id,
          seq: event.seq,
          at: event.at,
          actor: { kind: "person", personId: f.actor.personId },
          type: "update",
          payload: { text: "a Person's words" },
        });
      }
  });

  it("attributes by the verified Person when the body names someone else or a login is reused", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    // Another GitHub account that has the fixture's login now.
    const reused = await member(f, "contributor", "alice");
    expect(reused.actor.personId).not.toBe(f.actor.personId);
    const named = await post(f, f.token, {
      text: "names someone else",
      person: "bob",
      personId: bob.actor.personId,
      actor: { kind: "person", person: "bob", personId: bob.actor.personId },
    });
    const later = await post(f, reused.token, { text: "from the reused login" });
    const { events } = await page(f, bob.token, `ids=${named.id},${later.id}`);
    expect(events.map((event) => event.actor)).toEqual([
      { kind: "person", personId: f.actor.personId },
      { kind: "person", personId: reused.actor.personId },
    ]);
  });

  it("omits a Person's Update that has no stamp, without changing count or cursor", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.token, { text: "stamped" });
    const queries = ["after=0", "source=stored&tail=10", "source=stored&after=0"];
    const before = await Promise.all(queries.map((query) => page(f, f.token, query)));
    const id = await store(f, { text: "unstamped", actor: { kind: "person", person: "alice" } });
    expect(await Promise.all(queries.map((query) => page(f, f.token, query)))).toEqual(before);
    expect(texts(before[0] as Page)).toEqual(["stamped"]);
    expect(await page(f, f.token, `ids=${id}`)).toEqual(await page(f, f.token, "ids=unknown"));
  });

  it("keeps an agent's Update after its execution ends", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const event = await post(f, f.credential, { text: "from the agent" });
    const expected = {
      id: event.id,
      seq: event.seq,
      at: event.at,
      actor: { kind: "agent", agentId: f.targetId },
      type: "update",
      payload: { text: "from the agent" },
    };
    expect((await page(f, bob.token, `ids=${event.id}`)).events).toEqual([expected]);
    await end(f, first(f));
    for (const query of [`ids=${event.id}`, "source=stored&tail=10"])
      expect((await page(f, bob.token, query)).events, query).toEqual([expected]);
  });

  it("keeps Updates from an earlier execution after the same agent starts again, in history and summary", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.credential, { text: "first run" });
    await end(f, first(f));
    const again = await run(f, { principalId: f.principalId });
    expect(again.agent).toBe(f.targetId);
    expect(again.executionId).not.toBe(f.executionId);
    await post(f, again.token, { text: "second run" });
    for (const reader of [f.token, again.token]) {
      expect(await seen(f, reader)).toEqual(["first run", "second run"]);
      expect((await summary(f, reader)).updates.map((update) => update.text)).toEqual(["second run", "first run"]);
    }
  });

  it("keeps today's rule for an agent's Update without a stamp, and shows no Task number on it", async () => {
    const f = await queryExecutionFixture();
    const id = await store(f, { text: "old", task: 7 });
    const { events } = await page(f, f.credential, `ids=${id}`);
    expect(events).toEqual([
      {
        id,
        seq: expect.any(Number),
        at: expect.any(String),
        actor: { kind: "agent", agentId: f.targetId },
        type: "update",
        payload: { text: "old" },
      },
    ]);
    await end(f, first(f));
    expect(await seen(f, f.token)).toEqual([]);
    const again = await run(f, { principalId: f.principalId });
    expect(await seen(f, again.token)).toEqual([]);
  });

  // The Event names the fixture's agent, whose run is active: without a stamp each of these would show.
  it("omits a stamp naming another agent's execution on the same Channel and Workspace", async () => {
    const f = await queryExecutionFixture();
    const other = await run(f, { session: "other", principalId: f.principalId });
    await store(f, { text: "right", stamp: { kind: "execution", author: f.executionId } });
    await store(f, { text: "wrong agent", stamp: { kind: "execution", author: other.executionId } });
    expect(await seen(f, f.token)).toEqual(["right"]);
  });
  it("omits a stamp naming an execution of the same agent ID on another Channel", async () => {
    const f = await queryExecutionFixture();
    const same = await cloneExecution(f, {});
    const elsewhere = await cloneExecution(f, { legacyChannel: "shlok1806/switchboard" });
    await store(f, { text: "this Channel", stamp: { kind: "execution", author: same } });
    await store(f, { text: "another Channel", stamp: { kind: "execution", author: elsewhere } });
    expect(await seen(f, f.token)).toEqual(["this Channel"]);
  });
  it("omits a stamp naming a Person who was never in the Workspace", async () => {
    const f = await queryExecutionFixture();
    const outsider = await person(f, "4242", "carol");
    const actor = { kind: "person", person: "carol" };
    await store(f, { text: "a member's", actor, stamp: { kind: "person", author: f.actor.personId } });
    await store(f, { text: "an outsider's", actor, stamp: { kind: "person", author: outsider.actor.personId } });
    await store(f, { text: "a built-in name's", actor, stamp: { kind: "person", author: "constructor" } });
    expect(await seen(f, f.token)).toEqual(["a member's"]);
  });
  it("does not admit an execution of another Workspace of the same Organization", async () => {
    const f = await queryExecutionFixture();
    const other = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const elsewhere = await cloneExecution(f, { workspaceId: "id" in other ? other.id : "" });
    const result = await f.org.authorizeChannelRead(
      authorInput(f, f.actor, [
        { kind: "execution", executionId: elsewhere, agentId: f.targetId },
        { kind: "execution", executionId: f.executionId, agentId: f.targetId },
      ]),
    );
    expect(result).toMatchObject({ ok: true, value: { authors: [1] } });
  });

  it("omits a stamp whose kind does not match the Event's author", async () => {
    const f = await queryExecutionFixture();
    const alice = { kind: "person", person: "alice" };
    const asPerson = { kind: "person", author: f.actor.personId };
    await store(f, { text: "right", actor: alice, stamp: asPerson });
    await store(f, { text: "agent's, with a Person's stamp", stamp: asPerson });
    await store(f, { text: "GitHub's, with a Person's stamp", actor: { kind: "github" }, stamp: asPerson });
    await store(f, {
      text: "Person's, with an agent's stamp",
      actor: alice,
      stamp: { kind: "execution", author: f.executionId },
    });
    await store(f, { text: "of an unknown kind", stamp: { kind: "agent", author: f.executionId } });
    expect(await seen(f, f.token)).toEqual(["right"]);
  });

  it("omits a Person's Update after a relink to a second Workspace of the same Organization, and shows it again after a relink to the first", async () => {
    const f = await queryExecutionFixture();
    await storeBinding(f);
    const second = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const secondId = "id" in second ? second.id : "";
    const bob = await member(f);
    await place(f, bob, "viewer", "active", secondId);
    await post(f, f.token, { text: "said in the first" });
    let generation = 1;
    // The Channel's own link steps. The Organization's side is its finished record of them.
    const relink = async (from: string, to: string) => {
      await insideFrames(f, (object) => {
        for (const [workspace, unlink] of [
          [from, true],
          [to, false],
        ] as const) {
          const operation = crypto.randomUUID();
          expect(object.prepareBinding(workspace, operation, generation, unlink)).toBe(true);
          expect(object.finishBinding(workspace, operation, ++generation, unlink)).toBe(true);
        }
      });
      await runInDurableObject(f.org, (_object, state) => {
        const { sql } = state.storage;
        const aggregate = JSON.parse(sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body);
        delete aggregate.workspaces[from].channel;
        aggregate.workspaces[to].channel = f.repo;
        sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        const id = crypto.randomUUID();
        sql.exec(
          "INSERT INTO binding_operations VALUES(?,?,?)",
          id,
          id,
          JSON.stringify({
            id,
            actor: f.actor,
            workspaceId: to,
            repo: f.repo,
            mode: "bind",
            phase: "done",
            generation: generation - 1,
            key: id,
          }),
        );
      });
    };
    expect(await seen(f, bob.token)).toEqual(["said in the first"]);
    await relink(f.workspaceId, secondId);
    await post(f, f.token, { text: "said in the second" });
    for (const reader of [f.token, bob.token]) expect(await seen(f, reader)).toEqual(["said in the second"]);
    await relink(secondId, f.workspaceId);
    for (const reader of [f.token, bob.token]) expect(await seen(f, reader)).toEqual(["said in the first"]);
  });

  it("answers a uniform 404 for every reader denial", async () => {
    const f = await queryExecutionFixture();
    const scenario = await run(f, { session: "scenario", actions: ["task.read", "channel.update.write"] });
    const revoked = await run(f, { session: "revoked" });
    const expired = await run(f, { session: "expired" });
    const event = await post(f, f.token, { text: "not for them" });
    const own = await post(f, scenario.token, { text: "its own words" });
    await identity(f, { kind: "execution.revoke", executionId: revoked.executionId });
    await runInDurableObject(f.org, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE execution_credentials SET body=json_set(body,'$.expiresAt',0) WHERE json_extract(body,'$.executionId')=?",
        expired.executionId,
      );
    });
    const nonmember = await nativeIdentity("5001", "dave");
    const otherOrganization = await nativeIdentity("5002", "erin");
    await env.ORGANIZATION.getByName(crypto.randomUUID()).initialize(
      crypto.randomUUID(),
      "Other",
      otherOrganization.actor,
      "init",
    );
    const elsewhere = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const otherWorkspace = await person(f, "5003", "frank");
    await place(f, otherWorkspace, "manager", "active", "id" in elsewhere ? elsewhere.id : "");
    const administrator = await person(f, "5004", "grace");
    await organization(f, {
      kind: "organization.member",
      personId: administrator.actor.personId,
      role: "admin",
      status: "active",
    });
    const queries = ["source=stored&tail=10", "after=0", `ids=${event.id},${own.id}`, "task=7"];
    const denied = async (token: string, who: string) => {
      for (const query of queries) {
        const response = await call(f, token, `/api/events?${query}`);
        expect(response.status, `${who} ${query}`).toBe(404);
        expect(await response.json(), `${who} ${query}`).toEqual(DENIED);
      }
    };
    expect(await seen(f, f.token)).toEqual(["not for them", "its own words"]);
    for (const [who, { token }] of Object.entries({
      nonmember,
      otherOrganization,
      otherWorkspace,
      administrator,
      revoked,
      expired,
      scenario,
    }))
      await denied(token, who);
    for (const part of [{ generation: 2 }, { workspace: "id" in elsewhere ? elsewhere.id : "" }]) {
      const binding = await insideFrames(f, (object) => {
        const before = object.bindingState();
        Object.assign(object, { binding: { ...before, ...part } });
        return before;
      });
      await denied(f.token, JSON.stringify(Object.keys(part)));
      await insideFrames(f, (object) => void Object.assign(object, { binding }));
    }
  });

  it("shows an addressed Update with its addressees to every reader, by a Person and by an agent, in history and summary, and hides an old one", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const other = await run(f, { session: "other" });
    await post(f, f.token, { text: "from a Person", to: [f.targetId, other.agent] });
    await post(f, f.credential, { text: "from an agent", to: [other.agent] });
    await store(f, { text: "an old one", to: [other.agent] });
    for (const reader of [f.token, bob.token, f.credential, other.token]) {
      expect(updates(await page(f, reader)).map((event) => event.payload)).toEqual([
        { text: "from a Person", to: [f.targetId, other.agent] },
        { text: "from an agent", to: [other.agent] },
      ]);
      expect((await summary(f, reader)).updates).toEqual([
        { seq: expect.any(Number), at: expect.any(String), text: "from an agent", to: [other.agent] },
      ]);
    }
  });

  it("leaves presence, wakes and memory notes of an ended execution as they were", async () => {
    const f = await queryExecutionFixture();
    const stamp = { kind: "execution", author: f.executionId };
    const note = await call(f, f.credential, "/api/memory", { text: "a note", tags: ["decision"] });
    expect(note.status).toBe(201);
    // A stamp must not matter here either: no such Event gets one.
    const presence = await store(f, { text: "", type: "presence", payload: { presence: "live" }, stamp });
    const payload = { verdicts: [], events: [], directives: [] };
    const wake = await store(f, { text: "", type: "wake", payload, stamp });
    const plain = await store(f, { text: "", type: "wake", payload });
    const ids = `ids=${presence},${wake},${plain}`;
    const notes = async () =>
      (await (await call(f, f.token, "/api/memory")).json<{ notes: { text: string }[] }>()).notes.map(
        (row) => row.text,
      );
    expect((await page(f, f.token, ids)).events.map((event) => event.type)).toEqual(["presence", "wake", "wake"]);
    expect((await page(f, f.token, "type=wake")).events).toHaveLength(2);
    expect((await summary(f, f.token)).notes.map((row) => row.text)).toEqual(["a note"]);
    expect(await notes()).toEqual(["a note"]);
    await end(f, first(f));
    expect((await page(f, f.token, ids)).events).toEqual([]);
    expect((await page(f, f.token, "type=wake")).events).toEqual([]);
    expect(await notes()).toEqual([]);
    await run(f, { principalId: f.principalId });
    expect((await page(f, f.token, ids)).events).toEqual([]);
    expect((await summary(f, f.token)).notes).toEqual([]);
  });

  describe("hides an agent's Updates only once the agent is revoked for good", () => {
    const readable: Record<string, (f: Fixture, agent: Run, owner: Human) => Promise<unknown>> = {
      "its run ended": (f, agent, owner) => end(f, agent, owner.token),
      "its run was revoked": (f, agent) => identity(f, { kind: "execution.revoke", executionId: agent.executionId }),
      "its grant was revoked during the run": (f, { principalId }) =>
        identity(f, { kind: "grant.revoke", principalId, workspaceId: f.workspaceId }),
      "its grant was revoked after the run": async (f, agent, owner) => {
        await end(f, agent, owner.token);
        await identity(f, { kind: "grant.revoke", principalId: agent.principalId, workspaceId: f.workspaceId });
      },
      "its grant ran out": (f, { principalId }) =>
        runInDurableObject(f.org, (_object, state) => {
          const changed = state.storage.sql.exec(
            "UPDATE grants SET body=json_set(body,'$.expiresAt',1) WHERE json_extract(body,'$.principalId')=? RETURNING id",
            principalId,
          );
          expect(changed.toArray()).toHaveLength(1);
        }),
      "it was disabled": (f, { principalId }) =>
        identity(f, { kind: "principal.update", principalId, displayName: "Update writer", status: "disabled" }),
      "its owner left the Workspace": (f, _agent, owner) => place(f, owner, "manager", "revoked"),
      "its owner left the Organization": (f, _agent, owner) =>
        organization(f, {
          kind: "organization.member",
          personId: owner.actor.personId,
          role: "member",
          status: "revoked",
        }),
    };
    it.each(Object.keys(readable))("still shows them after %s, and not after that", async (what) => {
      const f = await queryExecutionFixture();
      const bob = await member(f);
      const owner = await member(f, "manager", "carol");
      const agent = await run(f, { login: "carol", owner: owner.actor });
      const event = await post(f, agent.token, { text: "the agent's words" });
      const queries = [undefined, `ids=${event.id}`, `source=stored&agent=${encodeURIComponent(agent.agent)}`];
      await readable[what]?.(f, agent, owner);
      const readers = [f.token, bob.token, f.credential];
      for (const reader of readers)
        for (const query of queries) expect(await seen(f, reader, query), query).toEqual(["the agent's words"]);
      // The Organization's owner manages every agent, also one whose own owner has left.
      await revokeForGood(f, agent);
      for (const reader of readers)
        for (const query of queries) expect(await seen(f, reader, query), query).toEqual([]);
    });
  });

  it("keeps a Person's Update after they leave the Workspace, and after they leave the Organization", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const carol = await member(f, "contributor", "carol");
    await post(f, carol.token, { text: "carol's words" });
    expect(await seen(f, carol.token)).toEqual(["carol's words"]);
    await place(f, carol, "contributor", "revoked");
    expect(await seen(f, bob.token)).toEqual(["carol's words"]);
    await organization(f, {
      kind: "organization.member",
      personId: carol.actor.personId,
      role: "member",
      status: "revoked",
    });
    const said = updates(await page(f, bob.token));
    expect(said.map((event) => event.actor)).toEqual([{ kind: "person", personId: carol.actor.personId }]);
    expect((await call(f, carol.token, "/api/events?tail=10")).status).toBe(404);
  });

  it("pages past hidden rows with a correct cursor", async () => {
    const f = await queryExecutionFixture();
    const hidden = async () => {
      await store(f, { text: "hidden", actor: { kind: "person", person: "alice" } });
      await store(f, { text: "hidden", stamp: { kind: "execution", author: "unknown" } });
    };
    await hidden();
    const { seq } = await post(f, f.token, { text: "one" });
    await hidden();
    await post(f, f.credential, { text: "two" });
    await hidden();
    await post(f, f.token, { text: "three" });
    await hidden();
    const read: [string[], boolean | undefined][] = [];
    let cursor = "";
    for (let pages = 0; pages < 4; pages++) {
      const result = await page(f, f.credential, `source=stored&tail=1${cursor && `&cursor=${cursor}`}`);
      read.push([texts(result), result.more]);
      cursor = String(result.cursor);
    }
    expect(read).toEqual([
      [["three"], true],
      [["two"], true],
      [["one"], true],
      // The presence Event of the fixture's own agent.
      [[], false],
    ]);
    const forward = await page(f, f.credential, `after=${seq - 1}&limit=2`);
    expect(texts(forward)).toEqual(["one", "two"]);
    expect(forward.cursor).toBe(forward.events.at(-1)?.seq);
    expect(await seen(f, f.credential, `after=${forward.cursor}&limit=2`)).toEqual(["three"]);
  });

  it("leaves an earlier principal's Updates out of the summary, and shows them in history", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.credential, { text: "the first agent's" });
    await end(f, first(f));
    const second = await run(f);
    expect(second.agent).toBe(f.targetId);
    expect(second.principalId).not.toBe(f.principalId);
    await post(f, second.token, { text: "the second agent's" });
    expect((await summary(f, f.token)).updates.map((update) => update.text)).toEqual(["the second agent's"]);
    expect(await seen(f, f.token)).toEqual(["the first agent's", "the second agent's"]);
  });

  it("answers 404 for the ended agent's summary, and finds its Updates with the agent filter", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.token, { text: "a Person's" });
    await post(f, f.credential, { text: "the agent's" });
    await end(f, first(f));
    const response = await call(f, f.token, summaryPath(f.targetId));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
    expect(await seen(f, f.token, `source=stored&agent=${encodeURIComponent(f.targetId)}`)).toEqual(["the agent's"]);
  });

  it("shows an Update from before a member joined", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.token, { text: "said earlier" });
    const bob = await member(f);
    expect(await seen(f, bob.token)).toEqual(["said earlier"]);
  });
});

describe("the stamp, and failure", () => {
  it("withholds the whole page when the reader is revoked before release", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    await post(f, f.token, { text: "withheld-marker" });
    const response = await atRelease(
      f,
      () => call(f, bob.token, "/api/events?tail=10"),
      () => place(f, bob, "viewer", "revoked"),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
  });

  it.each(["at once", "when asked about the authors", "at release"])(
    "answers 503 without content when the Organization is unreachable %s",
    async (when) => {
      const f = await queryExecutionFixture();
      await post(f, f.token, { text: "unreachable-marker" });
      await intercept(f, ({ authors }) => {
        if (when === "at once" || (authors && authors.all === (when === "at release"))) throw new Error("unreachable");
      });
      const response = await call(f, f.token, "/api/events?tail=10");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, reason: "authority_unavailable" });
    },
  );

  it.each([
    ["the stamp cannot be stored", "managed_update_sources"],
    ["the last step of the commit fails", "alarm_deadlines"],
  ])("stores the Update and its stamp together or not at all: %s", async (_what, table) => {
    const f = await queryExecutionFixture();
    const before = await insideFrames(f, (_object, state) => {
      new ManagedUpdateSources(state.storage.sql);
      state.storage.sql.exec(
        `CREATE TRIGGER fail_commit BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'no room'); END`,
      );
      return rows(state, "events");
    });
    for (const token of [f.token, f.credential]) {
      const response = await call(f, token, "/api/updates", { text: "not stored" });
      expect(response.status).toBe(503);
    }
    await insideFrames(f, (_object, state) => {
      expect(rows(state, "events")).toEqual(before);
      expect(rows(state, "managed_update_sources")).toEqual([]);
      state.storage.sql.exec("DROP TRIGGER fail_commit");
    });
    const { id } = await post(f, f.token, { text: "stored" });
    expect((await stamps(f)).map((row) => row.event)).toEqual([id]);
  });

  it("keeps the stamp across a policy change", async () => {
    const f = await queryExecutionFixture();
    await post(f, f.token, { text: "a Person's", to: [f.targetId] });
    await post(f, f.credential, { text: "an agent's" });
    const before = await stamps(f);
    expect(before).toHaveLength(2);
    const bob = await member(f);
    const revision = (await f.org.metadata(f.actor))?.policyRevision ?? 0;
    await insideFrames(f, (object, state) => {
      object.invalidateManagedPolicy(f.workspaceId, revision);
      // The change did clear what lasts only until one.
      expect(rows(state, "managed_effect_provenance")).toEqual([]);
    });
    expect(await stamps(f)).toEqual(before);
    expect(await seen(f, bob.token)).toEqual(["a Person's", "an agent's"]);
  });

  it("creates no table on an unlinked Channel or on a managed read", async () => {
    const legacy = env.CHANNEL.getByName("shlok1806/switchboard");
    await runInDurableObject(legacy, async (object, state) => {
      expect(await object.postUpdate({ person: "alice" }, "unlinked")).toMatchObject({ ok: true });
      expect(tables(state)).not.toContain("managed_update_sources");
    });
    const f = await queryExecutionFixture();
    await store(f, { text: "old" });
    expect(await seen(f, f.token)).toEqual(["old"]);
    expect(await seen(f, f.token, "task=7")).toEqual([]);
    expect((await summary(f, f.token)).updates).toHaveLength(1);
    await insideFrames(f, (_object, state) => expect(tables(state)).not.toContain("managed_update_sources"));
    await post(f, f.token, { text: "new" });
    await insideFrames(f, (_object, state) => expect(tables(state)).toContain("managed_update_sources"));
  });

  it("stores no login, credential or text in the stamp", async () => {
    const f = await queryExecutionFixture();
    const byPerson = await post(f, f.token, { text: "text-marker", task: 7 });
    const byAgent = await post(f, f.credential, { text: "text-marker" });
    const stored = await stamps(f);
    // Exactly these columns: nothing else can be in it.
    expect(stored).toEqual([
      { event: byPerson.id, workspace: f.workspaceId, kind: "person", author: f.actor.personId },
      { event: byAgent.id, workspace: f.workspaceId, kind: "execution", author: f.executionId },
    ]);
    for (const secret of ["alice", "text-marker", f.token, f.credential, f.actor.githubId])
      expect(JSON.stringify(stored.map(({ kind, author }) => [kind, author]))).not.toContain(secret);
  });

  it("the author check itself refuses a reader without the right", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const elsewhere = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const nonmember = await nativeIdentity("6001", "dave");
    const otherWorkspace = await person(f, "6002", "erin");
    await place(f, otherWorkspace, "manager", "active", "id" in elsewhere ? elsewhere.id : "");
    const administrator = await person(f, "6003", "frank");
    await organization(f, {
      kind: "organization.member",
      personId: administrator.actor.personId,
      role: "admin",
      status: "active",
    });
    const writer = await run(f, {
      session: "writer",
      actions: ["channel.history.read", "agent.view", "channel.update.write"],
    });
    const list: UpdateAuthor[] = [
      { kind: "person", personId: f.actor.personId },
      { kind: "execution", executionId: f.executionId, agentId: f.targetId },
    ];
    for (const actor of [bob.actor, { token: f.credential }])
      expect(await f.org.authorizeChannelRead(authorInput(f, actor, list))).toMatchObject({
        ok: true,
        value: { authors: [0, 1] },
      });
    const refused: [string, ChannelAuthorization][] = [
      ["nonmember", authorInput(f, nonmember.actor, list)],
      ["member of another Workspace", authorInput(f, otherWorkspace.actor, list)],
      ["outside administrator", authorInput(f, administrator.actor, list)],
      ["agent without channel.update.read", authorInput(f, { token: writer.token }, list)],
      ["wrong generation", { ...authorInput(f, bob.actor, list), generation: 2 }],
    ];
    for (const [who, input] of refused) {
      const result = await f.org.authorizeChannelRead(input);
      expect(result.ok, who).toBe(false);
      expect(JSON.stringify(result), who).not.toContain("authors");
    }
  });

  it("refuses a release list with one hidden author", async () => {
    const f = await queryExecutionFixture();
    const other = await run(f, { session: "other" });
    await post(f, f.token, { text: "hidden-marker one" });
    await post(f, other.token, { text: "hidden-marker two" });
    const response = await atRelease(
      f,
      () => call(f, f.token, "/api/events?tail=10"),
      // With no new policy revision, so nothing but the author check can notice.
      () => rewrite(f, "principals", other.principalId, "revoked"),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
    expect(await seen(f, f.token)).toEqual(["hidden-marker one"]);
  });

  it("refuses an author list that is empty, over 1,001 entries, malformed, or sent with another action, operation or target", async () => {
    const f = await queryExecutionFixture();
    const author: UpdateAuthor = { kind: "person", personId: f.actor.personId };
    const input = authorInput(f, f.actor, [author]);
    const many = (length: number) => Array.from({ length }, () => author);
    const ask = (part: object) => f.org.authorizeChannelRead({ ...input, ...part } as ChannelAuthorization);
    const listed = (list: unknown) => ask({ authors: { list, all: false } });
    expect(await listed(many(1))).toMatchObject({ ok: true, value: { authors: [0] } });
    expect(await listed(many(1001))).toMatchObject({ ok: true });
    const refused: Record<string, () => ReturnType<typeof ask>> = {
      "an empty list": () => listed([]),
      "1,002 entries": () => listed(many(1002)),
      "no list": () => ask({ authors: undefined }),
      "a list that is no list": () => listed({ length: 1, 0: author }),
      "an empty entry": () => listed([author, null]),
      "an unknown kind": () => listed([{ ...author, kind: "github" }]),
      "a Person without an ID": () => listed([{ kind: "person" }]),
      "an execution without an Agent ID": () => listed([{ kind: "execution", executionId: f.executionId }]),
      "an execution without an ID": () => listed([{ kind: "execution", agentId: f.targetId }]),
      "an ID that is no text": () => listed([{ kind: "person", personId: 7 }]),
      "no word on whether all are needed": () => ask({ authors: { list: [author] } }),
      "another action": () => ask({ action: "channel.history.read" }),
      "another operation": () => ask({ resource: { ...input.resource, operation: "history.read" } }),
      "another target": () => ask({ resource: { ...input.resource, targetId: "events" } }),
    };
    for (const [what, refuse] of Object.entries(refused)) {
      const result = await refuse();
      expect(result, what).toEqual({ ok: false, status: 403, reason: "invalid_authors", policyRevision: 0 });
    }
  });

  it("writes one merged audit row for hidden authors, with a count, and none for a page without any", async () => {
    // One minute for all of it: denials are merged by the minute.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const f = await queryExecutionFixture();
    const other = await run(f, { session: "other" });
    await post(f, f.token, { text: "shown" });
    await post(f, other.token, { text: "hidden" });
    expect(await seen(f, f.credential)).toEqual(["shown", "hidden"]);
    expect(await audits(f, "author_hidden")).toEqual([]);
    await revokeForGood(f, other);
    for (let reads = 0; reads < 3; reads++) expect(await seen(f, f.credential)).toEqual(["shown"]);
    const written = await audits(f, "author_hidden");
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      count: 3,
      decision: "deny",
      action: "channel.update.read",
      actor: { kind: "execution", executionId: f.executionId },
      resource: { id: f.workspaceId, channel: f.repo, targetId: "authors", operation: "history.authors" },
    });
    // It says that an author was hidden, not which one.
    for (const hidden of [other.agent, other.executionId, other.principalId])
      expect(JSON.stringify(written)).not.toContain(hidden);
  });

  it("writes one audit row, counted once, when a release list is refused", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const f = await queryExecutionFixture();
    const other = await run(f, { session: "other" });
    await post(f, other.token, { text: "refused at release" });
    const denials = () =>
      runInDurableObject(f.org, (_object, state) =>
        state.storage.sql
          .exec<{ reason: string; count: number }>(
            "SELECT json_extract(body,'$.reason') AS reason,count FROM audit WHERE json_extract(body,'$.decision')='deny'",
          )
          .toArray(),
      );
    const before = await denials();
    const response = await atRelease(
      f,
      () => call(f, f.token, "/api/events?tail=10"),
      () => rewrite(f, "principals", other.principalId, "revoked"),
    );
    expect(response.status).toBe(404);
    expect(await denials()).toEqual([...before, { reason: "author_hidden", count: 1 }]);
  });
});

describe("the prepared queries that read the history", () => {
  // While an index is still to be built the Channel's SQL hides nothing, so the comparison of Workspaces is
  // the only thing that hides the wrong stamp. The agent it names is running: without a stamp it would show.
  it.each<[string, HistoryIndex[]]>([
    ["built", []],
    ["still to be built", ["events_said"]],
  ])(
    "V1 `prepareManagedQuery` hides an author who is gone for good and a stamp from another Workspace, with the index %s",
    async (_index, names) => {
      const f = await queryExecutionFixture();
      const gone = await run(f, { session: "gone" });
      await post(f, f.token, { text: "a Person's" });
      await post(f, f.credential, { text: "a running agent's" });
      await post(f, gone.token, { text: "by an agent revoked for good" });
      const workspace = `${f.organizationId}:${crypto.randomUUID()}`;
      await store(f, {
        text: "stamped in another Workspace",
        stamp: { workspace, kind: "execution", author: f.executionId },
      });
      await revokeForGood(f, gone);
      await pending(f, names);
      const tasks = { list: async () => ({ ok: true, value: [] }) };
      await insideFrames(f, (object) => void Object.assign(object, { tasks }));
      for (const id of ["connector.channel", "stream.event", "stream.backlog"] as const) {
        const response = await f.channel.prepareManagedQuery(f.repo, {
          id,
          actor: { token: f.credential },
          generation: 1,
        });
        expect(response.status, id).toBe(200);
        const said = updates(await response.json<Page>());
        expect(
          said.map((event) => [event.actor, event.payload]),
          id,
        ).toEqual([
          [{ kind: "person", personId: f.actor.personId }, { text: "a Person's" }],
          [{ kind: "agent", agentId: f.targetId }, { text: "a running agent's" }],
        ]);
      }
    },
  );
});

describe("which Task an Update is about", () => {
  it("shows the Task number to a reader who may read Tasks, in plain, ids, tail and agent reads", async () => {
    const f = await queryExecutionFixture();
    const bob = await member(f);
    const byPerson = await post(f, f.token, { text: "a Person on 7", task: 7 });
    const byAgent = await post(f, f.credential, { text: "an agent on 7", task: 7 });
    await post(f, f.token, { text: "on 8", task: 8 });
    await post(f, f.token, { text: "on none" });
    const numbers = async (reader: string, query: string) =>
      updates(await page(f, reader, query)).map((event) => event.task);
    for (const reader of [f.token, bob.token, f.credential]) {
      expect(await numbers(reader, "after=0")).toEqual([7, 7, 8, undefined]);
      expect(await numbers(reader, `ids=${byPerson.id},${byAgent.id}`)).toEqual([7, 7]);
      expect(await numbers(reader, "source=stored&tail=3")).toEqual([7, 8, undefined]);
      expect(await numbers(reader, `agent=${encodeURIComponent(f.targetId)}`)).toEqual([7]);
      for (const source of ["stored", "merged"])
        expect(await seen(f, reader, `source=${source}&task=7`)).toEqual(["a Person on 7", "an agent on 7"]);
    }
  });

  it("gives a reader without task.read the Update with exactly the fields of one that names no Task", async () => {
    const f = await queryExecutionFixture();
    const reader = await run(f, { session: "reader", actions: NO_TASKS });
    const named = await post(f, f.token, { text: "same", task: 7 });
    const plain = await post(f, f.token, { text: "same" });
    for (const query of ["after=0", "source=stored&tail=10", `ids=${named.id},${plain.id}`]) {
      const events = updates(await page(f, reader.token, query));
      const expected = {
        actor: { kind: "person", personId: f.actor.personId },
        type: "update",
        payload: { text: "same" },
      };
      expect(events).toEqual([
        { ...expected, id: named.id, seq: named.seq, at: named.at },
        { ...expected, id: plain.id, seq: plain.seq, at: plain.at },
      ]);
      expect(Object.keys(events[0] ?? {})).toEqual(Object.keys(events[1] ?? {}));
    }
  });

  it("answers every Task filter alike to a reader without task.read", async () => {
    const f = await queryExecutionFixture();
    const reader = await run(f, { session: "reader", actions: NO_TASKS });
    await post(f, f.token, { text: "a Person's", task: 7 });
    await post(f, f.credential, { text: "an agent's", task: 7 });
    await store(f, { text: "an old one", task: 7 });
    const payload = { verdicts: [], events: [], directives: [] };
    const { seq } = await post(f, f.token, { text: "on none" });
    await store(f, { text: "", type: "wake", task: 7, payload });
    const others = [
      "",
      "&tail=5",
      `&before=${seq}`,
      "&after=0",
      `&agent=${encodeURIComponent(f.targetId)}`,
      "&source=stored",
      "&source=merged",
      "&source=local",
      "&source=stored&tail=1",
    ];
    for (const other of others) {
      const bodies = [];
      for (const number of [7, 999]) {
        const response = await call(f, reader.token, `/api/events?task=${number}${other}`);
        expect(response.status, other).toBe(200);
        bodies.push(await response.text());
      }
      expect(bodies[0], other).toBe(bodies[1]);
      expect(JSON.parse(bodies[0] ?? ""), other).toMatchObject({ events: [], cursor: null });
    }
    // Someone who may read Tasks does find them.
    expect(await seen(f, f.credential, "task=7")).toEqual(["a Person's", "an agent's", "an old one"]);
  });

  it("still returns an old Update of an active agent under the Task filter to a reader who may read Tasks, without a number", async () => {
    const f = await queryExecutionFixture();
    const id = await store(f, { text: "old", task: 7 });
    await store(f, { text: "old, addressed", task: 7, to: [f.targetId] });
    await store(f, { text: "old, a Person's", task: 7, actor: { kind: "person", person: "alice" } });
    const { events } = await page(f, f.token, "source=stored&task=7");
    expect(events).toEqual([
      {
        id,
        seq: expect.any(Number),
        at: expect.any(String),
        actor: { kind: "agent", agentId: f.targetId },
        type: "update",
        payload: { text: "old" },
      },
    ]);
  });
});

// A stub from here on: the number and the order of the questions, and refusals that the real
// Organization gives only together with others.

interface Asked {
  events: number;
  asked: ChannelAuthorization[];
}
/** A Channel over fixed rows, whose Organization is `answer`: false refuses. */
function stub(
  stored: { task?: number; author: UpdateAuthor }[],
  answer: (input: ChannelAuthorization, times: number) => boolean = () => true,
) {
  const organizationId = crypto.randomUUID();
  const workspace = `${organizationId}:${crypto.randomUUID()}`;
  const repo = "shlok1806/other";
  const channel = bareChannel({ version: 1, state: "linked", workspace, generation: 1, operation: "binding" });
  const log: Asked = { events: 0, asked: [] };
  const table = stored.map(({ task, author }, index) => ({
    id: `event-${index + 1}`,
    seq: index + 1,
    at: "2026-12-29T00:00:00.000Z",
    type: "update",
    actor: JSON.stringify(
      author.kind === "person" ? { kind: "person", person: "alice" } : { kind: "agent", agentId: author.agentId },
    ),
    payload: JSON.stringify({ text: `words ${index + 1}` }),
    capture: null,
    turn: null,
    task: task ?? null,
    author,
  }));
  const exec = (sql: string, ...args: unknown[]) => {
    if (sql.includes("managed_update_sources")) {
      const ids = new Set(JSON.parse(String(args[0])) as string[]);
      return {
        toArray: () =>
          table
            .filter((row) => ids.has(row.id))
            .map(({ id, author }) => ({
              event: id,
              workspace,
              kind: author.kind,
              author: author.kind === "person" ? author.personId : author.executionId,
            })),
      };
    }
    if (sql.includes("managed_") || sql.includes("m1_agent_executions")) return { toArray: () => [] };
    log.events++;
    const backward = sql.includes("seq <");
    const found = table
      .filter((row) => (backward ? row.seq < Number(args[0]) : row.seq > Number(args[0])))
      .sort((a, b) => (backward ? b.seq - a.seq : a.seq - b.seq))
      .slice(0, Number(args[1]));
    return { toArray: () => found };
  };
  const authorizeChannelRead = async (input: ChannelAuthorization) => {
    const { operation, targetId } = input.resource;
    log.asked.push(input);
    const times = log.asked.filter(
      ({ action, resource }) =>
        action === input.action && resource.operation === operation && resource.targetId === targetId,
    ).length;
    return answer(input, times)
      ? {
          ok: true,
          policyRevision: 1,
          value: {
            deadline: Date.now() + 60_000,
            ...(input.authors ? { authors: input.authors.list.map((_, position) => position) } : {}),
          },
        }
      : { ok: false, status: 403, reason: "refused", policyRevision: 1 };
  };
  Object.assign(channel, {
    ctx: { id: env.CHANNEL.idFromName(repo), storage: { sql: { exec } } },
    env: { CHANNEL: env.CHANNEL, ORGANIZATION: { getByName: () => ({ authorizeChannelRead }) } },
  });
  const read = (query: string) =>
    channel.managedRequest(
      new Request(`${M1_ORIGIN}/r/${repo}/api/events?${query}`, { headers: { Authorization: "Bearer m1.stub" } }),
      repo,
    );
  return { ...log, log, read };
}
/** The author numbered `index` of `count`: Persons and agents by turns. */
const author = (index: number, count: number): UpdateAuthor => {
  const number = index % count;
  return number % 2
    ? { kind: "person", personId: `person-${number}` }
    : { kind: "execution", executionId: `execution-${number}`, agentId: `alice/codex/${number}` };
};
const asks = (log: Asked, operation: string) => log.asked.filter((input) => input.resource.operation === operation);

describe("what a page asks the Organization", () => {
  it("makes the same 8 checks for 3 authors and for 300, and 10 when an Update names a Task", async () => {
    for (const authors of [3, 300])
      for (const task of [undefined, 7]) {
        const stored = Array.from({ length: 1000 }, (_, index) => ({
          author: author(index, authors),
          ...(index === 500 && task ? { task } : {}),
        }));
        const { read, log } = stub(stored);
        const response = await read("source=stored&tail=1000");
        expect(response.status).toBe(200);
        expect((await response.json<Page>()).events).toHaveLength(1000);
        expect(log.asked, `${authors} authors, Task ${task}`).toHaveLength(task ? 10 : 8);
        expect(asks(log, "history.authors").map((input) => input.authors?.list.length)).toEqual([authors, authors]);
      }
  });

  it("asks about every author on the page again at release, and withholds the page when that is refused", async () => {
    const stored = [0, 1, 2, 3].map((index) => ({ author: author(index, 4) }));
    const allowed = stub(stored);
    expect((await allowed.read("source=stored&tail=10")).status).toBe(200);
    const [asked, again] = asks(allowed.log, "history.authors");
    expect(asked?.authors?.all).toBe(false);
    expect(again?.authors?.all).toBe(true);
    const sorted = (list?: readonly UpdateAuthor[]) => list?.map((entry) => JSON.stringify(entry)).sort();
    expect(sorted(again?.authors?.list)).toEqual(sorted(stored.map((row) => row.author)));
    const refused = stub(stored, (input) => !input.authors?.all);
    const response = await refused.read("source=stored&tail=10");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
  });

  it("asks for task.read before reading any Event when filtering by Task", async () => {
    const stored = [{ author: author(0, 1), task: 7 }];
    const refused = stub(stored, (input) => input.action !== "task.read");
    const response = await refused.read("source=stored&task=7");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ events: [], cursor: null, more: false });
    expect(asks(refused.log, "history.task")).toHaveLength(1);
    expect(refused.log.events).toBe(0);
    const allowed = stub(stored);
    expect((await (await allowed.read("source=stored&task=7")).json<Page>()).events).toHaveLength(1);
    expect(allowed.log.events).toBeGreaterThan(0);
  });

  it.each([
    ["shows a Task number", "source=stored&tail=10", 1],
    ["filtered by Task and matched nothing", "source=stored&task=999", 0],
  ])("withholds the page when task.read is refused at release: one that %s", async (_what, query, events) => {
    const stored = [{ author: author(0, 1), task: 7 }];
    const allowed = stub(stored);
    expect((await (await allowed.read(query)).json<Page>()).events).toHaveLength(events);
    expect(asks(allowed.log, "history.task")).toHaveLength(2);
    const refused = stub(stored, (input, times) => input.action !== "task.read" || times === 1);
    const response = await refused.read(query);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(DENIED);
  });

  it("drops the whole Update from the summary when task.read is refused for its Task", async () => {
    const organizationId = crypto.randomUUID();
    const workspaceId = `${organizationId}:${crypto.randomUUID()}`;
    const target = "alice/codex/session" as AgentId;
    const at = "2026-12-29T00:00:00.000Z";
    const update = (seq: number, id: string, task: number | null) => ({
      seq,
      id,
      at,
      type: "update",
      actor: { kind: "agent", agentId: target },
      payload: { text: id },
      ...(task === null ? {} : { task }),
    });
    const stored = [
      update(1, "new on 7", 7),
      update(2, "old on 7", 7),
      update(3, "new on 8", 8),
      update(4, "old on 8", 8),
      update(5, "new on none", null),
    ];
    const input: ChannelAuthorization = {
      actor: { token: "m1.stub" },
      action: "agent.view",
      generation: 1,
      requestId: "summary",
      targetExecutionId: "execution",
      resource: {
        kind: "workspace",
        organizationId,
        id: workspaceId,
        channel: "shlok1806/other",
        targetId: target,
        operation: "agent.summary",
      },
    };
    const exec = (sql: string, ...args: unknown[]) => ({
      toArray: () => {
        if (sql.includes("managed_update_sources"))
          return stored
            .filter((event) => event.id.startsWith("new"))
            .map((event) => ({ event: event.id, workspace: workspaceId, kind: "execution", author: "execution" }));
        if (sql.includes("FROM agents")) return args[2] === "" ? [{ id: target }] : [];
        if (sql.includes("FROM events"))
          return stored
            .filter((event) => event.type === args[0] && event.seq < Number(args[1]))
            .sort((a, b) => b.seq - a.seq);
        return [];
      },
    });
    const read = async (refused: string | null) => {
      const { constituents, assemble } = managedSummary({
        sql: { exec } as unknown as SqlStorage,
        input,
        event: (row) => row as ChannelEvent,
        agent: () => ({ id: target, cli: "codex", presence: "live", startedAt: at, lastSeenAt: at }) as never,
        association: () => ({ active: 1, executionId: "execution" }),
        pin: () => {},
      });
      const result = await runManagedQuery(
        createManagedQuery({
          scope: {
            id: "summary",
            authorization: input,
            binding: { organizationId, workspaceId, channel: "shlok1806/other", generation: 1, operation: "binding" },
          },
          constituents,
          assemble,
        }),
        {
          check: async (check) =>
            check.resource.operation === "summary.task" && check.resource.targetId === refused
              ? { ok: false, status: 403, reason: "refused", policyRevision: 1 }
              : {
                  ok: true,
                  policyRevision: 1,
                  value: {
                    deadline: Date.now() + 60_000,
                    target: { principalId: "principal", executionId: "execution", ownerPersonId: "owner" },
                    authors: check.authors?.list.map((_, position) => position),
                  } as never,
                },
        },
        { bindingCurrent: () => true, revisionFloor: () => 0, now: () => Date.now() },
      );
      if (!result.ok) throw new Error(result.error.reason);
      return result.envelope.value.updates;
    };
    expect(await read(null)).toEqual([
      { seq: 5, at, text: "new on none" },
      { seq: 4, at, text: "old on 8", task: 8 },
      { seq: 3, at, text: "new on 8", task: 8 },
      { seq: 2, at, text: "old on 7", task: 7 },
      { seq: 1, at, text: "new on 7", task: 7 },
    ]);
    expect(await read("7")).toEqual([
      { seq: 5, at, text: "new on none" },
      { seq: 4, at, text: "old on 8", task: 8 },
      { seq: 3, at, text: "new on 8", task: 8 },
    ]);
  });
});
