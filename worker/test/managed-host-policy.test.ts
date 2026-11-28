import { describe, expect, it } from "vitest";
import type { PersonActor, PolicyResource } from "../../shared/src/m1";
import { decide, type PolicyContext } from "../src/policy";

const organizationId = "11111111-1111-4111-8111-111111111111";
const personId = "22222222-2222-4222-8222-222222222222";
const ownerId = "33333333-3333-4333-8333-333333333333";
const workspaceId = `${organizationId}:44444444-4444-4444-8444-444444444444`;
const actor: PersonActor = { kind: "person", personId, githubId: "123" };
function fixture() {
  const resource: PolicyResource = {
    kind: "workspace",
    id: workspaceId,
    organizationId,
    hostId: "owner/host",
    targetId: "reservation",
    ownerPersonId: ownerId,
    operation: `host.spawn:reservation:${"a".repeat(64)}`,
  };
  const context: PolicyContext = {
    available: true,
    managedPolicy: true,
    identityPolicy: true,
    organizationId,
    policyRevision: 1,
    workspaceActive: true,
    now: 1000,
    consent: {
      ownerPersonId: ownerId,
      personId,
      workspaceId,
      targetId: "reservation",
      action: "terminal_control",
      hostId: "owner/host",
      targetOwnerPersonId: ownerId,
      enrollmentIntentId: "enrollment",
      targetExecutionId: "reserved-execution",
      operation: "host.spawn",
      fingerprint: "a".repeat(64),
      expiresAt: 2000,
    },
    organizationMembership: { personId, role: "member", status: "active", grantedBy: personId, grantedAt: 0 },
    workspaceMembership: {
      personId,
      workspaceId,
      role: "manager",
      status: "active",
      grantedBy: personId,
      grantedAt: 0,
      reason: "fixture",
    },
    hostAuthority: {
      hostId: "owner/host",
      ownerPersonId: ownerId,
      reservation: {
        reservationId: "reservation",
        requesterPersonId: personId,
        reservedExecutionId: "reserved-execution",
        fingerprint: "a".repeat(64),
        enrollmentIntentId: "enrollment",
      },
    },
  };
  return { resource, context };
}

describe("Host policy foundation (not route admission)", () => {
  it("requires START role as well as exact reservation consent even for admins", () => {
    const { resource, context } = fixture();
    expect(decide(actor, "agent.execution.start", resource, context).decision).toBe("allow");
    for (const role of ["contributor", "viewer"] as const) {
      const denied = structuredClone(context);
      if (denied.workspaceMembership) denied.workspaceMembership.role = role;
      expect(decide(actor, "agent.execution.start", resource, denied).decision).toBe("deny");
    }
    const admin = structuredClone(context);
    if (admin.organizationMembership) admin.organizationMembership.role = "admin";
    delete admin.consent;
    expect(decide(actor, "agent.execution.start", resource, admin).decision).toBe("deny");
  });

  it("rejects every substituted consent binding and does not reuse spawn consent for control", () => {
    const { resource, context } = fixture();
    for (const change of [
      { operation: undefined },
      { fingerprint: "b".repeat(64) },
      { targetId: "other" },
      { targetExecutionId: "other" },
      { enrollmentIntentId: "other" },
      { hostId: "other" },
      { ownerPersonId: personId },
      { targetOwnerPersonId: personId },
      { personId: ownerId },
      { expiresAt: 1000 },
      { action: "agent.private_screen.read" },
    ]) {
      const denied = structuredClone(context);
      if (denied.consent) Object.assign(denied.consent, change);
      expect(decide(actor, "agent.execution.start", resource, denied).decision).toBe("deny");
    }
    for (const operation of [
      "terminal.input",
      "agent.approval.deny",
      "host.stop:reserved-execution",
      "host.pause:reserved-execution",
      "host.resume:reserved-execution",
    ]) {
      expect(decide(actor, "agent.execution.revoke", { ...resource, operation }, context).decision).toBe("deny");
    }
  });

  it("limits reservation status/cancel to participants and descriptor to the owner", () => {
    const { resource, context } = fixture();
    for (const operation of ["host.spawn.status", "host.spawn.cancel"]) {
      expect(decide(actor, "workspace.read", { ...resource, operation }, context).decision).toBe("allow");
    }
    expect(decide(actor, "workspace.read", { ...resource, operation: "host.spawn.descriptor" }, context).decision).toBe(
      "deny",
    );
    const foreign = structuredClone(context);
    if (foreign.organizationMembership) foreign.organizationMembership.role = "admin";
    if (foreign.hostAuthority?.reservation) foreign.hostAuthority.reservation.requesterPersonId = ownerId;
    expect(decide(actor, "workspace.read", { ...resource, operation: "host.spawn.status" }, foreign).decision).toBe(
      "deny",
    );
    expect(
      decide(actor, "workspace.read", { ...resource, operation: "host.spawn.status", targetId: "other" }, context)
        .decision,
    ).toBe("deny");
  });

  it("requires immutable owner facts for configuration and denies advisory-only removal", () => {
    const { resource, context } = fixture();
    for (const operation of ["host.register:owner/host:hash", "host.remove:owner/host", "host.allow:owner/host:hash"]) {
      expect(decide(actor, "workspace.manage", { ...resource, operation }, context).decision).toBe("deny");
      const own = structuredClone(context);
      if (own.hostAuthority) own.hostAuthority.ownerPersonId = personId;
      expect(decide(actor, "workspace.manage", { ...resource, ownerPersonId: personId, operation }, own).decision).toBe(
        "allow",
      );
      delete own.hostAuthority;
      expect(decide(actor, "workspace.manage", { ...resource, ownerPersonId: personId, operation }, own).decision).toBe(
        "deny",
      );
    }
    const bootstrap = structuredClone(context);
    if (bootstrap.hostAuthority) {
      bootstrap.hostAuthority.ownerPersonId = personId;
      bootstrap.hostAuthority.bootstrap = true;
    }
    expect(
      decide(
        actor,
        "workspace.manage",
        { ...resource, ownerPersonId: personId, operation: "host.remove:owner/host" },
        bootstrap,
      ).decision,
    ).toBe("deny");
  });
});
