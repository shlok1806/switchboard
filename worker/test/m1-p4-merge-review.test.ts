// Review of the P4 merge into P3 (M1-P3-77). The roster and refusal reasons show a Workspace's
// agents, grants and runs only as the policy authority does: by decide agent.view in that
// Workspace, or to a member there who manages the agent. An Organization administrator outside
// the Workspace manages every agent yet sees none of them there. A sponsor's login is named only
// to whoever may list the Workspace's People or manages the agent.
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

async function start(): Promise<AgentExecution> {
  const started = await api(`/workspaces/${operations.id}/executions`, alice, "POST", {
    principalId: helper.id,
    cli: "codex",
    mode: "direct",
  });
  expect(started.status).toBe(200);
  return ((await started.json()) as { value: { execution: AgentExecution } }).value.execution;
}

describe("an Organization administrator outside a Workspace", () => {
  it("sees none of its agents, grants or runs in the roster", async () => {
    await join(dave, "admin");
    const execution = await start();
    const { status, body } = await roster(operations, dave);
    // Workspace metadata and its People stay theirs to administer.
    expect(status).toBe(200);
    expect(body.value.people?.map((p) => p.personId)).toContain(bob.actor.personId);
    expect(body.value.agents).toBeNull();
    const text = JSON.stringify(body);
    expect(text).not.toContain(helper.id);
    expect(text).not.toContain(execution.id);
    expect(text).not.toContain('"grantedBy"');
  });

  it("is not told why a refusal about one of its runs happened", async () => {
    await join(dave, "admin");
    const execution = await start();
    expect(await stub().refusalVisible(dave.actor, { executionId: execution.id })).toBe(false);
    // The managing member, and a member who may view its agents, still are.
    expect(await stub().refusalVisible(alice.actor, { executionId: execution.id })).toBe(true);
    expect(await stub().refusalVisible(bob.actor, { executionId: execution.id })).toBe(true);
  });

  it("sees them once a member there, as decide allows", async () => {
    await join(dave, "admin");
    await assign(dave, operations, "viewer");
    const execution = await start();
    const agent = (await roster(operations, dave)).body.value.agents?.find((a) => a.principal.id === helper.id);
    expect(agent?.manages).toBe(true);
    expect(agent?.executions.map((e) => e.id)).toEqual([execution.id]);
    expect(await stub().refusalVisible(dave.actor, { executionId: execution.id })).toBe(true);
  });
});

describe("names in the roster", () => {
  it("does not name an agent's sponsor to a viewer who cannot list People", async () => {
    const { body } = await roster(operations, bob);
    expect(body.value.people).toBeNull();
    // Grant detail stays visible to agent viewers (owner ruling Q1).
    expect(body.value.agents?.find((a) => a.principal.id === helper.id)?.grant).not.toBeNull();
    expect(Object.keys(body.profiles)).toEqual([bob.actor.personId]);
    expect(JSON.stringify(body.profiles)).not.toContain("alice");
  });

  it("names the sponsor to a manager, and run owners to agent viewers (owner ruling Q1)", async () => {
    expect((await roster(operations, alice)).body.profiles[alice.actor.personId]?.login).toBe("alice");
    await start();
    expect((await roster(operations, bob)).body.profiles[alice.actor.personId]?.login).toBe("alice");
  });
});
