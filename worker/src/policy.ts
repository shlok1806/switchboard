import type {
  AgentConstraints,
  AgentExecution,
  AgentGrant,
  AgentPrincipal,
  OrganizationMembership,
  PersonActor,
  PolicyResource,
  VerifiedExecution,
  WorkspaceMembership,
} from "../../shared/src/m1";
import {
  CONTRIBUTOR_ACTIONS,
  DELEGABLE_ACTIONS,
  effectiveActions,
  type IdentityAuthority,
  MANAGER_ACTIONS,
  VIEW_ACTIONS,
} from "./principals";

export const PRIVATE_ACTIONS = [
  "agent.private_transcript.read",
  "agent.private_screen.read",
  "agent.directive.send",
  "agent.handoff.cross_owner",
];
export const POLICY_ACTIONS = [
  "organization.manage",
  "organization.member.manage",
  "workspace.create",
  ...MANAGER_ACTIONS,
  ...PRIVATE_ACTIONS,
];
export interface OwnerConsent {
  ownerPersonId: string;
  personId: string;
  workspaceId: string;
  targetId: string;
  action: string;
  expiresAt: number;
  hostId?: string;
  operation?: string;
  fingerprint?: string;
  /** Host-local consent provenance, resolved only by verified completion. */
  targetOwnerPersonId?: string;
  enrollmentIntentId?: string;
  targetExecutionId?: string;
}

export interface PolicyContext {
  /** Organization-resolved immutable Host/reservation facts, not request data.
   * Host operations deny until the authority resolver supplies these facts.
   */
  hostAuthority?: {
    hostId: string;
    ownerPersonId: string;
    bootstrap?: boolean;
    reservation?: {
      reservationId: string;
      requesterPersonId: string;
      reservedExecutionId: string;
      fingerprint: string;
      enrollmentIntentId: string;
    };
  };
  /** Authority-resolved enrollment and target facts, never caller assertions. */
  consentIssuance?: {
    kind: string;
    hostId: string;
    hostOwnerPersonId: string;
    targetId: string;
    targetOwnerPersonId: string;
  };
  /** Set only by the Organization internal integration adapter after binding validation. */
  integration?: import("./policy-permits").IntegrationActor;
  /** Fresh authoritative verification, never taken from a request body. */
  verifiedExecution?: VerifiedExecution;
  /** Fresh facts from the authority. Required for managed execution decisions. */
  executionAuthority?: {
    state: IdentityAuthority;
    principal: AgentPrincipal;
    grant: AgentGrant;
    execution: AgentExecution;
    organizationCeiling: string[];
    workspacePolicy: string[];
    constraints: AgentConstraints;
    credentialExpiresAt: number;
  };
  managedPolicy?: boolean;
  now?: number;
  /** Current owner-issued consent row, resolved by the authority; never supplied by a request body. */
  consent?: OwnerConsent;
  /** Existing Lead/Host/librarian/holder predicates may only narrow authority. */
  restrictionsSatisfied?: boolean;
  /** P2 authority opts in; P1 contexts retain their original closed action set. */
  identityPolicy?: boolean;
  organizationId: string;
  policyRevision: number;
  available: boolean;
  organizationMembership?: OrganizationMembership;
  workspaceMembership?: WorkspaceMembership;
  workspaceActive?: boolean;
  /** Metadata administration is never shared-content authority. */
  metadataOnly?: boolean;
}
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const PERSON_ID = new RegExp(`^${UUID}$`);
const WORKSPACE_ID = new RegExp(`^(${UUID}):${UUID}$`);
export function validPerson(actor: unknown): actor is PersonActor {
  if (!actor || typeof actor !== "object") return false;
  const a = actor as Partial<PersonActor>;
  return (
    a.kind === "person" &&
    typeof a.personId === "string" &&
    PERSON_ID.test(a.personId) &&
    typeof a.githubId === "string" &&
    /^[1-9][0-9]{0,19}$/.test(a.githubId)
  );
}
export function workspaceParent(id: string): string | null {
  return WORKSPACE_ID.exec(id)?.[1] ?? null;
}
/** Human metadata/lifecycle decisions use authoritative current rows. */
export function decide(actor: unknown, action: string, resource: PolicyResource, context: PolicyContext) {
  const result = (decision: "allow" | "deny", reason: string) => ({
    decision,
    reason,
    policyRevision: context.policyRevision,
  });
  if (!POLICY_ACTIONS.includes(action)) return result("deny", "unknown_action");
  if (context.restrictionsSatisfied === false) return result("deny", "execution_restriction");
  if (!context.available) return result("deny", "authority_unavailable_or_actor_invalid");
  if (resource?.operation === "consent.issue" && !validPerson(actor)) return result("deny", "host_owner_required");
  if (
    !resource ||
    typeof resource.id !== "string" ||
    Object.keys(resource).some(
      (key) =>
        !["kind", "id", "organizationId", "channel", "targetId", "ownerPersonId", "operation", "hostId"].includes(key),
    ) ||
    [resource.channel, resource.targetId, resource.ownerPersonId, resource.operation, resource.hostId].some(
      (value) => value !== undefined && (typeof value !== "string" || value.length === 0 || value.length > 500),
    ) ||
    resource.organizationId !== context.organizationId ||
    !["organization", "workspace"].includes(resource.kind)
  )
    return result("deny", "resource_mismatch");
  if (
    resource.kind === "organization"
      ? resource.id !== context.organizationId
      : workspaceParent(resource.id) !== context.organizationId
  )
    return result("deny", "resource_mismatch");
  if (actor && typeof actor === "object" && "kind" in actor && actor.kind === "integration") {
    const scope = context.integration;
    const candidate = actor as import("./policy-permits").IntegrationActor;
    return scope &&
      context.workspaceActive &&
      resource.kind === "workspace" &&
      Object.keys(candidate).every((key) =>
        ["kind", "provider", "repository", "workspaceId", "generation"].includes(key),
      ) &&
      Number.isSafeInteger(candidate.generation) &&
      candidate.generation > 0 &&
      candidate.provider === "github" &&
      candidate.repository === scope.repository &&
      candidate.workspaceId === scope.workspaceId &&
      candidate.generation === scope.generation &&
      resource.id === scope.workspaceId &&
      resource.channel === scope.repository &&
      action === "task.update" &&
      ["github.mirror", "github.code", "github.coordination"].includes(resource.operation ?? "") &&
      typeof resource.targetId === "string" &&
      resource.targetId.length > 0
      ? result("allow", "integration_mirror_only")
      : result("deny", "integration_scope_denied");
  }
  // Host control/config is human-only. In particular, a delegable read grant
  // cannot expose reservation descriptors through the execution fast return.
  if (resource.operation?.startsWith("host.") && !validPerson(actor)) return result("deny", "host_person_required");
  const verified = context.verifiedExecution;
  if (verified && actor && typeof actor === "object" && "kind" in actor && actor.kind === "execution") {
    const a = actor as VerifiedExecution;
    const facts = context.executionAuthority;
    const now = context.now ?? Date.now();
    const actions =
      facts &&
      Number.isFinite(now) &&
      Number.isFinite(facts.credentialExpiresAt) &&
      facts.credentialExpiresAt > now &&
      facts.state.organization.id === context.organizationId &&
      facts.state.organization.policyRevision === context.policyRevision &&
      facts.execution.id === verified.executionId &&
      facts.principal.id === verified.principalId &&
      facts.execution.workspaceId === verified.workspaceId
        ? effectiveActions(
            facts.state,
            facts.principal,
            facts.grant,
            facts.organizationCeiling,
            facts.workspacePolicy,
            now,
            facts.execution,
            facts.constraints,
          )
        : [];
    return a.executionId === verified.executionId &&
      a.principalId === verified.principalId &&
      a.workspaceId === verified.workspaceId &&
      resource.kind === "workspace" &&
      resource.id === verified.workspaceId &&
      context.workspaceActive &&
      DELEGABLE_ACTIONS.includes(action) &&
      verified.actions.includes(action) &&
      (!context.managedPolicy ||
        (workspaceParent(verified.executionId) === context.organizationId &&
          workspaceParent(verified.principalId) === context.organizationId &&
          actions.includes(action)))
      ? result("allow", "scoped_execution")
      : result("deny", "execution_scope_denied");
  }
  if (!validPerson(actor)) return result("deny", "authority_unavailable_or_actor_invalid");
  const org = context.organizationMembership;
  if (
    !org ||
    org.personId !== actor.personId ||
    org.status !== "active" ||
    !["owner", "admin", "member"].includes(org.role)
  )
    return result("deny", "membership_required");
  const admin = org.role === "owner" || org.role === "admin";
  if (resource.kind === "organization") {
    if (
      context.identityPolicy &&
      context.metadataOnly &&
      action === "agent.view" &&
      resource.ownerPersonId === actor.personId
    )
      return result("allow", "owned_principal_metadata");
    return admin &&
      (["organization.manage", "organization.member.manage", "workspace.create"].includes(action) ||
        (context.identityPolicy && ["agent.register", "agent.view"].includes(action)))
      ? result("allow", "organization_administrator")
      : result("deny", "action_denied");
  }
  if (!context.workspaceActive) return result("deny", "workspace_inactive");
  const isHostOperation = resource.operation?.startsWith("host.") === true;
  const isHostControl = /^host\.(spawn|stop|pause|resume):/.test(resource.operation ?? "");
  const isHostConfig = /^host\.(register|remove|allow):/.test(resource.operation ?? "");
  const isControlEffect =
    isHostControl ||
    resource.operation === "terminal.input" ||
    resource.operation === "agent.approval.deny" ||
    resource.operation === "approval.control";
  const isHistoryRead =
    action === "channel.history.read" && Boolean(resource.ownerPersonId && resource.ownerPersonId !== actor.personId);
  const requiresTargetOwnerConsent =
    (PRIVATE_ACTIONS.includes(action) || isControlEffect || isHistoryRead) &&
    Boolean(resource.ownerPersonId && resource.ownerPersonId !== actor.personId);

  if (
    admin &&
    resource.operation !== "consent.issue" &&
    !isHostOperation &&
    !requiresTargetOwnerConsent &&
    (["workspace.manage", "workspace.member.manage"].includes(action) ||
      (context.identityPolicy && ["agent.register", "agent.grant.manage", "agent.execution.revoke"].includes(action)) ||
      (action === "workspace.read" && context.metadataOnly))
  )
    return result("allow", "workspace_administration");
  const member = context.workspaceMembership;
  if (
    !member ||
    member.personId !== actor.personId ||
    member.workspaceId !== resource.id ||
    member.status !== "active" ||
    !["manager", "contributor", "viewer"].includes(member.role)
  )
    return result("deny", "workspace_membership_required");
  if (context.managedPolicy) {
    if (isHostOperation) {
      const operation = resource.operation ?? "";
      const expectedAction =
        operation === "host.list" ||
        ["host.spawn.status", "host.spawn.descriptor", "host.spawn.cancel"].includes(operation)
          ? "workspace.read"
          : isHostConfig
            ? "workspace.manage"
            : operation === "host.spawn.reserve" || /^host\.(spawn|resume):/.test(operation)
              ? "agent.execution.start"
              : /^host\.(stop|pause):/.test(operation)
                ? "agent.execution.revoke"
                : null;
      if (!expectedAction || expectedAction !== action) return result("deny", "host_operation_denied");
    }
    if (isHostOperation && resource.operation !== "host.list") {
      const host = context.hostAuthority;
      if (!host || !resource.hostId || resource.hostId !== host.hostId || resource.ownerPersonId !== host.ownerPersonId)
        return result("deny", "host_authority_required");
      if (isHostConfig && host.ownerPersonId !== actor.personId) return result("deny", "host_owner_required");
      if (host.bootstrap && !resource.operation?.startsWith("host.register:"))
        return result("deny", "host_enrollment_required");
      if (["host.spawn.status", "host.spawn.descriptor", "host.spawn.cancel"].includes(resource.operation ?? "")) {
        const reservation = host.reservation;
        if (
          !reservation ||
          resource.targetId !== reservation.reservationId ||
          (actor.personId !== host.ownerPersonId &&
            (resource.operation === "host.spawn.descriptor" || actor.personId !== reservation.requesterPersonId))
        )
          return result("deny", "spawn_participant_required");
      }
      if (resource.operation?.startsWith("host.spawn:")) {
        const reservation = host.reservation;
        if (
          !reservation ||
          resource.targetId !== reservation.reservationId ||
          actor.personId !== reservation.requesterPersonId ||
          resource.operation !== `host.spawn:${reservation.reservationId}:${reservation.fingerprint}`
        )
          return result("deny", "spawn_reservation_required");
      }
    }
    if (resource.operation === "consent.issue") {
      const issuance = context.consentIssuance;
      return action === "workspace.read" &&
        issuance &&
        ["terminal_control", "channel.history.read", ...PRIVATE_ACTIONS].includes(issuance.kind) &&
        issuance.hostOwnerPersonId === actor.personId &&
        issuance.targetId === resource.targetId &&
        issuance.targetOwnerPersonId === resource.ownerPersonId &&
        issuance.hostId &&
        issuance.hostId === resource.hostId
        ? result("allow", "enrolled_host_owner_consent")
        : result("deny", "host_owner_required");
    }
    if (PRIVATE_ACTIONS.includes(action) || isControlEffect || isHistoryRead) {
      if (
        member.role === "viewer" &&
        (isControlEffect || ["agent.directive.send", "agent.handoff.cross_owner"].includes(action))
      )
        return result("deny", "viewer_read_only");
      const owner = resource.ownerPersonId;
      const consent = context.consent;
      const requiredConsentAction = isControlEffect
        ? "terminal_control"
        : isHistoryRead
          ? "channel.history.read"
          : action;
      const isScopedHostConsent = isControlEffect || isHistoryRead;
      const hostMatches = isScopedHostConsent
        ? Boolean(consent?.hostId && resource.hostId && consent.hostId === resource.hostId)
        : (!consent?.hostId && !resource.hostId) || consent?.hostId === resource.hostId;
      const authorized =
        owner &&
        resource.targetId &&
        (owner === actor.personId ||
          (consent?.ownerPersonId === owner &&
            consent.personId === actor.personId &&
            consent.workspaceId === resource.id &&
            consent.targetId === resource.targetId &&
            consent.action === requiredConsentAction &&
            (resource.operation?.startsWith("host.spawn:")
              ? Boolean(
                  context.hostAuthority?.reservation &&
                    consent.operation === "host.spawn" &&
                    consent.fingerprint === context.hostAuthority.reservation.fingerprint &&
                    consent.targetExecutionId === context.hostAuthority.reservation.reservedExecutionId &&
                    consent.enrollmentIntentId === context.hostAuthority.reservation.enrollmentIntentId &&
                    consent.targetOwnerPersonId === owner,
                )
              : consent.operation !== "host.spawn") &&
            hostMatches &&
            consent.expiresAt > (context.now ?? Date.now())));
      if (!authorized) return result("deny", "owner_consent_required");
      // Private actions have a separate owner/consent permission model and are
      // intentionally absent from role action sets. Host control must ALSO pass
      // the role action check below (START remains manager-only).
      if (!isHostControl) return result("allow", "owner_or_consent");
    }
    const actions =
      member.role === "manager"
        ? MANAGER_ACTIONS
        : member.role === "contributor"
          ? CONTRIBUTOR_ACTIONS
          : member.role === "viewer"
            ? VIEW_ACTIONS
            : [];
    return actions.includes(action) ? result("allow", "explicit_membership") : result("deny", "action_denied");
  }
  if (
    (action === "workspace.read" || (context.identityPolicy && action === "agent.view")) &&
    ["manager", "contributor", "viewer"].includes(member.role)
  )
    return result("allow", "explicit_membership");
  return member.role === "manager" &&
    (["workspace.manage", "workspace.member.manage"].includes(action) ||
      (context.identityPolicy &&
        ["agent.register", "agent.grant.manage", "agent.execution.start", "agent.execution.revoke"].includes(action)))
    ? result("allow", "workspace_manager")
    : result("deny", "action_denied");
}
