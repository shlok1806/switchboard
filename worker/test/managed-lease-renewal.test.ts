// B4a-1: stream eligibility leases are renewed by fresh Organization decisions from a non-secret
// subject reference, never revived after expiry, and reclaimed when they lapse or are refused.
// Renewal is held to every check a presented credential gets except the secret itself: a
// rotated, revoked or ungranted execution, an expired session, or a tampered reference is refused.
import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { IdentityCommand } from "../../shared/src/m1";
import { LocalMutationPermits } from "../src/policy-permits";
import { LEASE_RENEW_AHEAD_MS, type LeaseSubject, leaseReplaces, type StreamLease } from "../src/stream-lease";
import { linkedBinding } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";
import { pushesLanded } from "./managed-stream-cases";

beforeEach(reset);

const SUBSCRIBE = [
  "workspace.read",
  "task.read",
  "channel.history.read",
  "channel.update.read",
  "agent.view",
  "channel.update.write",
  "channel.subscribe",
];

type Fixture = Awaited<ReturnType<typeof queryExecutionFixture>>;

async function command(f: Fixture, c: IdentityCommand) {
  const result = await f.org.mutateIdentity({
    actor: f.actor,
    command: c,
    key: crypto.randomUUID(),
    requestId: "lease-renewal",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`fixture command ${c.kind} denied: ${result.reason}`);
  return result;
}

async function subscribed() {
  const f = await queryExecutionFixture();
  await command(f, { kind: "identity.policy", actions: SUBSCRIBE });
  await command(f, { kind: "identity.policy", workspaceId: f.workspaceId, actions: SUBSCRIBE });
  await command(f, {
    kind: "grant.put",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    actions: SUBSCRIBE,
    constraints: {},
    expiresAt: Date.now() + 600_000,
  });
  // A push that lands later closes the sockets these tests accept.
  await pushesLanded(f);
  return f;
}

const resource = (f: Fixture) => ({
  kind: "workspace" as const,
  organizationId: f.organizationId,
  id: f.workspaceId,
  channel: f.repo,
  operation: "stream.subscribe",
  targetId: "stream",
});

async function issue(f: Fixture, as: "execution" | "person" = "execution", sessionExpiresAt = Date.now() + 60_000) {
  const result = await f.org.issueChannelLease({
    actor: as === "execution" ? { token: f.credential } : f.actor,
    ...(as === "person" ? { credentialExpiresAt: sessionExpiresAt } : {}),
    action: "channel.subscribe",
    generation: 1,
    requestId: "issue",
    resource: resource(f),
  });
  if (!result.ok || !("subject" in result)) throw new Error(`lease denied: ${JSON.stringify(result)}`);
  return { lease: result.value as StreamLease, subject: result.subject as LeaseSubject };
}

const renew = (f: Fixture, subject: unknown) =>
  f.org.renewChannelLease({
    subject: subject as LeaseSubject,
    action: "channel.subscribe",
    generation: 1,
    requestId: "renew",
    resource: resource(f),
  });

describe("lease renewal at the Organization", () => {
  it("renews an execution's lease by reference, with a fresh bounded deadline and no secret", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    expect(subject).toMatchObject({ kind: "execution", executionId: f.executionId, credentialGeneration: 1 });
    expect(JSON.stringify(subject)).not.toContain(f.credential.split(".")[3]);
    const before = Date.now();
    const renewed = await renew(f, subject);
    expect(renewed.ok).toBe(true);
    if (!renewed.ok) return;
    expect(Object.keys(renewed.value).sort()).toEqual(["generation", "leaseExpiresAt", "policyRevision", "workspace"]);
    expect(renewed.value.leaseExpiresAt).toBeLessThanOrEqual(Date.now() + 5000);
    expect(renewed.value.leaseExpiresAt).toBeGreaterThan(before);
    expect(renewed.value.policyRevision).toBe(lease.policyRevision);
  });

  it.each([
    ["the credential rotates", "rotate"],
    ["the execution is revoked", "revoke"],
    ["the grant is revoked", "grant"],
  ] as const)("refuses renewal once %s", async (_label, change) => {
    const f = await subscribed();
    const { subject } = await issue(f);
    if (change === "rotate")
      await command(f, { kind: "execution.rotate", executionId: f.executionId, expectedGeneration: 1 });
    if (change === "revoke") await command(f, { kind: "execution.revoke", executionId: f.executionId });
    if (change === "grant")
      await command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId });
    const renewed = await renew(f, subject);
    expect(renewed.ok).toBe(false);
    expect(renewed).not.toHaveProperty("value");
  });

  it.each([
    ["a later credential generation", (s: LeaseSubject) => ({ ...s, credentialGeneration: 2 })],
    [
      "another execution",
      (s: LeaseSubject) => ({ ...s, executionId: `${s.kind === "execution" ? s.executionId : ""}x` }),
    ],
    ["an unknown credential", (s: LeaseSubject) => ({ ...s, credentialId: crypto.randomUUID() })],
    ["a token beside the reference", (s: LeaseSubject) => ({ ...s, token: "m1.forged" })],
    ["no reference at all", () => undefined],
  ])("refuses a tampered reference: %s", async (_label, tamper) => {
    const f = await subscribed();
    const { subject } = await issue(f);
    expect((await renew(f, tamper(subject))).ok).toBe(false);
  });

  it("renews a Person's lease only within their session, and caps it there", async () => {
    const f = await subscribed();
    const sessionExpiresAt = Date.now() + 3000;
    const { subject } = await issue(f, "person", sessionExpiresAt);
    expect(subject).toEqual({
      kind: "person",
      personId: f.actor.personId,
      githubId: f.actor.githubId,
      sessionExpiresAt,
    });
    const renewed = await renew(f, subject);
    expect(renewed.ok).toBe(true);
    if (renewed.ok) expect(renewed.value.leaseExpiresAt).toBeLessThanOrEqual(sessionExpiresAt);
    expect((await renew(f, { ...subject, sessionExpiresAt: Date.now() - 1 })).ok).toBe(false);
  });

  it("refuses renewal for a different operation, target or binding generation", async () => {
    const f = await subscribed();
    const { subject } = await issue(f);
    for (const changed of [
      { resource: { ...resource(f), operation: "agent.summary" } },
      { resource: { ...resource(f), targetId: "agents" } },
      { action: "channel.update.read" },
      { generation: 2 },
    ]) {
      const result = await f.org.renewChannelLease({
        subject,
        action: "channel.subscribe",
        generation: 1,
        requestId: "renew",
        resource: resource(f),
        ...changed,
      });
      expect(result.ok).toBe(false);
    }
  });
});

describe("a renewed lease replaces a held one only while both are current", () => {
  const held = { workspace: linkedBinding.workspace as string, generation: 1, policyRevision: 3, leaseExpiresAt: 5000 };
  it("never revives an expired lease, never steps back in policy and never outruns a fence", () => {
    const renewed = { ...held, leaseExpiresAt: 9000 };
    expect(leaseReplaces(held, renewed, linkedBinding, 3, 4000)).toBe(true);
    expect(leaseReplaces(held, renewed, linkedBinding, 3, 5000)).toBe(false);
    expect(leaseReplaces(held, { ...renewed, policyRevision: 2 }, linkedBinding, 2, 4000)).toBe(false);
    expect(leaseReplaces(held, renewed, linkedBinding, 4, 4000)).toBe(false);
    expect(leaseReplaces(held, { ...renewed, generation: 2 }, linkedBinding, 3, 4000)).toBe(false);
    expect(leaseReplaces(held, { ...renewed, workspace: "foreign" }, linkedBinding, 3, 4000)).toBe(false);
  });
});

describe("the Channel's renewal job, run by its alarm", () => {
  type Channel = { alarm(): Promise<void> };
  /** Accepts a real socket holding `lease`, as admission (B4a-2) will. */
  function admit(state: DurableObjectState, f: Fixture, lease: StreamLease, subject: LeaseSubject) {
    const pair = new WebSocketPair();
    const server = Object.values(pair)[1] as WebSocket;
    state.acceptWebSocket(server, ["alice", "binding:1"]);
    server.serializeAttachment({ managedLease: lease, managedSubject: subject, managedChannel: f.repo });
    return server;
  }
  const held = (ws: WebSocket) => (ws.deserializeAttachment() as { managedLease?: StreamLease } | null)?.managedLease;
  /** The job runs only from the alarm: due now, then the alarm fires. */
  async function runJob(object: unknown, state: DurableObjectState) {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO alarm_deadlines (job, at) VALUES ('stream-leases', ?)",
      Date.now() - 1,
    );
    await (object as Channel).alarm();
  }
  const nextRun = (state: DurableObjectState) =>
    state.storage.sql.exec<{ at: number }>("SELECT at FROM alarm_deadlines WHERE job='stream-leases'").toArray()[0]?.at;
  /** A lease inside the renewal window, as a woken Channel would find it. */
  const nearing = (lease: StreamLease) => ({ ...lease, leaseExpiresAt: Date.now() + LEASE_RENEW_AHEAD_MS - 500 });

  it("renews a lease nearing expiry from the socket's attachment alone, and schedules the next run", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    await runInDurableObject(f.channel, async (object, state) => {
      const seeded = nearing(lease);
      const server = admit(state, f, seeded, subject);
      await runJob(object, state);
      const after = held(server);
      expect(after?.leaseExpiresAt).toBeGreaterThan(seeded.leaseExpiresAt);
      expect(after?.policyRevision).toBe(lease.policyRevision);
      expect(nextRun(state)).toBeGreaterThan(Date.now());
      expect(nextRun(state)).toBeLessThan(after?.leaseExpiresAt ?? 0);
    });
  });

  it("reclaims an expired lease without asking the authority to revive it", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    await runInDurableObject(f.channel, async (object, state) => {
      const server = admit(state, f, { ...lease, leaseExpiresAt: Date.now() - 1 }, subject);
      await runJob(object, state);
      expect(held(server)).toBeUndefined();
      expect(server.readyState).not.toBe(WebSocket.READY_STATE_OPEN);
    });
  });

  it("reclaims the socket when the authority refuses renewal", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    await command(f, { kind: "execution.revoke", executionId: f.executionId });
    await runInDurableObject(f.channel, async (object, state) => {
      const server = admit(state, f, nearing(lease), subject);
      await runJob(object, state);
      expect(held(server)).toBeUndefined();
      expect(server.readyState).not.toBe(WebSocket.READY_STATE_OPEN);
    });
  });

  it("does not apply a renewal whose reply lands after an invalidation fence", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    await runInDurableObject(f.channel, async (object, state) => {
      const seeded = nearing(lease);
      const server = admit(state, f, seeded, subject);
      const real = env.ORGANIZATION.getByName(f.organizationId);
      let asked = 0;
      const original = (object as unknown as { env: Env }).env;
      Object.assign(object, {
        env: {
          ...original,
          ORGANIZATION: {
            getByName: () => ({
              renewChannelLease: async (input: Parameters<typeof real.renewChannelLease>[0]) => {
                asked++;
                const reply = await real.renewChannelLease(input);
                // The fence arrives while the reply is in flight.
                new LocalMutationPermits(state.storage.sql).observeRevision(f.workspaceId, lease.policyRevision + 1);
                return reply;
              },
            }),
          },
        },
      });
      try {
        await runJob(object, state);
      } finally {
        Object.assign(object, { env: original });
      }
      expect(asked).toBe(1);
      expect(held(server)).toEqual(seeded);
    });
  });

  it("reclaims at renewal when the revocation push to this Channel was lost", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    // A second Channel object holding a socket for the same linked Workspace: the Organization's
    // push goes to the linked Channel only, so here it is lost.
    const elsewhere = env.CHANNEL.getByName(`lost-push/${crypto.randomUUID()}`);
    await runInDurableObject(elsewhere, (object) => {
      Object.assign(object, {
        binding: { version: 1, generation: 1, workspace: f.workspaceId, operation: "binding", state: "linked" },
      });
    });
    await command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId });
    await runInDurableObject(elsewhere, async (object, state) => {
      expect(new LocalMutationPermits(state.storage.sql).revisionFloor(f.workspaceId)).toBeLessThan(
        lease.policyRevision + 1,
      );
      const server = admit(state, f, nearing(lease), subject);
      await runJob(object, state);
      expect(held(server)).toBeUndefined();
      expect(server.readyState).not.toBe(WebSocket.READY_STATE_OPEN);
    });
  });

  it("stops renewing a lease its session caps, and reclaims it at that deadline", async () => {
    const f = await subscribed();
    const sessionExpiresAt = Date.now() + LEASE_RENEW_AHEAD_MS - 500;
    const { lease, subject } = await issue(f, "person", sessionExpiresAt);
    expect(lease.leaseExpiresAt).toBe(sessionExpiresAt);
    await runInDurableObject(f.channel, async (object, state) => {
      const server = admit(state, f, lease, subject);
      await runJob(object, state);
      expect(held(server)).toEqual(lease);
      expect((server.deserializeAttachment() as { managedCapped?: number }).managedCapped).toBe(sessionExpiresAt);
      // No further renewal: the next run is the reclaim at the deadline.
      expect(nextRun(state)).toBe(sessionExpiresAt);
    });
  });

  it("leaves legacy and unadmitted sockets alone", async () => {
    const f = await subscribed();
    await runInDurableObject(f.channel, async (object, state) => {
      const pair = new WebSocketPair();
      const server = Object.values(pair)[1] as WebSocket;
      state.acceptWebSocket(server, ["alice"]);
      server.serializeAttachment({ checkedAt: 1 });
      await runJob(object, state);
      expect(server.readyState).toBe(WebSocket.READY_STATE_OPEN);
      expect(server.deserializeAttachment()).toEqual({ checkedAt: 1 });
      expect(nextRun(state)).toBeUndefined();
    });
  });
});

describe("revocation reaches live streams within two seconds of commit", () => {
  it("fences the Channel, kills held leases and closes the socket, measured from the commit", async () => {
    const f = await subscribed();
    const { lease, subject } = await issue(f);
    let server!: WebSocket;
    await runInDurableObject(f.channel, (_object, state) => {
      const pair = new WebSocketPair();
      server = Object.values(pair)[1] as WebSocket;
      state.acceptWebSocket(server, ["alice", "binding:1"]);
      server.serializeAttachment({ managedLease: lease, managedSubject: subject, managedChannel: f.repo });
    });
    const committed = Date.now();
    const revoked = await command(f, { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId });
    const revision = revoked.policyRevision;
    let fencedAt = 0;
    while (Date.now() - committed < 3000) {
      const floor = await runInDurableObject(f.channel, (_object, state) =>
        new LocalMutationPermits(state.storage.sql).revisionFloor(f.workspaceId),
      );
      if (floor >= revision) {
        fencedAt = Date.now();
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(fencedAt).toBeGreaterThan(0);
    expect(fencedAt - committed).toBeLessThanOrEqual(2000);
    await runInDurableObject(f.channel, (_object, state) => {
      const floor = new LocalMutationPermits(state.storage.sql).revisionFloor(f.workspaceId);
      // The lease issued before the revocation is dead at once, long before its own deadline.
      expect(lease.leaseExpiresAt).toBeGreaterThan(Date.now());
      expect(lease.policyRevision).toBeLessThan(floor);
      expect(state.getWebSockets().filter((ws) => ws.readyState === WebSocket.READY_STATE_OPEN)).toEqual([]);
    });
  });
});
