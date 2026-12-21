// M1 Package 4, S1: read-only management views. Every permission shown comes from the
// Organization's own policy functions; these tests pin who may see what, and that
// `grantable` is exactly what `grant.put` accepts from the same caller.
import { env, reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  AgentExecution,
  AgentPrincipal,
  MembershipInvitation,
  NativeOrganization,
  NativeResult,
  NativeWorkspace,
  OrganizationCommand,
  PersonActor,
} from "../../shared/src/m1";
import { DAY } from "../src/executions";
import { CONTRIBUTOR_ACTIONS } from "../src/principals";
import { nativeFetch, nativeIdentity } from "./m1-helpers";

type Person = { actor: PersonActor; token: string };
let alice: Person;
let bob: Person;
let carol: Person;
let dave: Person;
let org: NativeOrganization;
let operations: NativeWorkspace;
let finance: NativeWorkspace;
let helper: AgentPrincipal;
let sequence = 0;

const stub = () => env.ORGANIZATION.getByName(org.id);
function value<T>(r: NativeResult<T>): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}
const revision = async () => (await stub().metadata(alice.actor))?.policyRevision ?? 0;
async function mutate(command: OrganizationCommand, actor = alice.actor) {
  sequence++;
  return stub().mutate({
    actor,
    command,
    key: `p4-${sequence}`,
    requestId: `p4-${sequence}`,
    expectedRevision: await revision(),
  });
}
async function join(person: Person, role: "admin" | "member" = "member") {
  const invitation = value(
    await mutate({ kind: "invitation.create", githubId: person.actor.githubId, organizationRole: role }),
  ) as MembershipInvitation;
  value(await mutate({ kind: "invitation.accept", invitationId: invitation.id }, person.actor));
}
async function assign(person: Person, workspace: NativeWorkspace, role: "manager" | "contributor" | "viewer") {
  value(
    await mutate({
      kind: "workspace.member",
      workspaceId: workspace.id,
      personId: person.actor.personId,
      role,
      status: "active",
      reason: "P4 fixture",
    }),
  );
}
async function api(path: string, who: Person, method = "GET", body?: unknown) {
  sequence++;
  return nativeFetch(`/api/m1${path}`, who.token, {
    method,
    headers: { "Idempotency-Key": `p4-api-${sequence}`, "If-Match": String(await revision()) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
type Roster = {
  value: {
    you: { personId: string; actions: string[] };
    people: { personId: string; role: string; actions: string[] }[] | null;
    agents:
      | {
          principal: AgentPrincipal;
          manages: boolean;
          grant: { actions: string[] } | null;
          effective: string[];
          grantable: string[] | null;
          executions: AgentExecution[];
        }[]
      | null;
  };
  profiles: Record<string, { githubId: string; login: string }>;
};
async function roster(workspace: NativeWorkspace, who: Person) {
  const response = await api(`/workspaces/${workspace.id}/roster`, who);
  return { status: response.status, body: (await response.json()) as Roster };
}

beforeEach(async () => {
  await reset();
  sequence = 0;
  alice = await nativeIdentity("1001", "alice");
  bob = await nativeIdentity("1002", "bob");
  carol = await nativeIdentity("1003", "carol");
  dave = await nativeIdentity("1004", "dave");
  org = value(
    await env.IDENTITY_DIRECTORY.getByName("directory-v1").createOrganization(alice.actor, "Org A", "org-a", "p4"),
  );
  operations = value(
    await mutate({ kind: "workspace.create", name: "Operations", description: "", acceptManager: true }),
  ) as NativeWorkspace;
  finance = value(
    await mutate({ kind: "workspace.create", name: "Finance", description: "", acceptManager: true }),
  ) as NativeWorkspace;
  await join(bob);
  await join(carol);
  await assign(bob, operations, "contributor");
  await assign(carol, finance, "contributor");
  for (const path of [`/organizations/${org.id}`, `/workspaces/${operations.id}`])
    expect((await api(path, alice, "PATCH", { ceiling: CONTRIBUTOR_ACTIONS })).status).toBe(200);
  const created = await api(`/organizations/${org.id}/agents`, alice, "POST", {
    displayName: "ops-helper",
    sponsor: { kind: "person", id: alice.actor.personId },
    capabilities: [],
  });
  expect(created.status).toBe(200);
  helper = ((await created.json()) as { value: { principal: AgentPrincipal } }).value.principal;
  expect(
    (
      await api(`/workspaces/${operations.id}/grants/${helper.id}`, alice, "PUT", {
        actions: ["task.read", "task.claim", "channel.update.write"],
        expiresAt: Date.now() + DAY,
      })
    ).status,
  ).toBe(200);
});

describe("P4 workspace roster", () => {
  it("shows a manager the people, their server-computed actions, the agent and its grantable set", async () => {
    const { status, body } = await roster(operations, alice);
    expect(status).toBe(200);
    const people = body.value.people ?? [];
    expect(people.map((p) => p.personId).sort()).toEqual([alice.actor.personId, bob.actor.personId].sort());
    expect(people.find((p) => p.personId === bob.actor.personId)?.actions).toEqual(CONTRIBUTOR_ACTIONS);
    expect(body.profiles[bob.actor.personId]).toEqual({ githubId: "1002", login: "bob" });
    const agent = body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.manages).toBe(true);
    expect(agent?.effective.sort()).toEqual(["channel.update.write", "task.claim", "task.read"]);
    expect(agent?.grantable?.sort()).toEqual([...CONTRIBUTOR_ACTIONS].sort());
  });

  it("gives a contributor no people list and no grant authority, but the agents they may view", async () => {
    const { status, body } = await roster(operations, bob);
    expect(status).toBe(200);
    expect(body.value.people).toBeNull();
    const agent = body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.manages).toBe(false);
    expect(agent?.grantable).toBeNull();
    expect(body.value.you.actions).toEqual(CONTRIBUTOR_ACTIONS);
  });

  it("denies a Workspace the caller is not in, and another Organization's Person, with a uniform 404", async () => {
    expect((await roster(finance, bob)).status).toBe(404);
    expect((await roster(operations, carol)).status).toBe(404);
    expect((await roster(operations, dave)).status).toBe(404);
    const denied = await roster(operations, dave);
    expect(JSON.stringify(denied.body)).not.toContain("ops-helper");
  });

  it("advertises exactly what grant.put accepts from the same caller", async () => {
    const agent = (await roster(operations, alice)).body.value.agents?.find((a) => a.principal.id === helper.id);
    const grantable = agent?.grantable ?? [];
    const grant = (actions: string[]) =>
      api(`/workspaces/${operations.id}/grants/${helper.id}`, alice, "PUT", { actions, expiresAt: Date.now() + DAY });
    expect((await grant(grantable)).status).toBe(200);
    // A manager-only action is never delegable, so it is never offered and is refused.
    expect(grantable).not.toContain("workspace.manage");
    expect((await grant([...grantable, "workspace.manage"])).status).toBe(403);
  });

  it("lists an execution in its Workspace and shows it revoked after revocation", async () => {
    const started = await api(`/workspaces/${operations.id}/executions`, alice, "POST", {
      principalId: helper.id,
      cli: "codex",
      mode: "direct",
    });
    expect(started.status).toBe(200);
    const execution = ((await started.json()) as { value: { execution: AgentExecution } }).value.execution;
    let agent = (await roster(operations, alice)).body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.executions.map((e) => [e.id, e.status])).toEqual([[execution.id, "active"]]);
    expect(JSON.stringify(agent)).not.toMatch(/secret|digest/i);
    expect((await api(`/executions/${execution.id}`, alice, "DELETE")).status).toBe(200);
    agent = (await roster(operations, alice)).body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.executions[0]?.status).toBe("revoked");
    // Not listed in a Workspace it does not run in.
    const elsewhere = (await roster(finance, alice)).body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(elsewhere?.executions ?? []).toEqual([]);
  });
});

describe("P4 roster agrees with the mutation path", () => {
  it("offers an Organization admin who only contributes here what grant.put accepts from them", async () => {
    value(
      await mutate({
        kind: "organization.member",
        personId: carol.actor.personId,
        role: "admin",
        status: "active",
      }),
    );
    await assign(carol, operations, "contributor");
    const agent = (await roster(operations, carol)).body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.grantable?.sort()).toEqual([...CONTRIBUTOR_ACTIONS].sort());
    const put = await api(`/workspaces/${operations.id}/grants/${helper.id}`, carol, "PUT", {
      actions: agent?.grantable,
      expiresAt: Date.now() + DAY,
    });
    expect(put.status).toBe(200);
  });

  it("says who may revoke runs and grants exactly as the server decides, and hides session identities", async () => {
    const started = await api(`/workspaces/${operations.id}/executions`, alice, "POST", {
      principalId: helper.id,
      cli: "codex",
      mode: "direct",
    });
    expect(started.status).toBe(200);
    type Agent = { may: { revokeGrant: boolean; revokeExecutions: boolean }; executions: Record<string, unknown>[] };
    const of = async (who: Person) =>
      (await roster(operations, who)).body.value.agents?.find((a) => a.principal.id === helper.id) as unknown as Agent;
    expect((await of(alice)).may).toEqual({ revokeGrant: true, revokeExecutions: true });
    const bobs = await of(bob);
    expect(bobs.may).toEqual({ revokeGrant: false, revokeExecutions: false });
    for (const run of bobs.executions) {
      expect(run).not.toHaveProperty("sessionReference");
      expect(run).not.toHaveProperty("legacyAgentId");
      expect(run).not.toHaveProperty("legacyChannel");
    }
    const id = bobs.executions[0]?.id as string;
    expect((await api(`/executions/${id}`, bob, "DELETE")).status).not.toBe(200);
  });

  it("names the caller's own Person in the Organization list", async () => {
    const response = await api("/organizations", bob);
    expect(((await response.json()) as { you: { personId: string } }).you.personId).toBe(bob.actor.personId);
  });
});

describe("P4 refusal reasons, named only to who can see the resource", () => {
  const reason = async (response: Response) => ({
    status: response.status,
    reason: ((await response.json()) as { error: { reason: string } }).error.reason,
  });
  const grant = (who: Person, principal: string, actions: string[], workspace = operations) =>
    api(`/workspaces/${workspace.id}/grants/${principal}`, who, "PUT", { actions, expiresAt: Date.now() + DAY });

  it("tells a caller who sees the agent why a grant was refused", async () => {
    // Bob sees ops-helper (agent.view in Operations, where it holds a grant) but does not manage it.
    expect(await reason(await grant(bob, helper.id, ["task.read"]))).toEqual({
      status: 403,
      reason: "sponsor_authority_required",
    });
    // Alice manages it, but cannot delegate an action she does not hold.
    expect(await reason(await grant(alice, helper.id, ["workspace.manage"]))).toEqual({
      status: 403,
      reason: "delegation_denied",
    });
  });

  it("keeps refusals uniform where the caller cannot see what was refused", async () => {
    const hidden = await api(`/organizations/${org.id}/agents`, alice, "POST", {
      displayName: "unseen",
      sponsor: { kind: "organization", id: org.id },
      capabilities: [],
    });
    const unseen = ((await hidden.json()) as { value: { principal: AgentPrincipal } }).value.principal;
    // No grant anywhere Bob views agents, and not his: as if it did not exist.
    expect(await reason(await grant(bob, unseen.id, ["task.read"]))).toEqual({
      status: 403,
      reason: "resource_denied",
    });
    expect(await reason(await grant(bob, `${org.id}:no-such-agent`, ["task.read"]))).toEqual({
      status: 403,
      reason: "resource_denied",
    });
    // A Workspace Bob is not in.
    const notTheirs = await api(`/workspaces/${finance.id}`, bob, "PATCH", {
      name: "Mine",
    });
    expect([403, 404]).toContain(notTheirs.status);
    expect((await reason(notTheirs)).reason).toBe("resource_denied");
    // A member's standing, to someone who may not list the members.
    const member = await api(`/organizations/${org.id}/members/${carol.actor.personId}`, bob, "PATCH", {
      role: "admin",
    });
    expect((await reason(member)).reason).toBe("resource_denied");
    // A run where Bob may not view agents, of an agent he views elsewhere: not seen there.
    await assign(bob, finance, "viewer");
    expect((await api(`/workspaces/${finance.id}`, alice, "PATCH", { ceiling: CONTRIBUTOR_ACTIONS })).status).toBe(200);
    expect(
      (
        await api(`/workspaces/${finance.id}/grants/${helper.id}`, alice, "PUT", {
          actions: ["task.read"],
          expiresAt: Date.now() + DAY,
        })
      ).status,
    ).toBe(200);
    const started = await api(`/workspaces/${finance.id}/executions`, alice, "POST", {
      principalId: helper.id,
      cli: "codex",
      mode: "direct",
    });
    const run = ((await started.json()) as { value: { execution: AgentExecution } }).value.execution;
    expect((await api(`/workspaces/${finance.id}/grants/${helper.id}`, alice, "DELETE")).status).toBe(200);
    expect((await reason(await api(`/executions/${run.id}`, bob, "DELETE"))).reason).toBe("resource_denied");
    // Someone outside the Organization.
    expect((await reason(await grant(dave, helper.id, ["task.read"]))).reason).toBe("resource_denied");
  });
});

describe("P4 invitations and member names", () => {
  it("lists pending invitations only to a member manager", async () => {
    value(await mutate({ kind: "invitation.create", githubId: dave.actor.githubId, organizationRole: "member" }));
    const listed = await api(`/organizations/${org.id}/invitations`, alice);
    expect(listed.status).toBe(200);
    const items = ((await listed.json()) as { items: MembershipInvitation[] }).items;
    expect(items.map((i) => i.githubId)).toEqual(["1004"]);
    expect((await api(`/organizations/${org.id}/invitations`, bob)).status).toBe(404);
    expect((await api(`/organizations/${org.id}/invitations`, dave)).status).toBe(404);
  });

  it("names the People in audit records, and keeps the log from a member", async () => {
    const response = await api(`/organizations/${org.id}/audit`, alice);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { actor: { kind: string; personId?: string }; target?: { kind: string; id: string } }[];
      profiles: Record<string, { login: string }>;
    };
    const named = new Set(
      body.items.flatMap((r) => [
        ...(r.actor.personId ? [r.actor.personId] : []),
        ...(r.target?.kind === "person" ? [r.target.id] : []),
      ]),
    );
    expect(named.has(bob.actor.personId)).toBe(true);
    for (const id of named) expect(body.profiles[id]?.login).toBeTruthy();
    expect((await api(`/organizations/${org.id}/audit`, bob)).status).toBe(404);
  });

  it("names listed members by their GitHub login without changing the listed items", async () => {
    const response = await api(`/organizations/${org.id}/members`, alice);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { personId: string }[];
      profiles: Record<string, { login: string }>;
    };
    expect(body.items.every((m) => Object.keys(m).every((k) => k !== "login"))).toBe(true);
    expect(
      Object.values(body.profiles)
        .map((p) => p.login)
        .sort(),
    ).toEqual(["alice", "bob", "carol"]);
    expect((await api(`/organizations/${org.id}/members`, bob)).status).toBe(404);
  });
});
