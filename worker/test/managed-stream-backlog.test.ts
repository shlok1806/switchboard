// Where a live stream starts, how it moves on, and that it loses and repeats nothing (B4a-4a part 3).
// The clock and the flushes are the test's own: see managed-stream-stage.ts.
import { evictDurableObject, reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId } from "../../shared/src/index";
import { attached, closeClients, setLease } from "./managed-stream-cases";
import {
  agent,
  change,
  crowd,
  cursor,
  endHere,
  eventRows,
  indexes,
  type Kind,
  newest,
  post,
  rewrite,
  type Stage,
  type Stream,
  said,
  stage,
  store,
  wake,
  within,
} from "./managed-stream-stage";

beforeEach(reset);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  closeClients();
});

const FLUSH = 250;
type F = Stage["f"];
const alice = (f: F): Kind => ({ person: "alice", stamp: { kind: "person", author: f.actor.personId } });
/** An agent whose run has ended here. The reader's SQL leaves out its wakes and its unstamped rows. */
async function ended(f: F): Promise<AgentId> {
  const { agent: id } = await agent(f, "ended");
  await within(f, (_object, state) => endHere(state, id));
  return id;
}
/** The cursors from which the pump has begun to read. */
const starts = (s: Stage) =>
  within(s.f, (object) => {
    const { host } = object.managedPump;
    const { events } = host;
    const list: number[] = [];
    host.events = (after) => {
      list.push(after);
      return events(after);
    };
    return list;
  });
const caughtUp = async (s: Stage, stream: Stream) => {
  expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
  expect(s.timers).toEqual([]);
  await s.expectOpen(stream);
};

describe("where a stream starts", () => {
  it("K1 starts at the newest without after, and with one beyond the newest", async () => {
    const s = await stage();
    const empty = await s.open(s.f.token);
    expect(await cursor(s.f, empty)).toEqual({ after: 0 });
    await store(s.f, [["old", { ...alice(s.f), count: 3 }]]);
    const last = await newest(s.f);
    const plain = await s.open(s.f.token);
    const beyond = await s.open(s.f.token, `?after=${last + 1000}`);
    const at = await s.open(s.f.token, `?after=${last}`);
    for (const stream of [plain, beyond, at]) expect(await cursor(s.f, stream)).toEqual({ after: last });
    expect(s.timers).toEqual([]);
    const behind = await s.open(s.f.token, `?after=${last - 1}`);
    expect(await cursor(s.f, behind)).toEqual({ after: last - 1 });
    // It wakes the pump by itself.
    await s.advance(FLUSH);
    expect(said(s.frames(behind))).toEqual(["old"]);
    for (const stream of [plain, beyond, at]) expect(s.frames(stream)).toEqual([]);
    // `last + 1000` names no later Event as seen.
    await store(s.f, [["new", alice(s.f)]]);
    await wake(s.f);
    await s.advance(FLUSH);
    for (const stream of [plain, beyond, at]) expect(said(s.frames(stream))).toEqual(["new"]);
  });

  it("K2 sends 100 visible Events", async () => {
    const s = await stage();
    await store(s.f, [["old", { ...alice(s.f), count: 100 }]]);
    const stream = await s.open(s.f.token, "?after=0");
    await s.advance(FLUSH);
    const seqs = s.frames(stream).map(({ event }) => event?.seq);
    expect(seqs).toHaveLength(100);
    expect(seqs).toEqual([...seqs].sort((a, b) => Number(a) - Number(b)));
    await caughtUp(s, stream);
  });
  it("K2 sends a reload alone for 101", async () => {
    const s = await stage();
    await store(s.f, [["old", { ...alice(s.f), count: 101 }]]);
    const stream = await s.open(s.f.token, "?after=0");
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([{ type: "reload" }]);
    await caughtUp(s, stream);
    // It is caught up: this is no rest, and the count begins again.
    await post(s.f, s.f.token, "next");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["reload", "next"]);
  });
  it("K2 sends all of 101 Events, one before each flush, with an index still to be built", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await indexes(s.f, { pending: ["events_said"] });
    const names = Array.from({ length: 101 }, (_, i) => `update ${i}`);
    for (const name of names) {
      await store(s.f, [[name, alice(s.f)]]);
      await wake(s.f);
      await s.advance(FLUSH);
    }
    expect(said(s.frames(stream))).toEqual(names);
    await caughtUp(s, stream);
  });
  it("K2 counts what has gone out since the socket was last caught up, also after a refused reload", async () => {
    const s = await stage();
    const revoked = await agent(s.f, "revoked");
    await rewrite(s.f, "principals", revoked.principalId, "$.status", "revoked");
    const theirs = { agent: revoked.agent, stamp: { author: revoked.executionId } };
    // The first window holds 1,000 rows, of which 60 can be seen. The second has 50 more.
    await store(s.f, [
      ["first", { ...alice(s.f), count: 60 }],
      ["hidden", { ...theirs, count: 940 }],
      ["then", { ...alice(s.f), count: 50 }],
    ]);
    const stream = await s.open(s.f.token, "?after=0");
    let refusing = true;
    const refused = await s.refuse((_ws, { type }) => refusing && type === "reload");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(Array.from({ length: 60 }, () => "first"));
    await s.advance(FLUSH);
    expect(refused).toHaveLength(1);
    expect((await cursor(s.f, stream)).after).toBe((await newest(s.f)) - 50);
    refusing = false;
    await s.advance(5000);
    expect(said(s.frames(stream).slice(60))).toEqual(["reload"]);
    await caughtUp(s, stream);
  });
});

describe("K3 passes hidden rows once and loses nothing behind them", () => {
  const wakes = (id: AgentId, count: number): readonly [string, Kind] => ["hidden", { type: "wake", agent: id, count }];

  it("K3a behind one visible Event", async () => {
    const s = await stage();
    const hidden = await ended(s.f);
    const stream = await s.open(s.f.token);
    await store(s.f, [["one", alice(s.f)], wakes(hidden, 5000)]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["one"]);
    await caughtUp(s, stream);
    await store(s.f, [["two", alice(s.f)]]);
    await wake(s.f);
    expect(await eventRows(s.f, () => s.advance(FLUSH))).toBeLessThan(100);
    expect(said(s.frames(stream))).toEqual(["one", "two"]);
    await s.renew();
    await caughtUp(s, stream);
  });
  it("K3b alone: no frame and no question", async () => {
    const s = await stage();
    const hidden = await ended(s.f);
    const stream = await s.open(s.f.token);
    await store(s.f, [wakes(hidden, 5000)]);
    await wake(s.f);
    await s.advance(FLUSH);
    await caughtUp(s, stream);
    await store(s.f, [["one more", { type: "wake", agent: hidden }]]);
    await wake(s.f);
    expect(await eventRows(s.f, () => s.advance(FLUSH))).toBeLessThan(100);
    expect(s.frames(stream)).toEqual([]);
    expect(s.questions).toEqual([]);
    await caughtUp(s, stream);
  });
  it("K3c in front of a visible Event", async () => {
    const s = await stage();
    const hidden = await ended(s.f);
    const stream = await s.open(s.f.token);
    await store(s.f, [wakes(hidden, 5000), ["behind", alice(s.f)]]);
    await wake(s.f);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    await caughtUp(s, stream);
  });
  it("K3d in front of a visible Event, more than one walk passes: in the first flush", async () => {
    const s = await stage();
    const hidden = await ended(s.f);
    const stream = await s.open(s.f.token);
    await store(s.f, [wakes(hidden, 20_500), ["far behind", alice(s.f)]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["far behind"]);
    await caughtUp(s, stream);
  });
  it("K3e when only the Organization can hide them: window after window, without a new mark", async () => {
    const s = await stage();
    const revoked = await agent(s.f, "revoked");
    await rewrite(s.f, "principals", revoked.principalId, "$.status", "revoked");
    const stream = await s.open(s.f.token);
    const list = await starts(s);
    await store(s.f, [
      ["hidden", { agent: revoked.agent, stamp: { author: revoked.executionId }, count: 1500 }],
      ["behind", alice(s.f)],
    ]);
    const last = await newest(s.f);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    expect(list).toEqual([0, last - 501]);
    await caughtUp(s, stream);
  });
  it("K3e with an index still to be built, when the pump itself hides them", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await indexes(s.f, { pending: ["events_said"] });
    const list = await starts(s);
    await store(s.f, [
      ["old", { person: "alice", count: 2500 }],
      ["behind", alice(s.f)],
    ]);
    const last = await newest(s.f);
    await wake(s.f);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    expect(list).toEqual([0, last - 1501, last - 501]);
    // The two windows without a visible row needed no answer.
    expect(s.questions).toHaveLength(1);
    await caughtUp(s, stream);
  });
  it("K3f around a row that waits for the clock", async () => {
    const s = await stage();
    const hidden = await ended(s.f);
    const stream = await s.open(s.f.token);
    await store(s.f, [
      wakes(hidden, 5000),
      ["ahead", { type: "presence", agent: s.f.targetId, at: 400 }],
      ["three", { type: "wake", agent: hidden, count: 3 }],
    ]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    expect((await cursor(s.f, stream)).after).toBe((await newest(s.f)) - 4);
    expect(await eventRows(s.f, () => s.advance(FLUSH))).toBeLessThan(100);
    expect(said(s.frames(stream))).toEqual(["presence"]);
    await s.advance(5000);
    expect(s.frames(stream)).toHaveLength(1);
    await caughtUp(s, stream);
  });
});

describe("what a stream survives", () => {
  it("K4 finds after hibernation what was stored before it, at the next renewal", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "one");
    await s.advance(FLUSH);
    await post(s.f, s.f.token, "two");
    await evictDurableObject(s.f.channel);
    await s.rebuilt();
    const [server] = await within(s.f, (_object, state) => state.getWebSockets());
    const woken = { ...stream, server: server as WebSocket };
    expect(s.timers).toEqual([]);
    await s.renew();
    await s.advance(FLUSH);
    expect(said(s.frames())).toEqual(["one", "two"]);
    expect(said(s.frames(woken))).toEqual(["two"]);
    await caughtUp(s, woken);
  });
  it("K4 finds it with the next Event too, in order", async () => {
    const s = await stage();
    await s.open(s.f.token);
    await post(s.f, s.f.token, "one");
    await evictDurableObject(s.f.channel);
    await s.rebuilt();
    await post(s.f, s.f.token, "two");
    await s.advance(FLUSH);
    expect(said(s.frames())).toEqual(["one", "two"]);
  });

  it("K5 delivers what is written while the check is pending, once", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "one");
    let release: (() => void) | undefined;
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (s.questions.length === 1)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return reply;
    };
    const last = await newest(s.f);
    const flush = s.advance(FLUSH);
    for (let i = 0; i < 100 && !release; i++) await within(s.f, () => {});
    await post(s.f, s.f.token, "meanwhile");
    // However long the answer takes, no second flush begins beside this one.
    await s.advance(2 * FLUSH);
    expect(s.questions).toHaveLength(1);
    // Released inside the Channel, where the promise was made.
    await within(s.f, () => release?.());
    await flush;
    expect(said(s.frames(stream))).toEqual(["one"]);
    expect((await cursor(s.f, stream)).after).toBe(last);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["one", "meanwhile"]);
    await caughtUp(s, stream);
  });

  it("K6 serves sockets with different cursors in one flush, and asks about an agent once", async () => {
    const s = await stage();
    const [run] = await crowd(s.f, 1);
    if (!run) throw new Error("no run");
    await store(s.f, [
      ["early", { type: "presence", agent: run.agent, at: -50_000 }],
      ["late", { type: "presence", agent: run.agent, at: -1000 }],
    ]);
    const last = await newest(s.f);
    const far = await s.open(s.f.token, "?after=0");
    const near = await s.open(s.f.token, `?after=${last - 1}`);
    await change(s.f, [run.agent], "idle");
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.questions[0]?.runs).toHaveLength(1);
    expect(s.questions[0]?.runs[0]?.agentId).toBe(run.agent);
    expect(s.frames(far).map(({ event }) => event?.id)).toEqual(["early-0", "late-0", undefined]);
    expect(s.frames(near).map(({ event }) => event?.id)).toEqual(["late-0", undefined]);
    for (const stream of [far, near]) {
      expect(s.frames(stream).at(-1)).toMatchObject({ type: "agent", agent: { id: run.agent, presence: "idle" } });
      await caughtUp(s, stream);
    }
  });
  it("K6 leaves what does not fit into one flush for the next, the newest first", async () => {
    const s = await stage();
    await store(s.f, [["old", { ...alice(s.f), count: 10 }]]);
    const last = await newest(s.f);
    const streams: Stream[] = [];
    for (let i = 1; i <= 10; i++) streams.push(await s.open(s.f.token, `?after=${last - i}`));
    await s.advance(FLUSH);
    expect(streams.map((stream) => s.frames(stream).length)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
    await s.advance(FLUSH);
    expect(streams.map((stream) => s.frames(stream).length)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(s.questions).toHaveLength(2);
  });

  it("K6 reads no window for which less than 500 rows are left", async () => {
    const s = await stage();
    await store(s.f, [
      ["old", { ...alice(s.f), count: 400 }],
      ["new", { ...alice(s.f), count: 501 }],
    ]);
    const last = await newest(s.f);
    const list = await starts(s);
    const near = await s.open(s.f.token, `?after=${last - 501}`);
    const far = await s.open(s.f.token, `?after=${last - 901}`);
    await s.advance(FLUSH);
    expect(list).toEqual([last - 501]);
    expect(said(s.frames(near))).toEqual(["reload"]);
    expect(s.frames(far)).toEqual([]);
    await s.advance(FLUSH);
    expect(list).toEqual([last - 501, last - 901]);
    expect(said(s.frames(far))).toEqual(["reload"]);
  });
  it.each([
    ["no position", null],
    ["the position it was asked from", "0"],
  ])("ends the flush like a failed call when the reader gives rows and %s", async (_name, next) => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "one");
    let broken = true;
    await within(s.f, (object) => {
      const { host } = object.managedPump;
      const { events } = host;
      host.events = (after) => {
        const read = events(after);
        return (position, limit) =>
          broken ? { ...read(position, limit), next, exhausted: false } : read(position, limit);
      };
    });
    await s.advance(FLUSH);
    expect(s.questions).toEqual([]);
    expect(await cursor(s.f, stream)).toEqual({ after: 0 });
    broken = false;
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["one"]);
    await caughtUp(s, stream);
  });

  it.each([
    ["built", []],
    ["pending", ["events_said" as const]],
  ])("K7 goes on past rows that nobody can be asked about, index %s", async (_name, pending) => {
    const s = await stage();
    const idle = await ended(s.f);
    const stream = await s.open(s.f.token);
    await indexes(s.f, { pending });
    await store(s.f, [
      ["unreadable", { type: "presence", agent: s.f.targetId, at: "not a time" }],
      ["not running", { type: "presence", agent: idle }],
      ["behind", alice(s.f)],
    ]);
    await wake(s.f);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    expect(s.questions.map(({ runs, authors }) => [runs, authors.length])).toEqual([[[], 1]]);
    await caughtUp(s, stream);
  });

  it("K8 loses nothing when a push closes a socket admitted at that same revision", async () => {
    const s = await stage();
    await store(s.f, [
      ["known", alice(s.f)],
      ["missed", alice(s.f)],
    ]);
    const query = `?after=${(await newest(s.f)) - 1}`;
    // From the first socket on `open` does not wait for pushes, and this one lands after it.
    await s.open(s.f.credential);
    const closed = await s.open(s.f.token, query);
    await within(s.f, (object, state) => {
      const { policyRevision } = attached(closed.server).managedLease ?? { policyRevision: 0 };
      object.invalidateManagedPolicy(s.f.workspaceId, policyRevision);
      expect(closed.server.readyState).not.toBe(WebSocket.READY_STATE_OPEN);
      // Another runtime may still list a socket that is closing, with a lease that is current.
      const listed = state.getWebSockets.bind(state);
      state.getWebSockets = (tag) => [...new Set([...listed(tag), closed.server])];
    });
    await s.advance(FLUSH);
    expect(s.frames()).toEqual([]);
    expect(s.questions).toEqual([]);
    const next = await s.open(s.f.token, query);
    await s.advance(FLUSH);
    expect(said(s.frames(next))).toEqual(["missed"]);
    expect(s.frames()).toHaveLength(1);
    await caughtUp(s, next);
  });

  it("K9 leaves nothing of the stream on a reclaimed socket", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await within(s.f, () => setLease(stream.server, { leaseExpiresAt: Date.now() - 1 }));
    await s.renew();
    const left = await within(s.f, () => attached(stream.server));
    expect(left).toEqual({});
    await post(s.f, s.f.token, "after it");
    await s.advance(5000);
    expect(s.frames(stream)).toEqual([]);
  });
});
