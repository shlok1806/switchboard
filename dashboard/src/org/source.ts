/*
 * The Organization area's data (M1 Package 4). Every permission shown comes from the Worker:
 * the roster carries actions computed by the Organization's own policy functions, and every
 * change goes through the authorized `/api/m1` routes. The UI never decides authority; a
 * hidden control is a courtesy, not a guard.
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
import { channelBase } from "@/lib/session";

export type Profiles = Record<string, { githubId: string; login: string }>;

export interface RosterPerson {
  personId: string;
  role: WorkspaceRole;
  status: "active" | "revoked";
  reason: string;
  grantedAt: number;
  organizationRole: OrganizationRole | null;
  organizationStatus: "active" | "revoked" | null;
  /** What this Person may do in the Workspace, as the policy computes it. */
  actions: string[];
}

export interface RosterAgent {
  principal: AgentPrincipal;
  /** Whether you manage this principal (its sponsor, or an Organization admin). */
  manages: boolean;
  grant: AgentGrant | null;
  /** Grant ∩ ceilings ∩ the sponsor's own authority: what it can actually do now. */
  effective: string[];
  /** Exactly what you may grant it here; null when you may not change its grant. */
  grantable: string[] | null;
  /** What the Worker would let you revoke here, decided as the revocation itself would be. */
  may: { revokeGrant: boolean; revokeExecutions: boolean };
  executions: AgentExecution[];
}

export interface Roster {
  workspace: NativeWorkspace;
  policyRevision: number;
  you: { personId: string; organizationRole: OrganizationRole | null; actions: string[] };
  ceilings: { organization: string[]; workspace: string[] };
  /** Null: you may not see who is in this Workspace. */
  people: RosterPerson[] | null;
  /** Null: you may not see its agents. */
  agents: RosterAgent[] | null;
}

export interface Page<T> {
  items: T[];
  cursor: string | null;
  policyRevision: number;
  profiles?: Profiles;
  /** On the Organization list only: who you are. */
  you?: { personId: string };
}

/** A refusal from the Worker, with its reason code (`resource_denied`, `stale_revision`…). */
export class OrgError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
  ) {
    super(describeReason(status, reason));
  }
  get denied() {
    return this.status === 403 || this.status === 404;
  }
}

const REASONS: Record<string, string> = {
  stale_revision: "Someone changed this Organization a moment ago. Reload and try again.",
  delegation_denied: "You can't grant an action you don't have yourself, or one outside the ceilings or its sponsor's authority.",
  sponsor_authority_required: "Only the agent's sponsor or an Organization admin can do this.",
  sponsor_denied: "You can sponsor an agent yourself; only an Organization admin can make the Organization its sponsor.",
  action_denied: "Your role in this Workspace doesn't include this.",
  start_denied: "You can't start runs of this agent here, or the agent isn't active.",
  policy_denied: "Only an Organization admin can change the ceilings.",
  owner_required: "Only an owner of the Organization can do this.",
  last_owner: "The Organization's last owner can't be removed or demoted. Make someone else an owner first.",
  membership_role_conflict: "That role change isn't allowed for this member.",
  organization_membership_required: "This Person has to be a member of the Organization first.",
  workspace_inactive: "This Workspace is archived.",
  registration_denied: "You can't register agents here.",
  invitation_denied: "You can't invite people with that role.",
  inviter_authority_lost: "Whoever sent this invitation can no longer grant that role.",
  invitation_required: "This needs an invitation to your GitHub account.",
};

export function describeReason(status: number, reason: string): string {
  // A specific reason says more than its status, so it is read first. The Worker names one only
  // to a caller who can already see what was refused; anyone else gets resource_denied.
  const specific = REASONS[reason];
  if (specific) return specific;
  if (status === 401) return "Sign in to see your Organizations.";
  if (status === 404 || reason === "resource_denied") return "You don't have access to this, or it doesn't exist.";
  if (status === 403) return "Your role doesn't allow this.";
  return `Switchboard refused: ${reason.replaceAll("_", " ")}.`;
}

export interface CreatedAgent {
  principal: AgentPrincipal;
}

export interface OrgSource {
  readonly isMock: boolean;
  organizations(): Promise<Page<NativeOrganization>>;
  createOrganization(name: string): Promise<NativeOrganization>;
  organization(id: string): Promise<NativeOrganization>;
  workspaces(orgId: string): Promise<Page<NativeWorkspace>>;
  createWorkspace(orgId: string, name: string, description: string): Promise<NativeWorkspace>;
  members(orgId: string): Promise<Page<OrganizationMembership>>;
  workspaceMembers(workspaceId: string): Promise<Page<WorkspaceMembership>>;
  invitations(orgId: string): Promise<MembershipInvitation[]>;
  invite(orgId: string, githubId: string, role: OrganizationRole, workspace?: { id: string; role: WorkspaceRole }): Promise<void>;
  setOrganizationRole(orgId: string, personId: string, role: OrganizationRole, revision: number): Promise<void>;
  revokeOrganizationMember(orgId: string, personId: string, revision: number): Promise<void>;
  setWorkspaceRole(workspaceId: string, personId: string, role: WorkspaceRole, reason: string, revision: number): Promise<void>;
  revokeWorkspaceMember(workspaceId: string, personId: string, revision: number): Promise<void>;
  roster(workspaceId: string): Promise<{ roster: Roster; profiles: Profiles }>;
  agents(orgId: string): Promise<{ items: AgentPrincipal[]; policyRevision: number }>;
  sponsorAgent(orgId: string, displayName: string, sponsor: AgentPrincipal["sponsor"]): Promise<AgentPrincipal>;
  setAgentStatus(orgId: string, principal: AgentPrincipal, status: AgentPrincipal["status"], revision: number): Promise<void>;
  putGrant(
    workspaceId: string,
    principalId: string,
    actions: string[],
    expiresAt: number,
    revision: number,
    constraints?: AgentGrant["constraints"],
  ): Promise<void>;
  revokeGrant(workspaceId: string, principalId: string, revision: number): Promise<void>;
  revokeExecution(executionId: string, revision: number): Promise<void>;
  /** One page of the audit log, newest first; its cursor leads to the older ones. */
  audit(orgId: string, view: AuditView, cursor?: string): Promise<Page<AdminAuditRecord>>;
}

/** The live Worker, signed in with the native session cookie. */
export class HttpOrgSource implements OrgSource {
  readonly isMock = false;
  private sequence = 0;

  private async call<T>(path: string, init: { method?: string; body?: unknown; revision?: number } = {}): Promise<T> {
    const method = init.method ?? "GET";
    const headers: Record<string, string> = {};
    if (method !== "GET") headers["Idempotency-Key"] = `${Date.now()}-${++this.sequence}-${crypto.randomUUID()}`;
    if (init.revision !== undefined) headers["If-Match"] = String(init.revision);
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${channelBase()}/api/m1${path}`, {
      method,
      credentials: "include",
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const body = (await res.json().catch(() => null)) as { error?: { reason?: string } } | null;
    if (!res.ok) throw new OrgError(res.status, body?.error?.reason ?? `http_${res.status}`);
    return body as T;
  }

  organizations() {
    return this.call<Page<NativeOrganization>>("/organizations");
  }
  async createOrganization(name: string) {
    return (await this.call<{ value: NativeOrganization }>("/organizations", { method: "POST", body: { name } })).value;
  }
  async organization(id: string) {
    return (await this.call<{ value: NativeOrganization }>(`/organizations/${encodeURIComponent(id)}`)).value;
  }
  workspaces(orgId: string) {
    return this.call<Page<NativeWorkspace>>(`/organizations/${encodeURIComponent(orgId)}/workspaces`);
  }
  async createWorkspace(orgId: string, name: string, description: string) {
    const r = await this.call<{ value: NativeWorkspace }>(`/organizations/${encodeURIComponent(orgId)}/workspaces`, {
      method: "POST",
      body: { name, description, acceptManager: true },
    });
    return r.value;
  }
  members(orgId: string) {
    return this.call<Page<OrganizationMembership>>(`/organizations/${encodeURIComponent(orgId)}/members`);
  }
  workspaceMembers(workspaceId: string) {
    return this.call<Page<WorkspaceMembership>>(`/workspaces/${encodeURIComponent(workspaceId)}/members`);
  }
  async invitations(orgId: string) {
    return (await this.call<{ items: MembershipInvitation[] }>(`/organizations/${encodeURIComponent(orgId)}/invitations`)).items;
  }
  async invite(orgId: string, githubId: string, role: OrganizationRole, workspace?: { id: string; role: WorkspaceRole }) {
    const path = workspace ? `/workspaces/${encodeURIComponent(workspace.id)}/members` : `/organizations/${encodeURIComponent(orgId)}/members`;
    await this.call(path, {
      method: "POST",
      body: { githubId, organizationRole: role, ...(workspace ? { workspaceRole: workspace.role } : {}) },
    });
  }
  async setOrganizationRole(orgId: string, personId: string, role: OrganizationRole, revision: number) {
    await this.call(`/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(personId)}`, {
      method: "PATCH",
      body: { role },
      revision,
    });
  }
  async revokeOrganizationMember(orgId: string, personId: string, revision: number) {
    await this.call(`/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(personId)}`, {
      method: "DELETE",
      revision,
    });
  }
  async setWorkspaceRole(workspaceId: string, personId: string, role: WorkspaceRole, reason: string, revision: number) {
    await this.call(`/workspaces/${encodeURIComponent(workspaceId)}/members`, {
      method: "POST",
      body: { personId, role, reason },
      revision,
    });
  }
  async revokeWorkspaceMember(workspaceId: string, personId: string, revision: number) {
    await this.call(`/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(personId)}`, {
      method: "DELETE",
      body: { reason: "Revoked from the Dashboard" },
      revision,
    });
  }
  async roster(workspaceId: string) {
    const r = await this.call<{ value: Roster; profiles: Profiles }>(`/workspaces/${encodeURIComponent(workspaceId)}/roster`);
    return { roster: r.value, profiles: r.profiles };
  }
  agents(orgId: string) {
    return this.call<{ items: AgentPrincipal[]; policyRevision: number }>(`/organizations/${encodeURIComponent(orgId)}/agents`);
  }
  async sponsorAgent(orgId: string, displayName: string, sponsor: AgentPrincipal["sponsor"]) {
    const r = await this.call<{ value: { principal: AgentPrincipal } }>(`/organizations/${encodeURIComponent(orgId)}/agents`, {
      method: "POST",
      body: { displayName, sponsor, capabilities: [] },
    });
    return r.value.principal;
  }
  async setAgentStatus(orgId: string, principal: AgentPrincipal, status: AgentPrincipal["status"], revision: number) {
    await this.call(`/organizations/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(principal.id)}`, {
      method: "PATCH",
      body: { displayName: principal.displayName, status },
      revision,
    });
  }
  async putGrant(workspaceId: string, principalId: string, actions: string[], expiresAt: number, revision: number, constraints?: AgentGrant["constraints"]) {
    await this.call(`/workspaces/${encodeURIComponent(workspaceId)}/grants/${encodeURIComponent(principalId)}`, {
      method: "PUT",
      body: { actions, expiresAt, ...(constraints ? { constraints } : {}) },
      revision,
    });
  }
  async revokeGrant(workspaceId: string, principalId: string, revision: number) {
    await this.call(`/workspaces/${encodeURIComponent(workspaceId)}/grants/${encodeURIComponent(principalId)}`, {
      method: "DELETE",
      revision,
    });
  }
  async revokeExecution(executionId: string, revision: number) {
    await this.call(`/executions/${encodeURIComponent(executionId)}`, { method: "DELETE", revision });
  }
  audit(orgId: string, view: AuditView, cursor?: string) {
    const q = `?view=${view}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    return this.call<Page<AdminAuditRecord>>(`/organizations/${encodeURIComponent(orgId)}/audit${q}`);
  }
}

/** Where native sign-in starts; the page comes back to `#/org` after it (see main.tsx). */
export function nativeSignIn(): void {
  try {
    sessionStorage.setItem("switchboard.afterSignIn", "#/org");
  } catch {
    // storage blocked: the person opens /#/org again by hand
  }
  window.location.assign(`${channelBase()}/auth/github/start?destination=native`);
}
