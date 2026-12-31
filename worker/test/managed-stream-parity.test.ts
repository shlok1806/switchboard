// A live stream and a read give the same reader the same (B4a-4a part 3): every value is compared with
// what `GET /api/events`, `GET /api/agents` and `GET /api/tasks/:n` answer that reader at that moment.
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId, Task } from "../../shared/src/index";
import { closeClients } from "./managed-stream-cases";
import {
  agent,
  change,
  crowd,
  endHere,
  type Frame,
  first,
  indexes,
  issue,
  type Kind,
  member,
  NO_TASKS,
  newest,
  post,
  read,
  rewrite,
  type Stage,
  type Stream,
  said,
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
const events = (frames: readonly Frame[]) => frames.flatMap(({ type, event }) => (type === "event" ? [event] : []));
const agents = (frames: readonly Frame[]) => frames.flatMap(({ type, agent }) => (type === "agent" ? [agent] : []));
const taskFrames = (frames: readonly Frame[]) => frames.flatMap(({ type, task }) => (type === "task" ? [task] : []));
async function json<T>(s: Stage, token: string, path: string): Promise<T> {
  const response = await read(s.f, token, path);
  expect(response.status, path).toBe(200);
  return response.json<T>();
}
const history = async (s: Stage, token: string) =>
  (await json<{ events: { id: string }[] }>(s, token, "/api/events?source=stored&tail=100")).events;
const roster = async (s: Stage, token: string) =>
  (await json<{ agents: { id: string }[] }>(s, token, "/api/agents")).agents;
const task = (s: Stage, token: string, number: number) => read(s.f, token, `/api/tasks/${number}`);

/** Everything that a linked Channel may hold: what some reader sees, and beside it what nobody does. */
async function everything(s: Stage) {
  const { f } = s;
  const [running, over] = (await crowd(f, 2)).map(({ agent }) => agent) as [AgentId, AgentId];
  await within(f, (_object, state) => endHere(state, over));
  const revoked = await agent(f, "revoked");
  const alice: Kind = { person: "alice", stamp: { kind: "person", author: f.actor.personId } };
  await store(f, [
    ["person", alice],
    ["numbered", { ...alice, task: 7 }],
    ["addressed", { ...alice, to: [f.targetId], task: 8 }],
    ["agent", { agent: f.targetId, stamp: { author: f.executionId } }],
    ["old, by a running agent", { agent: running }],
    ["wake", { type: "wake", agent: running }],
    ["presence", { type: "presence", agent: running }],
  ]);
  const hidden: [string, Kind][] = [
    ["old, by a Person", { person: "alice" }],
    ["old, addressed", { agent: running, to: [f.targetId] }],
    // It runs now, and the reader's SQL returns this row. Only the range of its run hides it.
    ["from before this run", { agent: running, at: -3_600_000 }],
    ["presence from before this run", { type: "presence", agent: running, at: -3_600_000 }],
    ["old, by an ended run", { agent: over }],
    ["wake of an ended run", { type: "wake", agent: over }],
    ["presence of an ended run", { type: "presence", agent: over }],
    ["revoked for good", { agent: revoked.agent, stamp: { author: revoked.executionId } }],
    [
      "elsewhere",
      { ...alice, stamp: { workspace: `${f.organizationId}:x`, kind: "person", author: f.actor.personId } },
    ],
    ["another type", { type: "directive", person: "alice" }],
  ];
  await store(f, hidden);
  await rewrite(f, "principals", revoked.principalId, "$.status", "revoked");
  return { running, over, hidden: hidden.map(([name]) => `${name}-0`) };
}

/** Tasks as a Claim, a sync and a pull request leave them. */
const everyTask = (holder: AgentId): Task[] => [
  issue(1, {
    description: "- [x] Écrire\n- [ ] Test",
    steps: [
      { index: 0, text: "Écrire", done: true },
      { index: 1, text: "Test", done: false },
    ],
    stepsDone: 1,
    labels: ["status:claimed"],
    status: "claimed",
    claim: {
      task: 1,
      holder: { kind: "person", person: "alice" },
      claimedAt: "2026-12-30T10:00:00.000Z",
      stale: false,
    },
  }),
  issue(2, {
    parent: 1,
    blockedBy: [3],
    branch: "task/2-work",
    pr: 12,
    status: "review",
    claim: {
      task: 2,
      holder: { kind: "agent", agentId: holder },
      claimedAt: "2026-12-30T11:00:00.000Z",
      stale: true,
      blockedBy: [3],
    },
  }),
  issue(3, { subtasks: [1, 2], subtasksDone: 1, status: "done" }),
];

describe.each([
  ["built", []],
  ["still to be built", ["events_said" as const]],
])("with the history's index %s", (_name, pending) => {
  it("P1 and P2 give a manager, a viewer and two agents exactly what a read gives them", async () => {
    const s = await stage();
    const viewer = await member(s.f, "bob");
    const manager = await member(s.f, "carol", "manager");
    const plain = await agent(s.f, "plain", NO_TASKS);
    const { running, over, hidden } = await everything(s);
    await indexes(s.f, { pending });
    const readers: [string, string, boolean][] = [
      ["owner", s.f.token, true],
      ["manager", manager.token, true],
      ["viewer", viewer.token, true],
      ["agent", first(s.f).token, true],
      ["agent without task.read", plain.token, false],
    ];
    const streams: Stream[] = [];
    for (const [, token] of readers) streams.push(await s.open(token, "?after=0"));
    await change(s.f, [running, over, plain.agent], "idle");
    await synced(s.f);
    await writeTasks(s.f, [...everyTask(running), issue(4)]);
    await within(s.f, (object) => object.tasks.remove(4, "webhook"));
    await s.advance(5000);
    for (const [index, [name, token, tasks]] of readers.entries()) {
      const stream = streams[index] as Stream;
      const seen = events(s.frames(stream));
      const read = await history(s, token);
      expect(seen, name).toEqual(read);
      expect(seen.map((event) => event?.id)).toEqual(expect.arrayContaining(["person-0", "wake-0", "presence-0"]));
      expect(read.filter(({ id }) => hidden.includes(id))).toEqual([]);
      expect(seen.some((event) => event?.task !== undefined)).toBe(tasks);
      const shown = agents(s.frames(stream));
      expect(shown.map((agent) => agent?.id)).toEqual([running, plain.agent]);
      const list = await roster(s, token);
      expect(shown, name).toEqual(shown.map((agent) => list.find(({ id }) => id === agent?.id)));
      const got: unknown[] = [];
      for (const number of [1, 2, 3, 4]) {
        const response = await task(s, token, number);
        if (response.status === 200) got.push((await response.json<{ task: Task }>()).task);
        else expect(response.status, `${name} #${number}`).toBe(404);
      }
      expect(got).toHaveLength(tasks ? 3 : 0);
      expect(taskFrames(s.frames(stream)), name).toEqual(got);
      // The login of a Person who holds a Claim is in it, for whoever may read the Task (OD-26).
      if (tasks) expect(taskFrames(s.frames(stream))[0]?.claim?.holder).toEqual({ kind: "person", person: "alice" });
      await s.expectOpen(stream);
    }
  });
});

it.each(["channel.update.read", "channel.history.read"])(
  "P2 sends an agent without %s no Event of anybody, and no reload",
  async (missing) => {
    const s = await stage();
    const plain = await agent(s.f, "plain", without(missing));
    const refused = await s.open(plain.token);
    const other = await s.open(s.f.token);
    await post(s.f, s.f.token, "a Person's");
    await post(s.f, plain.token, "its own");
    await s.advance(FLUSH);
    expect(said(s.frames(other))).toEqual(["a Person's", "its own"]);
    expect(s.frames(refused)).toEqual([]);
    // A new connection of each, 101 Events behind.
    const after = `?after=${await newest(s.f)}`;
    await store(s.f, [
      ["many", { person: "alice", stamp: { kind: "person", author: s.f.actor.personId }, count: 101 }],
    ]);
    const again = [await s.open(plain.token, after), await s.open(s.f.token, after)] as const;
    s.clear();
    await wake(s.f);
    await s.advance(FLUSH);
    expect(s.questions).toHaveLength(1);
    expect(s.frames(again[0])).toEqual([]);
    expect(said(s.frames(again[1]))).toEqual(["reload"]);
    await s.expectOpen(again[0]);
  },
);
