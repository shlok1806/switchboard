/*
 * Demo data for the Organization area (`?mock=1`): the M1 acceptance cast. Org A has the
 * Workspaces Operations and Finance (no GitHub repo); Alice is its admin, Bob contributes to
 * Operations only, Carol has Finance; Dave belongs to Org B. Alice sponsors `ops-helper`
 * with task.read, task.claim and channel.update.write in Operations, and two executions ran.
 *
 * `?as=bob` (or the "Viewing as" switch) shows the area as another Person. The rules below
 * copy the Worker's (worker/src/principals.ts) only so the demo looks right; on a live
 * Worker every permission comes from the server.
 */
import type {
  AdminAuditRecord,
  AgentExecution,
  AgentGrant,
  AgentPrincipal,
  AuditView,
  MembershipInvitation,
  NativeOrganization,
  NativeWorkspace,
  OrganizationMembership,
  OrganizationRole,
  WorkspaceMembership,
  WorkspaceRole,
} from "@shared/m1";
import { OrgError, type OrgSource, type Page, type Profiles, type Roster } from "@/org/source";

const VIEW = ["workspace.read", "agent.view", "task.read", "channel.update.read", "channel.history.read", "channel.subscribe"];
const CONTRIBUTOR = [...VIEW, "task.claim", "task.update", "channel.update.write"];
const MANAGER = [
  ...CONTRIBUTOR,
  "workspace.manage",
  "workspace.member.manage",
  "agent.register",
  "agent.grant.manage",
  "agent.execution.start",
  "agent.execution.revoke",
];
const DELEGABLE = CONTRIBUTOR;
const ROLE_ACTIONS: Record<WorkspaceRole, string[]> = { manager: MANAGER, contributor: CONTRIBUTOR, viewer: VIEW };

/** What the Worker calls routine (worker/src/organization.ts), when allowed. */
const ROUTINE = ["frame.hook", "frame.proxy", "agent.heartbeat"];

const T0 = Date.parse("2026-12-14T09:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const MOCK_PEOPLE = {
  alice: { personId: "p-alice", githubId: "1001", login: "alice" },
  bob: { personId: "p-bob", githubId: "1002", login: "bob" },
  carol: { personId: "p-carol", githubId: "1003", login: "carol" },
  dave: { personId: "p-dave", githubId: "1004", login: "dave" },
} as const;
export type MockPerson = keyof typeof MOCK_PEOPLE;

interface World {
  revision: Record<string, number>;
  orgs: NativeOrganization[];
  members: Record<string, Record<string, OrganizationMembership>>;
  workspaces: NativeWorkspace[];
  workspaceMembers: Record<string, Record<string, WorkspaceMembership>>;
  ceilings: Record<string, string[]>;
  invitations: MembershipInvitation[];
  principals: AgentPrincipal[];
  grants: AgentGrant[];
  executions: AgentExecution[];
  audit: AdminAuditRecord[];
}

function seed(): World {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const ops = `${A}:ops`;
  const fin = `${A}:fin`;
  const p = MOCK_PEOPLE;
  const om = (personId: string, role: OrganizationRole): OrganizationMembership => ({
    personId,
    role,
    status: "active",
    grantedBy: p.alice.personId,
    grantedAt: T0,
  });
  const wm = (workspaceId: string, personId: string, role: WorkspaceRole, reason: string): WorkspaceMembership => ({
    workspaceId,
    personId,
    role,
    status: "active",
    grantedBy: p.alice.personId,
    grantedAt: T0 + HOUR,
    reason,
  });
  const helper: AgentPrincipal = {
    id: `${A}:ops-helper`,
    organizationId: A,
    sponsor: { kind: "person", id: p.alice.personId },
    displayName: "ops-helper",
    capabilities: ["triage", "status updates"],
    status: "active",
    createdBy: p.alice.personId,
    createdAt: T0 + 2 * HOUR,
  };
  const reviewer: AgentPrincipal = {
    id: `${A}:ledger-reviewer`,
    organizationId: A,
    sponsor: { kind: "organization", id: A },
    displayName: "ledger-reviewer",
    capabilities: ["reconciliation"],
    status: "active",
    createdBy: p.alice.personId,
    createdAt: T0 + 3 * HOUR,
  };
  const audit: AdminAuditRecord[] = [];
  const log = (
    at: number,
    action: string,
    decision: "allow" | "deny",
    reason: string,
    target?: AdminAuditRecord["target"],
    actor: string = p.alice.personId,
    resourceId: string = A,
  ) =>
    audit.push({
      id: `audit-${audit.length + 1}`,
      timestamp: at,
      requestId: `req-${audit.length + 1}`,
      actor: { kind: "person", personId: actor },
      action,
      resource: { kind: resourceId === A ? "organization" : "workspace", organizationId: A, id: resourceId },
      decision,
      outcome: decision === "allow" ? "committed" : "denied",
      reason,
      policyRevision: audit.length + 1,
      ...(target ? { target } : {}),
    });
  log(T0, "organization.create", "allow", "created");
  log(T0 + 10 * 60_000, "workspace.create", "allow", "created", undefined, p.alice.personId, ops);
  log(T0 + 11 * 60_000, "workspace.create", "allow", "created", undefined, p.alice.personId, fin);
  log(T0 + HOUR, "workspace.member.manage", "allow", "granted contributor", { kind: "person", id: p.bob.personId }, p.alice.personId, ops);
  log(T0 + HOUR, "workspace.member.manage", "allow", "granted contributor", { kind: "person", id: p.carol.personId }, p.alice.personId, fin);
  log(T0 + 2 * HOUR, "agent.register", "allow", "principal sponsored", { kind: "principal", id: helper.id });
  log(T0 + 2 * HOUR + 60_000, "agent.grant.manage", "allow", "grant put", { kind: "principal", id: helper.id }, p.alice.personId, ops);
  log(T0 + 5 * HOUR, "agent.grant.manage", "deny", "delegation_denied", { kind: "principal", id: helper.id }, p.bob.personId, ops);
  log(T0 + 6 * HOUR, "workspace.read", "deny", "resource_denied", undefined, p.bob.personId, fin);
  log(T0 + 7 * HOUR, "agent.execution.revoke", "allow", "execution revoked", { kind: "execution", id: `${A}:exec-1` });
  // What a run leaves behind while it works: far more than the decisions above, and later.
  const routine = Array.from({ length: 130 }, (_, i): AdminAuditRecord => {
    const exec = `${A}:exec-1`;
    return {
      id: `routine-${i + 1}`,
      timestamp: T0 + 6 * HOUR + i * 30_000,
      requestId: `req-routine-${i + 1}`,
      actor: { kind: "execution", executionId: exec, principalId: helper.id, workspaceId: ops },
      action: "channel.update.write",
      resource: { kind: "workspace", organizationId: A, id: ops, targetId: exec, operation: i % 3 === 0 ? "agent.heartbeat" : "frame.hook" },
      decision: "allow",
      outcome: "committed",
      reason: "permit_issued",
      policyRevision: audit.length,
    };
  });
  return {
    revision: { [A]: audit.length, [B]: 3 },
    orgs: [
      { id: A, name: "Org A", status: "active", createdAt: T0, policyRevision: audit.length },
      { id: B, name: "Org B", status: "active", createdAt: T0, policyRevision: 3 },
    ],
    members: {
      [A]: {
        [p.alice.personId]: om(p.alice.personId, "admin"),
        [p.bob.personId]: om(p.bob.personId, "member"),
        [p.carol.personId]: om(p.carol.personId, "member"),
      },
      [B]: { [p.dave.personId]: { ...om(p.dave.personId, "owner"), grantedBy: p.dave.personId } },
    },
    workspaces: [
      {
        id: ops,
        organizationId: A,
        name: "Operations",
        description: "Day-to-day operations, no GitHub repo.",
        visibility: "private",
        status: "active",
        createdAt: T0 + 10 * 60_000,
      },
      {
        id: fin,
        organizationId: A,
        name: "Finance",
        description: "Ledgers and reconciliation.",
        visibility: "private",
        status: "active",
        createdAt: T0 + 11 * 60_000,
      },
      {
        id: `${A}:web`,
        organizationId: A,
        name: "Website",
        description: "Bound to a GitHub Channel.",
        visibility: "private",
        status: "active",
        createdAt: T0 + 12 * 60_000,
        channel: "org-a/website",
      },
      { id: `${B}:ops`, organizationId: B, name: "Operations", description: "Org B's own.", visibility: "private", status: "active", createdAt: T0 },
    ],
    workspaceMembers: {
      [ops]: {
        [p.alice.personId]: wm(ops, p.alice.personId, "manager", "creator"),
        [p.bob.personId]: wm(ops, p.bob.personId, "contributor", "Operations assignment"),
      },
      [fin]: {
        [p.alice.personId]: wm(fin, p.alice.personId, "manager", "creator"),
        [p.carol.personId]: wm(fin, p.carol.personId, "contributor", "Finance assignment"),
      },
      [`${A}:web`]: { [p.alice.personId]: wm(`${A}:web`, p.alice.personId, "manager", "creator") },
      [`${B}:ops`]: { [p.dave.personId]: wm(`${B}:ops`, p.dave.personId, "manager", "creator") },
    },
    ceilings: { [A]: CONTRIBUTOR, [ops]: CONTRIBUTOR, [fin]: CONTRIBUTOR, [`${A}:web`]: CONTRIBUTOR },
    invitations: [
      {
        id: "inv-1",
        organizationId: A,
        githubId: "1005",
        organizationRole: "member",
        workspaceId: ops,
        workspaceRole: "viewer",
        createdBy: p.alice.personId,
        expiresAt: T0 + 9 * DAY,
      },
    ],
    principals: [helper, reviewer],
    grants: [
      {
        principalId: helper.id,
        workspaceId: ops,
        actions: ["task.read", "task.claim", "channel.update.write"],
        constraints: {},
        grantedBy: p.alice.personId,
        expiresAt: T0 + 14 * DAY,
        policyRevision: 7,
      },
      {
        principalId: reviewer.id,
        workspaceId: fin,
        actions: ["task.read", "channel.update.read"],
        constraints: { actions: ["task.read"] },
        grantedBy: p.alice.personId,
        expiresAt: T0 + 3 * DAY,
        policyRevision: 8,
      },
    ],
    executions: [
      {
        id: `${A}:exec-2`,
        principalId: helper.id,
        workspaceId: ops,
        ownerPersonId: p.alice.personId,
        cli: "claude-code",
        startedAt: T0 + 6 * HOUR,
        lastSeen: T0 + 7 * HOUR + 50 * 60_000,
        status: "active",
        credentialGeneration: 2,
      },
      {
        id: `${A}:exec-1`,
        principalId: helper.id,
        workspaceId: ops,
        ownerPersonId: p.alice.personId,
        cli: "codex",
        startedAt: T0 + 3 * HOUR,
        lastSeen: T0 + 7 * HOUR,
        endedAt: T0 + 7 * HOUR,
        status: "revoked",
        credentialGeneration: 1,
      },
    ],
    audit: [...audit, ...routine],
  };
}

export class MockOrgSource implements OrgSource {
  readonly isMock = true;
  private world = seed();
  constructor(readonly as: MockPerson = "alice") {}

  private get me(): string {
    return MOCK_PEOPLE[this.as].personId;
  }
  private orgRole(orgId: string, personId = this.me): OrganizationRole | null {
    const m = this.world.members[orgId]?.[personId];
    return m?.status === "active" ? m.role : null;
  }
  private admin(orgId: string, personId = this.me) {
    const r = this.orgRole(orgId, personId);
    return r === "owner" || r === "admin";
  }
  private actions(workspaceId: string, personId = this.me): string[] {
    const ws = this.world.workspaces.find((w) => w.id === workspaceId);
    if (ws?.status !== "active" || !this.orgRole(ws.organizationId, personId)) return [];
    const m = this.world.workspaceMembers[workspaceId]?.[personId];
    return m?.status === "active" ? ROLE_ACTIONS[m.role] : [];
  }
  private org(orgId: string) {
    const o = this.world.orgs.find((x) => x.id === orgId);
    if (!o || !this.orgRole(orgId)) throw new OrgError(404, "resource_denied");
    return o;
  }
  private ws(workspaceId: string) {
    const w = this.world.workspaces.find((x) => x.id === workspaceId);
    if (!w || !this.orgRole(w.organizationId)) throw new OrgError(404, "resource_denied");
    if (!this.admin(w.organizationId) && this.actions(workspaceId).length === 0) throw new OrgError(404, "resource_denied");
    return w;
  }
  private bump(orgId: string, revision?: number) {
    const current = this.world.revision[orgId] ?? 0;
    if (revision !== undefined && revision !== current) throw new OrgError(409, "stale_revision");
    this.world.revision[orgId] = current + 1;
    const o = this.world.orgs.find((x) => x.id === orgId);
    if (o) o.policyRevision = current + 1;
  }
  private record(orgId: string, action: string, decision: "allow" | "deny", reason: string, resourceId = orgId, target?: AdminAuditRecord["target"]) {
    this.world.audit.push({
      id: `audit-${this.world.audit.length + 1}`,
      timestamp: Date.now(),
      requestId: crypto.randomUUID(),
      actor: { kind: "person", personId: this.me },
      action,
      resource: { kind: resourceId === orgId ? "organization" : "workspace", organizationId: orgId, id: resourceId },
      decision,
      outcome: decision === "allow" ? "committed" : "denied",
      reason,
      policyRevision: this.world.revision[orgId] ?? 0,
      ...(target ? { target } : {}),
    });
  }
  private deny(orgId: string, action: string, status: 403 | 404, reason: string, resourceId?: string): never {
    this.record(orgId, action, "deny", reason, resourceId);
    throw new OrgError(status, reason);
  }
  private profiles(ids: string[]): Profiles {
    const out: Profiles = {};
    for (const person of Object.values(MOCK_PEOPLE))
      if (ids.includes(person.personId)) out[person.personId] = { githubId: person.githubId, login: person.login };
    return out;
  }
  private page<T>(items: T[], orgId: string, profiles?: Profiles): Page<T> {
    return { items, cursor: null, policyRevision: this.world.revision[orgId] ?? 0, ...(profiles ? { profiles } : {}) };
  }

  async organizations() {
    const items = this.world.orgs.filter((o) => this.orgRole(o.id));
    return { items, cursor: null, policyRevision: 0, you: { personId: this.me } };
  }
  async createOrganization(name: string) {
    const o: NativeOrganization = { id: crypto.randomUUID(), name, status: "active", createdAt: Date.now(), policyRevision: 1 };
    this.world.orgs.push(o);
    this.world.revision[o.id] = 1;
    this.world.members[o.id] = { [this.me]: { personId: this.me, role: "owner", status: "active", grantedBy: this.me, grantedAt: Date.now() } };
    this.world.ceilings[o.id] = [];
    return o;
  }
  async organization(id: string) {
    return this.org(id);
  }
  async workspaces(orgId: string) {
    this.org(orgId);
    const items = this.world.workspaces.filter((w) => w.organizationId === orgId && (this.admin(orgId) || this.actions(w.id).length > 0));
    return this.page(items, orgId);
  }
  async createWorkspace(orgId: string, name: string, description: string) {
    this.org(orgId);
    if (!this.admin(orgId)) this.deny(orgId, "workspace.create", 403, "resource_denied");
    this.bump(orgId);
    const w: NativeWorkspace = {
      id: `${orgId}:${crypto.randomUUID().slice(0, 8)}`,
      organizationId: orgId,
      name,
      description,
      visibility: "private",
      status: "active",
      createdAt: Date.now(),
    };
    this.world.workspaces.push(w);
    this.world.workspaceMembers[w.id] = {
      [this.me]: { workspaceId: w.id, personId: this.me, role: "manager", status: "active", grantedBy: this.me, grantedAt: Date.now(), reason: "creator" },
    };
    this.world.ceilings[w.id] = [];
    this.record(orgId, "workspace.create", "allow", "created", w.id);
    return w;
  }
  async members(orgId: string) {
    this.org(orgId);
    if (!this.admin(orgId)) throw new OrgError(404, "resource_denied");
    const items = Object.values(this.world.members[orgId] ?? {});
    return this.page(items, orgId, this.profiles(items.map((m) => m.personId)));
  }
  async workspaceMembers(workspaceId: string) {
    const w = this.ws(workspaceId);
    if (!this.admin(w.organizationId) && !this.actions(workspaceId).includes("workspace.member.manage")) throw new OrgError(404, "resource_denied");
    const items = Object.values(this.world.workspaceMembers[workspaceId] ?? {});
    return this.page(items, w.organizationId, this.profiles(items.map((m) => m.personId)));
  }
  async invitations(orgId: string) {
    this.org(orgId);
    if (!this.admin(orgId)) throw new OrgError(404, "resource_denied");
    return this.world.invitations.filter((i) => i.organizationId === orgId && !i.acceptedAt);
  }
  async invite(orgId: string, githubId: string, role: OrganizationRole, workspace?: { id: string; role: WorkspaceRole }) {
    this.org(orgId);
    if (!this.admin(orgId)) this.deny(orgId, "organization.member.manage", 403, "resource_denied");
    if (!/^[1-9]\d{0,19}$/.test(githubId)) throw new OrgError(400, "invalid_github_id");
    this.bump(orgId);
    this.world.invitations.push({
      id: crypto.randomUUID(),
      organizationId: orgId,
      githubId,
      organizationRole: role,
      ...(workspace ? { workspaceId: workspace.id, workspaceRole: workspace.role } : {}),
      createdBy: this.me,
      expiresAt: Date.now() + 7 * DAY,
    });
    this.record(orgId, "organization.member.manage", "allow", "invitation created", workspace?.id ?? orgId, { kind: "invitation", id: githubId });
  }
  async setOrganizationRole(orgId: string, personId: string, role: OrganizationRole, revision: number) {
    this.org(orgId);
    if (!this.admin(orgId)) this.deny(orgId, "organization.member.manage", 403, "resource_denied");
    const m = this.world.members[orgId]?.[personId];
    if (!m) throw new OrgError(404, "resource_denied");
    this.bump(orgId, revision);
    m.role = role;
    this.record(orgId, "organization.member.manage", "allow", `role ${role}`, orgId, { kind: "person", id: personId });
  }
  async revokeOrganizationMember(orgId: string, personId: string, revision: number) {
    this.org(orgId);
    if (!this.admin(orgId)) this.deny(orgId, "organization.member.manage", 403, "resource_denied");
    const m = this.world.members[orgId]?.[personId];
    if (!m) throw new OrgError(404, "resource_denied");
    this.bump(orgId, revision);
    m.status = "revoked";
    this.record(orgId, "organization.member.manage", "allow", "membership revoked", orgId, { kind: "person", id: personId });
  }
  async setWorkspaceRole(workspaceId: string, personId: string, role: WorkspaceRole, reason: string, revision: number) {
    const w = this.ws(workspaceId);
    if (!this.admin(w.organizationId) && !this.actions(workspaceId).includes("workspace.member.manage"))
      this.deny(w.organizationId, "workspace.member.manage", 403, "resource_denied", workspaceId);
    if (!this.orgRole(w.organizationId, personId)) throw new OrgError(400, "not_an_organization_member");
    this.bump(w.organizationId, revision);
    this.world.workspaceMembers[workspaceId] ??= {};
    this.world.workspaceMembers[workspaceId][personId] = { workspaceId, personId, role, status: "active", grantedBy: this.me, grantedAt: Date.now(), reason };
    this.record(w.organizationId, "workspace.member.manage", "allow", `role ${role}`, workspaceId, { kind: "person", id: personId });
  }
  async revokeWorkspaceMember(workspaceId: string, personId: string, revision: number) {
    const w = this.ws(workspaceId);
    if (!this.admin(w.organizationId) && !this.actions(workspaceId).includes("workspace.member.manage"))
      this.deny(w.organizationId, "workspace.member.manage", 403, "resource_denied", workspaceId);
    const m = this.world.workspaceMembers[workspaceId]?.[personId];
    if (!m) throw new OrgError(404, "resource_denied");
    this.bump(w.organizationId, revision);
    m.status = "revoked";
    this.record(w.organizationId, "workspace.member.manage", "allow", "membership revoked", workspaceId, { kind: "person", id: personId });
  }
  private manages(p: AgentPrincipal) {
    return this.admin(p.organizationId) || (p.sponsor.kind === "person" && p.sponsor.id === this.me && !!this.orgRole(p.organizationId));
  }
  private effective(p: AgentPrincipal, g: AgentGrant, now = Date.now()) {
    const orgId = p.organizationId;
    if (p.status !== "active" || g.expiresAt <= now) return [];
    const sponsor = p.sponsor.kind === "organization" ? (this.world.ceilings[orgId] ?? []) : this.actions(g.workspaceId, p.sponsor.id);
    return g.actions.filter(
      (a) =>
        DELEGABLE.includes(a) &&
        (this.world.ceilings[orgId] ?? []).includes(a) &&
        (this.world.ceilings[g.workspaceId] ?? []).includes(a) &&
        sponsor.includes(a) &&
        (g.constraints.actions === undefined || g.constraints.actions.includes(a)),
    );
  }
  async roster(workspaceId: string) {
    const w = this.ws(workspaceId);
    const orgId = w.organizationId;
    const yours = this.actions(workspaceId);
    const seesPeople = this.admin(orgId) || yours.includes("workspace.member.manage");
    const seesAgents = this.admin(orgId) || yours.includes("agent.view");
    const people = seesPeople
      ? Object.values(this.world.workspaceMembers[workspaceId] ?? {}).map((m) => ({
          personId: m.personId,
          role: m.role,
          status: m.status,
          reason: m.reason,
          grantedAt: m.grantedAt,
          organizationRole: this.orgRole(orgId, m.personId),
          organizationStatus: this.world.members[orgId]?.[m.personId]?.status ?? null,
          actions: this.actions(workspaceId, m.personId),
        }))
      : null;
    const agents = this.world.principals
      .filter((p) => p.organizationId === orgId)
      .map((principal) => ({ principal, grant: this.world.grants.find((g) => g.principalId === principal.id && g.workspaceId === workspaceId) ?? null }))
      .filter(({ principal, grant }) => (seesAgents && grant !== null) || this.manages(principal))
      .map(({ principal, grant }) => {
        const manages = this.manages(principal);
        const sponsor = principal.sponsor.kind === "organization" ? (this.world.ceilings[orgId] ?? []) : this.actions(workspaceId, principal.sponsor.id);
        return {
          principal,
          manages,
          grant,
          effective: grant ? this.effective(principal, grant) : [],
          grantable:
            manages && (this.admin(orgId) || yours.includes("agent.grant.manage")) && principal.status === "active"
              ? DELEGABLE.filter(
                  (a) =>
                    (this.world.ceilings[orgId] ?? []).includes(a) &&
                    (this.world.ceilings[workspaceId] ?? []).includes(a) &&
                    sponsor.includes(a) &&
                    yours.includes(a),
                )
              : null,
          may: {
            revokeGrant: manages && (this.admin(orgId) || yours.includes("agent.grant.manage")),
            revokeExecutions: manages && (this.admin(orgId) || yours.includes("agent.execution.revoke")),
          },
          executions: this.world.executions
            .filter((e) => e.principalId === principal.id && e.workspaceId === workspaceId)
            .filter((e) => seesAgents || manages || e.ownerPersonId === this.me)
            .sort((a, b) => b.startedAt - a.startedAt),
        };
      });
    const roster: Roster = {
      workspace: w,
      policyRevision: this.world.revision[orgId] ?? 0,
      you: { personId: this.me, organizationRole: this.orgRole(orgId), actions: yours },
      ceilings: { organization: this.world.ceilings[orgId] ?? [], workspace: this.world.ceilings[workspaceId] ?? [] },
      people,
      agents: seesAgents || agents.length > 0 ? agents : null,
    };
    const ids = [
      this.me,
      ...(people ?? []).map((p) => p.personId),
      ...agents.flatMap((a) => [...(a.principal.sponsor.kind === "person" ? [a.principal.sponsor.id] : []), ...a.executions.map((e) => e.ownerPersonId)]),
    ];
    return { roster, profiles: this.profiles(ids) };
  }
  async agents(orgId: string) {
    this.org(orgId);
    const items = this.world.principals.filter(
      (p) =>
        p.organizationId === orgId &&
        (this.manages(p) || this.world.grants.some((g) => g.principalId === p.id && this.actions(g.workspaceId).includes("agent.view"))),
    );
    return { items, policyRevision: this.world.revision[orgId] ?? 0 };
  }
  async sponsorAgent(orgId: string, displayName: string, sponsor: AgentPrincipal["sponsor"]) {
    this.org(orgId);
    if (sponsor.kind === "organization" ? !this.admin(orgId) : sponsor.id !== this.me && !this.admin(orgId))
      this.deny(orgId, "agent.register", 403, "sponsor_authority_required");
    this.bump(orgId);
    const p: AgentPrincipal = {
      id: `${orgId}:${crypto.randomUUID().slice(0, 8)}`,
      organizationId: orgId,
      sponsor,
      displayName,
      capabilities: [],
      status: "active",
      createdBy: this.me,
      createdAt: Date.now(),
    };
    this.world.principals.push(p);
    this.record(orgId, "agent.register", "allow", "principal sponsored", orgId, { kind: "principal", id: p.id });
    return p;
  }
  async setAgentStatus(orgId: string, principal: AgentPrincipal, status: AgentPrincipal["status"], revision: number) {
    const p = this.world.principals.find((x) => x.id === principal.id);
    if (!p) throw new OrgError(404, "resource_denied");
    if (!this.manages(p)) this.deny(orgId, "agent.register", 403, "sponsor_authority_required");
    if (p.status === "revoked") throw new OrgError(400, "invalid_principal");
    this.bump(orgId, revision);
    p.status = status;
    this.record(orgId, "agent.register", "allow", `principal ${status}`, orgId, { kind: "principal", id: p.id });
  }
  async putGrant(
    workspaceId: string,
    principalId: string,
    actions: string[],
    expiresAt: number,
    revision: number,
    constraints: AgentGrant["constraints"] = {},
  ) {
    const w = this.ws(workspaceId);
    const entry = (await this.roster(workspaceId)).roster.agents?.find((a) => a.principal.id === principalId);
    if (!entry?.grantable) this.deny(w.organizationId, "agent.grant.manage", 403, "sponsor_authority_required", workspaceId);
    if (actions.some((a) => !entry.grantable?.includes(a))) this.deny(w.organizationId, "agent.grant.manage", 403, "delegation_denied", workspaceId);
    this.bump(w.organizationId, revision);
    this.world.grants = this.world.grants.filter((g) => !(g.principalId === principalId && g.workspaceId === workspaceId));
    this.world.grants.push({
      principalId,
      workspaceId,
      actions,
      constraints,
      grantedBy: this.me,
      expiresAt,
      policyRevision: this.world.revision[w.organizationId] ?? 0,
    });
    this.record(w.organizationId, "agent.grant.manage", "allow", "grant put", workspaceId, { kind: "principal", id: principalId });
  }
  async revokeGrant(workspaceId: string, principalId: string, revision: number) {
    const w = this.ws(workspaceId);
    const entry = (await this.roster(workspaceId)).roster.agents?.find((a) => a.principal.id === principalId);
    if (!entry?.may.revokeGrant) this.deny(w.organizationId, "agent.grant.manage", 403, "sponsor_authority_required", workspaceId);
    this.bump(w.organizationId, revision);
    this.world.grants = this.world.grants.filter((g) => !(g.principalId === principalId && g.workspaceId === workspaceId));
    this.record(w.organizationId, "agent.grant.manage", "allow", "grant revoked", workspaceId, { kind: "principal", id: principalId });
  }
  async revokeExecution(executionId: string, revision: number) {
    const e = this.world.executions.find((x) => x.id === executionId);
    if (!e) throw new OrgError(404, "resource_denied");
    const w = this.ws(e.workspaceId);
    // As the Worker: the run's agent must be one you manage, with revocation authority here.
    const principal = this.world.principals.find((p) => p.id === e.principalId);
    const allowed = !!principal && this.manages(principal) && (this.admin(w.organizationId) || this.actions(e.workspaceId).includes("agent.execution.revoke"));
    if (!allowed) this.deny(w.organizationId, "agent.execution.revoke", 403, "resource_denied", e.workspaceId);
    this.bump(w.organizationId, revision);
    e.status = "revoked";
    e.endedAt = Date.now();
    this.record(w.organizationId, "agent.execution.revoke", "allow", "execution revoked", e.workspaceId, { kind: "execution", id: e.id });
  }
  async audit(orgId: string, view: AuditView, cursor?: string) {
    this.org(orgId);
    if (!this.admin(orgId)) throw new OrgError(404, "resource_denied");
    // As the Worker: a denial is a decision, whatever was denied.
    const routine = (r: AdminAuditRecord) => r.decision === "allow" && ROUTINE.includes(r.resource.operation ?? "");
    const all = this.world.audit
      .filter((r) => r.resource.organizationId === orgId && (view === "all" || routine(r) === (view === "routine")))
      .sort((a, b) => b.timestamp - a.timestamp);
    const from = Number(cursor ?? 0);
    const items = all.slice(from, from + 100);
    const people = items.flatMap((r) => [...("personId" in r.actor ? [r.actor.personId] : []), ...(r.target?.kind === "person" ? [r.target.id] : [])]);
    return { ...this.page(items, orgId, this.profiles(people)), cursor: all.length > from + 100 ? String(from + 100) : null };
  }
}
