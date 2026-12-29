// B4a-4a: an agent's `proxy` frame on a linked Channel. Digests only, one or a batch, recorded and
// acked under the same rules as a `hook`; `proxy.raw` is never taken. A digest holds the model's
// reply and tool arguments: it stays in the Channel's memory, up to a limit, and only its sender's
// socket ever sees it again. To show that nothing was sent, a test either looks at every socket's
// `send`, or sends a good control frame last and finds its ack to be the only message.
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId, ChannelEvent } from "../../shared/src/index";
import { MAX_PROXY_REPLY_LENGTH } from "../../shared/src/index";
import { MAX_FRAME_CHARACTERS } from "../src/managed-frames";
import { MANAGED_PROXY_CHARACTERS } from "../src/proxy-capture";
import { nativeFetch } from "./m1-helpers";
import {
  closeClients,
  command,
  edit,
  type Fixture,
  type Frames,
  failing,
  freshLimits,
  hook,
  insideFrames as inside,
  NO_SIGN,
  open,
  permits,
  repaired,
  rows,
  SUBSCRIBE,
  secondAgent,
  send,
  setLease,
  signsOfLife,
  socketOf,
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

type Digest = { id: string; type: string; payload: Record<string, unknown> };
const digest = (payload: object = {}, id: string = crypto.randomUUID()): Digest => ({
  id,
  type: "proxy.digest",
  payload: {
    ...{ model: "claude-opus-5-6", reply: "Running the tests.", toolCalls: [{ name: "Bash", arg: "npm test" }] },
    ...{ inputTokens: 12, outputTokens: 42, cacheReadTokens: 3000, cacheCreationTokens: 150, maskedSecrets: 0 },
    ...payload,
  },
});
const raw = (): Digest => ({
  ...digest({ context: "the whole request", response: "the whole response", truncated: {} }),
  type: "proxy.raw",
});
/** Today's shape, and the batch. */
const one = (agent: string, event: unknown) => JSON.stringify({ type: "proxy", agent, event });
const batch = (agent: string, ...events: unknown[]) => JSON.stringify({ type: "proxy", agent, events });

type Stream = Awaited<ReturnType<typeof open>>;
const received = (stream: Stream) => stream.messages.map((text) => JSON.parse(String(text)));
/** Waits for the `count`th message, and gives all there are. */
async function answers(stream: Stream, count: number) {
  await until(`answer ${count}`, () => stream.messages.length >= count, 3000);
  return received(stream);
}
const remembered = (f: Fixture) => inside(f, (object) => [...object.recentLocal.values()] as ChannelEvent[]);
const recorded = async (f: Fixture, id: string) => (await remembered(f)).find((event) => event.id === id);
const ackOf = async (f: Fixture, { id }: { id: string }) => ({
  type: "proxy.ack",
  id,
  event: (await recorded(f, id)) ?? "not remembered",
});
/** Sends a good digest last, and gives what the client heard before its ack. */
async function beforeControl(f: Fixture, stream: Stream, agent: AgentId = f.targetId) {
  await freshLimits(f);
  const control = digest();
  stream.ws.send(batch(agent, control));
  await until("the control's ack", () => received(stream).some(({ id }) => id === control.id), 3000);
  const all = received(stream);
  expect(all.at(-1)).toEqual(await ackOf(f, control));
  return all.slice(0, -1);
}
/**
 * Every message the Channel tries to send from now on, on any socket. `each` runs before one is
 * sent, `after` right after it. The test runner's own socket sends arrays, and the Channel only objects.
 */
function sends(on: { before?: (count: number) => void; after?: (ws: WebSocket, count: number) => void } = {}) {
  const sent: string[] = [];
  const real = WebSocket.prototype.send;
  vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (this: WebSocket, message) {
    if (typeof message !== "string" || !message.startsWith("{")) return real.call(this, message);
    sent.push(message);
    on.before?.(sent.length);
    real.call(this, message);
    on.after?.(this, sent.length);
  });
  return sent;
}
/** Counts what a frame costs each budget. */
const spending = (f: Fixture) =>
  inside(f, (object) => {
    const spent = { sender: 0, owner: 0, channel: 0 };
    const limits = object.frameLimits;
    const count = <K extends "takeSender" | "takeHook" | "takeChannel">(name: K, key: keyof typeof spent) => {
      const real = limits[name].bind(limits) as (...args: unknown[]) => boolean;
      Object.assign(limits, {
        [name]: (...args: unknown[]) => {
          spent[key]++;
          return real(...args);
        },
      });
    };
    count("takeSender", "sender");
    count("takeHook", "owner");
    count("takeChannel", "channel");
    return spent;
  });

describe("an agent's proxy digest", () => {
  it("is recorded in today's shape, and acked with its Event", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    // Cut to size here too, whatever the wrapper did.
    const own = digest({ reply: "r".repeat(MAX_PROXY_REPLY_LENGTH + 10) });
    stream.ws.send(one(f.targetId, own));
    const [ack] = await answers(stream, 1);
    expect(ack).toEqual(await ackOf(f, own));
    expect(ack.event).toMatchObject({
      id: own.id,
      type: "proxy.digest",
      capture: "proxy",
      actor: { kind: "agent", agentId: f.targetId },
      payload: { model: "claude-opus-5-6", outputTokens: 42, toolCalls: [{ name: "Bash", arg: "npm test" }] },
    });
    expect(ack.event.payload.reply).toHaveLength(MAX_PROXY_REPLY_LENGTH);
    expect(stream.messages).toHaveLength(1);
  });

  it("is one of up to fifty in a frame, for one permit, one token of each budget and two routine audit rows", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f);
    const spent = await spending(f);
    const digests = Array.from({ length: 50 }, (_, i) => digest({ reply: `turn ${i}` }));
    stream.ws.send(batch(f.targetId, ...digests));
    const acks = await answers(stream, 50);
    expect(acks).toEqual(await Promise.all(digests.map((own) => ackOf(f, own))));
    expect(calls.count).toBe(1);
    expect(spent).toEqual({ sender: 1, owner: 1, channel: 1 });
    await inside(f, (_object, state) => {
      const held = rows(state, "managed_permits").map(({ body }) => JSON.parse(String(body)));
      expect(held).toMatchObject([{ used: true }]);
    });
    const routine = async () =>
      ((await f.org.auditRecords(f.actor, { view: "routine" })) ?? []).map(({ reason, resource, action }) => ({
        reason,
        action,
        operation: resource.operation,
      }));
    await until("the outcome to be exported", async () => (await routine()).length >= 2, 4000);
    expect((await routine()).sort((a, b) => a.reason.localeCompare(b.reason))).toEqual(
      ["channel_outcome:committed", "permit_issued"].map((reason) => ({
        reason,
        action: "channel.update.write",
        operation: "frame.proxy",
      })),
    );
    expect(stream.messages).toHaveLength(50);
  });

  it("leaves its reply, tool arguments and model name out of every table, on both sides", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const marker = "private-marker-7f3a";
    const own = digest({
      reply: `reply ${marker}`,
      model: `model ${marker}`,
      toolCalls: [{ name: "Read", arg: marker }],
    });
    await send(f, batch(f.targetId, own));
    expect(JSON.stringify(await answers(stream, 1))).toContain(marker);
    expect(JSON.stringify(await remembered(f))).toContain(marker);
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
    expect(channel).toContain("frame.proxy");
    expect(channel).not.toContain(marker);
    const organization = await runInDurableObject(f.org, (_object, state) => dump(state));
    expect(organization).toContain("frame.proxy");
    expect(organization).not.toContain(marker);
  });

  it("is shown to nobody else: not on another socket, and not over HTTP", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    const stream = await open(f, { token: f.credential });
    const sameAgent = await open(f, { token: f.credential });
    const otherAgent = await open(f, { token: second.credential });
    const person = await open(f, { token: f.token });
    const own = digest({ reply: "private-marker-7f3a" });
    stream.ws.send(batch(f.targetId, own));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
    for (const query of ["", `?ids=${own.id}`]) {
      const response = await nativeFetch(`/r/${f.repo}/api/events${query}`, f.token);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("private-marker-7f3a");
      expect(text).not.toContain(own.id);
    }
    expect(await beforeControl(f, sameAgent)).toEqual([]);
    expect(await beforeControl(f, otherAgent, second.agent)).toEqual([]);
    expect(stream.messages).toHaveLength(1);
    expect(person.messages).toEqual([]);
  });

  it("is recorded once when it is sent again, and acked again with the same Event", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const own = digest();
    stream.ws.send(one(f.targetId, own));
    stream.ws.send(batch(f.targetId, own));
    const [first, again] = await answers(stream, 2);
    expect(first).toEqual(await ackOf(f, own));
    expect(again).toEqual(first);
    expect(await remembered(f)).toHaveLength(1);
    // Twice in one frame: recorded once, and given once.
    const twice = digest();
    stream.ws.send(batch(f.targetId, twice, twice));
    expect((await answers(stream, 4)).slice(2)).toEqual([await ackOf(f, twice), { type: "proxy.ack", id: twice.id }]);
    expect(await remembered(f)).toHaveLength(2);
  });

  it("is acked without an Event when another agent used its ID", async () => {
    const f = await subscribed();
    const second = await secondAgent(f);
    const theirs = await open(f, { token: second.credential });
    const stream = await open(f, { token: f.credential });
    const taken = digest({ reply: "theirs" });
    theirs.ws.send(batch(second.agent, taken));
    expect(await answers(theirs, 1)).toEqual([await ackOf(f, taken)]);
    const own = digest();
    stream.ws.send(batch(f.targetId, digest({}, taken.id), own));
    expect(await answers(stream, 2)).toEqual([{ type: "proxy.ack", id: taken.id }, await ackOf(f, own)]);
    expect(await recorded(f, taken.id)).toMatchObject({
      actor: { agentId: second.agent },
      payload: { reply: "theirs" },
    });
  });

  it("is forgotten on unlink, before legacy reads by ID open again", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    const own = digest();
    await send(f, batch(f.targetId, own));
    await storeBinding(f);
    await inside(f, (object) => {
      expect([...object.recentLocal.keys()]).toEqual([own.id]);
      expect(object.prepareBinding(f.workspaceId, "unlink", 1, true)).toBe(true);
      expect(object.finishBinding(f.workspaceId, "unlink", 2, true)).toBe(true);
      expect(object.bindingState()).toMatchObject({ state: "unlinked", workspace: null });
      expect(object.eventsById([own.id])).toEqual([]);
    });
  });
});

describe("a proxy frame with no effect and no answer", () => {
  const rawMode = (f: Fixture) =>
    inside(f, (_object, state) => void state.storage.sql.exec("UPDATE agents SET proxy_mode='raw'"));
  type Case = [string, (f: Fixture, other: AgentId) => string[], ((f: Fixture) => Promise<unknown>)?];
  const cases: Case[] = [
    ["raw in digest mode", (f) => [one(f.targetId, raw()), batch(f.targetId, raw())]],
    ["raw in raw mode", (f) => [one(f.targetId, raw()), batch(f.targetId, raw())], rawMode],
    ["a batch with one raw", (f) => [batch(f.targetId, digest(), raw(), digest())], rawMode],
    ["empty", (f) => [batch(f.targetId), JSON.stringify({ type: "proxy", agent: f.targetId, events: digest() })]],
    ["fifty-one", (f) => [batch(f.targetId, ...Array.from({ length: 51 }, () => digest()))]],
    [
      "both shapes",
      (f) => [
        JSON.stringify({ type: "proxy", agent: f.targetId, event: digest(), events: [digest()] }),
        JSON.stringify({ type: "proxy", agent: f.targetId, event: null, events: [digest()] }),
        JSON.stringify({ type: "proxy", agent: f.targetId, event: digest(), events: null }),
      ],
    ],
    ["neither shape", (f) => [JSON.stringify({ type: "proxy", agent: f.targetId }), one(f.targetId, null)]],
    ["a bad ID", (f) => [one(f.targetId, digest({}, "not-a-uuid")), batch(f.targetId, digest(), digest({}, "x"))]],
    ["a bad count", (f) => [batch(f.targetId, digest(), digest({ inputTokens: -1 }), digest())]],
    [
      "a hook Event",
      (f) => [
        one(f.targetId, edit("x")),
        batch(f.targetId, digest(), edit("x")),
        batch(f.targetId, digest(), { ...digest(), type: "update" }),
      ],
    ],
    [
      "another agent's, or nobody's",
      (_f, other) => [
        one(other, digest()),
        batch(other, digest()),
        JSON.stringify({ type: "proxy", events: [digest()] }),
        JSON.stringify({ type: "proxy", agent: [other], events: [digest()] }),
      ],
    ],
    ["too long", (f) => [batch(f.targetId, digest()).padEnd(MAX_FRAME_CHARACTERS + 1)]],
  ];
  it.each(cases)("%s", async (_label, frames, prepare) => {
    const f = await subscribed();
    const { agent: other } = await secondAgent(f);
    const stream = await open(f, { token: f.credential });
    await prepare?.(f);
    const calls = await permits(f);
    const before = await world(f);
    for (const message of frames(f, other)) {
      await freshLimits(f);
      await send(f, message);
      expect(await world(f), message.slice(0, 120)).toEqual(before);
    }
    expect(calls.count).toBe(0);
    expect(await beforeControl(f, stream)).toEqual([]);
    expect(calls.count).toBe(1);
    expect(stream.closed()).toBeNull();
  });

  it("a Person's, which spends nothing of the Channel's budget either", async () => {
    const f = await subscribed();
    const person = await open(f, { token: f.token });
    const calls = await permits(f);
    const spent = await spending(f);
    const before = await world(f);
    const sent = sends();
    for (const agent of [f.targetId, "alice"]) {
      await send(f, one(agent, digest()), null);
      await send(f, batch(agent, digest()), null);
    }
    expect(await world(f)).toEqual(before);
    expect(calls.count).toBe(0);
    expect(spent).toEqual({ sender: 4, owner: 0, channel: 0 });
    expect(sent).toEqual([]);
    expect(person.closed()).toBeNull();
  });

  it("one whose permit was issued for a hook", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f, async (ask, call) => {
      const reply = await ask();
      const resource = { ...reply.value.resource, operation: "frame.hook" };
      return call > 1 ? reply : { ...reply, value: { ...reply.value, resource } };
    });
    const before = await world(f);
    await send(f, batch(f.targetId, digest()));
    expect(calls.count).toBe(1);
    expect((await world(f)).channel).toEqual(before.channel);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
    expect(await beforeControl(f, stream)).toEqual([]);
  });
});

describe("a proxy frame beside others", () => {
  it("runs in order with the hooks of its socket, one at a time", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const calls = await permits(f, async (ask, call) => {
      const reply = await ask();
      if (call === 1) await new Promise((r) => setTimeout(r, 200));
      return reply;
    });
    const [first, second, third, fourth] = [digest(), edit("a"), digest(), edit("b")];
    stream.ws.send(batch(f.targetId, first));
    stream.ws.send(hook(f.targetId, second));
    stream.ws.send(one(f.targetId, third));
    stream.ws.send(hook(f.targetId, fourth));
    const all = await answers(stream, 4);
    expect(all.map(({ type, id, recorded: ids }) => [type, id ?? ids[0]])).toEqual([
      ["proxy.ack", first.id],
      ["hook.ack", second.id],
      ["proxy.ack", third.id],
      ["hook.ack", fourth.id],
    ]);
    expect((await remembered(f)).map(({ id }) => id)).toEqual([first.id, second.id, third.id, fourth.id]);
    expect(calls.most).toBe(1);
  });

  it("is paid for from the same sender's budget as they are", async () => {
    const f = await subscribed();
    await open(f, { token: f.credential });
    await inside(f, async (object, state) => {
      const ws = socketOf(state, f.targetId);
      // One turn, so nothing refills. A frame that is not paid for returns nothing.
      const read: (Promise<void> | undefined)[] = [];
      for (let i = 0; i < 10; i++) {
        read.push(object.webSocketMessage(ws, batch(f.targetId, digest())));
        read.push(object.webSocketMessage(ws, hook(f.targetId, edit("x"))));
      }
      expect(read).not.toContain(undefined);
      expect(object.webSocketMessage(ws, batch(f.targetId, digest()))).toBeUndefined();
      expect(object.webSocketMessage(ws, hook(f.targetId, edit("x")))).toBeUndefined();
      await Promise.all(read);
    });
  });

  it.each(["second Event", "last step"] as const)(
    "leaves memory and earlier digests as they were when its %s fails; sent again, it works",
    async (where) => {
      const f = await subscribed();
      const stream = await open(f, { token: f.credential });
      const earlier = digest({ reply: "earlier" });
      await send(f, batch(f.targetId, earlier));
      const [first] = await answers(stream, 1);
      const before = await remembered(f);
      expect(before).toMatchObject([earlier]);
      await failing(f, where);
      const digests = [digest(), digest()];
      await send(f, batch(f.targetId, ...digests));
      expect(await remembered(f)).toEqual(before);
      await repaired(f);
      await send(f, batch(f.targetId, ...digests, earlier));
      expect(await answers(stream, 4)).toEqual([
        first,
        ...(await Promise.all(digests.map((own) => ackOf(f, own)))),
        first,
      ]);
      expect(await remembered(f)).toHaveLength(3);
    },
  );

  it("counts as a sign of life only once it is committed", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const own = digest();
    await failing(f, "last step");
    await send(f, batch(f.targetId, own));
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
    await repaired(f);
    await send(f, batch(f.targetId, own));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
    expect(await signsOfLife(f)).toEqual({ heard: [f.targetId], attachments: 1 });
  });
});

describe("the answers to a batch", () => {
  it("are one resource_denied for each Event when the agent may not write", async () => {
    const f = await subscribed();
    await command(f, {
      kind: "grant.put",
      principalId: f.principalId,
      workspaceId: f.workspaceId,
      actions: SUBSCRIBE.filter((action) => action !== "channel.update.write"),
      constraints: {},
      expiresAt: Date.now() + 600_000,
    });
    const stream = await open(f, { token: f.credential });
    const before = await world(f);
    const sent = sends();
    const digests = [digest(), digest(), digest()];
    await send(f, batch(f.targetId, ...digests));
    const refusals = digests.map(({ id }) => ({ type: "proxy.refused", id, reason: "resource_denied" }));
    expect(sent.map((text) => JSON.parse(text))).toEqual(refusals);
    expect(await answers(stream, 3)).toEqual(refusals);
    expect(await world(f)).toEqual(before);
    expect(await signsOfLife(f)).toEqual(NO_SIGN);
    expect(stream.closed()).toBeNull();
  });

  it("stop when the lease lapses after the first of them, and all are recorded", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const sent = sends({
      after: (ws, count) => {
        if (count === 1) setLease(ws, { leaseExpiresAt: Date.now() - 1 });
      },
    });
    const digests = [digest(), digest(), digest()] as const;
    await send(f, batch(f.targetId, ...digests));
    expect(sent).toHaveLength(1);
    expect(await inside(f, (_object, state) => socketOf(state, f.targetId).readyState)).toBe(
      WebSocket.READY_STATE_OPEN,
    );
    expect(await answers(stream, 1)).toEqual([await ackOf(f, digests[0])]);
    expect((await remembered(f)).map(({ id }) => id)).toEqual(digests.map(({ id }) => id));
  });

  it("stop at the first that cannot be sent", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const sent = sends({
      before: (count) => {
        if (count === 2) throw new Error("the socket takes no more");
      },
    });
    const digests = [digest(), digest(), digest()] as const;
    await send(f, batch(f.targetId, ...digests));
    expect(sent).toHaveLength(2);
    expect(await answers(stream, 1)).toEqual([await ackOf(f, digests[0])]);
    expect((await remembered(f)).map(({ id }) => id)).toEqual(digests.map(({ id }) => id));
  });
});

describe("how much proxy text a Channel remembers", () => {
  const MILLION = "x".repeat(1_000_000);
  /** `count` remembered Proxy Events of a million characters each, as if recorded one after the other. */
  const fill = (f: Fixture, count: number) =>
    inside(f, (object) => {
      for (let i = 0; i < count; i++) {
        const { id, type, payload } = i % 2 ? digest({ reply: MILLION }) : { ...raw(), payload: { context: MILLION } };
        object.recentLocal.set(id, {
          ...{ id, seq: i + 1, at: "2026-12-29T00:00:00.000Z", type, capture: "proxy", payload },
          actor: { kind: "agent", agentId: f.targetId },
        });
      }
    });
  const length = (event: ChannelEvent) => JSON.stringify(event).length;
  const total = (events: ChannelEvent[]) => events.reduce((sum, event) => sum + length(event), 0);
  const isProxy = ({ capture }: ChannelEvent) => capture === "proxy";

  it("is at most 16 million characters, the oldest forgotten first, and no hook with them", async () => {
    expect(MANAGED_PROXY_CHARACTERS).toBe(16_000_000);
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    const oldest = edit("src/oldest.ts");
    await send(f, hook(f.targetId, oldest));
    const first = digest({ reply: "the first" });
    await send(f, batch(f.targetId, first));
    const [, firstAck] = await answers(stream, 2);
    await fill(f, 20);
    const before = await remembered(f);
    expect(total(before.filter(isProxy))).toBeGreaterThan(20_000_000);

    const newest = digest({ reply: "the newest" });
    await send(f, batch(f.targetId, newest));
    const after = await remembered(f);
    expect((await answers(stream, 3))[2]).toEqual(await ackOf(f, newest));
    // The hook, older than all of them, stays. Of the digests the newest unbroken run does, and one more would not fit.
    expect(after[0]).toMatchObject(oldest);
    const kept = after.slice(1);
    expect(kept.every(isProxy)).toBe(true);
    const all = [...before.filter(isProxy), after.at(-1) as ChannelEvent];
    expect(kept.map(({ id }) => id)).toEqual(all.slice(-kept.length).map(({ id }) => id));
    expect(kept.at(-1)?.id).toBe(newest.id);
    expect(total(kept)).toBeLessThanOrEqual(MANAGED_PROXY_CHARACTERS);
    expect(total(all.slice(-kept.length - 1))).toBeGreaterThan(MANAGED_PROXY_CHARACTERS);

    // A forgotten digest sent again is recorded again.
    expect(await recorded(f, first.id)).toBeUndefined();
    await send(f, batch(f.targetId, first));
    const again = (await answers(stream, 4))[3];
    expect(again).toEqual(await ackOf(f, first));
    expect(again.event).toMatchObject({ ...first, payload: { reply: "the first" } });
    expect(again.event.seq).toBeGreaterThan(firstAck.event.seq);
  });

  it("is not cut by a frame that is rolled back, even when it was over the limit already", async () => {
    const f = await subscribed();
    const stream = await open(f, { token: f.credential });
    // What a newly linked Channel may still remember from before it was linked.
    await fill(f, 20);
    const before = (await remembered(f)).map(({ id }) => id);
    await failing(f, "last step");
    const own = digest();
    const sent = sends();
    await send(f, batch(f.targetId, own));
    expect((await remembered(f)).map(({ id }) => id)).toEqual(before);
    expect(sent).toEqual([]);
    // The first frame that is accepted cuts it.
    await repaired(f);
    await send(f, batch(f.targetId, own));
    expect(await answers(stream, 1)).toEqual([await ackOf(f, own)]);
    expect(total(await remembered(f))).toBeLessThanOrEqual(MANAGED_PROXY_CHARACTERS);
  });

  it("has no such limit on a Channel that is not linked", async () => {
    const f = await subscribed();
    await fill(f, 20);
    const own = digest();
    await inside(f, (object) => {
      Object.assign(object, {
        binding: { version: 1, generation: 0, workspace: null, operation: null, state: "unlinked" },
      });
      const before = [...object.recentLocal.keys()];
      const { proxy } = object as Frames & { proxy: { receive(...args: unknown[]): unknown } };
      const reply = proxy.receive("alice", f.targetId, JSON.parse(one(f.targetId, own)));
      expect(reply).toEqual({ type: "proxy.ack", id: own.id, event: object.recentLocal.get(own.id) });
      expect([...object.recentLocal.keys()]).toEqual([...before, own.id]);
    });
    expect(total(await remembered(f))).toBeGreaterThan(20_000_000);
  });
});
