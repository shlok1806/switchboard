// The status comment on a Task's GitHub Issue. On a linked Channel it never holds Update text, because
// the Issue's readers need not be in the Workspace; on an unlinked one it quotes the last Update (OD-24).
// A real Organization and Channel, with GitHub replaced, unless a test says that it uses a stub.
import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentId, Task } from "../../shared/src/index";
import type { AgentRoster } from "../src/agents";
import type { Caller, Claims } from "../src/claims";
import type { GitHub } from "../src/github/index";
import { StatusComments } from "../src/status-comment";
import type { Tasks } from "../src/tasks";
import { FakeGitHub, type MirrorCall } from "./fake-github";
import { M1_ORIGIN, nativeIdentity } from "./m1-helpers";
import { legacyBinding } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";
import { command } from "./managed-stream-cases";

beforeEach(reset);

const RIGHTS = ["workspace.read", "task.read", "task.claim", "task.update", "channel.update.write", "agent.view"];
/** The one Task, an Issue with two Steps. */
const TASK = 1;
const BRANCH = "task/1-status";

/** What these tests reach inside the Channel for. */
interface Inner {
  binding: { version: number; generation: number; workspace: string | null; operation: string | null; state: string };
  status: StatusComments;
  tasks: Tasks;
  agents: AgentRoster;
  claims: Claims;
  prepareBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  finishBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  claimTask(caller: Caller, number: number): Promise<{ ok: boolean }>;
  completeStep(caller: Caller, number: number, index: number): Promise<{ ok: boolean }>;
  postUpdate(caller: Caller, text: string, task?: number): { ok: boolean };
}
type Fixture = Awaited<ReturnType<typeof unlinked>>;

const inside = <T>(f: Fixture, work: (channel: Inner, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(f.channel, (object, state) => work(object as unknown as Inner, state));

// The Channel and its link.

/** A Channel that was never linked, as storage already has it. The Organization's side of the link is ready. */
async function unlinked() {
  const f = await queryExecutionFixture();
  for (const workspaceId of [undefined, f.workspaceId])
    await command(f, { kind: "identity.policy", workspaceId, actions: RIGHTS });
  await command(f, {
    kind: "grant.put",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    actions: RIGHTS,
    constraints: {},
    expiresAt: Date.now() + 600_000,
  });
  const github = new FakeGitHub();
  github.open({ title: "Status work", body: "- [ ] one\n- [ ] two" });
  await runInDurableObject(f.channel, (object) => {
    Object.assign(object, { gitHub: () => github, binding: { ...legacyBinding } });
  });
  return { ...f, github, agent: { person: "alice", agent: f.targetId } as Caller };
}
/** The Channel's own link steps, with the operation the Organization has on record. */
const prepareLink = (f: Fixture, channel: Inner) =>
  expect(channel.prepareBinding(f.workspaceId, "binding", 0, false)).toBe(true);
const finishLink = (f: Fixture, channel: Inner) =>
  expect(channel.finishBinding(f.workspaceId, "binding", 1, false)).toBe(true);
const link = (f: Fixture) =>
  inside(f, (channel) => {
    prepareLink(f, channel);
    finishLink(f, channel);
  });
const unlink = (f: Fixture) =>
  inside(f, (channel) => {
    expect(channel.prepareBinding(f.workspaceId, "unlink", 1, true)).toBe(true);
    expect(channel.finishBinding(f.workspaceId, "unlink", 2, true)).toBe(true);
  });
async function linked() {
  const f = await unlinked();
  await link(f);
  return f;
}

// Requests on a linked Channel, and the same work on an unlinked one.

const call = (f: Fixture, token: string, path: string, body: unknown = {}) =>
  f.channel.managedRequest(
    new Request(`${M1_ORIGIN}/r/${f.repo}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    f.repo,
  );
async function act(f: Fixture, action: string, body?: unknown, token = f.credential) {
  const response = await call(f, token, `/api/tasks/${TASK}/${action}`, body);
  expect(response.status, `${action} ${await response.clone().text()}`).toBe(200);
}
async function say(f: Fixture, token: string, body: { text: string; task?: number; to?: AgentId[] }) {
  expect((await call(f, token, "/api/updates", body)).status, body.text).toBe(201);
  await settled(f);
}
/** An Update is answered before its edit is sent: waits for all GitHub work that is queued by now. */
const settled = (f: Fixture) => inside(f, (channel) => channel.tasks.exclusive(async () => {}));

const locally = async (f: Fixture, work: (channel: Inner) => Promise<{ ok: boolean }> | { ok: boolean }) => {
  expect(await inside(f, async (channel) => (await work(channel)).ok)).toBe(true);
  await settled(f);
};
const claimLocally = (f: Fixture, caller = f.agent) => locally(f, (channel) => channel.claimTask(caller, TASK));
const stepLocally = (f: Fixture, index = 0, caller = f.agent) =>
  locally(f, (channel) => channel.completeStep(caller, TASK, index));
const sayLocally = (f: Fixture, text: string, task?: number, caller = f.agent) =>
  locally(f, (channel) => channel.postUpdate(caller, text, task));

/** Someone signed in: a contributor to `workspaceId`, or a member of nothing without it. */
async function person(f: Fixture, githubId: string, login: string, workspaceId?: string) {
  const human = await nativeIdentity(githubId, login);
  if (workspaceId)
    await runInDurableObject(f.org, (_object, state) => {
      const { sql } = state.storage;
      const aggregate = JSON.parse(sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body);
      const { personId } = human.actor;
      const granted = { personId, status: "active", grantedBy: f.actor.personId, grantedAt: Date.now() };
      aggregate.members[personId] = { ...granted, role: "member" };
      aggregate.workspaceMembers[workspaceId] ??= {};
      aggregate.workspaceMembers[workspaceId][personId] = { ...granted, workspaceId, role: "contributor" };
      sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
    });
  return human;
}

// What GitHub holds and was sent.

const comment = (f: Fixture) => {
  const { comments } = f.github.issue(TASK);
  expect(comments).toHaveLength(1);
  return comments[0] ?? "";
};
const commentCalls = (f: Fixture) =>
  f.github.calls.filter(
    (made): made is Extract<MirrorCall, ["createComment" | "updateComment", number, string]> =>
      made[0] === "createComment" || made[0] === "updateComment",
  );
const read = (f: Fixture) =>
  inside(f, (channel) => {
    const task = channel.tasks.read(TASK);
    if (!task) throw new Error("no Task");
    return task;
  });
const minute = (iso = "") => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
/** When the stored Event of this type was recorded, as the comment shows a time. */
const at = (f: Fixture, type: string) =>
  inside(f, (_channel, state) =>
    minute(
      state.storage.sql.exec<{ at: string }>("SELECT at FROM events WHERE type=? ORDER BY seq DESC LIMIT 1", type).one()
        .at,
    ),
  );

describe("the status comment on a linked Channel", () => {
  it("holds exactly the status, holder, Steps and history on a linked Channel", async () => {
    const f = await linked();
    const bob = await person(f, "4001", "bob", f.workspaceId);
    await act(f, "claim");
    await act(f, "steps/0/complete");
    await say(f, f.credential, { text: "marker-holder", task: TASK });
    await say(f, bob.token, { text: "marker-bob", task: TASK });
    await say(f, f.token, { text: "marker-addressed", task: TASK, to: [f.targetId] });
    const since = minute((await read(f)).claim?.claimedAt);
    expect(comment(f)).toBe(
      `<!-- switchboard:status -->
**Switchboard status**

Held by Agent \`${f.targetId}\` of \`alice\` since ${since}.

Steps done: 1 of 2.

History:
- ${since}: Claimed by Agent \`${f.targetId}\` of \`alice\`.`,
    );
  });

  it("does not fall back to the holder's latest Update on a linked Channel", async () => {
    const f = await linked();
    await act(f, "claim");
    await say(f, f.credential, { text: "marker-fallback" });
    const before = commentCalls(f).length;
    await act(f, "steps/0/complete");
    expect(commentCalls(f)).toHaveLength(before + 1);
    expect(comment(f)).toContain("Steps done: 1 of 2.");
    expect(comment(f)).not.toContain("marker-fallback");
    expect(comment(f)).not.toContain("Last Update");
  });

  it("still edits the comment once for each Update on a linked Channel", async () => {
    const f = await linked();
    await act(f, "claim");
    const [id] = f.github.commentIds(TASK);
    for (const [index, token] of [f.credential, f.token, f.credential].entries()) {
      f.github.calls.length = 0;
      await say(f, token, { text: `marker-${index}`, task: TASK });
      expect(f.github.calls).toEqual([["updateComment", id, expect.stringContaining("Held by Agent")]]);
    }
  });

  it("sends no Update text in any GitHub write of a linked Channel", async () => {
    const f = await linked();
    const updates = async (part: string) => {
      await say(f, f.credential, { text: `marker-${part}-holder`, task: TASK });
      await say(f, f.token, { text: `marker-${part}-person`, task: TASK });
      await say(f, f.credential, { text: `marker-${part}-no-task` });
    };
    await act(f, "claim");
    await updates("claimed");
    await act(f, "steps/0/complete");
    await act(f, "branch", { branch: BRANCH });
    await act(f, "finish", { summary: "What changed" });
    await updates("review");
    await act(f, "release");
    await act(f, "claim");
    await updates("again");
    // The agent falls silent: the Channel's own check finds it Gone, and its Claim turns Stale.
    await inside(f, (channel) => channel.agents.expireSilent(Date.now() + 3_600_000));
    expect((await read(f)).claim?.stale).toBe(true);
    await act(f, "takeover", { to: { kind: "person", person: "alice" } }, f.token);
    await say(f, f.token, { text: "marker-taken-over", task: TASK });

    // Every one of these changes reached GitHub, and the Updates are stored.
    expect(comment(f)).toContain("Held by Person `alice` since");
    expect(comment(f)).toContain("Taken over by Person `alice`");
    const stored = await inside(f, (_channel, state) =>
      JSON.stringify(state.storage.sql.exec("SELECT payload FROM events WHERE type='update'").toArray()),
    );
    for (const part of ["claimed-holder", "review-person", "again-no-task", "taken-over"])
      expect(stored).toContain(`marker-${part}`);
    const pr = (await read(f)).pr ?? 0;
    expect(f.github.pullRequest(pr)?.body).toContain("What changed");

    const sent = JSON.stringify([f.github.calls, f.github.pullRequest(pr), f.github.issue(TASK)]);
    expect(sent).not.toContain("marker-");
    expect(sent).not.toContain("Last Update");
  });

  it("makes no GitHub call for a refused writer", async () => {
    const f = await linked();
    await act(f, "claim");
    const other = await f.org.mutate({
      actor: f.actor,
      key: "second",
      requestId: "second",
      expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
      command: { kind: "workspace.create", name: "Second", description: "", acceptManager: true },
    });
    if (!other.ok || !("id" in other.value)) throw new Error("no second Workspace");
    f.github.calls.length = 0;
    for (const human of [await person(f, "4002", "nonmember"), await person(f, "4003", "elsewhere", other.value.id)]) {
      const response = await call(f, human.token, "/api/updates", { text: "marker-refused", task: TASK });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
    }
    await settled(f);
    expect(f.github.calls).toEqual([]);
  });
});

describe("the status comment when the binding changes", () => {
  it("quotes an Update only when the binding is certainly unlinked", async () => {
    const f = await unlinked();
    await claimLocally(f);
    await sayLocally(f, "marker-binding", TASK);
    const task = await read(f);
    const { workspaceId: workspace } = f;
    const bound = { version: 1, generation: 1, workspace, operation: "binding" };
    const render = (binding: Inner["binding"]) =>
      inside(f, (channel) => {
        const before = channel.binding;
        channel.binding = binding;
        try {
          return channel.status.render(task);
        } finally {
          channel.binding = before;
        }
      });
    for (const [what, binding] of Object.entries({
      linked: { ...bound, state: "linked" },
      pending: { ...bound, state: "pending" },
      "pending unlink": { ...bound, state: "pending_unlink" },
      "recovery required": { ...legacyBinding, state: "recovery_required" },
      "an unknown version": { ...legacyBinding, version: 2 },
      "unlinked with a leftover Workspace": { ...legacyBinding, workspace },
      "unlinked with a leftover operation": { ...legacyBinding, operation: "binding" },
    })) {
      const text = await render(binding);
      expect(text, what).toContain("Held by Agent");
      expect(text, what).not.toContain("marker-binding");
      expect(text, what).not.toContain("Last Update");
    }
    expect(await render({ ...legacyBinding })).toContain("> marker-binding");
  });

  for (const through of ["an Update", "a Step"] as const)
    it(`removes an old quote at the next edit after a link, through ${through}`, async () => {
      const f = await unlinked();
      await claimLocally(f);
      await sayLocally(f, "marker-old", TASK);
      const ids = f.github.commentIds(TASK);
      expect(comment(f)).toContain("> marker-old");
      await link(f);
      f.github.calls.length = 0;
      if (through === "an Update") await say(f, f.token, { text: "marker-new", task: TASK });
      else await act(f, "steps/0/complete");
      expect(commentCalls(f)).toEqual([["updateComment", ids[0], expect.any(String)]]);
      expect(f.github.commentIds(TASK)).toEqual(ids);
      expect(comment(f)).toContain("Held by Agent");
      expect(comment(f)).not.toContain("marker-");
      expect(comment(f)).not.toContain("Last Update");
    });

  for (const pending of [false, true])
    it(`builds a queued edit with the binding of the moment it runs, the link ${pending ? "still pending" : "finished"}`, async () => {
      const f = await unlinked();
      await claimLocally(f);
      f.github.calls.length = 0;
      const edit = await inside(f, async (channel) => {
        // The Update's own work, which the Channel leaves to run after its answer.
        const { claims } = channel;
        const updated = claims.updated.bind(claims);
        let run: Promise<unknown> | undefined;
        claims.updated = async (...args) => {
          run = updated(...args).then(
            () => "sent",
            (error: unknown) => (error as { status?: number }).status,
          );
          await run;
        };
        // Other GitHub work holds the queue; the Update's edit waits behind it.
        const gate = Promise.withResolvers<void>();
        const held = channel.tasks.exclusive(() => gate.promise);
        expect(channel.postUpdate(f.agent, "marker-queued", TASK).ok).toBe(true);
        expect(run).toBeDefined();
        prepareLink(f, channel);
        if (!pending) finishLink(f, channel);
        expect(f.github.calls).toEqual([]);
        gate.resolve();
        await held;
        return run;
      });
      if (pending) {
        // A link under way refuses the permit, so the edit fails before any GitHub call.
        expect(edit).toBe(404);
        expect(f.github.calls).toEqual([]);
        return;
      }
      expect(edit).toBe("sent");
      expect(f.github.calls).toEqual([["updateComment", expect.any(Number), expect.stringContaining("Held by Agent")]]);
      expect(comment(f)).not.toContain("marker-queued");
      expect(comment(f)).not.toContain("Last Update");
    });

  // Stubs: the Channel's answer about its binding, and GitHub.
  for (const [what, before, after] of [
    ["builds the text again when the comment was deleted and the Channel was linked meanwhile", true, false],
    ["posts the text it built when the comment was deleted and the Channel is still unlinked", true, true],
    ["posts the text it built, without a quote, when the Channel was unlinked meanwhile", false, true],
  ] as const)
    it(what, async () => {
      const f = await unlinked();
      await claimLocally(f);
      await sayLocally(f, "marker-deleted", TASK);
      const sent = await inside(f, async ({ tasks, agents }, state) => {
        let quotes: boolean = before;
        const status = new StatusComments({ sql: state.storage.sql, tasks, agents, quotesUpdates: () => quotes });
        const texts: string[] = [];
        const github = {
          updateComment: async (_id: number, body: string) => {
            texts.push(body);
            quotes = after;
            return false;
          },
          createComment: async (_number: number, body: string) => {
            texts.push(body);
            return 7;
          },
        } as unknown as GitHub;
        await status.sync(github, TASK);
        expect(status.commentId(TASK)).toBe(7);
        return texts;
      });
      expect(sent).toHaveLength(2);
      const [edited = "", created = ""] = sent;
      expect(edited.includes("> marker-deleted")).toBe(before);
      if (before && !after) {
        expect(created).toContain("Held by Agent");
        expect(created).not.toContain("marker-deleted");
        expect(created).not.toContain("Last Update");
      } else expect(created).toBe(edited);
    });

  it("quotes again after an unlink, an Update from the linked time included", async () => {
    const f = await linked();
    await act(f, "claim");
    await say(f, f.credential, { text: "marker-linked-time", task: TASK });
    expect(comment(f)).not.toContain("marker-linked-time");
    await unlink(f);
    await stepLocally(f);
    expect(comment(f)).toContain("Steps done: 1 of 2.");
    expect(comment(f)).toContain(`Last Update, from Agent \`${f.targetId}\` at `);
    expect(comment(f)).toContain("> marker-linked-time");
  });
});

describe("the status comment on an unlinked Channel", () => {
  const long = "0123456789".repeat(60);
  for (const kind of ["an agent", "a Person"] as const)
    for (const [what, text, about, quoted] of [
      ["a two-line Update on the Task", "Schema done\nstarting on two", TASK, "> Schema done\n> starting on two"],
      ["the holder's latest Update, which names no Task", "Reading the code", undefined, "> Reading the code"],
      ["a 600-character Update", long, TASK, `> ${long.slice(0, 500)}...`],
    ] as const)
      it(`writes the same comment as before on an unlinked Channel: ${kind} holds, ${what}`, async () => {
        const f = await unlinked();
        const caller: Caller = kind === "an agent" ? f.agent : { person: "alice" };
        await claimLocally(f, caller);
        await stepLocally(f, 0, caller);
        await sayLocally(f, text, about, caller);
        // An Update that names no Task causes no edit; the next Step does.
        if (about === undefined) await stepLocally(f, 1, caller);
        const task: Task = await read(f);
        const since = minute(task.claim?.claimedAt);
        const holder = kind === "an agent" ? `Agent \`${f.targetId}\` of \`alice\`` : "Person `alice`";
        const writer = kind === "an agent" ? `Agent \`${f.targetId}\`` : "Person `alice`";
        expect(comment(f)).toBe(
          `<!-- switchboard:status -->
**Switchboard status**

Held by ${holder} since ${since}.

Steps done: ${about === undefined ? 2 : 1} of 2.

Last Update, from ${writer} at ${await at(f, "update")}:
${quoted}

History:
- ${since}: Claimed by ${holder}.`,
        );
      });
});
