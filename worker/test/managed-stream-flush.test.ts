// What the Organization answers about one flush of a linked Channel's live streams: what each recipient
// may be sent, and which authors and runs anyone may see (`authorizeStreamFlush`, inventory row O23).
// The real Organization throughout. What one flush may show is compared with what a read may show.
import { env, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentId, agentIdFor } from "../../shared/src/index";
import type { OrganizationCommand, PersonActor } from "../../shared/src/m1";
import { parseCredential } from "../src/executions";
import {
  type ChannelAuthorization,
  canonical,
  type RunEvents,
  type StreamFlush,
  type StreamFlushAnswer,
  type UpdateAuthor,
} from "../src/organization";
import type { LeaseSubject } from "../src/stream-lease";
import { nativeIdentity } from "./m1-helpers";
import { command, type Fixture, SUBSCRIBE, subscribed } from "./managed-stream-cases";

beforeEach(reset);
afterEach(() => void vi.useRealTimers());

/** Stands still, so two answers can be compared and equal refusals share one minute. */
const frozen = () => {
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now });
  return now;
};
const without = (...actions: string[]) => SUBSCRIBE.filter((action) => !actions.includes(action));

// The question.

type Recipient = StreamFlush["recipients"][number];
type Execution = Extract<LeaseSubject, { kind: "execution" }>;
const ALL = { events: true, agents: true, tasks: true };
const everything = (subject: LeaseSubject): Recipient => ({ subject, ...ALL });
const person = (actor: PersonActor, sessionExpiresAt = Date.now() + 60_000): LeaseSubject => ({
  kind: "person",
  personId: actor.personId,
  githubId: actor.githubId,
  sessionExpiresAt,
});
const question = (f: Fixture, recipients: Recipient[], part: Partial<StreamFlush> = {}): StreamFlush => ({
  resource: {
    kind: "workspace",
    organizationId: f.organizationId,
    id: f.workspaceId,
    channel: f.repo,
    operation: "stream.flush",
    targetId: "stream",
  },
  generation: 1,
  requestId: "flush",
  recipients,
  authors: [],
  runs: [],
  ...part,
});
async function flush(f: Fixture, recipients: Recipient[], part?: Partial<StreamFlush>): Promise<StreamFlushAnswer> {
  const result = await f.org.authorizeStreamFlush(question(f, recipients, part));
  if (!result.ok) throw new Error(`flush refused: ${result.reason}`);
  return result.value;
}
/** The same question of a read, answered by the check that a page of the history makes. */
async function read(f: Fixture, actor: ChannelAuthorization["actor"], part: Partial<ChannelAuthorization>) {
  const [action, targetId, operation] = part.authors
    ? ["channel.update.read", "authors", "history.authors"]
    : ["agent.view", "agents", "history.runs"];
  const result = await f.org.authorizeChannelRead({
    actor,
    action,
    generation: 1,
    requestId: "read",
    resource: { ...question(f, []).resource, targetId, operation },
    ...part,
  });
  if (!result.ok) throw new Error(`read refused: ${result.reason}`);
  return result.value as { deadline: number; authors?: number[]; runs?: unknown[]; target?: unknown };
}

// People and agents.

const organization = async (f: Fixture, change: OrganizationCommand) => {
  const result = await f.org.mutate({
    actor: f.actor,
    command: change,
    key: crypto.randomUUID(),
    requestId: "stream-flush",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`${change.kind} denied: ${result.reason}`);
  return result.value;
};
/** Makes these Persons members of the Organization, as accepted invitations would. */
const join = (
  f: Fixture,
  ...people: { actor: PersonActor; role?: "admin" | "member"; status?: "active" | "revoked" }[]
) =>
  runInDurableObject(f.org, (_object, state) => {
    for (const { actor, role = "member", status = "active" } of people)
      state.storage.sql.exec(
        "UPDATE aggregate SET body=json_set(body, ?, json(?)) WHERE id=1",
        `$.members."${actor.personId}"`,
        JSON.stringify({
          personId: actor.personId,
          role,
          status,
          grantedBy: f.actor.personId,
          grantedAt: Date.now(),
        }),
      );
  });
const place = (f: Fixture, actor: PersonActor, status: "active" | "revoked" = "active") =>
  organization(f, {
    kind: "workspace.member",
    workspaceId: f.workspaceId,
    personId: actor.personId,
    role: "viewer",
    status,
    reason: "stream flush test",
  });

/** What a lease holds of the execution that this credential belongs to. */
const execution = (executionId: string, token: string, credentialGeneration = 1): Execution => ({
  kind: "execution",
  executionId,
  credentialId: parseCredential(token)?.credentialId ?? "",
  credentialGeneration,
});
const own = (f: Fixture) => execution(f.executionId, f.credential);
interface Agent {
  agent: AgentId;
  principalId: string;
  executionId: string;
  token: string;
  subject: Execution;
}
/** A registered agent with these rights, and its run on this Channel. */
async function agent(f: Fixture, session: string, actions: string[]): Promise<Agent> {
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
    expiresAt: Date.now() + 600_000,
  });
  return start(f, session, principalId);
}
async function start(f: Fixture, session: string, principalId: string): Promise<Agent> {
  const named = agentIdFor("alice", "codex", session);
  const started = await command(f, {
    kind: "execution.start",
    principalId,
    workspaceId: f.workspaceId,
    cli: "codex",
    registration: { agentId: named, sessionId: session, channel: f.repo },
  });
  const { execution: run, secret } = started.value;
  if (!run || !secret) throw new Error("no execution");
  return { agent: named, principalId, executionId: run.id, token: secret, subject: execution(run.id, secret) };
}

type Body = Record<string, unknown>;
/**
 * Runs written straight into storage, each by its own registered agent and copied from the fixture's: a
 * test needs many at once, or a state that no command leaves behind.
 */
interface RunPart {
  agent?: AgentId;
  expiresAt?: number;
  execution?: Body;
  principal?: Body;
}
interface Run {
  agent: AgentId;
  executionId: string;
}
const RUNNING_FOR = 60_000;
const store = (f: Fixture, parts: RunPart[]): Promise<Run[]> =>
  runInDurableObject(f.org, (_object, { storage: { sql } }) => {
    const body = (table: string, id: string) =>
      JSON.parse(sql.exec<{ body: string }>(`SELECT body FROM ${table} WHERE id=?`, id).one().body) as Body;
    const run = body("executions", f.executionId);
    const principal = body("principals", f.principalId);
    const grant = body("grants", canonical([f.principalId, f.workspaceId]));
    return parts.map((part, index) => {
      const executionId = `${f.organizationId}:${crypto.randomUUID()}`;
      const principalId = `${f.organizationId}:${crypto.randomUUID()}`;
      const named = part.agent ?? (`alice/codex/agent-${index}` as AgentId);
      const put = (table: string, id: string, value: Body, ...rest: string[]) =>
        sql.exec(`INSERT INTO ${table} VALUES(?,?${",?".repeat(rest.length)})`, id, JSON.stringify(value), ...rest);
      put("principals", principalId, { ...principal, id: principalId, ...part.principal });
      put("grants", canonical([principalId, f.workspaceId]), {
        ...grant,
        principalId,
        expiresAt: part.expiresAt ?? Date.now() + 600_000,
      });
      const facts = { id: executionId, principalId, legacyAgentId: named, startedAt: Date.now() - RUNNING_FOR };
      put("executions", executionId, { ...run, ...facts, ...part.execution }, "{}");
      return { agent: named, executionId };
    });
  });
const range = ({ agent: agentId, executionId }: Run, from: number, until = from): RunEvents => ({
  agentId,
  executionId,
  from,
  until,
});
const by = ({ agent: agentId, executionId }: Run): UpdateAuthor => ({ kind: "execution", executionId, agentId });
const byPerson = (personId: string): UpdateAuthor => ({ kind: "person", personId });

/** Every refusal on record, oldest first. */
const denials = (f: Fixture) =>
  runInDurableObject(f.org, (_object, state) =>
    state.storage.sql
      .exec<{ body: string; count: number }>(
        "SELECT body,count FROM audit WHERE json_extract(body,'$.decision')='deny' ORDER BY rowid",
      )
      .toArray()
      .map((row) => ({ ...(JSON.parse(row.body) as Body), count: row.count })),
  );
/** What the refusals of flushes say: who, which right, why and how often. */
const said = async (f: Fixture) =>
  (
    (await denials(f)) as {
      actor: { personId?: string; executionId?: string };
      count: number;
      [key: string]: unknown;
    }[]
  )
    .filter((row) => row.requestId === "flush")
    .map(({ actor, action, reason, count }) => [
      actor.personId ?? actor.executionId ?? "unknown",
      action,
      reason,
      count,
    ]);

describe("what each recipient of a flush may be sent", () => {
  it("F1 answers each by its own rights, whoever comes first", async () => {
    const f = await subscribed();
    const [viewer, removed, outside, administrator] = [
      await nativeIdentity("7001", "bob"),
      await nativeIdentity("7002", "carol"),
      await nativeIdentity("7003", "dave"),
      await nativeIdentity("7004", "erin"),
    ];
    await join(f, viewer, removed, { ...administrator, role: "admin" });
    await place(f, viewer.actor);
    await place(f, removed.actor);
    await place(f, removed.actor, "revoked");
    const agents: Record<string, [string[], Partial<typeof ALL> | null]> = {
      "without task.read": [without("task.read"), { tasks: false }],
      "without channel.history.read": [without("channel.history.read"), { events: false }],
      "without channel.update.read": [without("channel.update.read"), { events: false }],
      "without agent.view": [without("agent.view"), { events: false, agents: false }],
      "without reading rights": [
        ["channel.subscribe", "channel.update.write"],
        { events: false, agents: false, tasks: false },
      ],
      "without channel.subscribe": [without("channel.subscribe"), null],
    };
    const expected: [string, LeaseSubject, Partial<typeof ALL> | null][] = [
      ["a manager", person(f.actor), {}],
      ["a viewer", person(viewer.actor), {}],
      ["an agent with every right", own(f), {}],
    ];
    for (const [index, [name, [actions, rights]]] of Object.entries(agents).entries())
      expected.push([name, (await agent(f, `reader-${index}`, actions)).subject, rights]);
    expected.push(
      ["a removed member", person(removed.actor), null],
      ["an administrator outside the Workspace", person(administrator.actor), null],
      ["a Person of no Organization", person(outside.actor), null],
      ["a second tab of the viewer", person(viewer.actor), {}],
    );
    for (const order of [expected, [...expected].reverse()]) {
      const before = Date.now();
      const { recipients } = await flush(
        f,
        order.map(([, subject]) => everything(subject)),
      );
      const after = Date.now();
      const names = order.map(([name]) => name);
      expect(Object.fromEntries(recipients.map((answer, index) => [names[index], answer]))).toEqual(
        Object.fromEntries(
          order.map(([name, , rights]) => [name, rights && { deadline: expect.any(Number), ...ALL, ...rights }]),
        ),
      );
      for (const answer of recipients.filter((one) => one !== null)) {
        expect(answer.deadline).toBeGreaterThanOrEqual(before + 2000);
        expect(answer.deadline).toBeLessThanOrEqual(after + 2000);
      }
    }
  });

  it("F1 answers only the kinds it is asked for", async () => {
    const f = await subscribed();
    const reader = person(f.actor);
    const asked = [
      { events: true, agents: false, tasks: false },
      { events: false, agents: true, tasks: false },
      { events: false, agents: false, tasks: true },
      { events: false, agents: false, tasks: false },
    ];
    const { recipients } = await flush(
      f,
      asked.map((kinds) => ({ subject: reader, ...kinds })),
    );
    expect(recipients).toEqual(asked.map((kinds) => ({ deadline: expect.any(Number), ...kinds })));
  });

  it("F3 refuses an execution whose credential, run or grant no longer holds, or whose run is on another Channel", async () => {
    const f = await subscribed();
    const change = (table: string, id: string, path: string, value: string | number) =>
      runInDurableObject(f.org, (_object, state) => {
        const changed = state.storage.sql.exec(
          `UPDATE ${table} SET body=json_set(body,?,?) WHERE id=? RETURNING id`,
          path,
          value,
          id,
        );
        expect(changed.toArray()).toHaveLength(1);
      });
    const { credentialId } = own(f);
    const cases: Record<string, (one: Agent) => Promise<LeaseSubject | undefined>> = {
      "a rotated credential": async ({ executionId }) => {
        await command(f, { kind: "execution.rotate", executionId, expectedGeneration: 1 });
        return undefined;
      },
      "a revoked run": async ({ executionId }) => {
        await command(f, { kind: "execution.revoke", executionId });
        return undefined;
      },
      "a grant that ran out": async ({ principalId }) => {
        await change("grants", canonical([principalId, f.workspaceId]), "$.expiresAt", 1);
        return undefined;
      },
      "a credential that ran out": async ({ subject }) => {
        await change("execution_credentials", subject.credentialId, "$.expiresAt", 1);
        return undefined;
      },
      "a run on another Channel": async ({ executionId }) => {
        await change("executions", executionId, "$.legacyChannel", "shlok1806/switchboard");
        return undefined;
      },
      "another generation than the credential's": async ({ subject }) => ({ ...subject, credentialGeneration: 2 }),
      "another run than the credential's": async ({ subject }) => ({ ...subject, executionId: f.executionId }),
      "another credential than the run's": async ({ subject }) => ({ ...subject, credentialId }),
      "an unknown credential": async ({ subject }) => ({ ...subject, credentialId: crypto.randomUUID() }),
    };
    const agents: Agent[] = [];
    for (const index of Object.keys(cases).keys()) agents.push(await agent(f, `run-${index}`, SUBSCRIBE));
    const asked = () => flush(f, [...agents.map((one) => everything(one.subject)), everything(own(f))]);
    expect((await asked()).recipients).not.toContain(null);
    const subjects: LeaseSubject[] = [];
    for (const [index, make] of Object.values(cases).entries()) {
      const one = agents[index];
      if (one) subjects.push((await make(one)) ?? one.subject);
    }
    frozen();
    const { recipients } = await flush(f, [...subjects.map(everything), everything(own(f))]);
    // Only the last one, whose credential nobody touched.
    expect(recipients.map((answer, index) => answer && (Object.keys(cases)[index] ?? "untouched"))).toEqual([
      ...subjects.map(() => null),
      "untouched",
    ]);
    // Nobody is named for a reference that does not hold. Three kinds each.
    expect(await said(f)).toEqual([["unknown", "channel.subscribe", "invalid_actor", 3 * subjects.length]]);
  });

  it.each<[string, (sql: SqlStorage, f: Fixture, body: (table: string, id: string) => Body) => string | undefined]>([
    [
      "a credential stored under another ID",
      (sql, f) => {
        const { credentialId } = own(f);
        sql.exec(
          "UPDATE execution_credentials SET body=json_set(body,'$.id',?) WHERE id=?",
          crypto.randomUUID(),
          credentialId,
        );
        return undefined;
      },
    ],
    [
      "a run stored under another ID",
      (sql, f, body) => {
        const other = `${f.organizationId}:${crypto.randomUUID()}`;
        const run = { ...body("executions", f.executionId), id: other };
        sql.exec("INSERT INTO executions VALUES(?,?,'{}')", other, JSON.stringify(run));
        sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(run), f.executionId);
        return other;
      },
    ],
    [
      "a run of another Organization",
      (sql, f, body) => {
        const other = `${crypto.randomUUID()}:${crypto.randomUUID()}`;
        const run = { ...body("executions", f.executionId), id: other };
        sql.exec("INSERT INTO executions VALUES(?,?,'{}')", other, JSON.stringify(run));
        sql.exec(
          "UPDATE execution_credentials SET body=json_set(body,'$.executionId',?) WHERE id=?",
          other,
          own(f).credentialId,
        );
        return other;
      },
    ],
    [
      "an agent of another Organization",
      (sql, f, body) => {
        const other = `${crypto.randomUUID()}:${crypto.randomUUID()}`;
        const key = canonical([f.principalId, f.workspaceId]);
        sql.exec(
          "INSERT INTO principals VALUES(?,?)",
          other,
          JSON.stringify({ ...body("principals", f.principalId), id: other }),
        );
        sql.exec(
          "INSERT INTO grants VALUES(?,?)",
          canonical([other, f.workspaceId]),
          JSON.stringify({ ...body("grants", key), principalId: other }),
        );
        for (const [table, id] of [
          ["executions", f.executionId],
          ["execution_credentials", own(f).credentialId],
        ] as const)
          sql.exec(`UPDATE ${table} SET body=json_set(body,'$.principalId',?) WHERE id=?`, other, id);
        return undefined;
      },
    ],
    [
      "a credential for another Workspace",
      (sql, f, body) => {
        const other = `${f.organizationId}:${crypto.randomUUID()}`;
        const grant = body("grants", canonical([f.principalId, f.workspaceId]));
        sql.exec("INSERT INTO grants VALUES(?,?)", canonical([f.principalId, other]), JSON.stringify(grant));
        sql.exec(
          "UPDATE execution_credentials SET body=json_set(body,'$.workspaceId',?) WHERE id=?",
          other,
          own(f).credentialId,
        );
        return undefined;
      },
    ],
    [
      "a credential for another agent",
      (sql, f, body) => {
        const other = `${f.organizationId}:${crypto.randomUUID()}`;
        const grant = body("grants", canonical([f.principalId, f.workspaceId]));
        sql.exec("INSERT INTO principals VALUES(?,?)", other, JSON.stringify(body("principals", f.principalId)));
        sql.exec("INSERT INTO grants VALUES(?,?)", canonical([other, f.workspaceId]), JSON.stringify(grant));
        sql.exec(
          "UPDATE execution_credentials SET body=json_set(body,'$.principalId',?) WHERE id=?",
          other,
          own(f).credentialId,
        );
        return undefined;
      },
    ],
  ])("F3 refuses records that do not belong together: %s", async (_what, corrupt) => {
    const f = await subscribed();
    const subject = own(f);
    expect((await flush(f, [everything(subject)])).recipients).toEqual([{ deadline: expect.any(Number), ...ALL }]);
    const executionId = await runInDurableObject(f.org, (_object, { storage: { sql } }) =>
      corrupt(
        sql,
        f,
        (table, id) =>
          JSON.parse(sql.exec<{ body: string }>(`SELECT body FROM ${table} WHERE id=?`, id).one().body) as Body,
      ),
    );
    frozen();
    const asked = everything(executionId === undefined ? subject : { ...subject, executionId });
    expect((await flush(f, [asked])).recipients).toEqual([null]);
    expect(await said(f)).toEqual([["unknown", "channel.subscribe", "invalid_actor", 3]]);
  });

  it("F4 refuses a Person whose session has expired, and answers no longer than a session lasts", async () => {
    const f = await subscribed();
    const now = frozen();
    const { recipients } = await flush(
      f,
      [now - 1, now, now + 1, now + 1999, now + 60_000].map((expiresAt) => everything(person(f.actor, expiresAt))),
    );
    expect(recipients.map((answer) => answer && answer.deadline - now)).toEqual([null, null, 1, 1999, 2000]);
    expect(await said(f)).toEqual([[f.actor.personId, "channel.subscribe", "credential_expired", 6]]);
  });

  it("F4 refuses an ID that no Person has", async () => {
    const f = await subscribed();
    frozen();
    const { recipients } = await flush(f, [everything({ ...person(f.actor), personId: "alice" } as LeaseSubject)]);
    expect(recipients).toEqual([null]);
    expect(await said(f)).toEqual([["unknown", "channel.subscribe", "invalid_actor", 3]]);
  });

  it("holds no longer than an agent's own grant or credential", async () => {
    const f = await subscribed();
    const [short, brief] = [await agent(f, "short-grant", SUBSCRIBE), await agent(f, "short-credential", SUBSCRIBE)];
    const now = frozen();
    await runInDurableObject(f.org, (_object, { storage: { sql } }) => {
      sql.exec(
        "UPDATE grants SET body=json_set(body,'$.expiresAt',?) WHERE id=?",
        now + 700,
        canonical([short.principalId, f.workspaceId]),
      );
      sql.exec(
        "UPDATE execution_credentials SET body=json_set(body,'$.expiresAt',?) WHERE id=?",
        now + 900,
        brief.subject.credentialId,
      );
    });
    const { recipients } = await flush(f, [short.subject, brief.subject, own(f)].map(everything));
    expect(recipients.map((answer) => answer && answer.deadline - now)).toEqual([700, 900, 2000]);
  });

  it("answers in one step, without asking the Channel or the directory", async () => {
    const f = await subscribed();
    const asked = question(f, [everything(own(f)), everything(person(f.actor))]);
    const answer = await runInDurableObject(f.org, (object) => {
      const inside = object as unknown as { env: Env };
      const original = inside.env;
      const closed = {
        getByName: () => {
          throw new Error("asked another object");
        },
      };
      Object.assign(object, { env: { ...original, CHANNEL: closed, IDENTITY_DIRECTORY: closed } });
      try {
        // Read at once: a promise has no `ok`.
        const { ok, policyRevision } = object.authorizeStreamFlush(asked);
        return { ok, policyRevision };
      } finally {
        Object.assign(object, { env: original });
      }
    });
    expect(answer).toEqual({ ok: true, policyRevision: (await f.org.metadata(f.actor))?.policyRevision });
  });
});

describe("the authors and runs of a flush", () => {
  /** Members who left the Organization, or only the Workspace, but own runs here. */
  async function leavers(f: Fixture) {
    const [left, leftWorkspace] = [
      { kind: "person" as const, personId: crypto.randomUUID(), githubId: "8001" },
      { kind: "person" as const, personId: crypto.randomUUID(), githubId: "8002" },
    ];
    await join(f, { actor: left }, { actor: leftWorkspace });
    for (const actor of [left, leftWorkspace]) await place(f, actor);
    await place(f, leftWorkspace, "revoked");
    await organization(f, {
      kind: "organization.member",
      personId: left.personId,
      role: "member",
      status: "revoked",
    });
    return { left: left.personId, leftWorkspace: leftWorkspace.personId };
  }
  const readers = (f: Fixture) =>
    [
      [f.actor, person(f.actor)],
      [{ token: f.credential }, own(f)],
    ] as const;

  it("F2 gives the authors that a read gives, for every kind of author", async () => {
    const f = await subscribed();
    const { left, leftWorkspace } = await leavers(f);
    const outsider = await nativeIdentity("8003", "carol");
    const elsewhere = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const parts: Record<string, RunPart> = {
      running: {},
      ended: { execution: { status: "ended" } },
      "run revoked": { execution: { status: "revoked" } },
      "grant ran out": { expiresAt: 1 },
      disabled: { principal: { status: "disabled" } },
      "revoked for good": { principal: { status: "revoked" } },
      "revoked for good after its run": { execution: { status: "ended" }, principal: { status: "revoked" } },
      "owner left the Organization": { execution: { ownerPersonId: left } },
      "owner left the Workspace": { execution: { ownerPersonId: leftWorkspace } },
      "on another Channel": { execution: { legacyChannel: "shlok1806/switchboard" } },
      "in another Workspace": { execution: { workspaceId: "id" in elsewhere ? elsewhere.id : "" } },
      "an earlier agent of the same name": { agent: f.targetId, execution: { status: "ended" } },
    };
    const stored = await store(f, Object.values(parts));
    const authors: [string, UpdateAuthor][] = [
      ...Object.keys(parts).map((name, index): [string, UpdateAuthor] => [name, by(stored[index] as Run)]),
      ["the reader itself", by({ agent: f.targetId, executionId: f.executionId })],
      ["under another agent's name", by({ agent: f.targetId, executionId: stored[0]?.executionId ?? "" })],
      ["unknown run", by({ agent: f.targetId, executionId: "unknown" })],
      ["a member", byPerson(f.actor.personId)],
      ["a Person who left the Organization", byPerson(left)],
      ["a Person who left the Workspace", byPerson(leftWorkspace)],
      ["a Person who was never here", byPerson(outsider.actor.personId)],
      ["a built-in name", byPerson("constructor")],
      ["a run given as a Person", byPerson(f.executionId)],
      ["a Person given as a run", by({ agent: f.targetId, executionId: f.actor.personId })],
    ];
    const list = authors.map(([, author]) => author);
    for (const [actor, subject] of readers(f)) {
      const { authors: expected } = await read(f, actor, { authors: { list, all: false } });
      const { authors: admitted } = await flush(f, [everything(subject)], { authors: list });
      expect(admitted).toEqual(expected);
      // The comparison means something: some are admitted, and some are not.
      const names = admitted.map((position) => authors[position]?.[0]);
      expect(names).toEqual(expect.arrayContaining(["running", "ended", "a Person who left the Organization"]));
      expect(names).not.toContain("revoked for good");
      expect(names).not.toContain("a Person who was never here");
    }
  });

  it("F2 gives the runs that a read gives, for every kind of run and range", async () => {
    const f = await subscribed();
    const { left, leftWorkspace } = await leavers(f);
    const now = frozen();
    const start = now - RUNNING_FOR;
    const named = (name: string) => `alice/codex/${name}` as AgentId;
    const elsewhere = { legacyChannel: "shlok1806/switchboard" };
    const older = { startedAt: start - 5000 };
    const parts: RunPart[] = [
      { agent: named("one") },
      { agent: named("ends-soon"), expiresAt: now + 1500 },
      { agent: named("ends-later"), expiresAt: now + 1900 },
      { agent: named("ended"), execution: { status: "ended" } },
      { agent: named("revoked"), execution: { status: "revoked" } },
      { agent: named("names-later"), execution: older },
      { agent: named("names-later") },
      { agent: named("names-older"), execution: older },
      { agent: named("names-older") },
      { agent: named("elsewhere"), execution: elsewhere },
      { agent: named("later-elsewhere"), execution: older },
      { agent: named("later-elsewhere"), execution: elsewhere },
      { agent: named("owner-left"), execution: { ownerPersonId: left } },
      { agent: named("owner-left-workspace"), execution: { ownerPersonId: leftWorkspace } },
      { agent: named("grant-ended"), expiresAt: now - 1000 },
      { agent: named("disabled"), principal: { status: "disabled" } },
      { agent: named("revoked-for-good"), principal: { status: "revoked" } },
      { agent: named("no-start"), execution: { startedAt: null } },
      { agent: named("text-start"), execution: { startedAt: "yesterday" } },
      { agent: named("resumed"), execution: { ...older, status: "ended" } },
      { agent: named("resumed") },
    ];
    const stored = await store(f, parts);
    // An agent has one run on the Channel: of two "names-older" and "later-elsewhere" it is the older one.
    const held = stored.filter((_, index) => ![5, 8, 11, 19].includes(index));
    const ranges: Record<string, [number, number]> = {
      "inside the run": [now - 2000, now - 1000],
      "from before the run": [start - 30_000, now],
      "until after the clock": [now - 1000, now + 3_600_000],
      "all of it before the run": [start - 30_000, start - 20_000],
      "all of it after the clock": [now + 1000, now + 2000],
    };
    for (const [when, [from, until]] of Object.entries(ranges)) {
      const list = held.map((run) => range(run, from, until));
      for (const [actor, subject] of readers(f)) {
        const expected = await read(f, actor, { runs: { list, all: false } });
        const { runs, recipients } = await flush(f, [everything(subject)], { runs: list });
        expect(
          runs.map(({ position, from, until }) => ({ position, from, until })),
          when,
        ).toEqual(expected.runs);
        // The read has one deadline for all of them. Here each has its own.
        expect(Math.min(recipients[0]?.deadline ?? 0, ...runs.map((run) => run.deadline))).toBe(expected.deadline);
        const names = runs.map(({ position }) => held[position]?.agent);
        expect(names).toEqual(expect.arrayContaining([named("one"), named("names-later"), named("resumed")]));
        expect(names).not.toContain(named("names-older"));
      }
    }
    // Whose run it is, as the check of one agent says it.
    const list = held.map((run) => range(run, now));
    const { runs } = await flush(f, [everything(own(f))], { runs: list });
    expect(runs.length).toBeGreaterThan(3);
    for (const { position, target } of runs) {
      const { agentId, executionId } = list[position] as RunEvents;
      const resource = { ...question(f, []).resource, targetId: agentId, operation: "agent.summary" };
      const alone = await read(f, f.actor, { resource, targetExecutionId: executionId });
      expect(target).toEqual(alone.target);
    }
  });

  it("F6 names no author and no run when no recipient has a right", async () => {
    const f = await subscribed();
    const silent = await agent(f, "silent", ["channel.subscribe", "channel.update.write"]);
    const closed = await agent(f, "closed", without("channel.subscribe"));
    const facts = {
      authors: [byPerson(f.actor.personId)],
      runs: [range({ agent: f.targetId, executionId: f.executionId }, Date.now())],
    };
    const nothing = { events: false, agents: false, tasks: false };
    const refused = [
      everything(silent.subject),
      everything(closed.subject),
      { subject: person(f.actor), ...nothing },
      // It may see them, and does not ask to.
      { subject: silent.subject, ...nothing },
    ];
    for (const recipients of [refused, ...refused.map((one) => [one])]) {
      const answer = await flush(f, recipients, facts);
      expect([answer.authors, answer.runs]).toEqual([[], []]);
    }
    const some = await flush(f, [...refused, { subject: person(f.actor), ...nothing, events: true }], facts);
    expect([some.authors, some.runs.map((run) => run.position)]).toEqual([[0], [0]]);
  });

  it("F8 returns an admitted run whose Events are all later than the clock, and nothing for a refused one", async () => {
    const f = await subscribed();
    const now = frozen();
    const [ahead, ended, soon] = await store(f, [
      {},
      { execution: { status: "ended" } },
      { expiresAt: now + 800, execution: { startedAt: now - 500 } },
    ]);
    if (!ahead || !ended || !soon) throw new Error("no runs");
    const list = [ended, ahead, soon].map((run) => range(run, now + 400, now + 400));
    const { runs } = await flush(f, [everything(person(f.actor))], { runs: list });
    const target = (run: Run) => ({
      executionId: run.executionId,
      ownerPersonId: f.actor.personId,
      principalId: expect.any(String),
    });
    // `from` is after `until`: none of it is inside yet. Each ends with its own grant.
    expect(runs).toEqual([
      { position: 1, from: now + 400, until: now, deadline: now + 600_000, target: target(ahead) },
      { position: 2, from: now + 400, until: now, deadline: now + 800, target: target(soon) },
    ]);
  });
});

describe("a flush that is refused as a whole", () => {
  it("F5 refuses a malformed question, without facts or a record", async () => {
    const f = await subscribed();
    const now = Date.now();
    const reader = everything(person(f.actor));
    const run = range({ agent: f.targetId, executionId: f.executionId }, now);
    const good = question(f, [reader], { authors: [byPerson(f.actor.personId)], runs: [run] });
    const many = <T>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, i) => make(i));
    const runs = (count: number) => many(count, (index) => ({ ...run, agentId: `alice/codex/${index}` }));
    const authors = (count: number) => many(count, (index) => byPerson(`person-${index}`));
    const hole = <T>(...list: T[]) => {
      list[list.length + 1] = list[0] as T;
      return list;
    };
    const { targetId: _, ...untargeted } = good.resource;
    const refused: Record<string, unknown> = {
      nothing: undefined,
      "no resource": { ...good, resource: undefined },
      "another operation": { ...good, resource: { ...good.resource, operation: "stream.subscribe" } },
      "another target": { ...good, resource: { ...good.resource, targetId: "events" } },
      "no target": { ...good, resource: untargeted },
      "an owner": { ...good, resource: { ...good.resource, ownerPersonId: f.actor.personId } },
      "a Host": { ...good, resource: { ...good.resource, hostId: "host" } },
      "an Organization as the resource": { ...good, resource: { ...good.resource, kind: "organization" } },
      "no Channel": { ...good, resource: { ...good.resource, channel: undefined } },
      "no request ID": { ...good, requestId: "" },
      "no recipient": { ...good, recipients: [] },
      "251 recipients": { ...good, recipients: many(251, () => reader) },
      "recipients that are no list": { ...good, recipients: { 0: reader, length: 1 } },
      "a hole among the recipients": { ...good, recipients: hole(reader) },
      "an empty recipient": { ...good, recipients: [reader, null] },
      "a recipient without a subject": { ...good, recipients: [{ ...ALL }] },
      "a token beside a subject": { ...good, recipients: [{ ...reader, subject: { ...own(f), token: "m1.forged" } }] },
      ...Object.fromEntries(
        Object.keys(ALL).map((kind) => [`no word on ${kind}`, { ...good, recipients: [{ ...reader, [kind]: "yes" }] }]),
      ),
      "no authors": { ...good, authors: undefined },
      "1,001 authors": { ...good, authors: authors(1001) },
      "a hole among the authors": { ...good, authors: hole(byPerson(f.actor.personId)) },
      "an author of an unknown kind": { ...good, authors: [{ kind: "github", personId: f.actor.personId }] },
      "an execution without an Agent ID": { ...good, authors: [{ kind: "execution", executionId: f.executionId }] },
      "no runs": { ...good, runs: undefined },
      "1,001 runs": { ...good, runs: runs(1001) },
      "one agent twice": { ...good, runs: [run, run] },
      "a time that is no number": { ...good, runs: [{ ...run, from: Number.NaN }] },
      "a range that ends before it starts": { ...good, runs: [{ ...run, until: now - 1 }] },
    };
    const before = await denials(f);
    await runInDurableObject(f.org, (object) => {
      const answer = (input: unknown) => {
        try {
          return object.authorizeStreamFlush(input as StreamFlush);
        } catch (error) {
          return `threw ${error}`;
        }
      };
      for (const [what, input] of Object.entries(refused))
        expect(answer(input), what).toEqual({
          ok: false,
          status: 403,
          reason: "invalid_flush",
          policyRevision: 0,
        });
    });
    // Refused before any decision, so without a record.
    expect(await denials(f)).toEqual(before);
    const most = await flush(
      f,
      many(250, () => reader),
      { authors: [...authors(999), byPerson(f.actor.personId)], runs: [...runs(999), run] },
    );
    expect(most.recipients).toHaveLength(250);
    expect(most.authors).toEqual([999]);
    expect(most.runs.map((one) => one.position)).toEqual([999]);
    expect(await flush(f, [reader])).toMatchObject({ authors: [], runs: [] });
  });

  it("F5 refuses a wrong generation, another Channel and another Workspace, without facts", async () => {
    const f = await subscribed();
    const elsewhere = await organization(f, {
      kind: "workspace.create",
      name: "Second",
      description: "",
      acceptManager: true,
    });
    const good = question(f, [everything(person(f.actor))], { authors: [byPerson(f.actor.personId)] });
    const before = await denials(f);
    const { policyRevision } = await f.org.authorizeStreamFlush(good);
    for (const [what, part] of Object.entries({
      "an earlier generation": { generation: 0 },
      "a later generation": { generation: 2 },
      "another Channel": { resource: { ...good.resource, channel: "shlok1806/switchboard" } },
      "another Workspace": { resource: { ...good.resource, id: "id" in elsewhere ? elsewhere.id : "" } },
    }))
      expect(await f.org.authorizeStreamFlush({ ...good, ...part }), what).toEqual({
        ok: false,
        status: 403,
        reason: "binding_mismatch",
        policyRevision,
      });
    // Nobody was refused anything: the question was not this Channel's.
    expect(await denials(f)).toEqual(before);
    // Of another Organization, nobody here has any right.
    const foreign = { ...good.resource, organizationId: crypto.randomUUID() };
    expect(await f.org.authorizeStreamFlush({ ...good, resource: foreign })).toEqual({
      ok: true,
      policyRevision,
      value: { recipients: [null], authors: [], runs: [] },
    });
    const nowhere = env.ORGANIZATION.getByName(crypto.randomUUID());
    expect(await nowhere.authorizeStreamFlush(good)).toEqual({
      ok: false,
      status: 403,
      reason: "binding_mismatch",
      policyRevision: 0,
    });
  });
});

describe("the record of a flush", () => {
  it("F7 writes one row for each kind that is refused, and none for a hidden author or run", async () => {
    const f = await subscribed();
    const [noTasks, silent, closed] = [
      await agent(f, "no-tasks", without("task.read")),
      await agent(f, "silent", ["channel.subscribe", "channel.update.write"]),
      await agent(f, "closed", without("channel.subscribe")),
    ];
    const [ended, gone] = await store(f, [{ execution: { status: "ended" } }, { principal: { status: "revoked" } }]);
    if (!ended || !gone) throw new Error("no runs");
    const now = frozen();
    const facts = { authors: [by(gone), byPerson("nobody")], runs: [range(ended, now), range(gone, 0, now + 5000)] };
    const hidden = await flush(f, [everything(person(f.actor)), everything(own(f))], facts);
    expect([hidden.authors, hidden.runs]).toEqual([[], []]);
    expect(await said(f)).toEqual([]);

    await flush(
      f,
      [
        everything(noTasks.subject),
        everything(silent.subject),
        everything(closed.subject),
        // Not asked for, so not refused.
        { subject: silent.subject, events: false, agents: false, tasks: false },
        { subject: closed.subject, events: false, agents: false, tasks: false },
      ],
      facts,
    );
    const refusal = "execution_scope_denied";
    const rows = [
      [noTasks.executionId, "task.read", refusal, 1],
      [silent.executionId, "channel.history.read", refusal, 1],
      [silent.executionId, "agent.view", refusal, 1],
      [silent.executionId, "task.read", refusal, 1],
      // Refused the stream itself, and with it each of the three.
      [closed.executionId, "channel.subscribe", refusal, 3],
    ];
    expect(await said(f)).toEqual(rows);
    // A second tab in the same minute: the same row, counted.
    await flush(f, [everything(noTasks.subject)]);
    expect((await said(f))[0]).toEqual([noTasks.executionId, "task.read", refusal, 2]);
    const written = await denials(f);
    expect(written.at(-1)).toMatchObject({
      resource: { id: f.workspaceId, channel: f.repo, operation: "stream.flush", targetId: "stream" },
      outcome: "denied",
    });
  });

  it("F7 tells nobody why, and holds no credential", async () => {
    const f = await subscribed();
    const closed = await agent(f, "closed", without("channel.subscribe"));
    const [gone] = await store(f, [{ execution: { status: "ended" } }]);
    if (!gone) throw new Error("no run");
    const answer = await f.org.authorizeStreamFlush(
      question(f, [everything(closed.subject), everything(own(f))], {
        authors: [by({ agent: f.targetId, executionId: f.executionId })],
        runs: [range({ agent: f.targetId, executionId: f.executionId }, Date.now()), range(gone, Date.now())],
      }),
    );
    expect(answer).toEqual({
      ok: true,
      policyRevision: (await f.org.metadata(f.actor))?.policyRevision,
      value: {
        recipients: [null, { deadline: expect.any(Number), ...ALL }],
        authors: [0],
        runs: [
          {
            position: 0,
            from: expect.any(Number),
            until: expect.any(Number),
            deadline: expect.any(Number),
            target: { principalId: f.principalId, executionId: f.executionId, ownerPersonId: f.actor.personId },
          },
        ],
      },
    });
    const everywhere = JSON.stringify([answer, await denials(f)]);
    for (const token of [closed.token, f.credential]) {
      const secret = parseCredential(token);
      if (!secret) throw new Error("no credential");
      expect(everywhere).not.toContain(secret.secret);
      expect(everywhere).not.toContain(secret.credentialId);
    }
  });
});
