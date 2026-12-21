import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { denyB2 } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

import { streamLeaseCurrent } from "../src/stream-lease";
import { bareChannel, invoke, legacyBinding, linkedBinding, managedAuthorityFixture } from "./managed-helpers";

async function subscribedExecution() {
  const f = await queryExecutionFixture();
  const actions = [
    "workspace.read",
    "task.read",
    "channel.history.read",
    "channel.update.read",
    "agent.view",
    "channel.update.write",
    "channel.subscribe",
  ];
  const commands: import("../../shared/src/m1").IdentityCommand[] = [
    { kind: "identity.policy", actions },
    { kind: "identity.policy", workspaceId: f.workspaceId, actions },
    {
      kind: "grant.put",
      principalId: f.principalId,
      workspaceId: f.workspaceId,
      actions,
      constraints: {},
      expiresAt: Date.now() + 600000,
    },
  ];
  for (const command of commands) {
    const result = await f.org.mutateIdentity({
      actor: f.actor,
      command,
      key: crypto.randomUUID(),
      requestId: "subscribe-fixture",
      expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
    });
    if (!result.ok) throw new Error("subscription fixture denied");
  }
  return f;
}

describe("managed stream authority protocol", () => {
  it("issues absolute eligibility through the Organization handler capped by session expiry", async () => {
    const f = await managedAuthorityFixture();
    const now = Date.now();
    const expiry = now + 1000;
    const result = await f.org.issueChannelLease({
      actor: f.actor,
      credentialExpiresAt: expiry,
      action: "channel.subscribe",
      generation: 1,
      requestId: "lease",
      resource: {
        kind: "workspace",
        organizationId: f.organizationId,
        id: f.workspaceId,
        channel: f.repo,
        operation: "stream.subscribe",
        targetId: "stream",
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !("leaseExpiresAt" in result.value)) throw new Error("missing lease");
    expect(result.value.leaseExpiresAt).toBeLessThanOrEqual(expiry);
    expect(result.value.leaseExpiresAt).toBeLessThanOrEqual(now + 5000);
    expect(result.value.leaseExpiresAt).toBeGreaterThan(now);
    expect(Object.keys(result.value).sort()).toEqual(["generation", "leaseExpiresAt", "policyRevision", "workspace"]);
  });

  it.each([
    "nonmember",
    "foreign-org",
    "foreign-workspace",
    "generation",
    "expired-session",
    "missing-expiry",
    "write-action",
  ])("denies %s through the authority handler without issuing a lease", async (kind) => {
    const f = await managedAuthorityFixture();
    const result = await f.org.issueChannelLease({
      actor: kind === "nonmember" ? { kind: "person", personId: "unknown", githubId: "unknown" } : f.actor,
      ...(kind === "missing-expiry"
        ? {}
        : { credentialExpiresAt: Date.now() + (kind === "expired-session" ? -1 : 60_000) }),
      action: kind === "write-action" ? "channel.update.write" : "channel.subscribe",
      generation: kind === "generation" ? 2 : 1,
      requestId: "deny-lease",
      resource: {
        kind: "workspace",
        organizationId: kind === "foreign-org" ? "foreign" : f.organizationId,
        id: kind === "foreign-workspace" ? `${f.organizationId}:foreign` : f.workspaceId,
        channel: f.repo,
        operation: "stream.subscribe",
        targetId: "stream",
      },
    });
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("value.leaseExpiresAt");
  });

  it.each(["revoked_execution", "expired_execution", "insufficient_scope"])(
    "does not issue eligibility for %s credentials",
    async (denial) => {
      const f = await subscribedExecution();
      const input = {
        actor: { token: f.credential },
        action: "channel.subscribe",
        generation: 1,
        requestId: "execution-eligibility",
        resource: {
          kind: "workspace" as const,
          organizationId: f.organizationId,
          id: f.workspaceId,
          channel: f.repo,
          operation: "stream.subscribe",
          targetId: "stream",
        },
      };
      expect((await f.org.issueChannelLease(input)).ok).toBe(true);
      await denyB2(f, denial);
      const result = await f.org.issueChannelLease({
        actor: { token: f.credential },
        action: "channel.subscribe",
        generation: 1,
        requestId: "denied-execution",
        resource: {
          kind: "workspace",
          organizationId: f.organizationId,
          id: f.workspaceId,
          channel: f.repo,
          operation: "stream.subscribe",
          targetId: "stream",
        },
      });
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty("value.leaseExpiresAt");
    },
  );

  it("drops exactly at expiry and rejects stale revision, generation and Workspace", () => {
    const lease = { workspace: linkedBinding.workspace, generation: 1, policyRevision: 2, leaseExpiresAt: 5000 };
    expect(streamLeaseCurrent(lease, linkedBinding, 2, 4999)).toBe(true);
    expect(streamLeaseCurrent(lease, linkedBinding, 2, 5000)).toBe(false);
    expect(streamLeaseCurrent(lease, linkedBinding, 3, 4999)).toBe(false);
    expect(streamLeaseCurrent(lease, { ...linkedBinding, generation: 2 }, 2, 4999)).toBe(false);
    expect(streamLeaseCurrent(lease, { ...linkedBinding, workspace: "foreign" }, 2, 4999)).toBe(false);
    expect(streamLeaseCurrent(undefined, linkedBinding, 2, 4999)).toBe(false);
    expect(streamLeaseCurrent(lease, legacyBinding, 2, 4999)).toBe(false);
  });

  it("drops managed callback sends before serialization while admission remains closed", () => {
    const message = {
      get type(): never {
        throw new Error("must not serialize");
      },
    };
    expect(invoke(bareChannel(), "send", {}, message)).toBe(false);
  });

  it("keeps generation-zero legacy callback delivery synchronous without storage or attachments", () => {
    const frames: string[] = [];
    expect(
      invoke(bareChannel(legacyBinding), "send", { send: (frame: string) => frames.push(frame) }, { type: "test" }),
    ).toBe(true);
    expect(frames).toEqual(['{"type":"test"}']);
  });
});
