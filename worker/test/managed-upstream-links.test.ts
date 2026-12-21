// M1-SYNC-2: upstream main (#45 follow-up) links a pull request opened outside
// finish_task, and a Task branch pushed without the wrapper reporting it, from the
// code webhook. On a linked Channel those Task writes must run under the same
// single-use integration permit as the rest of the managed code webhook.
import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeGitHub } from "./fake-github";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

async function claimedFixture() {
  const f = await queryExecutionFixture();
  const github = new FakeGitHub();
  const issue = await github.createIssue({ title: "Linked work", body: "body", labels: [] });
  await runInDurableObject(f.channel, (object) => {
    Object.assign(object, { gitHub: () => github });
  });
  expect((await f.channel.gitHubWebhook(f.repo, { issues: [issue.number] })).ok).toBe(true);
  await runInDurableObject(f.channel, (_object, state) => {
    const claim = {
      task: issue.number,
      holder: { kind: "person", person: "alice" },
      claimedAt: new Date().toISOString(),
      stale: false,
    };
    state.storage.sql.exec(
      "UPDATE tasks SET data=json_set(data,'$.status','claimed','$.claim',json(?)) WHERE number=?",
      JSON.stringify(claim),
      issue.number,
    );
  });
  return { ...f, github, number: issue.number, branch: `task/${issue.number}-linked-work` };
}

type TaskRow = { status: string; branch?: string; pr?: number };
function readTask(state: DurableObjectState, number: number): TaskRow {
  return JSON.parse(
    state.storage.sql.exec<{ data: string }>("SELECT data FROM tasks WHERE number=?", number).one().data,
  );
}
function usedCodePermits(state: DurableObjectState, delivery: string): unknown[] {
  return state.storage.sql
    .exec<{ body: string }>("SELECT body FROM managed_permits")
    .toArray()
    .map((r) => JSON.parse(r.body))
    .filter(
      (b) =>
        b.used === true &&
        b.permit?.resource?.operation === "github.code" &&
        b.permit?.resource?.targetId === `delivery:${delivery}`,
    );
}
async function staleBinding(f: Awaited<ReturnType<typeof claimedFixture>>) {
  await runInDurableObject(f.channel, (channel) =>
    Object.assign(channel, {
      binding: { ...channel.bindingState(), generation: channel.bindingState().generation + 1 },
    }),
  );
}

describe("upstream PR and branch links on a linked Channel", () => {
  it("links a pull request opened outside finish_task only under a used github.code permit", async () => {
    const f = await claimedFixture();
    const result = await f.channel.gitHubCodeWebhook(f.repo, "pr-delivery", {
      kind: "pull_request",
      pr: 42,
      branch: f.branch,
      task: f.number,
      url: "https://github.com/example/pull/42",
    });
    expect(result.ok).toBe(true);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(readTask(state, f.number)).toMatchObject({ status: "review", pr: 42, branch: f.branch });
      expect(state.storage.sql.exec("SELECT * FROM events WHERE id='github:pr-delivery'").toArray()).toHaveLength(1);
      // Admission plus the link write: the Task write never ran without its own permit.
      expect(usedCodePermits(state, "pr-delivery").length).toBeGreaterThanOrEqual(2);
    });
  });

  it("refuses the pull request link after the binding changes, leaving the Task unchanged", async () => {
    const f = await claimedFixture();
    await staleBinding(f);
    const result = await f.channel.gitHubCodeWebhook(f.repo, "stale-pr", {
      kind: "pull_request",
      pr: 43,
      branch: f.branch,
      task: f.number,
      url: "https://github.com/example/pull/43",
    });
    expect(result.ok).toBe(false);
    await runInDurableObject(f.channel, (_object, state) => {
      const task = readTask(state, f.number);
      expect(task.status).toBe("claimed");
      expect(task.pr).toBeUndefined();
      expect(task.branch).toBeUndefined();
      expect(state.storage.sql.exec("SELECT * FROM events WHERE id='github:stale-pr'").toArray()).toEqual([]);
    });
  });

  it("links a pushed Task branch only under a used github.code permit", async () => {
    const f = await claimedFixture();
    const pushed = f.github.push(f.branch, { commits: ["Work"], repo: f.repo });
    const result = await f.channel.gitHubCodeWebhook(f.repo, "push-delivery", {
      kind: "push",
      branch: f.branch,
      task: f.number,
      base: "main",
      head: pushed.after,
    });
    expect(result.ok).toBe(true);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(readTask(state, f.number).branch).toBe(f.branch);
      // Admission, the branch link and the push Event each took a permit.
      expect(usedCodePermits(state, "push-delivery").length).toBeGreaterThanOrEqual(3);
    });
  });

  it("does not link a pushed Task branch after the binding changes", async () => {
    const f = await claimedFixture();
    await staleBinding(f);
    const pushed = f.github.push(f.branch, { commits: ["Work"], repo: f.repo });
    const result = await f.channel.gitHubCodeWebhook(f.repo, "stale-push", {
      kind: "push",
      branch: f.branch,
      task: f.number,
      base: "main",
      head: pushed.after,
    });
    expect(result.ok).toBe(false);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(readTask(state, f.number).branch).toBeUndefined();
    });
  });

  it("keeps the unlinked Channel's links working without any permit", async () => {
    const github = new FakeGitHub();
    const repo = "acme/unlinked-links";
    const channel = env.CHANNEL.getByName(repo);
    const issue = await github.createIssue({ title: "Legacy", body: "", labels: [] });
    await runInDurableObject(channel, (object) => Object.assign(object, { gitHub: () => github }));
    expect((await channel.gitHubWebhook(repo, { issues: [issue.number] })).ok).toBe(true);
    const branch = `task/${issue.number}-legacy`;
    await runInDurableObject(channel, (_object, state) => {
      const claim = { task: issue.number, holder: { kind: "person", person: "bob" }, claimedAt: "x", stale: false };
      state.storage.sql.exec(
        "UPDATE tasks SET data=json_set(data,'$.status','claimed','$.claim',json(?)) WHERE number=?",
        JSON.stringify(claim),
        issue.number,
      );
    });
    const result = await channel.gitHubCodeWebhook(repo, "legacy-pr", {
      kind: "pull_request",
      pr: 7,
      branch,
      task: issue.number,
      url: "https://github.com/example/pull/7",
    });
    expect(result.ok).toBe(true);
    await runInDurableObject(channel, (_object, state) => {
      expect(readTask(state, issue.number)).toMatchObject({ status: "review", pr: 7, branch });
    });
  });
});
