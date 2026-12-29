// B4a-3: what an admitted managed socket may send. One frame is open, an agent's `hook`; each runs
// alone and in order, with its own permit, and commits only if its sender still stands after it.
// Everything else has no effect, no answer and no sign of life. The Organization, directory,
// admission and sockets are real; a test replaces one authority call only to place a race or fault.
import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentId, agentIdFor, type HookEvent } from "../../shared/src/index";
import { MANAGED_TOUCHED_FILES } from "../src/hook-capture";
import {
  CHANNEL_LIMIT,
  FrameLimits,
  type FrameQueues,
  INBOUND_FRAMES,
  MAX_FRAME_CHARACTERS,
  MAX_WAITING_FRAMES,
  OWNER_LIMIT,
  parseManagedFrame,
  SENDER_LIMIT,
} from "../src/managed-frames";
import type { MutationPermit } from "../src/policy-permits";
import type { LeaseSubject, StreamLease } from "../src/stream-lease";
import { nativeFetch } from "./m1-helpers";
import {
  attached,
  closeClients,
  command,
  type Fixture,
  type Inside,
  inside as insideChannel,
  open,
  openSockets,
  SUBSCRIBE,
  subscribed,
  until,
} from "./managed-stream-cases";

beforeEach(reset);
afterEach(() => {
  closeClients();
  vi.restoreAllMocks();
});

/** What these tests reach inside the Channel for, beside what the admission tests do. */
type Frames = Inside & {
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> | undefined;
  frameLimits: FrameLimits;
  frameQueues: FrameQueues<WebSocket>;
  recentLocal: Map<string, unknown>;
  agents: { heard: Map<AgentId, { seenAt: number }> };
  hooks: { touched: Map<AgentId, { path: string; edits: number }[]>; touchedFiles(id: AgentId): { path: string }[] };
  insert(id: string, event: unknown): unknown;
  registerAgent(person: string, request: object): Promise<{ ok: boolean }>;
  bindingState(): object;
  finishBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  eventsById(ids: readonly string[]): unknown[];
};
const inside = <T>(f: Fixture, work: (object: Frames, state: DurableObjectState) => T | Promise<T>) =>
  insideChannel(f, (object, state) => work(object as Frames, state));

const edit = (path: string, id: string = crypto.randomUUID()): HookEvent => ({
  id,
  type: "file.edit",
  payload: { path, additions: 1, deletions: 0 },
});
const hook = (agent: string, ...events: unknown[]) => JSON.stringify({ type: "hook", agent, events });

/** The server's end of the sockets of `agent`, or of Persons when null, oldest first. */
const socketsOf = (state: DurableObjectState, agent: string | null) =>
  openSockets(state).filter((ws) => {
    const tag = state.getTags(ws)[1];
    return agent === null ? !tag?.startsWith("agent:") : tag === `agent:${agent}`;
  });
const socketOf = (state: DurableObjectState, agent: string | null) => {
  const [ws] = socketsOf(state, agent);
  if (!ws) throw new Error("no socket");
  return ws;
};
/** Hands the Channel a frame as the runtime does, and waits for whatever it does with it. */
const send = (f: Fixture, message: string | ArrayBuffer, from: string | null = f.targetId) =>
  inside(f, async (object, state) => void (await object.webSocketMessage(socketOf(state, from), message)));
/** Tests that send many frames give their senders a fresh budget, so none is dropped for another reason. */
const freshLimits = (f: Fixture) =>
  inside(f, (object) => void Object.assign(object, { frameLimits: new FrameLimits() }));

const rows = (state: DurableObjectState, table: string) =>
  state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table).toArray().length === 0
    ? []
    : state.storage.sql.exec(`SELECT * FROM ${table}`).toArray();
/** Everything a frame could change on either side. Leases renew on their own, so they are left out. */
async function world(f: Fixture) {
  const channel = await inside(f, (object, state) => ({
    ...Object.fromEntries(
      [
        "events",
        "touched_files",
        "agents",
        "persons",
        "deliveries",
        "directive_deliveries",
        "interrupts",
        "managed_permits",
        "managed_outcome_outbox",
        "managed_external_outcomes",
        "m1_agent_executions",
      ].map((table) => [table, rows(state, table)]),
    ),
    attachments: openSockets(state).map((ws) => {
      const { managedLease: _, managedCapped: __, ...rest } = attached(ws) as Record<string, unknown>;
      return rest;
    }),
    heard: [...object.agents.heard],
    recentLocal: [...object.recentLocal.keys()],
    touched: structuredClone([...object.hooks.touched]),
  }));
  const organization = await runInDurableObject(f.org, (_object, state) => ({
    audit: rows(state, "audit").length,
    permits: rows(state, "mutation_permits").length,
  }));
  return { channel, organization };
}
const signsOfLife = (f: Fixture) =>
  inside(f, (object, state) => ({
    heard: [...object.agents.heard.keys()],
    attachments: openSockets(state).filter((ws) => "heard" in attached(ws)).length,
  }));
const NO_SIGN = { heard: [], attachments: 0 };
const paths = (f: Fixture, agent: AgentId = f.targetId) =>
  inside(f, (object) => object.hooks.touchedFiles(agent).map((file) => file.path));

type Org = { issueStreamPermit(input: never): Promise<{ ok: true; value: MutationPermit; policyRevision: number }> };
type Reply = Awaited<ReturnType<Org["issueStreamPermit"]>>;
type Around = (ask: () => Promise<Reply>, call: number, object: Frames, state: DurableObjectState) => Promise<unknown>;
/**
 * Counts permit requests, and lets a test stand between the Organization and the Channel.
 * `around` runs inside the Channel, so it may touch only the Channel's own object and state.
 */
async function permits(f: Fixture, around: Around = (ask) => ask()) {
  const calls = { count: 0, inFlight: 0, most: 0 };
  await inside(f, (object, state) => {
    const original = object.env;
    const getByName = (name: string) => {
      const org = original.ORGANIZATION.getByName(name) as unknown as Org &
        Record<string, (...a: unknown[]) => unknown>;
      const issueStreamPermit = async (input: never) => {
        const call = ++calls.count;
        calls.most = Math.max(calls.most, ++calls.inFlight);
        try {
          return await around(() => org.issueStreamPermit(input), call, object, state);
        } finally {
          calls.inFlight--;
        }
      };
      return new Proxy(
        {},
        {
          get: (_target, key) =>
            key === "issueStreamPermit" ? issueStreamPermit : (...args: unknown[]) => org[String(key)]?.(...args),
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
  return calls;
}
/** Holds permit requests, before or after the Organization's answer, until the test lets each go. */
async function held(f: Fixture, when: "before" | "after" = "after", holds: (call: number) => boolean = () => true) {
  const gates: (() => void)[] = [];
  const replies: Reply[] = [];
  const calls = await permits(f, async (ask, call) => {
    const early = when === "after" ? await ask() : undefined;
    if (holds(call))
      await new Promise<void>((resolve) => {
        gates[call - 1] = resolve;
      });
    const reply = early ?? (await ask());
    replies[call - 1] = reply;
    return reply;
  });
  const reached = (n: number) => until(`permit call ${n}`, () => gates[n - 1] !== undefined, 1500);
  // Released inside the Channel, where the promise was made.
  const release = async (n: number) => {
    await reached(n);
    await inside(f, () => gates[n - 1]?.());
  };
  return { calls, replies, reached, release };
}

/** A second agent with its own credential. Its sockets, like the first's, open after this. */
async function secondAgent(f: Fixture, person = "bob") {
  const agent = agentIdFor(person, "codex", "other");
  const started = await command(f, {
    kind: "execution.start",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    cli: "codex",
    registration: { agentId: agent, sessionId: "other", channel: f.repo },
  });
  const { execution, secret } = started.value;
  if (!execution || !secret) throw new Error("no second execution");
  await inside(f, async (object, state) => {
    const binding = object.bindingState();
    Object.assign(object, {
      binding: { version: 1, generation: 0, workspace: null, operation: null, state: "unlinked" },
    });
    const registered = await object.registerAgent(person, {
      cli: "codex",
      sessionId: "other",
      resumed: false,
      cwd: "/",
    });
    if (!registered.ok) throw new Error("no second Agent");
    Object.assign(object, { binding });
    state.storage.sql.exec("INSERT INTO m1_agent_executions VALUES(?,?,?,1)", agent, f.organizationId, execution.id);
  });
  return { agent, credential: secret, executionId: execution.id };
}

/** Links the Channel in storage too: the fixture links it only in memory. */
const storeBinding = (f: Fixture) =>
  inside(f, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE m1_binding SET version=1,generation=1,workspace=?,operation='binding',state='linked' WHERE id=1",
      f.workspaceId,
    );
  });
const setLease = (ws: WebSocket, part: Partial<StreamLease>) => {
  const notes = attached(ws);
  ws.serializeAttachment({ ...notes, managedLease: { ...(notes.managedLease as StreamLease), ...part } });
};

describe("an agent's hook", () => {
  it("records its file edit for the owner to read, with one permit, two audit records and no answer", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const watching = await open(f, { token: f.token });
    const calls = await permits(f);
    const auditOf = () =>
      runInDurableObject(f.org, (_object, state) =>
        state.storage.sql
          .exec<{ body: string }>("SELECT body FROM audit WHERE body LIKE '%frame.hook%' ORDER BY timestamp, id")
          .toArray()
          .map(({ body }) => JSON.parse(body)),
      );
    stream.ws.send(hook(f.targetId, edit("src/a.ts")));
    await until("the edit to be recorded", async () => (await paths(f)).length > 0, 3000);

    const response = await nativeFetch(
      `/r/${f.repo}/api/agents/${encodeURIComponent(f.targetId)}/touched-files`,
      f.token,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ files: [{ path: "src/a.ts", edits: 1 }] });
    expect(calls.count).toBe(1);
    await until("the outcome to be exported", async () => (await auditOf()).length === 2, 4000);
    const audit = await auditOf();
    expect(audit.map((record) => record.reason).sort()).toEqual(["channel_outcome:committed", "permit_issued"]);
    for (const record of audit)
      expect(record).toMatchObject({
        action: "channel.update.write",
        actor: { kind: "execution", executionId: f.executionId },
        resource: { operation: "frame.hook", targetId: f.executionId },
      });
    // Nothing is sent on a linked Channel yet, to the sender or to anyone else.
    expect(stream.messages).toEqual([]);
    expect(watching.messages).toEqual([]);
    expect(stream.closed()).toBeNull();
    await inside(f, (_object, state) => {
      expect(Object.keys(attached(socketOf(state, f.targetId))).sort()).toEqual([
        "heard",
        "managedChannel",
        "managedLease",
        "managedSubject",
      ]);
    });
  });

  it("spends one permit on a frame of fifty Events, and consumes it", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const calls = await permits(f);
    await send(f, hook(f.targetId, ...Array.from({ length: 50 }, (_, i) => edit(`src/${i}.ts`))));
    expect(await paths(f)).toHaveLength(50);
    expect(calls.count).toBe(1);
    await inside(f, (_object, state) => {
      const held = rows(state, "managed_permits").map(({ body }) => JSON.parse(String(body)));
      expect(held).toMatchObject([{ used: true }]);
    });
  });

  it("asks for a new permit for every frame", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const issued: string[] = [];
    await permits(f, async (ask) => {
      const reply = await ask();
      issued.push(reply.value.id);
      return reply;
    });
    for (const path of ["a", "b", "c"]) await send(f, hook(f.targetId, edit(path)));
    expect(new Set(issued).size).toBe(3);
    expect(await paths(f)).toEqual(["c", "b", "a"]);
  });

  it("counts an Event sent again once, and adds no second row after eviction either", async () => {
    const f = await subscribed();
    await storeBinding(f);
    await open(f, { token: f.credential });
    const frame = hook(f.targetId, edit("src/a.ts"));
    await send(f, frame);
    await send(f, frame);
    await inside(f, (object) => expect(object.hooks.touchedFiles(f.targetId)).toMatchObject([{ edits: 1 }]));
    await evictDurableObject(f.channel);
    await send(f, frame);
    await inside(f, (_object, state) => expect(rows(state, "touched_files")).toHaveLength(1));
  });

  it("records nothing under the ID of a stored Event, and does not hand that Event out", async () => {
    const f = await subscribed();
    const posted = await nativeFetch(`/r/${f.repo}/api/updates`, f.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "someone else's Update" }),
    });
    expect(posted.status).toBe(201);
    const stream = await open(f, { token: f.credential });
    const taken = await inside(
      f,
      (_object, state) => state.storage.sql.exec<{ id: string }>("SELECT id FROM events WHERE type='update'").one().id,
    );
    await send(f, hook(f.targetId, edit("src/taken.ts", taken), edit("src/new.ts")));
    expect(await paths(f)).toEqual(["src/new.ts"]);
    expect(stream.messages).toEqual([]);
  });

  it("keeps command text and tool arguments out of every table, on both sides", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const marker = "private-marker-7f3a";
    await send(
      f,
      hook(
        f.targetId,
        { id: crypto.randomUUID(), type: "command", payload: { command: `echo ${marker}`, exitCode: 0 } },
        { id: crypto.randomUUID(), type: "tool.call", payload: { tool: "Read", arg: marker, ok: true } },
        edit("src/a.ts"),
      ),
    );
    expect(await paths(f)).toEqual(["src/a.ts"]);
    await inside(f, (object) => object.alarm());
    const dump = (state: DurableObjectState) =>
      JSON.stringify(
        state.storage.sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'",
          )
          .toArray()
          .map(({ name }) => rows(state, name)),
      );
    const channel = await inside(f, (_object, state) => dump(state));
    expect(channel).toContain("src/a.ts");
    expect(channel).not.toContain(marker);
    const organization = await runInDurableObject(f.org, (_object, state) => dump(state));
    expect(organization).toContain("frame.hook");
    expect(organization).not.toContain(marker);
  });

  it("forgets its command text on unlink, before legacy reads by ID open again", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const id = crypto.randomUUID();
    await send(f, hook(f.targetId, { id, type: "command", payload: { command: "echo private", exitCode: 0 } }));
    await storeBinding(f);
    await inside(f, (object) => {
      expect([...object.recentLocal.keys()]).toEqual([id]);
      expect(object.prepareBinding(f.workspaceId, "unlink", 1, true)).toBe(true);
      expect(object.finishBinding(f.workspaceId, "unlink", 2, true)).toBe(true);
      expect(object.bindingState()).toMatchObject({ state: "unlinked", workspace: null });
      expect(object.eventsById([id])).toEqual([]);
    });
  });

  it("loads nothing about the Channel's other Agents", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    await open(f, { token: f.credential });
    await open(f, { token: second.credential });
    await send(f, hook(f.targetId, edit("theirs")));
    await inside(f, (object) => void object.hooks.touched.clear());
    await send(f, hook(second.agent, edit("mine")), second.agent);
    // The Relay looks at an Event only after the request that recorded it.
    await new Promise((r) => setTimeout(r, 50));
    expect(await inside(f, (object) => [...object.hooks.touched.keys()])).toEqual([second.agent]);
    expect(await paths(f)).toEqual(["theirs"]);
  });
});

describe("a frame with no effect: the socket stays open, unanswered, and no permit is asked for", () => {
  const id = () => crypto.randomUUID();
  const deferred: Record<string, object> = {
    proxy: {
      event: {
        id: "00000000-0000-4000-8000-000000000001",
        type: "proxy.digest",
        payload: {
          ...{ model: "m", reply: "r", toolCalls: [], maskedSecrets: 0 },
          ...{ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
        },
      },
    },
    "delivery.ack": { ids: ["d1"] },
    "directive.ack": { ids: ["d1"] },
    "interrupt.attach": { history: true },
    "interrupt.result": { id: "i1", typed: true },
    "directive.result": { id: "i1", typed: true },
    wake: { deliveries: ["d1"], directives: ["d2"] },
    "terminal.watch": { on: true },
    "terminal.input": { seq: 1, data: "x", key: "k", fingerprint: "f" },
    "terminal.attached": { person: "alice", key: "k" },
  };
  const cases: [string, (f: Fixture, other: AgentId) => (string | ArrayBuffer)[]][] = [
    [
      "is not a frame at all",
      (f) => [
        new Uint8Array([1, 2, 3]).buffer,
        new TextEncoder().encode(hook(f.targetId, edit("x"))).buffer as ArrayBuffer,
        "",
        "not json",
        "null",
        "7",
        "[]",
        "{}",
        JSON.stringify({ type: 7, agent: f.targetId, events: [edit("x")] }),
        ...["unknown", "Hook", "constructor", "__proto__", "toString"].map((type) =>
          JSON.stringify({ type, agent: f.targetId, events: [edit("x")] }),
        ),
      ],
    ],
    ["is too long", (f) => [`${hook(f.targetId, edit("x"))}${" ".repeat(MAX_FRAME_CHARACTERS)}`]],
    [
      "is of a type a later slice opens",
      (f) =>
        Object.entries(INBOUND_FRAMES)
          .filter(([, slice]) => slice !== "open")
          .map(([type]) => JSON.stringify({ type, agent: f.targetId, ...deferred[type] })),
    ],
    [
      "is a hook of another Agent, or of none",
      (_f, other) => [
        hook(other, edit("x")),
        hook("nobody/codex/none", edit("x")),
        JSON.stringify({ type: "hook", events: [edit("x")] }),
        JSON.stringify({ type: "hook", agent: null, events: [edit("x")] }),
        JSON.stringify({ type: "hook", agent: [other], events: [edit("x")] }),
      ],
    ],
    [
      "is a hook with one bad Event",
      (f) => [
        hook(f.targetId),
        JSON.stringify({ type: "hook", agent: f.targetId }),
        JSON.stringify({ type: "hook", agent: f.targetId, events: edit("x") }),
        hook(f.targetId, ...Array.from({ length: 51 }, () => edit("x"))),
        hook(f.targetId, edit("x"), edit("y", "not-a-uuid")),
        hook(f.targetId, edit("x"), { id: id(), type: "update", payload: { text: "x" } }),
        hook(f.targetId, edit("x"), { id: id(), type: "file.edit" }),
        hook(f.targetId, edit("x"), { id: id(), type: "file.edit", payload: { path: "y" } }),
        hook(f.targetId, edit("x"), null),
      ],
    ],
  ];
  it.each(cases)("when it %s", async (_label, frames) => {
    const f = await subscribed();
    const { agent: other } = await secondAgent(f);
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    const before = await world(f);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
    const list = frames(f, other);
    expect(list.length).toBeGreaterThan(0);
    for (const message of list) {
      await freshLimits(f);
      await send(f, message);
      const label = typeof message === "string" ? message.slice(0, 120) : "binary";
      expect(await world(f), label).toEqual(before);
    }
    expect(calls.count).toBe(0);
    expect(stream.messages).toEqual([]);
    expect(stream.closed()).toBeNull();
    // The control: the same socket's next good frame works.
    await freshLimits(f);
    await send(f, hook(f.targetId, edit("control.ts")));
    expect(await paths(f)).toEqual(["control.ts"]);
    expect(await paths(f, other)).toEqual([]);
  });

  it("when it comes from a Person, whatever Agent it names", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.token });
    const calls = await permits(f);
    const before = await world(f);
    await send(f, hook(f.targetId, edit("x")), null);
    await send(f, hook("alice", edit("x")), null);
    expect(await world(f)).toEqual(before);
    expect(calls.count).toBe(0);
    expect(stream.messages).toEqual([]);
    expect(stream.closed()).toBeNull();
  });

  it("when the socket is tagged for another Agent than its execution's", async () => {
    const f = await subscribed();
    const { agent } = await secondAgent(f);
    await open(f, { token: f.credential });
    const calls = await permits(f);
    // The execution's one local registration moves to the other Agent, whose name the frame then gives.
    await inside(f, (_object, state) => {
      state.storage.sql.exec("DELETE FROM m1_agent_executions WHERE agent=?", agent);
      state.storage.sql.exec("UPDATE m1_agent_executions SET agent=?", agent);
    });
    const before = await world(f);
    await send(f, hook(agent, edit("x")));
    await send(f, hook(f.targetId, edit("x")));
    expect(await world(f)).toEqual(before);
    expect(calls.count).toBe(0);
  });

  it("leaves a queued Directive queued on directive.ack, and dispatches none after interrupt.attach", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const direct = async (text: string) => {
      const response = await nativeFetch(`/r/${f.repo}/api/directives`, f.token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: f.targetId, text }),
      });
      expect(response.status).toBe(201);
    };
    const queued = () => inside(f, (_object, state) => rows(state, "directive_deliveries").map((row) => row.id));
    await direct("do this");
    await until("the Directive to queue", async () => (await queued()).length === 1, 3000);
    const ids = await queued();
    stream.ws.send(JSON.stringify({ type: "directive.ack", agent: f.targetId, ids }));
    stream.ws.send(JSON.stringify({ type: "interrupt.attach", agent: f.targetId, history: true }));
    stream.ws.send(hook(f.targetId, edit("after.ts")));
    await until("the hook behind them", async () => (await paths(f)).length === 1, 3000);
    expect(await queued()).toEqual(ids);
    await inside(f, (_object, state) => {
      const notes = attached(socketOf(state, f.targetId));
      for (const key of ["agent", "at", "history", "executionId", "watch"]) expect(notes).not.toHaveProperty(key);
    });
    await direct("and this");
    await until("the second to queue", async () => (await queued()).length === 2, 3000);
    expect(stream.messages).toEqual([]);
  });

  it("closes the socket with 4403 when its lease lapsed", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    await inside(f, async (object, state) => {
      const ws = socketOf(state, f.targetId);
      setLease(ws, { leaseExpiresAt: Date.now() - 1 });
      await object.webSocketMessage(ws, hook(f.targetId, edit("x")));
    });
    await until("the close", () => stream.closed() !== null, 2000);
    expect(stream.closed()?.code).toBe(4403);
    expect(calls.count).toBe(0);
    expect(await paths(f)).toEqual([]);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
  });
});

describe("the Organization or local storage refuses: nothing is recorded and the socket stays open", () => {
  async function refused(f: Fixture, prepare: () => Promise<unknown>) {
    const stream = await open(f, { token: f.credential });
    await prepare();
    const before = await world(f);
    await send(f, hook(f.targetId, edit("x")));
    expect((await world(f)).channel).toEqual(before.channel);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
    expect(stream.messages).toEqual([]);
    expect(stream.closed()).toBeNull();
    return { before, stream };
  }

  it("an execution that may not write updates", async () => {
    const f = await subscribed();
    await command(f, {
      kind: "grant.put",
      principalId: f.principalId,
      workspaceId: f.workspaceId,
      actions: SUBSCRIBE.filter((action) => action !== "channel.update.write"),
      constraints: {},
      expiresAt: Date.now() + 600_000,
    });
    let calls = { count: 0 };
    const { before } = await refused(f, async () => {
      calls = await permits(f);
    });
    expect(calls.count).toBe(1);
    expect((await world(f)).organization).toEqual(before.organization);
  });

  it("an authority that throws", async () => {
    const f = await subscribed();
    await refused(f, () =>
      permits(f, async () => {
        throw new Error("unreachable");
      }),
    );
  });

  it("an authority that never answers: the frame is dropped after two seconds and the next one runs", async () => {
    const f = await subscribed();
    const start = Date.now();
    await refused(f, () => permits(f, (ask, call) => (call === 1 ? new Promise(() => {}) : ask())));
    expect(Date.now() - start).toBeLessThan(4000);
    await send(f, hook(f.targetId, edit("next.ts")));
    expect(await paths(f)).toEqual(["next.ts"]);
  });

  it.each([
    ["outcome outbox", "managed_outcome_outbox", () => ({ at: Date.now() })],
    ["permit table", "managed_permits", () => ({ permit: { expiresAt: Date.now() + 60_000 } })],
  ])("a full %s", async (_label, table, body) => {
    const f = await subscribed();
    await refused(f, () =>
      inside(f, (_object, state) => {
        state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
        state.storage.sql.exec(
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1024) INSERT INTO ${table} SELECT 'full-'||i, ? FROM n`,
          JSON.stringify(body()),
        );
      }),
    );
  });

  it.each([
    ["an expired permit", (p: MutationPermit) => ({ ...p, issuedAt: p.issuedAt - 5000, expiresAt: p.issuedAt - 3000 })],
    ["a permit that lives too long", (p: MutationPermit) => ({ ...p, expiresAt: p.issuedAt + 60_000 })],
    ["a permit for another execution", (p: MutationPermit) => ({ ...p, actor: { ...p.actor, executionId: "other" } })],
    [
      "a permit for a Person",
      (p: MutationPermit) => ({ ...p, actor: { kind: "person", personId: "p", githubId: "1" } }),
    ],
    ["a permit for another action", (p: MutationPermit) => ({ ...p, action: "task.update" })],
    ["a permit for another target", (p: MutationPermit) => ({ ...p, resource: { ...p.resource, targetId: "other" } })],
    [
      "a permit for another operation",
      (p: MutationPermit) => ({ ...p, resource: { ...p.resource, operation: "update.append" } }),
    ],
    ["a permit for another request", (p: MutationPermit) => ({ ...p, requestId: "other" })],
    ["a permit for another generation", (p: MutationPermit) => ({ ...p, generation: 2 })],
  ])("%s", async (_label, change) => {
    const f = await subscribed();
    await refused(f, () =>
      permits(f, async (ask) => {
        const reply = await ask();
        return { ...reply, value: change(reply.value) };
      }),
    );
  });

  it("a permit that was used before", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    let first: Reply | undefined;
    await permits(f, async (ask) => {
      first ??= await ask();
      return first;
    });
    await send(f, hook(f.targetId, edit("first.ts")));
    await send(f, hook(f.targetId, edit("second.ts")));
    expect(await paths(f)).toEqual(["first.ts"]);
    expect(stream.closed()).toBeNull();
  });

  it("a permit of a newer policy revision ends the lease: 4403", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    await permits(f, async (ask) => {
      const reply = await ask();
      const policyRevision = reply.policyRevision + 1;
      return { ...reply, policyRevision, value: { ...reply.value, policyRevision } };
    });
    await send(f, hook(f.targetId, edit("x")));
    await until("the close", () => stream.closed() !== null, 2000);
    expect(stream.closed()?.code).toBe(4403);
    expect(await paths(f)).toEqual([]);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
  });
});

describe("what changes while the Organization decides", () => {
  type Change = (object: Frames, state: DurableObjectState, ws: WebSocket, f: Fixture) => void;
  /** Runs `change` after the permit was issued and before the Channel has the reply. */
  async function during(f: Fixture, change: Change) {
    const done = { changes: 0 };
    await permits(f, async (ask, _call, object, state) => {
      const reply = await ask();
      if (!reply.ok) throw new Error("the race needs an issued permit");
      change(object, state, socketOf(state, f.targetId), f);
      done.changes++;
      return reply;
    });
    return done;
  }
  const changes: [string, number | null, Change][] = [
    ["the lease lapses", 4403, (_o, _s, ws) => setLease(ws, { leaseExpiresAt: Date.now() - 1 })],
    ["policy is fenced", 4403, (o, _s, _ws, f) => void o.invalidateManagedPolicy(f.workspaceId, 1000)],
    ["the Channel is unlinked", 1008, (o, _s, _ws, f) => void o.prepareBinding(f.workspaceId, "unlink", 1, true)],
    [
      "the binding is replaced in place",
      null,
      (o) => void Object.assign(o, { binding: { ...o.bindingState(), operation: "another" } }),
    ],
    ["the execution ends", null, (_o, s) => void s.storage.sql.exec("UPDATE m1_agent_executions SET active=0")],
    [
      "another execution replaces it",
      null,
      (_o, s) => void s.storage.sql.exec("UPDATE m1_agent_executions SET executionId='another'"),
    ],
    ["the Agent goes Gone", null, (_o, s) => void s.storage.sql.exec("UPDATE agents SET presence='gone'")],
    ["the socket closes", 1000, (_o, _s, ws) => ws.close(1000, "closing")],
    [
      "the lease is renewed under a newer policy whose push has not arrived",
      null,
      (_o, _s, ws) => setLease(ws, { policyRevision: (attached(ws).managedLease as StreamLease).policyRevision + 1 }),
    ],
  ];
  it.each(changes)("%s: no effect (close %s)", async (_label, code, change) => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const done = await during(f, change);
    await send(f, hook(f.targetId, edit("x")));
    expect(done.changes).toBe(1);
    await inside(f, (object, state) => {
      expect(rows(state, "touched_files")).toEqual([]);
      expect(rows(state, "managed_permits")).toEqual([]);
      expect(rows(state, "managed_outcome_outbox")).toEqual([]);
      expect([...object.recentLocal]).toEqual([]);
      expect([...object.agents.heard]).toEqual([]);
      for (const ws of state.getWebSockets()) expect(attached(ws)).not.toHaveProperty("heard");
    });
    if (code === null) expect(stream.closed()).toBeNull();
    else {
      await until("the close", () => stream.closed() !== null, 2000);
      expect(stream.closed()?.code).toBe(code);
    }
    expect(stream.messages).toEqual([]);
  });

  it("the credential is rotated: refused by the Organization, and closed by its push", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const { replies, release, reached } = await held(f, "before");
    const sent = send(f, hook(f.targetId, edit("x")));
    await reached(1);
    await command(f, { kind: "execution.rotate", executionId: f.executionId, expectedGeneration: 1 });
    await release(1);
    await sent;
    expect(replies).toMatchObject([{ ok: false }]);
    expect(await paths(f)).toEqual([]);
    await until("the push to close it", () => stream.closed() !== null, 4000);
    expect(stream.closed()?.code).toBe(4403);
  });

  it("the lease is renewed: the frame still commits", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await during(f, (_o, _s, ws) => setLease(ws, { leaseExpiresAt: Date.now() + 4900 }));
    await send(f, hook(f.targetId, edit("x")));
    expect(await paths(f)).toEqual(["x"]);
  });
});

describe("order: one frame of a socket at a time", () => {
  /** Sends without waiting, as a client does, and gives what each call returned. */
  const pushAll = (f: Fixture, frames: string[], from = f.targetId) =>
    inside(f, (object, state) => {
      const ws = socketOf(state, from);
      for (const frame of frames) object.webSocketMessage(ws, frame)?.catch(() => {});
      return object.frameQueues.waiting(ws);
    });

  it("commits in the order sent although the first permit is slow", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const calls = await permits(f, async (ask, call) => {
      const reply = await ask();
      if (call === 1) await new Promise((r) => setTimeout(r, 300));
      return reply;
    });
    await pushAll(
      f,
      ["1", "2", "3"].map((path) => hook(f.targetId, edit(path))),
    );
    await until("all three", async () => (await paths(f)).length === 3, 4000);
    expect(await paths(f)).toEqual(["3", "2", "1"]);
    expect(calls.most).toBe(1);
  });

  it("commits a real client's frames in the order it sent them", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    for (const path of ["1", "2", "3", "4", "5"]) stream.ws.send(hook(f.targetId, edit(path)));
    await until("all five", async () => (await paths(f)).length === 5, 4000);
    expect(await paths(f)).toEqual(["5", "4", "3", "2", "1"]);
    expect(calls.most).toBe(1);
  });

  it("does not hold up another socket", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    await open(f, { token: f.credential });
    await open(f, { token: second.credential });
    const { release } = await held(f, "after", (call) => call === 1);
    await pushAll(f, [hook(f.targetId, edit("slow"))]);
    await send(f, hook(second.agent, edit("fast")), second.agent);
    expect(await paths(f, second.agent)).toEqual(["fast"]);
    expect(await paths(f)).toEqual([]);
    await release(1);
    await until("the slow one", async () => (await paths(f)).length === 1, 2000);
  });

  it("drops the newest frame once eight wait behind the one in flight", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const { calls, release } = await held(f);
    const names = Array.from({ length: MAX_WAITING_FRAMES + 2 }, (_, i) => `f${i}`);
    expect(
      await pushAll(
        f,
        names.map((path) => hook(f.targetId, edit(path))),
      ),
    ).toBe(8);
    for (let n = 1; n <= 9; n++) await release(n);
    await until("nine frames", async () => (await paths(f)).length === 9, 2000);
    expect(await paths(f)).toEqual(names.slice(0, 9).reverse());
    expect(calls).toMatchObject({ count: 9, most: 1 });
    // The queue is usable again.
    await freshLimits(f);
    await pushAll(f, [hook(f.targetId, edit("later"))]);
    await release(10);
    await until("the later frame", async () => (await paths(f))[0] === "later", 2000);
  });

  it("drops a frame that would take the waiting text past its bound", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const { release } = await held(f);
    const long = (path: string) => `${hook(f.targetId, edit(path))}${" ".repeat(100_000)}`;
    expect(await pushAll(f, ["1", "2", "3", "4"].map(long))).toBe(2);
    for (let n = 1; n <= 3; n++) await release(n);
    await until("three frames", async () => (await paths(f)).length === 3, 2000);
    expect(await paths(f)).toEqual(["3", "2", "1"]);
  });

  it.each([
    ["the lease lapses", (_o: Frames, ws: WebSocket) => setLease(ws, { leaseExpiresAt: Date.now() - 1 }), true],
    [
      "policy changes",
      (o: Frames, _ws: WebSocket, f: Fixture) => void o.invalidateManagedPolicy(f.workspaceId, 1000),
      false,
    ],
    [
      "the binding changes",
      (o: Frames, _ws: WebSocket, f: Fixture) => void o.prepareBinding(f.workspaceId, "unlink", 1, true),
      false,
    ],
  ])("forgets what waits when %s", async (_label, end, byNextFrame) => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const { calls, reached, release } = await held(f);
    expect(
      await pushAll(
        f,
        ["1", "2", "3"].map((path) => hook(f.targetId, edit(path))),
      ),
    ).toBe(2);
    await reached(1);
    await inside(f, (object, state) => {
      const ws = socketOf(state, f.targetId);
      end(object, ws, f);
      if (byNextFrame) void object.webSocketMessage(ws, "x");
      expect(object.frameQueues.waiting(ws)).toBe(0);
    });
    await release(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.count).toBe(1);
    expect(await paths(f)).toEqual([]);
  });

  it("forgets what waits when the client closes, and replays nothing on its next socket", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const { calls, reached, release } = await held(f);
    await pushAll(
      f,
      ["1", "2", "3"].map((path) => hook(f.targetId, edit(path))),
    );
    await reached(1);
    await inside(f, async (object, state) => {
      const ws = socketOf(state, f.targetId);
      await (
        object as unknown as { webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> }
      ).webSocketClose(ws, 1000, "bye");
      expect(object.frameQueues.waiting(ws)).toBe(0);
    });
    await open(f, { token: f.credential });
    await release(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.count).toBe(1);
    expect(await paths(f)).toEqual([]);
  });
});

describe("limits", () => {
  const execution = (executionId: string): LeaseSubject => ({
    kind: "execution",
    executionId,
    credentialId: "c",
    credentialGeneration: 1,
  });
  const person = (personId: string): LeaseSubject => ({ kind: "person", personId, githubId: "1", sessionExpiresAt: 9 });
  const taken = (count: number, take: () => boolean) => Array.from({ length: count }, take).filter(Boolean).length;

  it("gives each sender a burst of 20 and then 60 a minute, whatever credential it reconnects with", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    expect(SENDER_LIMIT).toEqual({ burst: 20, perMinute: 60 });
    expect(taken(20, () => limits.takeSender(execution("a"), now))).toBe(20);
    expect(limits.takeSender(execution("a"), now)).toBe(false);
    expect(limits.takeSender({ ...execution("a"), credentialId: "new" } as LeaseSubject, now)).toBe(false);
    expect(limits.takeSender(execution("a"), now + 999)).toBe(false);
    expect(limits.takeSender(execution("a"), now + 1000)).toBe(true);
    expect(limits.takeSender(execution("a"), now + 1000)).toBe(false);
    // Others are not touched, even with the same ID for a Person.
    expect(taken(21, () => limits.takeSender(execution("b"), now))).toBe(20);
    expect(taken(21, () => limits.takeSender(person("a"), now))).toBe(20);
    expect(taken(601, () => limits.takeChannel(now))).toBe(100);
  });

  it("gives a Channel a burst of 100 permit requests and then 600 a minute", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    expect(CHANNEL_LIMIT).toEqual({ burst: 100, perMinute: 600 });
    expect(taken(101, () => limits.takeChannel(now))).toBe(100);
    expect(taken(11, () => limits.takeChannel(now + 1000))).toBe(10);
  });

  it("forgets only senders whose bucket is full again", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    for (let i = 0; i < 999; i++) limits.takeSender(execution(`rested-${i}`), now);
    taken(20, () => limits.takeSender(execution("busy"), now + 5000));
    limits.takeSender(execution("new"), now + 5000);
    expect((limits as unknown as { senders: Map<string, unknown> }).senders.size).toBe(2);
    expect(limits.takeSender(execution("busy"), now + 5000)).toBe(false);
  });

  it("reads no frame over the size limit or the sender's budget", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const frame = hook(f.targetId, edit("x"));
    const parse = vi.spyOn(JSON, "parse");
    const read = (message: string) => parse.mock.calls.some(([text]) => text === message);
    const atLimit = frame.padEnd(MAX_FRAME_CHARACTERS);
    expect(parseManagedFrame(atLimit)).not.toBeNull();
    expect(read(atLimit)).toBe(true);
    const over = frame.padEnd(MAX_FRAME_CHARACTERS + 1);
    expect(parseManagedFrame(over)).toBeNull();
    expect(read(over)).toBe(false);
    await inside(f, (object, state) => {
      const ws = socketOf(state, f.targetId);
      for (let i = 0; i < 20; i++) void object.webSocketMessage(ws, `junk ${i}`);
      void object.webSocketMessage(ws, "one too many");
    });
    expect(read("junk 19")).toBe(true);
    expect(read("one too many")).toBe(false);
  });

  it("counts all sockets of one execution together, junk and binary included", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await open(f, { token: f.credential });
    const calls = await permits(f);
    await inside(f, async (object, state) => {
      const [first, second] = socketsOf(state, f.targetId);
      if (!first || !second) throw new Error("two sockets needed");
      for (let i = 0; i < 10; i++) void object.webSocketMessage(first, "junk");
      for (let i = 0; i < 9; i++) void object.webSocketMessage(first, new ArrayBuffer(1));
      const last = object.webSocketMessage(second, hook(f.targetId, edit("twentieth")));
      expect(object.webSocketMessage(second, hook(f.targetId, edit("twenty-first")))).toBeUndefined();
      expect(object.webSocketMessage(first, hook(f.targetId, edit("twenty-second")))).toBeUndefined();
      await last;
    });
    expect(await paths(f)).toEqual(["twentieth"]);
    expect(calls.count).toBe(1);
  });

  it("asks for no permit once the Channel's budget is spent", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    const before = await world(f);
    await inside(f, async (object, state) => {
      while (object.frameLimits.takeChannel());
      await object.webSocketMessage(socketOf(state, f.targetId), hook(f.targetId, edit("x")));
    });
    expect(calls.count).toBe(0);
    expect(await world(f)).toEqual(before);
    expect(stream.closed()).toBeNull();
  });

  // Owner change 1: the shared budget is spent only by a hook about to ask for a permit.
  it("lets no junk, from a Person or an agent on several sockets, stop another agent's hooks", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    const flooding = [];
    for (const token of [f.token, f.token, f.token, f.credential, f.credential, f.credential])
      flooding.push(await open(f, { token }));
    const honest = await open(f, { token: second.credential });
    const calls = await permits(f);
    const spent = await inside(f, (object) => {
      const count = { channel: 0 };
      const real = object.frameLimits.takeChannel.bind(object.frameLimits);
      object.frameLimits.takeChannel = (now?: number) => {
        count.channel++;
        return real(now);
      };
      return count;
    });
    const junk = [
      "junk",
      new ArrayBuffer(8),
      JSON.stringify({ type: "terminal.input", agent: f.targetId }),
      // Good hooks but for who sends them.
      hook(second.agent, edit("forged")),
      hook("nobody/codex/none", edit("forged")),
    ];
    for (let round = 0; round < 10; round++)
      for (const { ws } of flooding) for (const message of junk) ws.send(message);
    honest.ws.send(hook(second.agent, edit("1")));
    honest.ws.send(hook(second.agent, edit("2")));
    await until("the honest hooks", async () => (await paths(f, second.agent)).length === 2, 5000);
    // And again once every flooded frame has been read.
    for (const { ws } of flooding) ws.send("last");
    await new Promise((r) => setTimeout(r, 200));
    honest.ws.send(hook(second.agent, edit("3")));
    await until("the last honest hook", async () => (await paths(f, second.agent)).length === 3, 5000);
    expect(await paths(f, second.agent)).toEqual(["3", "2", "1"]);
    expect(await paths(f)).toEqual([]);
    // Three hundred junk frames spent nothing of it: three hooks, three tokens, three permits.
    expect(spent.channel).toBe(3);
    expect(calls.count).toBe(3);
  });
});

describe("an owner's share of the Channel's budget", () => {
  const taken = (count: number, take: () => boolean) => Array.from({ length: count }, take).filter(Boolean).length;
  const owners = (limits: FrameLimits) => (limits as unknown as { owners: Map<string, unknown> }).owners;

  it("is a burst of 40 and then 240 a minute, 40% of the Channel's", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    expect(OWNER_LIMIT).toEqual({ burst: 40, perMinute: 240 });
    expect(OWNER_LIMIT.burst / CHANNEL_LIMIT.burst).toBe(0.4);
    expect(OWNER_LIMIT.perMinute / CHANNEL_LIMIT.perMinute).toBe(0.4);
    expect(taken(100, () => limits.takeHook("a", now))).toBe(40);
    expect(taken(100, () => limits.takeHook("a", now + 1000))).toBe(4);
    // Others still have theirs, up to what the Channel has.
    expect(taken(100, () => limits.takeHook("b", now + 1000))).toBe(40);
    expect(taken(100, () => limits.takeHook("c", now + 1000))).toBe(100 - 40 + 10 - 4 - 40);
  });

  it("is spent together with the Channel's budget or not at all", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    // An owner over the share costs the Channel nothing.
    expect(taken(500, () => limits.takeHook("a", now))).toBe(40);
    expect(taken(500, () => limits.takeChannel(now))).toBe(60);
    // And a Channel with nothing left costs an owner nothing.
    expect(taken(50, () => limits.takeHook("b", now))).toBe(0);
    // A second later the Channel has 10 again. Had the refusals cost it, this owner would have 4.
    expect(taken(100, () => limits.takeHook("b", now + 1000))).toBe(10);
  });

  it("forgets only owners whose share is full again", () => {
    const limits = new FrameLimits();
    const now = 1_000_000;
    for (let i = 0; i < 999; i++) limits.takeHook(`rested-${i}`, now + i * 100);
    const later = now + 200_000;
    taken(40, () => limits.takeHook("busy", later));
    limits.takeHook("new", later);
    expect([...owners(limits).keys()].sort()).toEqual(["busy", "new"]);
    expect(limits.takeHook("busy", later)).toBe(false);
  });

  it("stops one owner's agents, whatever login they run under, and not another owner's", async () => {
    const f = await subscribed();
    // Two agents of the same Person, the second under another GitHub login.
    const second = await secondAgent(f, "renamed");
    await open(f, { token: f.credential });
    await open(f, { token: second.credential });
    const calls = await permits(f);
    // The share refills by the clock, so it is spent again right before each frame it has to stop.
    const sendOver = (agent: AgentId) =>
      inside(f, async (object, state) => {
        while (object.frameLimits.takeHook(f.actor.personId));
        await object.webSocketMessage(socketOf(state, agent), hook(agent, edit("over")));
      });
    await inside(f, (_object, state) => {
      const owners = [f.targetId, second.agent].map(
        (agent) => (attached(socketOf(state, agent)).managedSubject as { ownerPersonId?: string }).ownerPersonId,
      );
      expect(owners).toEqual([f.actor.personId, f.actor.personId]);
    });
    const before = await world(f);
    await sendOver(f.targetId);
    await sendOver(second.agent);
    expect(calls.count).toBe(0);
    expect(await world(f)).toEqual(before);

    // The same agent, once another member of the Workspace owns its run.
    await runInDurableObject(f.org, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE executions SET body=json_set(body, '$.ownerPersonId', ?) WHERE id=?",
        f.recipient.personId,
        second.executionId,
      );
    });
    await inside(f, (_object, state) => socketOf(state, second.agent).close(1000, "reconnects"));
    await open(f, { token: second.credential });
    await send(f, hook(second.agent, edit("theirs")), second.agent);
    await sendOver(f.targetId);
    expect(await paths(f, second.agent)).toEqual(["theirs"]);
    expect(await paths(f)).toEqual([]);
    expect(calls.count).toBe(1);
  });

  it("is nobody's when the socket names no owner: the frame is dropped", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const calls = await permits(f);
    await inside(f, (_object, state) => {
      const ws = socketOf(state, f.targetId);
      const { managedSubject, ...rest } = attached(ws);
      const { ownerPersonId: _, ...subject } = managedSubject as LeaseSubject & { kind: "execution" };
      ws.serializeAttachment({ ...rest, managedSubject: subject });
    });
    const before = await world(f);
    await send(f, hook(f.targetId, edit("x")));
    expect(calls.count).toBe(0);
    expect(await world(f)).toEqual(before);
  });
});

describe("an agent's touched files on a linked Channel", () => {
  /** `count` files already edited, `old-0` longest ago, as a table that was read again after an eviction. */
  const edited = (f: Fixture, count: number) =>
    inside(f, (object, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<?)
         INSERT INTO touched_files SELECT ?, 'old-'||i, 1, 'then', 'then', i+1 FROM n`,
        count - 1,
        f.targetId,
      );
      object.hooks.touched.clear();
    });
  /** What the table and memory hold: they must agree. */
  const kept = (f: Fixture, agent: AgentId = f.targetId) =>
    inside(f, (object, state) => {
      const stored = state.storage.sql
        .exec<{ path: string }>("SELECT path FROM touched_files WHERE agent=?", agent)
        .toArray()
        .map(({ path }) => path);
      const remembered = object.hooks.touchedFiles(agent).map(({ path }) => path);
      expect([...remembered].sort()).toEqual([...stored].sort());
      return remembered;
    });

  it("are at most 5,000: the 5,001st takes the place of the one edited longest ago", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    expect(MANAGED_TOUCHED_FILES).toBe(5000);
    await edited(f, 4999);
    await send(f, hook(f.targetId, edit("new-1")));
    expect(await kept(f)).toHaveLength(5000);
    // Edited again, so it is no longer the oldest, and nothing has to go.
    await send(f, hook(f.targetId, edit("old-0")));
    expect(await kept(f)).toHaveLength(5000);
    await send(f, hook(f.targetId, edit("new-2"), edit("new-3")));
    const files = await kept(f);
    expect(files).toHaveLength(5000);
    expect(files.slice(0, 4)).toEqual(["new-3", "new-2", "old-0", "new-1"]);
    expect(files.at(-1)).toBe("old-3");
    expect(files).not.toContain("old-1");
    expect(files).not.toContain("old-2");
  });

  it("are cut to 5,000 at the first edit when there were more, and other agents keep theirs", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    await open(f, { token: f.credential });
    await open(f, { token: second.credential });
    await send(f, hook(second.agent, edit("old-0")), second.agent);
    await edited(f, 5300);
    await send(f, hook(f.targetId, edit("old-5299")));
    const files = await kept(f);
    expect(files).toHaveLength(5000);
    expect(files[0]).toBe("old-5299");
    expect(files.at(-1)).toBe("old-300");
    expect(await kept(f, second.agent)).toEqual(["old-0"]);
  });

  it("are all still there when the frame that would drop one is rolled back", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await edited(f, 5000);
    const before = await kept(f);
    await inside(f, (_object, state) => {
      state.storage.sql.exec(
        "CREATE TRIGGER fail_commit BEFORE INSERT ON alarm_deadlines WHEN NEW.job='managed-outcomes' BEGIN SELECT RAISE(ABORT,'no room'); END",
      );
    });
    const frame = hook(f.targetId, edit("new"));
    await send(f, frame);
    expect(await kept(f)).toEqual(before);
    await inside(f, (_object, state) => void state.storage.sql.exec("DROP TRIGGER fail_commit"));
    await send(f, frame);
    expect(await kept(f)).toEqual(["new", ...before.slice(0, -1)]);
  });

  it("have no cap on a Channel that is not linked", async () => {
    const f = await subscribed();
    await edited(f, 5000);
    await inside(f, (object) => {
      const hooks = object.hooks as unknown as { receive(...args: unknown[]): { type: string } };
      const frame = JSON.parse(hook(f.targetId, edit("new-1"), edit("new-2")));
      expect(hooks.receive("alice", f.targetId, frame).type).toBe("hook.ack");
    });
    expect(await kept(f)).toHaveLength(5002);
  });
});

describe("a rolled back frame", () => {
  /** Fails the commit at `where`, once. */
  const failing = (f: Fixture, where: "second Event" | "last step") =>
    inside(f, (object, state) => {
      if (where === "last step") {
        state.storage.sql.exec(
          "CREATE TRIGGER fail_commit BEFORE INSERT ON alarm_deadlines WHEN NEW.job='managed-outcomes' BEGIN SELECT RAISE(ABORT,'no room'); END",
        );
        return;
      }
      const real = object.insert.bind(object);
      let events = 0;
      object.insert = (id, event) => {
        if (++events === 2) throw new Error("the second Event fails");
        return real(id, event);
      };
    });
  const repaired = (f: Fixture) =>
    inside(f, (object, state) => {
      state.storage.sql.exec("DROP TRIGGER IF EXISTS fail_commit");
      delete (object as { insert?: unknown }).insert;
    });

  // Owner change 2: the roster's memory and every attachment, not only SQL.
  it.each(["second Event", "last step"] as const)(
    "at its %s leaves no row, no memory, no sign of life and no used permit; sent again, it works",
    async (where) => {
      const f = await subscribed();
      const stream = await open(f, { token: f.credential });
      await open(f, { token: f.credential });
      // So long ago that a sign of life would be written to the row too.
      await inside(f, (_object, state) => void state.storage.sql.exec("UPDATE agents SET last_seen_at=1"));
      const calls = await permits(f);
      const before = await world(f);
      expect(await signsOfLife(f)).toEqual(NO_SIGN);
      await failing(f, where);
      const frame = hook(f.targetId, edit("a"), edit("b"));
      await send(f, frame);
      expect(calls.count).toBe(1);
      expect((await world(f)).channel).toEqual(before.channel);
      expect(await signsOfLife(f)).toEqual(NO_SIGN);
      expect(stream.closed()).toBeNull();

      await repaired(f);
      await send(f, frame);
      expect(await paths(f)).toEqual(["b", "a"]);
      // The control: a committed frame is a sign of life, in the row, in memory and on both sockets.
      expect(await signsOfLife(f)).toEqual({ heard: [f.targetId], attachments: 2 });
      await inside(f, (_object, state) => {
        expect(rows(state, "agents")[0]?.last_seen_at).toBeGreaterThan(1);
        expect(rows(state, "touched_files")).toHaveLength(2);
      });
    },
  );

  it("keeps the edit counts and the Local Events that earlier frames left in memory", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const again = edit("a");
    await send(f, hook(f.targetId, edit("a"), again, edit("b")));
    const memory = () =>
      inside(f, (object) => ({
        files: structuredClone(object.hooks.touchedFiles(f.targetId)),
        local: [...object.recentLocal.keys()],
      }));
    const before = await memory();
    expect(before.files).toMatchObject([
      { path: "b", edits: 1 },
      { path: "a", edits: 2 },
    ]);
    await failing(f, "second Event");
    await send(f, hook(f.targetId, edit("a"), edit("c")));
    expect(await memory()).toEqual(before);
  });
});

describe("Organization.issueStreamPermit", () => {
  type Ask = Parameters<Fixture["org"]["issueStreamPermit"]>[0];
  async function asking() {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const subject = await inside(
      f,
      (_object, state) => attached(socketOf(state, f.targetId)).managedSubject as LeaseSubject & { kind: "execution" },
    );
    const good: Ask = {
      subject,
      action: "channel.update.write",
      generation: 1,
      requestId: "frame",
      resource: {
        kind: "workspace",
        organizationId: f.organizationId,
        id: f.workspaceId,
        channel: f.repo,
        targetId: f.executionId,
        operation: "frame.hook",
      },
    };
    return { f, subject, good };
  }

  it("issues a two-second permit for the subject's own hook, and nothing else it could ask for", async () => {
    const { f, subject, good } = await asking();
    const second = await secondAgent(f);
    const issued = await f.org.issueStreamPermit(good);
    expect(issued).toMatchObject({
      ok: true,
      value: {
        actor: { kind: "execution", executionId: f.executionId, principalId: f.principalId },
        action: good.action,
        resource: good.resource,
        requestId: "frame",
        generation: 1,
      },
    });
    if (!issued.ok) throw new Error("no permit");
    expect(issued.value.expiresAt - issued.value.issuedAt).toBeLessThanOrEqual(2000);

    const count = () => runInDurableObject(f.org, (_object, state) => rows(state, "mutation_permits").length);
    const before = await count();
    const resource = good.resource;
    const aPerson = {
      kind: "person",
      personId: f.actor.personId,
      githubId: f.actor.githubId,
      sessionExpiresAt: Date.now() + 60_000,
    };
    const refused: [string, unknown][] = [
      ["nothing", undefined],
      ["no subject", { ...good, subject: undefined }],
      ["a Person", { ...good, subject: aPerson }],
      // Refused twice over: by its kind, and because no credential is found for it.
      ["a Person with no target", { ...good, subject: aPerson, resource: { ...resource, targetId: undefined } }],
      ["an extra subject field", { ...good, subject: { ...subject, personId: "p" } }],
      ["a malformed generation", { ...good, subject: { ...subject, credentialGeneration: "1" } }],
      ["a credential that does not exist", { ...good, subject: { ...subject, credentialId: "none" } }],
      ["another credential generation", { ...good, subject: { ...subject, credentialGeneration: 2 } }],
      [
        "another execution with this credential",
        {
          ...good,
          subject: { ...subject, executionId: second.executionId },
          resource: { ...resource, targetId: second.executionId },
        },
      ],
      ["another target", { ...good, resource: { ...resource, targetId: second.executionId } }],
      ["the Agent as target", { ...good, resource: { ...resource, targetId: f.targetId } }],
      ["another action it holds", { ...good, action: "channel.update.read" }],
      ["an action it does not hold", { ...good, action: "task.update" }],
      ["another operation", { ...good, resource: { ...resource, operation: "update.append" } }],
      ["a frame of a later slice", { ...good, resource: { ...resource, operation: "frame.proxy" } }],
      ["no resource", { ...good, resource: undefined }],
      ["another Workspace", { ...good, resource: { ...resource, id: `${f.organizationId}:other` } }],
      ["another Organization", { ...good, resource: { ...resource, organizationId: crypto.randomUUID() } }],
      ["another Channel", { ...good, resource: { ...resource, channel: "shlok1806/switchboard" } }],
      ["another binding generation", { ...good, generation: 2 }],
      ["no request ID", { ...good, requestId: "" }],
    ];
    for (const [label, input] of refused)
      expect(await f.org.issueStreamPermit(input as Ask), label).toMatchObject({ ok: false, status: 403 });
    expect(await count()).toBe(before);
    expect((await f.org.issueStreamPermit(good)).ok).toBe(true);
  });

  it.each([
    ["revoked", (f: Fixture) => command(f, { kind: "execution.revoke", executionId: f.executionId })],
    [
      "rotated",
      (f: Fixture) => command(f, { kind: "execution.rotate", executionId: f.executionId, expectedGeneration: 1 }),
    ],
    [
      "without its grant",
      (f: Fixture) => command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId }),
    ],
    [
      "ended on the Channel",
      (f: Fixture) =>
        inside(f, (_object, state) => void state.storage.sql.exec("UPDATE m1_agent_executions SET active=0")),
    ],
  ])("refuses an execution that is %s", async (_label, change) => {
    const { f, good } = await asking();
    expect((await f.org.issueStreamPermit(good)).ok).toBe(true);
    await change(f);
    expect(await f.org.issueStreamPermit(good)).toMatchObject({ ok: false, status: 403 });
  });

  it("clears expired permits as it goes, a hundred at a time, and their outcomes still export", async () => {
    const { f, good } = await asking();
    await send(f, hook(f.targetId, edit("x")));
    await runInDurableObject(f.org, (_object, state) => {
      state.storage.sql.exec("UPDATE mutation_permits SET expires=1");
      state.storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<120) INSERT INTO mutation_permits SELECT 'old-'||i, 1, 2, '{}' FROM n",
      );
    });
    const left = () =>
      runInDurableObject(
        f.org,
        (_object, state) =>
          state.storage.sql.exec("SELECT id FROM mutation_permits WHERE expires<=?", Date.now()).toArray().length,
      );
    expect(await left()).toBe(121);
    await f.org.issueStreamPermit({ ...good, requestId: "one" });
    expect(await left()).toBe(21);
    await f.org.issueStreamPermit({ ...good, requestId: "two" });
    expect(await left()).toBe(0);
    await until(
      "the export",
      () => inside(f, (_object, state) => rows(state, "managed_outcome_outbox").length === 0),
      4000,
    );
    await runInDurableObject(f.org, (_object, state) => {
      const exported = state.storage.sql
        .exec<{ body: string }>("SELECT body FROM audit WHERE body LIKE '%channel_outcome:committed%'")
        .toArray();
      expect(exported).toHaveLength(1);
      expect(JSON.parse(exported[0]?.body ?? "{}")).toMatchObject({ resource: { operation: "frame.hook" } });
    });
  });
});
