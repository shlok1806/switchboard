// What a linked Channel sends on its live streams, to whom, and what stops it (B4a-4a part 3): a real
// Organization, directory and Channel with real sockets. Each test drives the clock and the flushes
// itself (managed-stream-stage.ts), so that none waits for real time.
import { env, evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId, RegisterAgentRequest, Task } from "../../shared/src/index";
import { safeAgent } from "../src/managed-projection";
import { FakeGitHub } from "./fake-github";
import { M1_ORIGIN } from "./m1-helpers";
import { attached, closeClients, edit, hook, setLease } from "./managed-stream-cases";
import {
  agent,
  call,
  change,
  crowd,
  cursor,
  endHere,
  type Frame,
  grantOf,
  heartbeat,
  type Inside,
  indexes,
  issue,
  many,
  member,
  NO_TASKS,
  newest,
  post,
  presence,
  raiseFloor,
  rebroadcast,
  rewrite,
  type Stage,
  type Stream,
  said,
  sized,
  stage,
  store,
  synced,
  wake,
  within,
  without,
  writeTasks,
} from "./managed-stream-stage";

beforeEach(reset);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  closeClients();
});

const FLUSH = 250;
const agents = (frames: readonly Frame[]) => frames.filter(({ type }) => type === "agent");
const events = (frames: readonly Frame[]) => frames.filter(({ type }) => type === "event");
const tasks = (frames: readonly Frame[]) => frames.filter(({ type }) => type === "task");
/** What `said` gives for these Tasks. */
const numbers = (from: number, count: number) => many(from, count).map(({ number }) => `#${number}`);
const elsewhere = (f: Stage["f"]) => `${f.organizationId}:${crypto.randomUUID()}`;
const passes = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("who gets what", () => {
  it("L1 sends an Update by a Person and by an agent to every reader, author included, once and in order", async () => {
    const s = await stage();
    const writer = await agent(s.f, "writer");
    const reader = await member(s.f, "bob");
    const streams = [await s.open(s.f.token), await s.open(writer.token), await s.open(reader.token)];
    await post(s.f, s.f.token, "by a Person");
    await post(s.f, writer.token, "by an agent");
    // Never in the step of the write.
    expect(s.frames()).toEqual([]);
    await s.advance(FLUSH);
    await s.advance(5000);
    for (const stream of streams) {
      expect(said(s.frames(stream))).toEqual(["by a Person", "by an agent"]);
      expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
      await s.expectOpen(stream);
    }
  });

  it("L2 sends an addressed Update to all readers, and one by an ended run", async () => {
    const s = await stage();
    const writer = await agent(s.f, "writer");
    const person = await s.open(s.f.token);
    const other = await s.open(s.f.credential);
    await post(s.f, writer.token, "to one", { to: [s.f.targetId] });
    await post(s.f, writer.token, "its last");
    await rewrite(s.f, "executions", writer.executionId, "$.status", "ended");
    await within(s.f, (_object, state) => endHere(state, writer.agent));
    await s.advance(FLUSH);
    for (const stream of [person, other]) {
      expect(said(s.frames(stream))).toEqual(["to one", "its last"]);
      expect(s.frames(stream)[0]?.event?.payload).toEqual({ text: "to one", to: [s.f.targetId] });
    }
  });

  /** Runs the flush, and finds nothing but the Event stored behind the row in question. */
  async function hides(s: Stage, stream: Stream) {
    await store(s.f, [["behind", { person: "alice", stamp: { kind: "person", author: s.f.actor.personId } }]]);
    await wake(s.f);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
    await s.expectOpen(stream);
  }
  it("L3a sends no Update of an agent revoked for good", async () => {
    const s = await stage();
    const gone = await agent(s.f, "gone");
    const stream = await s.open(s.f.token);
    await post(s.f, gone.token, "of the revoked one");
    await rewrite(s.f, "principals", gone.principalId, "$.status", "revoked");
    await hides(s, stream);
  });
  describe.each([
    ["with the indexes built", []],
    ["with an index still to be built", ["events_said" as const]],
  ])("%s", (_name, pending) => {
    it("L3b sends no Update of a member that is stamped in another Workspace", async () => {
      const s = await stage();
      const stream = await s.open(s.f.token);
      await indexes(s.f, { pending });
      const stamp = { workspace: elsewhere(s.f), kind: "person", author: s.f.actor.personId };
      await store(s.f, [["elsewhere", { person: "alice", stamp }]]);
      await hides(s, stream);
    });
    it("L3c sends no Update of a running agent that is stamped in another Workspace", async () => {
      const s = await stage();
      const stream = await s.open(s.f.token);
      await indexes(s.f, { pending });
      const stamp = { workspace: elsewhere(s.f), author: s.f.executionId };
      await store(s.f, [["elsewhere", { agent: s.f.targetId, stamp }]]);
      await hides(s, stream);
    });
  });
  it("L3d sends no Update of a running agent whose stamp names a member", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const stamp = { kind: "person", author: s.f.actor.personId };
    await store(s.f, [["mixed", { agent: s.f.targetId, stamp }]]);
    await hides(s, stream);
  });

  it("L4 gives the Task number only to the recipient who may read Tasks, with both on one flush", async () => {
    const s = await stage();
    const plain = await agent(s.f, "plain", NO_TASKS);
    const before = await s.open(plain.token);
    const reader = await s.open(s.f.token);
    const last = await s.open(plain.token);
    await store(s.f, [
      ["numbered", { person: "alice", task: 7, stamp: { kind: "person", author: s.f.actor.personId } }],
    ]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(reader).map(({ event }) => event?.task)).toEqual([7]);
    for (const stream of [before, last]) {
      expect(said(s.frames(stream))).toEqual(["numbered"]);
      expect(JSON.stringify(s.frames(stream))).not.toContain("task");
    }
  });

  it("L5a sends agent only with agent.view", async () => {
    const s = await stage();
    const blind = await agent(s.f, "blind", without("agent.view"));
    const refused = await s.open(blind.token);
    const reader = await s.open(s.f.token);
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(FLUSH);
    expect(s.frames(reader)).toMatchObject([{ type: "agent", agent: { id: s.f.targetId, presence: "idle" } }]);
    expect(s.frames(refused)).toEqual([]);
    await s.expectOpen(refused);
  });

  it("L5b sends task only with task.read, whoever else is on the same flush", async () => {
    const s = await stage();
    const plain = await agent(s.f, "plain", NO_TASKS);
    const before = await s.open(plain.token);
    const reader = await s.open(s.f.token);
    const last = await s.open(plain.token);
    // An Update beside it, so that the answer has an author, and each of them has a right to something.
    await post(s.f, s.f.token, "for all");
    const task = issue(7, { description: "the text of the Issue" });
    await writeTasks(s.f, [task]);
    expect(s.frames()).toEqual([]);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(said(s.frames(reader))).toEqual(["for all", "#7"]);
    expect(s.frames(reader)[1]).toEqual({ type: "task", task });
    for (const stream of [before, last]) {
      expect(said(s.frames(stream))).toEqual(["for all"]);
      expect((await cursor(s.f, stream)).refused).toEqual(["tasks"]);
      await s.expectOpen(stream);
    }
    expect((await cursor(s.f, reader)).refused).toBeUndefined();
  });

  it("L6 makes one Organization call for 50 sockets and 20 Events", async () => {
    const s = await stage();
    const streams = await s.openMany(s.f.token, 50);
    expect(streams).toHaveLength(50);
    for (let i = 0; i < 20; i++) await post(s.f, s.f.token, `update ${i}`);
    expect(s.frames()).toEqual([]);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.questions[0]?.recipients).toHaveLength(50);
    const all = Array.from({ length: 20 }, (_, i) => `update ${i}`);
    for (const stream of streams) expect(said(s.frames(stream))).toEqual(all);
  });

  it("asks in calls of 250 recipients, and serves each socket from its own call", async () => {
    const s = await stage();
    const other = await agent(s.f, "other");
    const one = await s.open(s.f.token);
    const streams = [one, ...(await s.copies(one, 251))];
    // The run is admitted in the first call only: the marks of the two sockets in the second one go with that.
    s.hooks.around = async (ask, question) => {
      const reply = await ask();
      if (reply.ok && question.recipients.length < 250) reply.value.runs = [];
      return reply;
    };
    await change(s.f, [other.agent], "idle");
    await s.advance(FLUSH);
    expect(s.questions.map(({ recipients }) => recipients.length)).toEqual([250, 2]);
    expect(streams.filter((stream) => s.frames(stream).length === 1)).toHaveLength(250);
    expect(s.frames()).toHaveLength(250);
    await s.advance(60_000);
    expect(s.questions).toHaveLength(2);
    expect(s.frames()).toHaveLength(250);
  });
  it("keeps the marks of a call whose answer does not count", async () => {
    const s = await stage();
    const other = await agent(s.f, "other");
    await s.copies(await s.open(s.f.token), 251);
    let old = true;
    s.hooks.around = async (ask, question) => {
      const reply = await ask();
      if (!reply.ok || question.recipients.length === 250 || !old) return reply;
      old = false;
      return { ...reply, policyRevision: reply.policyRevision - 1, value: { ...reply.value, runs: [] } };
    };
    await change(s.f, [other.agent], "idle");
    await s.advance(FLUSH);
    expect(s.frames()).toHaveLength(250);
    await s.advance(FLUSH);
    expect(s.questions.map(({ recipients }) => recipients.length)).toEqual([250, 2, 2]);
    expect(s.frames()).toHaveLength(252);
  });
});

describe("what stops a frame that is already decided", () => {
  it.each([
    [1900, 1],
    [2100, 0],
  ])("L7 counts the age of an answer from before the question: after %i ms it sends %i Events", async (age, count) => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "aged");
    s.hooks.around = async (ask) => {
      // Asked late, the Organization's own deadline for this reader ends later than the answer's 2 s.
      passes(1500);
      const reply = await ask();
      passes(age - 1500);
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(count);
    await s.expectOpen(stream);
  });

  it("L8 sends nothing when the policy changes during the check", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "too late");
    const before = await cursor(s.f, stream);
    s.hooks.around = async (ask, _question, _object, state) => {
      const reply = await ask();
      raiseFloor(s.f, state);
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    expect(await cursor(s.f, stream)).toEqual(before);
  });
  it("L8 stops between two sends when the policy changes there", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "before");
    const { seq } = await post(s.f, s.f.token, "after");
    await within(s.f, (object, state) => {
      const { host } = object.managedPump;
      const { send } = host;
      host.send = (...args) => {
        const sent = send(...args);
        raiseFloor(s.f, state);
        return sent;
      };
    });
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["before"]);
    expect((await cursor(s.f, stream)).after).toBe(seq - 1);
  });
  it.each([
    ["the floor was raised meanwhile", true],
    ["the push has not landed", false],
  ])("L8 sends nothing from an old answer once the lease is newer: %s", async (_name, raised) => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await store(s.f, [["news", { person: "alice", task: 3, stamp: { kind: "person", author: s.f.actor.personId } }]]);
    await wake(s.f);
    const before = await cursor(s.f, stream);
    s.hooks.around = async (ask, _question, _object, state) => {
      const reply = await ask();
      if (!reply.ok) return reply;
      const revision = reply.policyRevision + 1;
      if (s.questions.length === 1) {
        setLease(stream.server, { policyRevision: revision });
        if (raised) raiseFloor(s.f, state);
        return reply;
      }
      // The new policy no longer lets this reader see Tasks.
      const recipients = reply.value.recipients.map((answer) => answer && { ...answer, tasks: false });
      return { ...reply, policyRevision: revision, value: { ...reply.value, recipients } };
    };
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    expect(await cursor(s.f, stream)).toEqual(before);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(2);
    expect(said(s.frames(stream))).toEqual(["news"]);
    expect(s.frames(stream)[0]?.event).not.toHaveProperty("task");
    await s.expectOpen(stream);
  });
  it("L8 asks ever more rarely while every answer is older than the lease", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "never answered");
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (reply.ok) setLease(stream.server, { policyRevision: reply.policyRevision + 1 });
      return reply;
    };
    await s.advance(60_000);
    expect(s.frames(stream)).toEqual([]);
    expect(s.questions.length).toBeGreaterThan(5);
    expect(s.questions.length).toBeLessThanOrEqual(20);
    await s.expectOpen(stream);
  });
  it("L8 asks once when the answer is newer than the lease, which has ended then", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "not for this lease");
    s.hooks.around = async (ask) => {
      const reply = await ask();
      return reply.ok ? { ...reply, policyRevision: reply.policyRevision + 1 } : reply;
    };
    await s.advance(60_000);
    expect(s.frames(stream)).toEqual([]);
    expect(s.questions).toHaveLength(1);
    expect(s.timers).toEqual([]);
  });

  it("L9 stops content within 2 s when the push is lost", async () => {
    const s = await stage();
    const reader = await member(s.f, "bob");
    const stream = await s.open(reader.token);
    const revoke = () =>
      runInDurableObject(s.f.org, (_object, state) => {
        state.storage.sql.exec(
          "UPDATE aggregate SET body=json_set(body,?,'revoked','$.organization.policyRevision',json_extract(body,'$.organization.policyRevision')+1) WHERE id=1",
          `$.members."${reader.actor.personId}".status`,
        );
      });
    const row = { person: "alice", stamp: { kind: "person", author: s.f.actor.personId } };
    let late = 1900;
    s.hooks.around = async (ask) => {
      const reply = await ask();
      passes(late);
      return reply;
    };
    // Decided just before the revocation: what is in flight may still go out, but not for longer than 2 s.
    await store(s.f, [["in flight", row]]);
    await wake(s.f);
    await s.advance(FLUSH);
    late = 2001;
    await store(s.f, [["too old", row]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["in flight"]);
    await revoke();
    late = 0;
    await wake(s.f);
    await s.advance(10_000);
    expect(said(s.frames(stream))).toEqual(["in flight"]);
    // Only a lost push leaves it open for so long. Its next renewal is refused.
    expect(await within(s.f, () => stream.server.readyState)).toBe(WebSocket.READY_STATE_OPEN);
  });

  it("L10 sends nothing after an unlink during the check, and nothing is left to do", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "unlinked");
    let unlinked = false;
    s.hooks.around = async (ask, _question, object) => {
      const reply = await ask();
      unlinked = object.prepareBinding(s.f.workspaceId, "unlink", 1, true);
      return reply;
    };
    await s.advance(FLUSH);
    expect(unlinked).toBe(true);
    expect(s.frames(stream)).toEqual([]);
    expect(s.questions).toHaveLength(1);
    expect(s.timers).toEqual([]);
  });
  it("L10 clears what waits when the link ends", async () => {
    const s = await stage();
    await s.open(s.f.token);
    await post(s.f, s.f.token, "unlinked");
    expect(s.timers).toHaveLength(1);
    expect(await within(s.f, (object) => object.prepareBinding(s.f.workspaceId, "unlink", 1, true))).toBe(true);
    expect(s.timers).toEqual([]);
  });
  describe.each([
    ["a Person", "token"],
    ["an agent", "credential"],
  ] as const)("L10 by then, for %s", (_reader, token) => {
    it.each<[string, (object: Inside, stream: Stream) => void]>([
      [
        "the link is another operation's",
        (object) => void Object.assign(object, { binding: { ...object.bindingState(), operation: "another" } }),
      ],
      [
        "the socket is another reader's",
        ({ managedPump: _ }, { server }) => {
          const notes = attached(server);
          const another = { personId: "another", executionId: "another" };
          server.serializeAttachment({ ...notes, managedSubject: { ...notes.managedSubject, ...another } });
        },
      ],
      ["the socket is closed", (_object, { server }) => server.close(1000, "gone")],
    ])("sends nothing when %s", async (_name, happens) => {
      const s = await stage();
      const stream = await s.open(s.f[token]);
      const { seq } = await post(s.f, s.f.token, "for whom it was asked");
      s.hooks.around = async (ask, _question, object) => {
        const reply = await ask();
        if (s.questions.length === 1) happens(object, stream);
        return reply;
      };
      await s.advance(FLUSH);
      expect(s.frames(stream)).toEqual([]);
      expect((await cursor(s.f, stream)).after).toBeLessThan(seq);
    });
  });
  it("never lets an answer about one Workspace replace the floor of another", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "for the old link");
    const other = elsewhere(s.f);
    const floors = await within(s.f, (object, state) => {
      const { host } = object.managedPump;
      Object.assign(object, { binding: { ...object.bindingState(), workspace: other } });
      expect(host.observe(s.f.workspaceId, 10_000)).toBe(false);
      return state.storage.sql.exec("SELECT workspace,revision FROM managed_policy_floor").toArray();
    });
    expect(floors).toMatchObject([{ workspace: s.f.workspaceId }]);
    expect(floors[0]?.revision).toBeLessThan(10_000);
    expect(s.frames(stream)).toEqual([]);
  });

  /** Another run of the same agent is active here now, as after a restart. */
  const restarts = (f: Stage["f"], state: DurableObjectState, id: AgentId) =>
    void state.storage.sql.exec(
      "UPDATE m1_agent_executions SET executionId=? WHERE agent=?",
      `${f.organizationId}:${crypto.randomUUID()}`,
      id,
    );
  describe.each([
    ["ends", (_f: Stage["f"], state: DurableObjectState, id: AgentId) => endHere(state, id)],
    ["gives way to another", restarts],
  ])("while an agent's run %s during the check", (_name, happens) => {
    it("L11a holds back its unstamped row, and not the Update before it", async () => {
      const s = await stage();
      const writer = await agent(s.f, "writer");
      const stream = await s.open(s.f.token);
      await post(s.f, writer.token, "stamped");
      await store(s.f, [["presence", { type: "presence", agent: writer.agent }]]);
      s.hooks.around = async (ask, _question, _object, state) => {
        const reply = await ask();
        happens(s.f, state, writer.agent);
        return reply;
      };
      await s.advance(FLUSH);
      expect(said(s.frames(stream))).toEqual(["stamped"]);
      // The row was admitted, and the send refused it.
      expect((await cursor(s.f, stream)).after).toBe((await newest(s.f)) - 1);
      await s.expectOpen(stream);
    });
    it("L11a holds back its agent frame", async () => {
      const s = await stage();
      const writer = await agent(s.f, "writer");
      const stream = await s.open(s.f.token);
      await change(s.f, [writer.agent], "idle");
      s.hooks.around = async (ask, _question, _object, state) => {
        const reply = await ask();
        happens(s.f, state, writer.agent);
        return reply;
      };
      await s.advance(FLUSH);
      expect(s.questions).toHaveLength(1);
      expect(s.frames(stream)).toEqual([]);
      await s.expectOpen(stream);
    });
    it("L11b sends nothing to that agent, although its socket is open, and serves a Person", async () => {
      const s = await stage();
      const reader = await agent(s.f, "reader");
      const own = await s.open(reader.token);
      const person = await s.open(s.f.token);
      const { seq } = await post(s.f, s.f.token, "news");
      s.hooks.around = async (ask, _question, _object, state) => {
        const reply = await ask();
        happens(s.f, state, reader.agent);
        return reply;
      };
      await s.advance(5000);
      expect(said(s.frames(person))).toEqual(["news"]);
      expect(s.frames(own)).toEqual([]);
      expect((await cursor(s.f, own)).after).toBe(seq - 1);
      await s.expectOpen(own);
    });
  });
  it("does not ask for an agent whose own run has ended before", async () => {
    const s = await stage();
    const reader = await agent(s.f, "reader");
    const own = await s.open(reader.token);
    await within(s.f, (_object, state) => endHere(state, reader.agent));
    await post(s.f, s.f.token, "news");
    await s.advance(5000);
    expect(s.questions).toEqual([]);
    expect(s.frames(own)).toEqual([]);
    await s.expectOpen(own);
  });
});

const alice = (f: Stage["f"]) => ({ person: "alice", stamp: { kind: "person", author: f.actor.personId } });

describe("a check or a send that fails", () => {
  it.each([
    ["throws", () => Promise.reject(new Error("no answer"))],
    ["refuses the whole question", () => Promise.resolve({ ok: false, reason: "binding_mismatch" })],
  ])("L12 keeps the cursor when the Organization %s, and loses nothing written meanwhile", async (_name, fails) => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await post(s.f, s.f.token, "one");
    const before = await cursor(s.f, stream);
    s.hooks.around = fails;
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    expect(await cursor(s.f, stream)).toEqual(before);
    await post(s.f, s.f.token, "two");
    s.hooks.around = (ask) => ask();
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["one", "two"]);
    await s.advance(10_000);
    expect(s.frames(stream)).toHaveLength(2);
  });
  it("L12 sends an Event once, in a later flush, when the send came too late", async () => {
    const s = await stage();
    const ended = await agent(s.f, "ended");
    const stream = await s.open(s.f.token);
    await within(s.f, (_object, state) => endHere(state, ended.agent));
    await store(s.f, [
      ["late", alice(s.f)],
      ["hidden", { type: "wake", agent: ended.agent, count: 5 }],
    ]);
    await wake(s.f);
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (s.questions.length === 1) passes(2100);
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    expect((await cursor(s.f, stream)).after).toBe((await newest(s.f)) - 6);
    await s.advance(10_000);
    expect(said(s.frames(stream))).toEqual(["late"]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
  });
  it("L12 lets a socket that refuses its sends wait alone", async () => {
    const s = await stage();
    const slow = await s.open(s.f.token);
    const other = await s.open(s.f.token);
    let refusing = true;
    await s.refuse((ws) => refusing && ws === slow.server);
    await post(s.f, s.f.token, "one");
    // Refused at 250, 500 and 1,000 ms. The next try is at 2,000 ms.
    await s.advance(1000);
    expect(s.questions.map(({ recipients }) => recipients.length)).toEqual([2, 1, 1]);
    refusing = false;
    await post(s.f, s.f.token, "two");
    await s.advance(FLUSH);
    expect(said(s.frames(other))).toEqual(["one", "two"]);
    expect(s.frames(slow)).toEqual([]);
    await s.advance(749);
    expect(s.frames(slow)).toEqual([]);
    await s.advance(1);
    expect(said(s.frames(slow))).toEqual(["one", "two"]);
    // It has recovered: the next Event comes in the next flush again.
    await post(s.f, s.f.token, "three");
    await s.advance(FLUSH);
    expect(said(s.frames(slow))).toEqual(["one", "two", "three"]);
    await s.expectOpen(slow);
  });
  it.each([
    ["something went out", ["one", "two"], ["one"]],
    ["a flush had nothing to refuse", ["one"], []],
  ])("L12 begins again with a short delay once %s", async (_name, texts, early) => {
    const s = await stage();
    const revoked = await agent(s.f, "revoked");
    await rewrite(s.f, "principals", revoked.principalId, "$.status", "revoked");
    const stream = await s.open(s.f.token);
    let open: readonly string[] = [];
    const refused = await s.refuse((_ws, frame) => !open.includes(String(frame.event?.payload.text)));
    for (const text of texts) await post(s.f, s.f.token, text);
    // Refused at 250, 500 and 1,000 ms: the next delay would be 2 s.
    await s.advance(1000);
    expect(refused).toHaveLength(3);
    if (early.length > 0) open = early;
    // At the next try the Organization no longer admits the author, so nothing is sent or refused.
    else
      s.hooks.around = async (ask) => {
        const reply = await ask();
        if (reply.ok) reply.value.authors = [];
        return reply;
      };
    await s.advance(1000);
    expect(said(s.frames(stream))).toEqual(early);
    s.hooks.around = (ask) => ask();
    if (early.length === 0) {
      await post(s.f, s.f.token, "two");
      await s.advance(FLUSH);
    }
    expect(refused).toHaveLength(4);
    open = ["two"];
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual([...early, "two"]);
  });
  it("L12 lets everybody wait after failed calls, for longer each time up to 5 s", async () => {
    const s = await stage();
    const streams = [await s.open(s.f.token), await s.open(s.f.token)];
    s.hooks.around = () => Promise.reject(new Error("no answer"));
    await post(s.f, s.f.token, "one");
    await s.advance(1000);
    expect(s.questions).toHaveLength(3);
    // New marks do not shorten the delay.
    await post(s.f, s.f.token, "two");
    await s.advance(900);
    expect(s.questions).toHaveLength(3);
    await s.advance(30_000);
    // At 2, 4, 8, 13, 18, 23 and 28 s.
    expect(s.questions).toHaveLength(10);
    s.hooks.around = (ask) => ask();
    await s.advance(5000);
    for (const stream of streams) expect(said(s.frames(stream))).toEqual(["one", "two"]);
  });
  it("L12 keeps cursor, count and rest when a reload is refused, and tries again after the socket's own delay", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const other = await s.open(s.f.token);
    await store(s.f, [["full", { ...alice(s.f), count: 100 }]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(events(s.frames(stream))).toHaveLength(100);
    s.clear();
    let refusing = true;
    const refused = await s.refuse((ws, { type }) => refusing && type === "reload" && ws === stream.server);
    await store(s.f, [["over", alice(s.f)]]);
    const before = await newest(s.f);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(refused).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    expect(said(s.frames(other))).toEqual(["reload"]);
    expect((await cursor(s.f, stream)).after).toBe(before - 1);
    refusing = false;
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["reload"]);
    // The rest counts from the reload that went out.
    await store(s.f, [["rested", alice(s.f)]]);
    await wake(s.f);
    await s.advance(29_999);
    expect(said(s.frames(stream))).toEqual(["reload"]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["reload", "rested"]);
    await s.expectOpen(stream);
  });
});

describe("agents", () => {
  it("L13 shows a heartbeat's new presence at once, and an unchanged one at most every 15 s", async () => {
    const s = await stage();
    const beating = await agent(s.f, "beating");
    const stream = await s.open(s.f.token);
    await heartbeat(s.f, beating, "idle");
    await s.advance(FLUSH);
    expect(s.frames(stream)).toMatchObject([{ type: "agent", agent: { id: beating.agent, presence: "idle" } }]);
    const shown = Date.now();
    // Every second another sign of life. The next frame comes 15 s after the last one.
    for (let i = 0; i < 14; i++) {
      await s.advance(1000);
      await heartbeat(s.f, beating, "idle");
    }
    expect(s.frames(stream)).toHaveLength(1);
    await s.advance(1000);
    expect(s.frames(stream)).toHaveLength(2);
    expect(s.frames(stream)[1]?.agent?.lastSeenAt).toBe(new Date(shown + 14_000).toISOString());
    // A real change does not wait for that.
    await heartbeat(s.f, beating, "live");
    await s.advance(FLUSH);
    expect(s.frames(stream)[2]).toMatchObject({ agent: { presence: "live" } });
    await s.expectOpen(stream);
  });
  it("L13 lets no sign of life replace a change that still waits", async () => {
    const s = await stage();
    const beating = await agent(s.f, "beating");
    const stream = await s.open(s.f.token);
    await heartbeat(s.f, beating, "idle");
    await s.advance(FLUSH);
    await heartbeat(s.f, beating, "live");
    await heartbeat(s.f, beating, "live");
    await s.advance(FLUSH);
    expect(agents(s.frames(stream)).map(({ agent }) => agent?.presence)).toEqual(["idle", "live"]);
  });
  it("L13 sends real changes before signs of life", async () => {
    const s = await stage();
    const crowded = await crowd(s.f, 3);
    const changing = await agent(s.f, "changing");
    const ids = crowded.map(({ agent }) => agent);
    await within(s.f, (object) => {
      for (const id of ids) rebroadcast(object, id);
    });
    const stream = await s.open(s.f.token);
    await within(s.f, (object) => {
      for (const id of ids) rebroadcast(object, id);
    });
    await heartbeat(s.f, changing, "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual([changing.agent, ...ids]);
  });

  it("L14 shows an agent when its registration completes", async () => {
    const s = await stage();
    // The Tasks are not under test: as if GitHub had been read before.
    await within(s.f, (object) =>
      Object.assign(object.tasks, { ensureSynced: async () => ({ ok: true, value: null }) }),
    );
    const others = await crowd(s.f, 40);
    await within(s.f, (object) => {
      for (const { agent } of others) rebroadcast(object, agent);
    });
    const stream = await s.open(s.f.token);
    const registration: RegisterAgentRequest = {
      cli: "codex",
      sessionId: "12345678-1234-4234-8234-123456789012",
      resumed: false,
      cwd: "/repo",
    };
    // Signs of life have used up the room that is left to them. A new agent is a change, and does not wait.
    await within(s.f, (object) => {
      for (const { agent } of others) rebroadcast(object, agent);
    });
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(40);
    s.clear();
    // The broadcast of the registration comes before its run is active here. A flush in between drops that mark.
    s.hooks.before = async (method) => {
      if (method !== "completeRegistration") return;
      expect(s.timers).toHaveLength(1);
      passes(FLUSH);
      for (const { run } of s.timers.splice(0)) await run();
    };
    const response = await s.f.channel.registerManagedAgent(
      new Request(`${M1_ORIGIN}/r/${s.f.repo}/api/agents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${s.f.token}`, "Idempotency-Key": "registration" },
      }),
      registration,
      { principalId: s.f.principalId, workspaceId: s.f.workspaceId },
    );
    const body = await response.json<{ agent: { id: string } }>();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(s.questions).toEqual([]);
    await s.advance(FLUSH);
    expect(agents(s.frames(stream))).toEqual([{ type: "agent", agent: body.agent }]);
  });
  it("L14 never shows a gone agent, before the question or after it", async () => {
    const s = await stage();
    const [one, two] = [await agent(s.f, "one"), await agent(s.f, "two")];
    const stream = await s.open(s.f.token);
    await change(s.f, [one.agent], "gone");
    await s.advance(FLUSH);
    expect(s.questions).toEqual([]);
    await change(s.f, [two.agent], "idle");
    s.hooks.around = async (ask, _question, object, state) => {
      const reply = await ask();
      presence(object, state, two.agent, "gone");
      return reply;
    };
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    await s.expectOpen(stream);
  });

  it("L15 sends no person, account, verdict, Local Event or Directive", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const own = await s.open(s.f.credential);
    await within(s.f, async (object) => {
      const inner = object as unknown as { broadcast(message: unknown): void };
      for (const type of ["person", "account", "verdict", "host", "brief", "memory", "usage", "approval"])
        inner.broadcast({ type, [type]: { id: type, text: type } });
      await object.webSocketMessage(own.server, hook(s.f.targetId, edit("src/local.ts")));
    });
    expect(s.timers).toEqual([]);
    const directive = await call(s.f, s.f.token, "/api/directives", { to: s.f.targetId, text: "do this" });
    expect(directive.status).toBe(201);
    await store(s.f, [["directive", { type: "directive", ...alice(s.f), stamp: undefined }]]);
    await wake(s.f);
    await s.advance(5000);
    expect(s.frames(stream)).toEqual([]);
    expect(s.frames(own).map(({ type }) => type)).toEqual(["hook.ack"]);
  });

  it("L17 asks for Tasks only when an Update names one, and once when that is refused", async () => {
    const s = await stage();
    const plain = await agent(s.f, "plain", NO_TASKS);
    const stream = await s.open(plain.token);
    for (const task of [undefined, 7, 8]) {
      await store(s.f, [[`about ${task}`, { ...alice(s.f), ...(task ? { task } : {}) }]]);
      await wake(s.f);
      await s.advance(FLUSH);
    }
    expect(s.questions.map(({ recipients }) => recipients[0]?.tasks)).toEqual([false, true, false]);
    expect((await cursor(s.f, stream)).refused).toEqual(["tasks"]);
    expect(said(s.frames(stream))).toEqual(["about undefined", "about 7", "about 8"]);
  });
  it("L17 counts a reader who may have no stream any more as refused everything", async () => {
    const s = await stage();
    const reader = await member(s.f, "bob");
    const stream = await s.open(reader.token);
    // Without a policy change, so that nothing else ends the stream.
    await runInDurableObject(s.f.org, (_object, state) => {
      state.storage.sql.exec(
        "UPDATE aggregate SET body=json_set(body,?,'revoked') WHERE id=1",
        `$.members."${reader.actor.personId}".status`,
      );
    });
    await store(s.f, [["one", alice(s.f)]]);
    await wake(s.f);
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(5000);
    expect(s.questions).toHaveLength(1);
    expect((await cursor(s.f, stream)).refused).toEqual(["events", "agents", "tasks"]);
    await change(s.f, [s.f.targetId], "live");
    expect(s.timers).toEqual([]);
    expect(s.frames(stream)).toEqual([]);
    await s.expectOpen(stream);
  });
  it("L17 asks once for a kind that was refused, also after hibernation, and again for a new connection", async () => {
    const s = await stage();
    const plain = await agent(s.f, "plain", without("channel.update.read"));
    const refused = await s.open(plain.token);
    await store(s.f, [["one", alice(s.f)]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.questions.map(({ recipients }) => recipients.map(({ events }) => events))).toEqual([[true]]);
    const notes = await cursor(s.f, refused);
    expect(notes.refused).toEqual(["events"]);
    await post(s.f, s.f.token, "two");
    expect(s.timers).toEqual([]);
    // A renewal run finds newer Events, which are not for this socket.
    await s.renew();
    expect(s.timers).toEqual([]);

    await evictDurableObject(s.f.channel);
    await s.rebuilt();
    const [server] = await within(s.f, (_object, state) => state.getWebSockets());
    const woken = { ...refused, server: server as WebSocket };
    expect(await cursor(s.f, woken)).toEqual(notes);
    await store(s.f, [["three", alice(s.f)]]);
    await wake(s.f);
    await s.renew();
    await s.advance(5000);
    expect(s.questions).toHaveLength(1);

    const again = await s.open(plain.token);
    const reader = await s.open(s.f.token);
    await post(s.f, s.f.token, "four");
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(2);
    expect(s.questions[1]?.recipients).toHaveLength(2);
    expect((await cursor(s.f, again)).refused).toEqual(["events"]);
    expect(said(s.frames(reader))).toEqual(["four"]);
    expect(s.frames()).toHaveLength(1);
    // Agents are not refused, and still come.
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(FLUSH);
    expect(s.frames(again).map(({ type }) => type)).toEqual(["agent"]);
    await s.expectOpen(again);
  });

  describe("L18 when an agent's grant ends during the check", () => {
    /** The answer is one second old when it arrives, and that agent's grant has just ended. */
    const ending = async (s: Stage, writer: { principalId: string }) => {
      await rewrite(s.f, "grants", grantOf(s.f, writer), "$.expiresAt", Date.now() + FLUSH + 1000);
      s.hooks.around = async (ask) => {
        const reply = await ask();
        if (s.questions.length === 1) passes(1000);
        return reply;
      };
    };
    it("holds back its row, and not the Event of another author before it", async () => {
      const s = await stage();
      const writer = await agent(s.f, "writer");
      const stream = await s.open(s.f.token);
      await store(s.f, [
        ["another author's", alice(s.f)],
        ["its presence", { type: "presence", agent: writer.agent }],
      ]);
      await wake(s.f);
      await ending(s, writer);
      await s.advance(FLUSH);
      expect(said(s.frames(stream))).toEqual(["another author's"]);
      expect((await cursor(s.f, stream)).after).toBe((await newest(s.f)) - 1);
      await s.advance(5000);
      expect(s.frames(stream)).toHaveLength(1);
      expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
      await s.expectOpen(stream);
    });
    it("holds back its agent frame, and not an Event in the same flush", async () => {
      const s = await stage();
      const writer = await agent(s.f, "writer");
      const stream = await s.open(s.f.token);
      await store(s.f, [["another author's", alice(s.f)]]);
      await ending(s, writer);
      await change(s.f, [writer.agent], "idle");
      await s.advance(5000);
      expect(said(s.frames(stream))).toEqual(["another author's"]);
      await s.expectOpen(stream);
    });
  });
  it("lets a grant that ends in time shorten nothing, although its end is later than the answer's 2 s", async () => {
    const s = await stage();
    const writer = await agent(s.f, "writer");
    const stream = await s.open(s.f.token);
    await store(s.f, [["its presence", { type: "presence", agent: writer.agent }]]);
    await wake(s.f);
    s.hooks.around = async (ask) => {
      const reply = await ask();
      // Its grant holds for an hour, but the answer for 2 s only.
      if (reply.ok) expect(reply.value.runs[0]?.deadline).toBeGreaterThan(Date.now() + 60_000);
      if (s.questions.length === 1) passes(2100);
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["presence"]);
  });

  it("L19 holds a presence Event a little ahead of the clock, then delivers it once and in order", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await store(s.f, [
      ["in front", alice(s.f)],
      ["ahead", { type: "presence", agent: s.f.targetId, at: 400 }],
      ["behind", alice(s.f)],
    ]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["in front"]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["in front", "presence", "behind"]);
    await s.advance(5000);
    expect(s.frames(stream)).toHaveLength(3);
  });
  it("L19 passes one that is a minute ahead, and delivers the Event behind it", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await store(s.f, [
      ["far ahead", { type: "presence", agent: s.f.targetId, at: 60_000 }],
      ["behind", alice(s.f)],
    ]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["behind"]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
    await s.advance(70_000);
    expect(s.frames(stream)).toHaveLength(1);
  });
});

const WINDOW = 10_000;

describe("how much a socket is sent", () => {
  it("L16 sends one reload past 100 Events, then holds back Events for 30 s, and no agent", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await store(s.f, [["many", { ...alice(s.f), count: 100 }]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(events(s.frames(stream))).toHaveLength(100);
    await store(s.f, [["one more", { ...alice(s.f), count: 3 }]]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(100))).toEqual(["reload"]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
    s.clear();
    await post(s.f, s.f.token, "while it rests");
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual([s.f.targetId]);
    await s.advance(30_000 - 2 * FLUSH);
    expect(s.frames(stream)).toHaveLength(1);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual([s.f.targetId, "while it rests"]);
    await s.expectOpen(stream);
  });
  it("L16 rests as well when too many Events wait behind a share that is used up", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    for (const count of [100, 101]) {
      await store(s.f, [[`many ${count}`, { ...alice(s.f), count }]]);
      await wake(s.f);
      await s.advance(FLUSH);
    }
    expect(said(s.frames(stream).slice(100))).toEqual(["reload"]);
    await post(s.f, s.f.token, "while it rests");
    await s.advance(29_000);
    expect(s.frames(stream)).toHaveLength(101);
    await s.advance(1000);
    expect(said(s.frames(stream).slice(101))).toEqual(["while it rests"]);
  });
  it("L16 sends one reload past 384 KB of Events", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await store(s.f, [["x".repeat(8000), { ...alice(s.f), count: 60 }]]);
    await wake(s.f);
    await s.advance(FLUSH);
    const sent = s.sent(stream);
    expect(sent.at(-1)?.frame).toEqual({ type: "reload" });
    const bytes = sent.slice(0, -1).reduce((sum, { bytes }) => sum + bytes, 0);
    expect(bytes).toBeLessThanOrEqual(384 * 1024);
    expect(bytes + (sent[0]?.bytes ?? 0)).toBeGreaterThan(384 * 1024);
    await s.advance(29_000);
    expect(s.sent(stream)).toHaveLength(sent.length);
  });
  it("L16 lets the Events' share begin again after 10 s", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    for (const _ of [1, 2, 3]) {
      await store(s.f, [[`many ${Date.now()}`, { ...alice(s.f), count: 100 }]]);
      await wake(s.f);
      await s.advance(WINDOW);
    }
    expect(s.frames(stream).map(({ type }) => type)).toEqual(Array.from({ length: 300 }, () => "event"));
  });
  it("L16 lets 400 changed agents cause no reload, in at most 90 frames each 10 s", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 400)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    await change(s.f, ids, "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(ids.slice(0, 90));
    // Their share is used up, and the Events' is not.
    await post(s.f, s.f.token, "an Event");
    await s.advance(FLUSH);
    expect(said(s.frames(stream)).slice(90)).toEqual(["an Event"]);
    // What finds no room is not asked about either.
    expect(s.questions.map(({ runs }) => runs.length)).toEqual([400, 0]);
    await s.advance(WINDOW - FLUSH - 1);
    expect(agents(s.frames(stream))).toHaveLength(90);
    const counts: number[] = [];
    for (let i = 0; i < 4; i++) {
      await s.advance(i === 0 ? 1 : WINDOW);
      counts.push(agents(s.frames(stream)).length);
    }
    expect(counts).toEqual([180, 270, 360, 400]);
    expect(said(agents(s.frames(stream)))).toEqual(ids);
    expect(s.frames(stream).filter(({ type }) => type === "reload")).toEqual([]);
    // One question at each window's start, and those about the Event.
    expect(s.questions.length).toBeLessThanOrEqual(8);
    await s.expectOpen(stream);
  });

  it("L16 keeps an agent's place when it changes again while it waits", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 95)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    await change(s.f, ids, "idle");
    await s.advance(FLUSH);
    await change(s.f, [ids[90] as AgentId], "paused");
    await s.advance(WINDOW);
    const rest = s.frames(stream).slice(90);
    expect(said(rest)).toEqual(ids.slice(90));
    expect(rest[0]?.agent?.presence).toBe("paused");
  });
  it("L16 asks about at most 1,000 agents at once", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 1001)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    await change(s.f, ids.slice(0, 1000), "idle");
    // This one knows only of the last agent, which is one too many now.
    const late = await s.open(s.f.token);
    await change(s.f, ids.slice(1000), "idle");
    // The runtime promises no order of its sockets. Here the first one takes all the room.
    await within(s.f, ({ managedPump: { host } }) => {
      host.sockets = () => [stream.server, late.server];
    });
    await s.advance(FLUSH);
    expect(s.questions.map(({ runs }) => runs.length)).toEqual([1000]);
    expect(said(s.frames(stream))).toEqual(ids.slice(0, 90));
    expect(s.frames(late)).toEqual([]);
    await s.advance(FLUSH);
    expect(said(s.frames(late))).toEqual(ids.slice(1000));
  });
  it("leaves 250 ms between two flushes, also when a window ends in between", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 91)).map(({ agent }) => agent);
    await s.open(s.f.token);
    const asked: number[] = [];
    s.hooks.around = (ask) => {
      asked.push(Date.now());
      return ask();
    };
    await change(s.f, ids, "idle");
    await s.advance(WINDOW - 50);
    await post(s.f, s.f.token, "just before");
    await s.advance(1000);
    const [start = 0, ...rest] = asked;
    // The Event would be due at 9,950 ms after the first flush, and the window ends at 10,000 ms.
    expect(rest.map((at) => at - start)).toEqual([WINDOW - 50, WINDOW + 200]);
  });

  it.each([
    ["signs of life", ""],
    ["broadcasts that change only a name, a model or an approval prompt", "nickname=id,model='new',approval=NULL"],
  ])("L16b keeps room for changed agents after 100 %s", async (_name, invisible) => {
    const s = await stage();
    const ids = (await crowd(s.f, 100)).map(({ agent }) => agent);
    const all = () =>
      within(s.f, (object, state) => {
        if (invisible) state.storage.sql.exec(`UPDATE agents SET ${invisible}`);
        for (const id of ids) rebroadcast(object, id);
      });
    // Seen once while nobody watches: after that nothing about them is new.
    await within(s.f, (object) => {
      for (const id of ids) rebroadcast(object, id);
    });
    const stream = await s.open(s.f.token);
    await all();
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(ids.slice(0, 40));
    const one = ids[5] as AgentId;
    await change(s.f, [one], "idle");
    await s.advance(FLUSH);
    expect(s.frames(stream).slice(40)).toMatchObject([{ type: "agent", agent: { id: one, presence: "idle" } }]);
    // It was a first change, also after its sign of life. The next one is not, and finds no room.
    await change(s.f, [one], "live");
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(41);
    await s.advance(WINDOW);
    expect(s.frames(stream)[41]).toMatchObject({ agent: { id: one, presence: "live" } });
  });
  it("L16b lets three agents that change all the time use up nobody else's room", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 4)).map(({ agent }) => agent);
    const [restless, calm] = [ids.slice(0, 3), ids[3] as AgentId];
    const stream = await s.open(s.f.token);
    for (let i = 0; i < 32; i++) {
      await change(s.f, restless, i % 2 === 0 ? "idle" : "live");
      await s.advance(FLUSH);
    }
    expect(s.frames(stream)).toHaveLength(43);
    await change(s.f, [calm], "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(43))).toEqual([calm]);
    await change(s.f, restless, "paused");
    // The window began with the first flush.
    await s.advance(WINDOW - 32 * FLUSH - 1);
    expect(s.frames(stream)).toHaveLength(44);
    await s.advance(1);
    const last = s.frames(stream).slice(44);
    expect(last.map(({ agent }) => agent?.id).sort()).toEqual([...restless].sort());
    for (const { agent } of last) expect(agent?.presence).toBe("paused");
    await s.expectOpen(stream);
  });
  it("L16b sends no agent frame of 640 bytes or more, whoever it is", () => {
    const uuid = "00000000-0000-4000-8000-000000000000";
    const longest = {
      // A login has at most 39 characters.
      id: `${"a".repeat(39)}/claude/${uuid}` as AgentId,
      cli: "claude-code" as const,
      presence: "paused" as const,
      startedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    } as unknown as Parameters<typeof safeAgent>[0];
    const nested = `${uuid}:${uuid}`;
    const target = { principalId: nested, executionId: nested, ownerPersonId: uuid };
    const frame = { type: "agent", agent: safeAgent(longest, target) };
    expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThan(640);
  });

  /** Counts what a socket receives in one window, and holds each agent frame against the last question before it. */
  const watched = async (s: Stage, answer: (yes: boolean, sent: number) => boolean = (yes) => yes) => {
    const received = { first: 0, other: 0, tasks: 0, firstBytes: 0, otherBytes: 0, taskBytes: 0 };
    const firsts = new Set<string>();
    const wrong: unknown[] = [];
    let last: { sent: unknown; kind: string; bytes: number; yes: boolean } | undefined;
    await within(s.f, (object) => {
      const { host } = object.managedPump;
      const { fits } = host;
      host.fits = (sent, kind, bytes) => {
        const yes = answer(fits(sent, kind, bytes), received.first + received.other + received.tasks);
        last = { sent: { ...sent }, kind, bytes, yes };
        return yes;
      };
    });
    s.hooks.sending = (_ws, frame, bytes) => {
      if (frame.task) {
        const right = { sent: { ...received }, kind: "task", bytes, yes: true };
        if (JSON.stringify(last) !== JSON.stringify(right)) wrong.push({ last, right });
        received.tasks++;
        received.taskBytes += bytes;
        last = undefined;
      }
      if (!frame.agent) return;
      const kind = last?.kind === "first" ? "first" : "other";
      const right = { sent: { ...received }, kind, bytes, yes: true };
      if (JSON.stringify(last) !== JSON.stringify(right)) wrong.push({ last, right });
      if (kind === "first" && firsts.has(frame.agent.id)) wrong.push(`${frame.agent.id} had its first change before`);
      if (kind === "first") firsts.add(frame.agent.id);
      received[kind]++;
      received[`${kind}Bytes`] += bytes;
      // One question allows one frame.
      last = undefined;
    };
    return { wrong, received, last: () => last };
  };
  it("L22 asks the rule about each single agent frame, with its length and all that went before it", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 60)).map(({ agent }) => agent);
    await within(s.f, (object) => {
      for (const id of ids) rebroadcast(object, id);
    });
    const stream = await s.open(s.f.token);
    const { wrong, received } = await watched(s);
    // First changes, further ones and signs of life, in one window and also in one flush.
    await change(s.f, ids.slice(0, 20), "idle");
    await s.advance(FLUSH);
    await change(s.f, ids.slice(10, 30), "live");
    await within(s.f, (object) => {
      for (const id of ids.slice(30)) rebroadcast(object, id);
    });
    await s.advance(FLUSH);
    await change(s.f, ids.slice(0, 60), "paused");
    await s.advance(FLUSH);
    expect(wrong).toEqual([]);
    expect(received).toMatchObject({ first: 50, other: 40 });
    expect(s.frames(stream)).toHaveLength(90);
  });
  it("L22 stops at the first no, lets Events go on, and sends the rest after the next yes", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 6)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    let open = false;
    const { wrong } = await watched(s, (yes, sent) => yes && (open || sent < 3));
    await change(s.f, ids, "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(ids.slice(0, 3));
    await post(s.f, s.f.token, "goes on");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(3))).toEqual(["goes on"]);
    open = true;
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(4))).toEqual(ids.slice(3));
    expect(wrong).toEqual([]);
  });
  it("L22 counts no refused frame, and sends the Update before it only once", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 4)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    const { wrong } = await watched(s);
    let refusing = true;
    const refused = await s.refuse((_ws, { agent }) => refusing && agent?.id === ids[2]);
    await post(s.f, s.f.token, "before them");
    await change(s.f, ids, "idle");
    await s.advance(FLUSH);
    expect(refused).toHaveLength(1);
    expect(said(s.frames(stream))).toEqual(["before them", ids[0], ids[1]]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
    refusing = false;
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["before them", ...ids]);
    expect(wrong).toEqual([]);
    await s.expectOpen(stream);
  });

  it("sends first changes, then Tasks, then further changes, then signs of life", async () => {
    const s = await stage();
    const [again, alive, fresh] = (await crowd(s.f, 3)).map(({ agent }) => agent) as [AgentId, AgentId, AgentId];
    await within(s.f, (object) => rebroadcast(object, alive));
    const stream = await s.open(s.f.token);
    await change(s.f, [again], "idle");
    await s.advance(FLUSH);
    s.clear();
    // The marks come in the opposite order.
    await within(s.f, (object) => rebroadcast(object, alive));
    await change(s.f, [again], "live");
    await writeTasks(s.f, many(1, 2));
    await change(s.f, [fresh], "idle");
    await post(s.f, s.f.token, "an Event");
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["an Event", fresh, "#1", "#2", again, alive]);
    expect(s.questions).toHaveLength(1);
  });
  it("L16c sends a changed agent in the next flush after Tasks have used up their part", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(
      s.f,
      many(1, 200, (number) => sized(number, 3 * 1024)),
    );
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(numbers(1, 32));
    await s.advance(1000);
    expect(s.frames(stream)).toHaveLength(32);
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(32))).toEqual([s.f.targetId]);
    await s.expectOpen(stream);
  });
  it("L16c sends 60 changed agents before the first of 200 Tasks, and then 40 Tasks", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 60)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 200));
    await change(s.f, ids, "idle");
    await s.advance(WINDOW);
    expect(said(s.frames(stream))).toEqual([...ids, ...numbers(1, 40)]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(100))).toEqual(numbers(41, 50));
  });
  it("L20 sends a Task of 300 KB first in the next window, and lets a changed agent and an Event pass there", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1), issue(2), sized(3, 300 * 1024), issue(4)]);
    await s.advance(WINDOW + FLUSH - 1);
    // The small one behind it waits with it.
    expect(said(s.frames(stream))).toEqual(["#1", "#2"]);
    await s.advance(1);
    expect(said(s.frames(stream).slice(2))).toEqual(["#3"]);
    await change(s.f, [s.f.targetId], "idle");
    await post(s.f, s.f.token, "an Event");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(3))).toEqual(["an Event", s.f.targetId]);
    await s.advance(WINDOW - FLUSH - 1);
    expect(s.frames(stream)).toHaveLength(5);
    await s.advance(1);
    expect(said(s.frames(stream).slice(5))).toEqual(["#4"]);
    await s.expectOpen(stream);
  });
  it("L20 sends one Task of 300 KB in each window when several wait", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(
      s.f,
      many(1, 3, (number) => sized(number, 300 * 1024)),
    );
    for (const count of [1, 2, 3]) {
      await s.advance(count === 1 ? FLUSH : WINDOW);
      expect(said(s.frames(stream))).toEqual(numbers(1, count));
    }
    await s.expectOpen(stream);
  });

  it("L21 sends Tasks in every window in which 100 agents change", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 100)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 30));
    for (let i = 0; i < 3; i++) {
      s.clear();
      await change(s.f, ids, i % 2 === 0 ? "idle" : "live");
      await s.advance(WINDOW);
      expect(agents(s.frames(stream))).toHaveLength(90);
      expect(said(tasks(s.frames(stream)))).toEqual(numbers(1 + 10 * i, 10));
    }
  });
  it("L21 sends a Task in the next flush after 100 signs of life", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 100)).map(({ agent }) => agent);
    const all = () =>
      within(s.f, (object) => {
        for (const id of ids) rebroadcast(object, id);
      });
    await all();
    const stream = await s.open(s.f.token);
    await all();
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(40);
    await writeTasks(s.f, [issue(1)]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(40))).toEqual(["#1"]);
  });
  /** These change at each flush. */
  const restless = async (s: Stage, ids: readonly AgentId[], flushes: number) => {
    for (let i = 0; i < flushes; i++) {
      await change(s.f, ids, i % 2 === 0 ? "paused" : "live");
      await s.advance(FLUSH);
    }
  };
  it.each([
    ["40 further changes of three agents, and then 60 other agents", true, 43 + 47],
    ["60 agents, and then all the further changes of three of them that find room", false, 60 + 30],
  ])("L21 sends a Task in the next flush after %s", async (_name, furtherFirst, frames) => {
    const s = await stage();
    const ids = (await crowd(s.f, 63)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    if (furtherFirst) {
      await restless(s, ids.slice(0, 3), 16);
      expect(s.frames(stream)).toHaveLength(43);
      await change(s.f, ids.slice(3), "idle");
      await s.advance(FLUSH);
    } else {
      await change(s.f, ids.slice(0, 60), "idle");
      await s.advance(FLUSH);
      expect(s.frames(stream)).toHaveLength(60);
      await restless(s, ids.slice(0, 3), 12);
    }
    expect(agents(s.frames(stream))).toHaveLength(frames);
    await writeTasks(s.f, [issue(1)]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(frames))).toEqual(["#1"]);
  });
  it("L21 keeps the place of a Task that changes again and again, and sends it once with its latest text", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 201));
    // Its turn is in the third window.
    for (let i = 1; i <= 8; i++) {
      await s.advance(2500);
      await writeTasks(s.f, [issue(120, { title: `version ${i}` })]);
    }
    expect(said(s.frames(stream))).toEqual(numbers(1, 100));
    await s.advance(3 * WINDOW);
    expect(said(s.frames(stream))).toEqual(numbers(1, 201));
    expect(s.frames(stream)[119]?.task?.title).toBe("version 8");
    await s.expectOpen(stream);
  });

  it("L22 asks the rule about each single Task too, between the agents", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 30)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    const { wrong, received } = await watched(s);
    // Texts of different lengths, also in bytes for each character.
    await writeTasks(
      s.f,
      many(1, 20, (number) => issue(number, { description: "é".repeat(number * 7) })),
    );
    await change(s.f, ids.slice(0, 20), "idle");
    await s.advance(FLUSH);
    await writeTasks(s.f, many(21, 20));
    await change(s.f, ids, "live");
    await s.advance(FLUSH);
    expect(wrong).toEqual([]);
    expect(received).toMatchObject({ first: 30, other: 10, tasks: 40 });
    expect(s.frames(stream)).toHaveLength(80);
  });
  it("L22 stops at the first no to a Task, lets Events go on, and sends the rest after the next yes", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    let open = false;
    const { wrong } = await watched(s, (yes, sent) => yes && (open || sent < 3));
    await writeTasks(s.f, many(1, 6));
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(numbers(1, 3));
    await post(s.f, s.f.token, "goes on");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(3))).toEqual(["goes on"]);
    open = true;
    await wake(s.f);
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(4))).toEqual(numbers(4, 3));
    expect(wrong).toEqual([]);
  });
  it("L22 counts no refused Task, keeps its mark, and sends the Update before it only once", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const { wrong } = await watched(s);
    let refusing = true;
    const refused = await s.refuse((_ws, { task }) => refusing && task?.number === 3);
    await post(s.f, s.f.token, "before them");
    await writeTasks(s.f, many(1, 4));
    await s.advance(FLUSH);
    expect(refused).toHaveLength(1);
    expect(said(s.frames(stream))).toEqual(["before them", "#1", "#2"]);
    expect((await cursor(s.f, stream)).after).toBe(await newest(s.f));
    refusing = false;
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["before them", ...numbers(1, 4)]);
    expect(wrong).toEqual([]);
    await s.expectOpen(stream);
  });
  it("L22 begins no new window in the middle of a flush", async () => {
    const s = await stage();
    const ids = (await crowd(s.f, 290)).map(({ agent }) => agent);
    const stream = await s.open(s.f.token);
    const { wrong } = await watched(s);
    await change(s.f, ids.slice(0, 90), "idle");
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(90);
    await s.advance(WINDOW - 2 * FLUSH);
    await change(s.f, ids.slice(90), "idle");
    await writeTasks(s.f, many(1, 60));
    // This flush begins 250 ms before the window ends, and its answer comes 250 ms after that.
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (s.questions.length === 2) passes(2 * FLUSH);
      return reply;
    };
    await s.advance(FLUSH - 1);
    expect(s.questions).toHaveLength(1);
    const { at, run } = s.timers.splice(0)[0] as (typeof s.timers)[number];
    vi.setSystemTime(at);
    await within(s.f, () => run());
    expect(s.questions).toHaveLength(2);
    expect(said(s.frames(stream).slice(90))).toEqual(numbers(1, 10));
    expect(wrong).toEqual([]);
    // The next flush begins a window, in which the agents go first.
    s.hooks.sending = () => {};
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(100))).toEqual([...ids.slice(90, 180), ...numbers(11, 10)]);
  });
});

describe("Tasks", () => {
  /** Counts how often the pump reads a stored Task. */
  const readings = async (s: Stage) => {
    const read: number[] = [];
    await within(s.f, ({ managedPump: { host } }) => {
      const { task } = host;
      host.task = (number) => {
        read.push(number);
        return task(number);
      };
    });
    return read;
  };

  it("sends what is stored at the send, not what was broadcast", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const stored = issue(1, { title: "stored" });
    await writeTasks(s.f, [stored]);
    await within(s.f, (object) => object.broadcast({ type: "task", task: { ...stored, title: "broadcast" } }));
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([{ type: "task", task: stored }]);
  });
  it("sends a Task once that was written several times before one flush, with its latest state", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    const last = issue(1, { title: "third" });
    await writeTasks(s.f, [issue(1, { title: "first" }), issue(2), issue(1, { title: "second" }), last]);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["#1", "#2"]);
    expect(s.frames(stream)[0]?.task).toEqual(last);
    // Nor in a later flush.
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.frames(stream)).toHaveLength(2);
    expect(s.questions).toHaveLength(1);
  });
  it("sends the latest state of a Task that changes during the question", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1, { title: "asked about" })]);
    const later = issue(1, { title: "changed meanwhile" });
    s.hooks.around = async (ask, _question, object) => {
      const reply = await ask();
      if (s.questions.length === 1) object.tasks.write(later);
      return reply;
    };
    await s.advance(5000);
    expect(s.frames(stream)).toEqual([{ type: "task", task: later }]);
    // A change after its frame is a new mark.
    await writeTasks(s.f, [issue(1, { title: "and again" })]);
    await s.advance(FLUSH);
    expect(s.frames(stream).map(({ task }) => task?.title)).toEqual(["changed meanwhile", "and again"]);
  });
  it("sends nothing of a Task that is deleted during the question, and does not look for it again", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 2));
    const read = await readings(s);
    s.hooks.around = async (ask, _question, object) => {
      const reply = await ask();
      if (s.questions.length === 1) object.tasks.remove(1, "webhook");
      return reply;
    };
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["#2"]);
    read.length = 0;
    await post(s.f, s.f.token, "next");
    await s.advance(60_000);
    expect(said(s.frames(stream))).toEqual(["#2", "next"]);
    expect(read).toEqual([]);
    expect((await cursor(s.f, stream)).refused).toBeUndefined();
  });
  it("lets a Task that is written during a question about something else wait for its own", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await change(s.f, [s.f.targetId], "idle");
    s.hooks.around = async (ask, _question, object) => {
      const reply = await ask();
      if (s.questions.length === 1) object.tasks.write(issue(1));
      return reply;
    };
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual([s.f.targetId]);
    await s.advance(FLUSH);
    expect(s.questions.map(({ recipients }) => recipients[0]?.tasks)).toEqual([false, true]);
    expect(said(s.frames(stream))).toEqual([s.f.targetId, "#1"]);
  });
  it("reads each Task once for all the sockets of one step", async () => {
    const s = await stage();
    const one = await s.open(s.f.token);
    await s.copies(one, 9);
    const read = await readings(s);
    await writeTasks(s.f, many(1, 3));
    await s.advance(FLUSH);
    expect(s.frames()).toHaveLength(30);
    // The first one before the question, for its length, and each after the answer.
    expect(read).toEqual([1, 1, 2, 3]);
  });
  it("keeps no mark while nobody is connected", async () => {
    const s = await stage();
    await writeTasks(s.f, [issue(1)]);
    expect(s.timers).toEqual([]);
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(2)]);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["#2"]);
  });

  it.each([
    ["a Task itself", true],
    ["the number of a Task on an Update", false],
  ])("L17 asks once for tasks when that was refused for %s, and never for the other use", async (_name, markFirst) => {
    const s = await stage();
    const plain = await agent(s.f, "plain", NO_TASKS);
    const stream = await s.open(plain.token);
    const numbered = async (text: string) => {
      await store(s.f, [[text, { ...alice(s.f), task: 7 }]]);
      await wake(s.f);
    };
    if (markFirst) await writeTasks(s.f, [issue(7)]);
    else await numbered("first");
    await s.advance(FLUSH);
    expect(s.questions.map(({ recipients }) => recipients[0]?.tasks)).toEqual([true]);
    expect((await cursor(s.f, stream)).refused).toEqual(["tasks"]);
    // No mark is kept from now on, so nothing is due.
    await writeTasks(s.f, [issue(7), issue(8)]);
    expect(s.timers).toEqual([]);
    // Events and agents go on, without the number.
    s.clear();
    await numbered("second");
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(5000);
    expect(s.questions.map(({ recipients }) => recipients[0]?.tasks)).toEqual([false]);
    expect(said(s.frames(stream))).toEqual(["second", s.f.targetId]);
    expect(JSON.stringify(s.frames(stream))).not.toContain("task");
    // The refusal is on the attachment.
    await evictDurableObject(s.f.channel);
    await s.rebuilt();
    await writeTasks(s.f, [issue(9)]);
    expect(s.timers).toEqual([]);
    // A new connection is asked about again.
    const again = await s.open(plain.token);
    await writeTasks(s.f, [issue(10)]);
    await s.advance(FLUSH);
    expect(s.questions.at(-1)?.recipients.map(({ tasks }) => tasks)).toEqual([true]);
    expect((await cursor(s.f, again)).refused).toEqual(["tasks"]);
    expect(tasks(s.frames())).toEqual([]);
  });
  it("lets a refusal of tasks hold back neither an Event nor an agent of the same flush", async () => {
    const s = await stage();
    const plain = await agent(s.f, "plain", NO_TASKS);
    const refused = await s.open(plain.token);
    const reader = await s.open(s.f.token);
    await store(s.f, [["numbered", { ...alice(s.f), task: 7 }]]);
    await writeTasks(s.f, [issue(7)]);
    await change(s.f, [s.f.targetId], "idle");
    await s.advance(5000);
    expect(s.questions).toHaveLength(1);
    expect(said(s.frames(reader))).toEqual(["numbered", s.f.targetId, "#7"]);
    expect(s.frames(reader)[0]?.event?.task).toBe(7);
    expect(said(s.frames(refused))).toEqual(["numbered", s.f.targetId]);
    expect(s.frames(refused)[0]?.event).not.toHaveProperty("task");
  });
  it("sends Tasks to a reader who may see neither Events nor agents", async () => {
    const s = await stage();
    const narrow = await agent(s.f, "narrow", ["workspace.read", "task.read", "channel.subscribe"]);
    const stream = await s.open(narrow.token);
    await post(s.f, s.f.token, "not for it");
    await change(s.f, [s.f.targetId], "idle");
    await writeTasks(s.f, [issue(1)]);
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["#1"]);
    expect((await cursor(s.f, stream)).refused).toEqual(["events", "agents"]);
  });
  it.each([
    ["without a number", undefined],
    ["with a number", 1],
  ])("keeps a Task that has no room yet when an Update %s is asked about meanwhile", async (_name, task) => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [sized(1, 100 * 1024), issue(2)]);
    await s.advance(FLUSH);
    await store(s.f, [["meanwhile", { ...alice(s.f), ...(task ? { task } : {}) }]]);
    await wake(s.f);
    await s.advance(FLUSH);
    // The Task itself is not a reason to ask, because it could not go out.
    expect(s.questions.map(({ recipients }) => recipients[0]?.tasks)).toEqual([true, task !== undefined]);
    expect(s.frames(stream)[1]?.event?.task).toBe(task);
    expect((await cursor(s.f, stream)).refused).toBeUndefined();
    await s.advance(WINDOW - FLUSH);
    expect(said(s.frames(stream))).toEqual(["#1", "meanwhile", "#2"]);
  });

  it.each([
    [1900, ["#1"]],
    [2100, []],
  ])(
    "L7 holds a Task back once the answer is 2 s old, counted from before the question: after %i ms",
    async (age, sent) => {
      const s = await stage();
      const stream = await s.open(s.f.token);
      await writeTasks(s.f, [issue(1)]);
      s.hooks.around = async (ask) => {
        passes(1500);
        const reply = await ask();
        if (s.questions.length === 1) passes(age - 1500);
        return reply;
      };
      await s.advance(FLUSH);
      expect(said(s.frames(stream))).toEqual(sent);
      // The mark stays, and the next answer is in time.
      s.hooks.around = (ask) => ask();
      await s.advance(5000);
      expect(said(s.frames(stream))).toEqual(["#1"]);
      await s.expectOpen(stream);
    },
  );
  it("ends with the recipient's own deadline, although the answer is younger than 2 s", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1)]);
    s.hooks.around = async (ask) => {
      const reply = await ask();
      const [recipient] = reply.ok ? reply.value.recipients : [];
      if (recipient) recipient.deadline = Date.now();
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    await s.expectOpen(stream);
  });
  it("L8 stops between two Tasks when the policy changes there", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 2));
    await within(s.f, (object, state) => {
      const { host } = object.managedPump;
      const { send } = host;
      host.send = (...args) => {
        const sent = send(...args);
        raiseFloor(s.f, state);
        return sent;
      };
    });
    await s.advance(5000);
    expect(said(s.frames(stream))).toEqual(["#1"]);
  });
  it("L8 sends no Task from an old answer once the lease is newer, and none that the new policy denies", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1)]);
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (!reply.ok) return reply;
      const policyRevision = reply.policyRevision + 1;
      if (s.questions.length === 1) {
        setLease(stream.server, { policyRevision });
        return reply;
      }
      const recipients = reply.value.recipients.map((answer) => answer && { ...answer, tasks: false });
      return { ...reply, policyRevision, value: { ...reply.value, recipients } };
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    expect((await cursor(s.f, stream)).refused).toBeUndefined();
    await s.advance(60_000);
    expect(s.questions).toHaveLength(2);
    expect(s.frames(stream)).toEqual([]);
    expect((await cursor(s.f, stream)).refused).toEqual(["tasks"]);
    await s.expectOpen(stream);
  });
  it("L11b sends no Task to an agent whose own run ends during the question, and serves a Person", async () => {
    const s = await stage();
    const reader = await agent(s.f, "reader");
    const own = await s.open(reader.token);
    const person = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1)]);
    s.hooks.around = async (ask, _question, _object, state) => {
      const reply = await ask();
      endHere(state, reader.agent);
      return reply;
    };
    await s.advance(5000);
    expect(said(s.frames(person))).toEqual(["#1"]);
    expect(s.frames(own)).toEqual([]);
    await s.expectOpen(own);
  });
  it("L12 keeps the marks when the Organization does not answer", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, many(1, 2));
    s.hooks.around = () => Promise.reject(new Error("no answer"));
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    s.hooks.around = (ask) => ask();
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["#1", "#2"]);
  });
  it("forgets the marks when the link ends", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [issue(1)]);
    expect(await within(s.f, (object) => object.prepareBinding(s.f.workspaceId, "unlink", 1, true))).toBe(true);
    expect(s.timers).toEqual([]);
    await s.advance(5000);
    expect(s.questions).toEqual([]);
    expect(s.frames(stream)).toEqual([]);
  });

  it("shows every change that a Person, the end of an agent or GitHub makes to a Task", async () => {
    const s = await stage();
    const github = new FakeGitHub();
    const { number } = github.open({ title: "Mirrored", body: "- [ ] One\n- [ ] Two" });
    const other = github.open({ title: "Another" }).number;
    await within(s.f, (object) => void Object.assign(object, { gitHub: () => github }));
    await synced(s.f);
    const reader = await member(s.f, "bob");
    const stream = await s.open(reader.token);
    /** What a read gives now, which is also what the last frame said, however many steps the change took. */
    const shown = async () => {
      await s.advance(WINDOW);
      const last = tasks(s.frames(stream)).findLast(({ task }) => task?.number === number);
      const read = await call(s.f, reader.token, `/api/tasks/${number}`);
      expect(read.status).toBe(200);
      const { task } = await read.json<{ task: Task }>();
      expect(last?.task).toEqual(task);
      s.clear();
      return task;
    };
    const webhook = async () => expect((await s.f.channel.gitHubWebhook(s.f.repo, { issues: [number] })).ok).toBe(true);
    const act = async (path: string, body: unknown = {}) => {
      const response = await call(s.f, s.f.token, `/api/tasks/${number}/${path}`, body);
      expect(response.status, path).toBe(200);
    };
    await webhook();
    expect(await shown()).toMatchObject({ title: "Mirrored", status: "open" });
    await act("claim");
    const labels = ["status:claimed"];
    expect(await shown()).toMatchObject({ claim: { holder: { kind: "person", person: "alice" } }, labels });
    await act("steps/0/complete");
    expect(await shown()).toMatchObject({ stepsDone: 1, description: "- [x] One\n- [ ] Two" });
    await act("release");
    expect(await shown()).toMatchObject({ status: "open", labels: [] });
    await act("claim", { for: s.f.targetId });
    expect(await shown()).toMatchObject({ claim: { holder: { kind: "agent", agentId: s.f.targetId }, stale: false } });
    await within(s.f, (object) => object.staleClaims.presenceChanged(s.f.targetId, "gone"));
    expect(await shown()).toMatchObject({ claim: { stale: true } });
    await act("takeover", { to: { kind: "person", person: "alice" } });
    expect(await shown()).toMatchObject({ claim: { holder: { kind: "person", person: "alice" }, stale: false } });
    github.addBlocker(number, other);
    await webhook();
    expect(await shown()).toMatchObject({ blockedBy: [other], claim: { blockedBy: [other] } });
    await act("branch", { branch: `task/${number}-work` });
    expect(await shown()).toMatchObject({ branch: `task/${number}-work` });
    // A missed webhook: the reconcile finds it.
    github.edit(number, { title: "Renamed" });
    await within(s.f, (object) => object.tasks.alarm());
    expect(await shown()).toMatchObject({ title: "Renamed" });
    github.close(number);
    await webhook();
    expect(await shown()).toMatchObject({ status: "done" });
  });
});

describe("L23 what can never be sent", () => {
  it("asks once about an agent whose grant has run out", async () => {
    const s = await stage();
    const over = await agent(s.f, "over");
    const stream = await s.open(s.f.token);
    await rewrite(s.f, "grants", grantOf(s.f, over), "$.expiresAt", Date.now() - 1);
    await change(s.f, [over.agent], "idle");
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
    expect(s.timers).toEqual([]);
    // Nor does the next question, which an Event causes, name that agent again.
    await post(s.f, s.f.token, "next");
    await s.advance(FLUSH);
    expect(s.questions.map(({ runs }) => runs.length)).toEqual([1, 0]);
    await s.expectOpen(stream);
  });
  it("asks nothing for a socket that was refused agents", async () => {
    const s = await stage();
    const blind = await agent(s.f, "blind", without("agent.view"));
    const stream = await s.open(blind.token);
    await change(s.f, [s.f.targetId, blind.agent], "idle");
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    await change(s.f, [s.f.targetId], "live");
    expect(s.timers).toEqual([]);
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    expect((await cursor(s.f, stream)).refused).toEqual(["agents"]);
    expect(s.frames(stream)).toEqual([]);
    await s.expectOpen(stream);
  });
  it("asks about an unchanged heartbeat only when its 15 s are over", async () => {
    const s = await stage();
    const beating = await agent(s.f, "beating");
    const stream = await s.open(s.f.token);
    await heartbeat(s.f, beating, "idle");
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    await s.advance(1000);
    await heartbeat(s.f, beating, "idle");
    await s.advance(13_999);
    expect(s.questions).toHaveLength(1);
    await s.advance(1);
    expect(s.questions).toHaveLength(2);
    expect(s.frames(stream)).toHaveLength(2);
    await s.advance(60_000);
    expect(s.questions).toHaveLength(2);
  });
  it("drops an agent's mark only for a socket that was granted agents in that call", async () => {
    const s = await stage();
    const beating = await agent(s.f, "beating");
    const shown = await s.open(s.f.token);
    await heartbeat(s.f, beating, "idle");
    await s.advance(FLUSH);
    expect(s.frames(shown)).toHaveLength(1);
    // For the new socket a sign of life is due at once. For the other one it waits, and nobody asks for it,
    // although that socket is part of the same question because of an Event.
    const late = await s.open(s.f.token);
    await heartbeat(s.f, beating, "idle");
    await post(s.f, s.f.token, "for both");
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (reply.ok && s.questions.length === 2) reply.value.runs = [];
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.questions[1]?.recipients.map(({ agents }) => agents).sort()).toEqual([false, true]);
    await s.advance(15_000);
    expect(said(s.frames(shown))).toEqual([beating.agent, "for both", beating.agent]);
    expect(said(s.frames(late))).toEqual(["for both"]);
    await s.expectOpen(shown);
  });
  it("keeps the mark of a run that began while the question was on its way", async () => {
    const s = await stage();
    const old = await agent(s.f, "restarted");
    const stream = await s.open(s.f.token);
    const stranger = `${s.f.organizationId}:${crypto.randomUUID()}`;
    const runs = (state: DurableObjectState, id: string) =>
      void state.storage.sql.exec("UPDATE m1_agent_executions SET executionId=? WHERE agent=?", id, old.agent);
    // The Organization does not know the run that it is asked about. The one that follows is admitted.
    await within(s.f, (_object, state) => runs(state, stranger));
    await change(s.f, [old.agent], "idle");
    s.hooks.around = async (ask, _question, _object, state) => {
      const reply = await ask();
      runs(state, old.executionId);
      return reply;
    };
    await s.advance(FLUSH);
    expect(s.frames(stream)).toEqual([]);
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.frames(stream)).toMatchObject([{ agent: { id: old.agent, executionId: old.executionId } }]);
  });
  it("asks nothing about a Task that waits for the next window and is deleted meanwhile", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    await writeTasks(s.f, [sized(1, 100 * 1024), issue(2)]);
    await s.advance(FLUSH);
    expect(said(s.frames(stream))).toEqual(["#1"]);
    // Deleted without its Event, so that nothing but the end of the window causes a flush.
    await within(s.f, (_object, state) => void state.storage.sql.exec("DELETE FROM tasks WHERE number=2"));
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toHaveLength(1);
    expect(s.timers).toEqual([]);
    // Its mark is gone: a later flush does not look for it.
    const read = vi.fn();
    await within(s.f, ({ managedPump: { host } }) => {
      host.task = (number) => read(number) ?? null;
    });
    await post(s.f, s.f.token, "next");
    await s.advance(FLUSH);
    expect(said(s.frames(stream).slice(1))).toEqual(["next"]);
    expect(read).not.toHaveBeenCalled();
    await s.expectOpen(stream);
  });
  it("asks nothing about Tasks for a socket that was refused everything", async () => {
    const s = await stage();
    const stream = await s.open(s.f.token);
    s.hooks.around = async (ask) => {
      const reply = await ask();
      if (reply.ok) reply.value.recipients = [null];
      return reply;
    };
    await writeTasks(s.f, many(1, 2));
    await s.advance(60_000);
    expect(s.questions).toHaveLength(1);
    expect((await cursor(s.f, stream)).refused).toEqual(["events", "agents", "tasks"]);
    await writeTasks(s.f, [issue(3)]);
    expect(s.timers).toEqual([]);
    // No mark is left for a later flush either.
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(stream)).toEqual([]);
  });
});

it("does nothing on a Channel that is not linked", async () => {
  const channel = env.CHANNEL.getByName("legacy/no-pump");
  await runInDurableObject(channel, async (object, state) => {
    const { managedPump } = object as unknown as Inside;
    const later = vi.spyOn(managedPump.host, "later");
    const mark = vi.spyOn(managedPump, "mark");
    const registered = await object.registerAgent("alice", {
      cli: "codex",
      sessionId: "12345678-1234-4234-8234-123456789012",
      resumed: false,
      cwd: "/repo",
    });
    expect(registered.ok).toBe(true);
    expect(await object.heartbeat("alice", "alice/codex/9012", "idle")).toMatchObject({ ok: true });
    expect(state.storage.sql.exec("SELECT count(*) AS n FROM events").one().n).toBeGreaterThan(0);
    expect(mark).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    const managed = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE name LIKE 'managed_policy%' OR name LIKE 'managed_update%'")
      .toArray();
    expect(managed).toEqual([]);
  });
});
