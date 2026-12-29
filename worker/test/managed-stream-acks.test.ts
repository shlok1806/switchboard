// B4a-4a: what a linked Channel answers to an agent's frame. Only the socket that sent it hears
// anything, only while its lease, link and execution stand, and never about someone else's Event.
// To show that nothing was sent, a test either spies on every socket's `send`, or sends a good
// control frame last and finds its ack to be the only message.
import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId, ChannelEvent } from "../../shared/src/index";
import { FrameLimits } from "../src/managed-frames";
import { LocalMutationPermits } from "../src/policy-permits";
import type { StreamLease } from "../src/stream-lease";
import { nativeFetch } from "./m1-helpers";
import {
  attached,
  closeClients,
  command,
  edit,
  type Fixture,
  type Frames,
  failing,
  freshLimits,
  hook,
  insideFrames as inside,
  open,
  paths,
  permits,
  type Reply,
  repaired,
  rows,
  SUBSCRIBE,
  secondAgent,
  send,
  setLease,
  socketOf,
  socketsOf,
  storeBinding,
  subscribed,
  until,
  world,
} from "./managed-stream-cases";

beforeEach(reset);
afterEach(() => {
  vi.restoreAllMocks();
  closeClients();
});

type Stream = Awaited<ReturnType<typeof open>>;
const received = (stream: Stream) => stream.messages.map((text) => JSON.parse(String(text)));
/** Waits for the `count`th message, and gives all there are. */
async function answers(stream: Stream, count: number) {
  await until(`answer ${count}`, () => stream.messages.length >= count, 3000);
  return received(stream);
}
/** The Event the Channel remembers under `id`. */
const recorded = async (f: Fixture, id: string) =>
  (await inside(f, (object) => object.recentLocal.get(id))) as ChannelEvent;
/** The ack of a frame with these Events, all of them its sender's own. */
const ackOf = async (f: Fixture, ...events: { id: string }[]) => ({
  type: "hook.ack",
  recorded: events.map(({ id }) => id),
  events: await Promise.all(events.map(({ id }) => recorded(f, id))),
});
/** Sends a good hook last, and gives what the client heard before its ack. */
async function beforeControl(f: Fixture, stream: Stream, agent: AgentId = f.targetId) {
  await freshLimits(f);
  const control = edit("control.ts");
  stream.ws.send(hook(agent, control));
  const isAck = (message: { recorded?: string[] }) => message.recorded?.includes(control.id) ?? false;
  await until("the control's ack", () => received(stream).some(isAck), 3000);
  const all = received(stream);
  expect(all.at(-1)).toEqual(await ackOf(f, control));
  return all.slice(0, -1);
}

type Change = (object: Frames, state: DurableObjectState, ws: WebSocket, f: Fixture) => void;
/** Runs `change` between the next commit and its ack: the sign of life is what runs there. */
const afterCommit = (f: Fixture, change: Change) =>
  inside(f, (object, state) => {
    const done = { changes: 0, committed: false, open: false };
    const agents = object.agents as unknown as { touch?: (...args: unknown[]) => unknown };
    const touch = agents.touch;
    if (!touch) throw new Error("no roster");
    agents.touch = (...args) => {
      delete agents.touch;
      const result = touch.apply(agents, args);
      const ws = socketOf(state, f.targetId);
      done.committed = rows(state, "touched_files").length > 0;
      change(object, state, ws, f);
      done.changes++;
      done.open = ws.readyState === WebSocket.READY_STATE_OPEN;
      return result;
    };
    return done;
  });
/**
 * Every message the Channel tries to send from now on, on any socket. `each` runs right before one is
 * sent. The test runner's own socket sends arrays, and the Channel only objects.
 */
function sends(each: (ws: WebSocket) => void = () => {}) {
  const sent: string[] = [];
  const real = WebSocket.prototype.send;
  vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (this: WebSocket, message) {
    if (typeof message === "string" && message.startsWith("{")) {
      sent.push(message);
      each(this);
    }
    real.call(this, message);
  });
  return sent;
}
/** Moves the clock both sides read, and gives the socket a lease that outlives the move. */
const clock = async (f: Fixture) => {
  await inside(f, (_object, state) => setLease(socketOf(state, f.targetId), { leaseExpiresAt: Date.now() + 4900 }));
  const real = Date.now.bind(Date);
  const moved = { by: 0 };
  vi.spyOn(Date, "now").mockImplementation(() => real() + moved.by);
  return moved;
};

describe("hook.ack", () => {
  it("goes to the sending socket only, with its Events as recorded", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    const stream = await open(f, { token: f.credential });
    const sameAgent = await open(f, { token: f.credential });
    const otherAgent = await open(f, { token: second.credential });
    const person = await open(f, { token: f.token });
    const events = [
      edit("src/a.ts"),
      { id: crypto.randomUUID(), type: "command", payload: { command: "npm test", exitCode: 0 } },
      { id: crypto.randomUUID(), type: "turn.end", payload: { turn: 3 } },
    ];
    stream.ws.send(hook(f.targetId, ...events));
    const [ack] = await answers(stream, 1);
    expect(ack).toEqual(await ackOf(f, ...events));
    expect(ack.events).toMatchObject(
      events.map((event) => ({ ...event, actor: { kind: "agent", agentId: f.targetId }, capture: "hook" })),
    );
    expect(await beforeControl(f, sameAgent)).toEqual([]);
    expect(await beforeControl(f, otherAgent, second.agent)).toEqual([]);
    expect(stream.messages).toHaveLength(1);
    expect(person.messages).toEqual([]);
  });

  it("lists a session's start and end without an Event", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const own = edit("src/a.ts");
    const start = { id: crypto.randomUUID(), type: "session.start", payload: { cwd: "/repo", resumed: false } };
    const end = { id: crypto.randomUUID(), type: "session.end", payload: { reason: "exit" } };
    stream.ws.send(hook(f.targetId, start, own, end));
    expect(await answers(stream, 1)).toEqual([
      { type: "hook.ack", recorded: [start.id, own.id, end.id], events: [await recorded(f, own.id)] },
    ]);
  });

  it("answers a repeated frame again with the same Event, recorded once", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const own = edit("src/a.ts");
    for (let i = 0; i < 2; i++) stream.ws.send(hook(f.targetId, own));
    const [first, again] = await answers(stream, 2);
    expect(first).toEqual(await ackOf(f, own));
    expect(again).toEqual(first);
    await inside(f, (object) => {
      expect(object.recentLocal.size).toBe(1);
      expect(object.hooks.touchedFiles(f.targetId)).toMatchObject([{ path: "src/a.ts", edits: 1 }]);
    });
    // Twice in one frame: recorded once, and given once.
    const twice = edit("src/b.ts");
    stream.ws.send(hook(f.targetId, twice, twice));
    expect((await answers(stream, 3))[2]).toEqual({
      type: "hook.ack",
      recorded: [twice.id, twice.id],
      events: [await recorded(f, twice.id)],
    });
  });

  it("answers a frame repeated on the agent's next socket with the same Event", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const own = edit("src/a.ts");
    stream.ws.send(hook(f.targetId, own));
    const [first] = await answers(stream, 1);
    await inside(f, (_object, state) => socketOf(state, f.targetId).close(1000, "reconnects"));
    const next = await open(f, { token: f.credential });
    next.ws.send(hook(f.targetId, own));
    expect(await answers(next, 1)).toEqual([first]);
    expect(first.events).toEqual([await recorded(f, own.id)]);
  });

  it("lists another agent's ID without its Event", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    const theirs = await open(f, { token: second.credential });
    const stream = await open(f, { token: f.credential });
    const taken = edit("src/theirs.ts");
    theirs.ws.send(hook(second.agent, taken));
    expect(await answers(theirs, 1)).toEqual([await ackOf(f, taken)]);
    const own = edit("src/mine.ts");
    stream.ws.send(hook(f.targetId, edit("src/guess.ts", taken.id), own));
    expect(await answers(stream, 1)).toEqual([
      { type: "hook.ack", recorded: [taken.id, own.id], events: [await recorded(f, own.id)] },
    ]);
    expect(await paths(f)).toEqual(["src/mine.ts"]);
  });

  it("gives no Event of the same agent's earlier execution", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const earlier = edit("src/earlier.ts");
    stream.ws.send(hook(f.targetId, earlier));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, earlier)]);
    // The first run ends and the same agent starts another.
    await command(f, { kind: "execution.revoke", executionId: f.executionId });
    await until("the push to close the first", () => stream.closed() !== null, 4000);
    const started = await command(f, {
      kind: "execution.start",
      principalId: f.principalId,
      workspaceId: f.workspaceId,
      cli: "codex",
      registration: { agentId: f.targetId, sessionId: "session", channel: f.repo },
    });
    const { execution, secret } = started.value;
    if (!execution || !secret) throw new Error("no second execution");
    await inside(f, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE m1_agent_executions SET executionId=?, active=1 WHERE agent=?",
        execution.id,
        f.targetId,
      );
    });
    const next = await open(f, { token: secret });
    const own = edit("src/now.ts");
    next.ws.send(hook(f.targetId, earlier, own));
    expect(await answers(next, 1)).toEqual([
      { type: "hook.ack", recorded: [earlier.id, own.id], events: [await recorded(f, own.id)] },
    ]);
    // It is still remembered: it was kept back, not forgotten.
    expect(await recorded(f, earlier.id)).toMatchObject(earlier);
  });

  it("gives no Event once the execution has moved to another Agent", async () => {
    const f = await subscribed();
    const { agent } = await secondAgent(f);
    const stream = await open(f, { token: f.credential });
    const old = edit("src/old.ts");
    stream.ws.send(hook(f.targetId, old));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, old)]);
    // Moved on both sides: the Organization asks the Channel about the Agent in its own record.
    await inside(f, (_object, state) => {
      state.storage.sql.exec("DELETE FROM m1_agent_executions WHERE agent=?", agent);
      state.storage.sql.exec("UPDATE m1_agent_executions SET agent=?", agent);
    });
    await runInDurableObject(f.org, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE executions SET body=json_set(body, '$.legacyAgentId', ?) WHERE id=?",
        agent,
        f.executionId,
      );
    });
    // The first socket is tagged for the old Agent.
    const next = await open(f, { token: f.credential });
    const own = edit("src/new.ts");
    next.ws.send(hook(agent, old));
    next.ws.send(hook(agent, own));
    expect(await answers(next, 2)).toEqual([{ type: "hook.ack", recorded: [old.id], events: [] }, await ackOf(f, own)]);
    expect(await recorded(f, own.id)).toMatchObject({ actor: { agentId: agent } });
  });

  it("gives no stored Event, the sender's own Update included", async () => {
    const f = await subscribed();
    for (const [token, text] of [
      [f.credential, "the agent's own Update"],
      [f.token, "its owner's Update"],
    ] as const) {
      const posted = await nativeFetch(`/r/${f.repo}/api/updates`, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      expect(posted.status).toBe(201);
    }
    const stored = await inside(f, (_object, state) =>
      state.storage.sql
        .exec<{ id: string; kind: string }>(
          "SELECT id, json_extract(actor, '$.kind') AS kind FROM events WHERE type='update' ORDER BY seq",
        )
        .toArray(),
    );
    expect(stored.map(({ kind }) => kind)).toEqual(["agent", "person"]);
    const ids = stored.map(({ id }) => id);
    const stream = await open(f, { token: f.credential });
    stream.ws.send(hook(f.targetId, ...ids.map((id) => edit("src/guess.ts", id))));
    expect(await answers(stream, 1)).toEqual([{ type: "hook.ack", recorded: ids, events: [] }]);
    expect(await paths(f)).toEqual([]);
  });

  it("gives the Event again after an eviction, under a new seq", async () => {
    const f = await subscribed();
    await storeBinding(f);
    const stream = await open(f, { token: f.credential });
    const own = edit("src/a.ts");
    await send(f, hook(f.targetId, own));
    const [first] = await answers(stream, 1);
    await evictDurableObject(f.channel);
    await send(f, hook(f.targetId, own));
    const [, again] = await answers(stream, 2);
    expect(again).toEqual(await ackOf(f, own));
    expect(again.events).toMatchObject([own]);
    expect(again.events[0].seq).toBeGreaterThan(first.events[0].seq);
  });

  it("comes in the order the frames were sent", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    await permits(f, async (ask, call) => {
      const reply = await ask();
      if (call === 1) await new Promise((r) => setTimeout(r, 200));
      return reply;
    });
    const events = ["1", "2", "3", "4", "5"].map((path) => edit(path));
    for (const event of events) stream.ws.send(hook(f.targetId, event));
    const all = await answers(stream, 5);
    expect(all.map((ack) => ack.recorded)).toEqual(events.map(({ id }) => [id]));
  });
});

describe("between the commit and the ack", () => {
  it("is acked when nothing changes", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const done = await afterCommit(f, () => {});
    const sent = sends();
    const own = edit("x");
    await send(f, hook(f.targetId, own));
    expect(done).toEqual({ changes: 1, committed: true, open: true });
    expect(sent).toHaveLength(1);
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
  });

  const changes: [string, Change][] = [
    ["the lease lapses", (_o, _s, ws) => setLease(ws, { leaseExpiresAt: Date.now() - 1 })],
    [
      // Not `invalidateManagedPolicy`, which closes every socket too.
      "the floor is raised",
      (_o, s, _ws, f) => new LocalMutationPermits(s.storage.sql).observeRevision(f.workspaceId, 1000),
    ],
    ["the Channel is unlinked", (o, _s, _ws, f) => void o.prepareBinding(f.workspaceId, "unlink", 1, true)],
    [
      "the binding is replaced in place",
      (o) => void Object.assign(o, { binding: { ...o.bindingState(), operation: "another" } }),
    ],
    ["the execution ends", (_o, s) => void s.storage.sql.exec("UPDATE m1_agent_executions SET active=0")],
    [
      "another execution replaces it",
      (_o, s) => void s.storage.sql.exec("UPDATE m1_agent_executions SET executionId='another'"),
    ],
    ["the Agent goes Gone", (_o, s) => void s.storage.sql.exec("UPDATE agents SET presence='gone'")],
  ];
  it.each(changes)("%s: recorded, and not acked", async (label, change) => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const done = await afterCommit(f, change);
    const sent = sends();
    await send(f, hook(f.targetId, edit("x")));
    // Only an unlink closes the socket itself. For the rest it is open, so silence is the fence's.
    expect(done).toEqual({ changes: 1, committed: true, open: label !== "the Channel is unlinked" });
    expect(sent).toEqual([]);
    expect(await paths(f)).toEqual(["x"]);
    expect(stream.messages).toEqual([]);
  });

  it("the answer is over two seconds old: recorded, and not acked", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const moved = await clock(f);
    const lease = { current: false };
    const done = await afterCommit(f, (_object, _state, ws) => {
      moved.by = 2001;
      lease.current = Date.now() < (attached(ws).managedLease as StreamLease).leaseExpiresAt;
    });
    const sent = sends();
    await send(f, hook(f.targetId, edit("x")));
    expect(done).toEqual({ changes: 1, committed: true, open: true });
    // So only the answer's age can have stopped it.
    expect(lease.current).toBe(true);
    expect(sent).toEqual([]);
    expect(await paths(f)).toEqual(["x"]);
    expect(stream.messages).toEqual([]);
  });

  it("the two seconds count from before the question, not from its answer", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const moved = await clock(f);
    // The answer comes after 1.5 of them, and the commit takes 0.6 more.
    await permits(f, async (ask) => {
      const reply = await ask();
      moved.by = 1500;
      return reply;
    });
    const done = await afterCommit(f, () => {
      moved.by = 2100;
    });
    const sent = sends();
    await send(f, hook(f.targetId, edit("x")));
    expect(done).toEqual({ changes: 1, committed: true, open: true });
    expect(sent).toEqual([]);
    expect(stream.messages).toEqual([]);
  });

  it("nothing else runs between the ack's check and its send", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    // The first microtask after the check would find the lease gone.
    await afterCommit(f, (_object, _state, ws) =>
      queueMicrotask(() => setLease(ws, { leaseExpiresAt: Date.now() - 1 })),
    );
    const current: boolean[] = [];
    sends((ws) => current.push(Date.now() < (attached(ws).managedLease as StreamLease).leaseExpiresAt));
    const own = edit("x");
    await send(f, hook(f.targetId, own));
    expect(current).toEqual([true]);
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
  });

  it.each(["second Event", "last step"] as const)(
    "a frame rolled back at its %s is not acked, and is once it is sent again",
    async (where) => {
      const f = await subscribed();
      const stream = await open(f, { token: f.credential });
      await failing(f, where);
      const sent = sends();
      const events = [edit("a"), edit("b")];
      await send(f, hook(f.targetId, ...events));
      expect(sent).toEqual([]);
      expect(await paths(f)).toEqual([]);
      await repaired(f);
      await send(f, hook(f.targetId, ...events));
      expect(await answers(stream, 1)).toEqual([await ackOf(f, ...events)]);
    },
  );
});

/** The agent may subscribe, and may no longer write. */
const withoutWrite = (f: Fixture) =>
  command(f, {
    kind: "grant.put",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    actions: SUBSCRIBE.filter((action) => action !== "channel.update.write"),
    constraints: {},
    expiresAt: Date.now() + 600_000,
  });

describe("hook.refused", () => {
  it("tells an agent that may not write only resource_denied, with its own IDs", async () => {
    const f = await subscribed();
    await withoutWrite(f);
    const stream = await open(f, { token: f.credential });
    const sameAgent = await open(f, { token: f.credential });
    const person = await open(f, { token: f.token });
    const before = await world(f);
    const events = [edit("a"), edit("b")];
    stream.ws.send(hook(f.targetId, ...events));
    expect(await answers(stream, 1)).toEqual([
      { type: "hook.refused", ids: events.map(({ id }) => id), reason: "resource_denied" },
    ]);
    expect(await world(f)).toEqual(before);
    expect(stream.closed()).toBeNull();
    expect(sameAgent.messages).toEqual([]);
    expect(person.messages).toEqual([]);
  });

  const refusal = (reason: string, policyRevision: number) => ({ ok: false, status: 403, reason, policyRevision });
  type Answer = (revision: number) => unknown;
  it.each<[string, Answer]>([
    [
      "an Organization that throws",
      () => {
        throw new Error("unreachable");
      },
    ],
    ["an Organization that never answers", () => new Promise(() => {})],
    ["a credential that could not be verified", () => refusal("stream_permit_denied", 0)],
    ["a definite refusal with no revision", () => refusal("stream_action_denied", 0)],
    ["a definite refusal older than the lease", (revision) => refusal("stream_action_denied", revision - 1)],
    ["a definite refusal newer than the lease", (revision) => refusal("stream_action_denied", revision + 1)],
    ...["binding_mismatch", "permit_expired", "scoped_execution", "execution_scope_denied", "invalid_permit"].map(
      (reason): [string, Answer] => [`${reason} at the lease's own revision`, (at) => refusal(reason, at)],
    ),
  ])("is not sent for %s: the frame is tried again and acked", async (_label, answer) => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f, async (ask, call, _object, state) => {
      if (call > 1) return ask();
      const { policyRevision } = attached(socketOf(state, f.targetId)).managedLease as StreamLease;
      expect(policyRevision).toBeGreaterThan(1);
      return answer(policyRevision);
    });
    const sent = sends();
    const own = edit("x");
    await send(f, hook(f.targetId, own));
    expect(calls.count).toBe(1);
    expect(sent).toEqual([]);
    expect(await paths(f)).toEqual([]);
    await send(f, hook(f.targetId, own));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
    expect(stream.closed()).toBeNull();
  });

  it.each<[string, Change]>([
    ["the lease lapses", (_o, _s, ws) => setLease(ws, { leaseExpiresAt: Date.now() - 1 })],
    ["the execution ends", (_o, s) => void s.storage.sql.exec("UPDATE m1_agent_executions SET active=0")],
  ])("is not sent when, while the Organization decides, %s", async (_label, change) => {
    const f = await subscribed();
    await withoutWrite(f);
    const stream = await open(f, { token: f.credential });
    const replies: Reply[] = [];
    await permits(f, async (ask, _call, object, state) => {
      const reply = await ask();
      const ws = socketOf(state, f.targetId);
      // The very refusal that is passed on when nothing changes.
      const { policyRevision } = attached(ws).managedLease as StreamLease;
      expect(reply).toEqual(refusal("stream_action_denied", policyRevision));
      replies.push(reply);
      change(object, state, ws, f);
      return reply;
    });
    const sent = sends();
    await send(f, hook(f.targetId, edit("x")));
    expect(replies).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(await inside(f, (_object, state) => socketsOf(state, f.targetId).length)).toBe(1);
    expect(stream.messages).toEqual([]);
  });
});

describe("a frame over a limit", () => {
  it.each<[string, (limits: FrameLimits, ws: WebSocket) => void]>([
    [
      "the sender's",
      (limits, ws) => {
        const { managedSubject } = attached(ws);
        while (managedSubject && limits.takeSender(managedSubject));
      },
    ],
    [
      "the Channel's",
      (limits) => {
        while (limits.takeChannel());
      },
    ],
  ])("%s, gets no answer, and is acked once it is sent again", async (_label, spend) => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    const own = edit("x");
    await inside(f, async (object, state) => {
      const ws = socketOf(state, f.targetId);
      spend(object.frameLimits, ws);
      await object.webSocketMessage(ws, hook(f.targetId, own));
    });
    expect(calls.count).toBe(0);
    await inside(f, (object) => void Object.assign(object, { frameLimits: new FrameLimits() }));
    await send(f, hook(f.targetId, own));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
    expect(calls.count).toBe(1);
  });
});
