import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ChannelAuthorization } from "../src/organization";
import type { StoredSpawnReservation } from "../src/spawn-reservations";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);
async function fixture(foreign = false) {
  const f = await verifiedRegistrationFixture();
  if (foreign)
    await runInDurableObject(f.org, (_object, state) => {
      const aggregate = JSON.parse(
        state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
      );
      aggregate.members[f.recipient.personId].role = "admin";
      aggregate.workspaceMembers[f.workspaceId][f.recipient.personId].role = "manager";
      state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
    });
  const input: ChannelAuthorization = {
    actor: foreign ? f.recipient : f.actor,
    action: "agent.execution.start",
    generation: 1,
    credentialExpiresAt: Date.now() + 300000,
    requestId: "reserve",
    resource: {
      kind: "workspace",
      organizationId: f.organizationId,
      id: f.workspaceId,
      channel: f.repo,
      hostId: f.hostId,
      ownerPersonId: f.actor.personId,
      targetId: f.hostId,
      operation: "host.spawn.reserve",
    },
  };
  const body = {
    host: f.hostId,
    cli: "claude-code",
    cwd: "/repo/",
    targetPrincipalId: f.principalId,
    brief: " exact private brief ",
    model: "model-a",
  };
  const snapshot = async () => ({
    channel: await runInDurableObject(f.channel, (_object, state) =>
      Object.fromEntries(
        ["agents", "persons", "tasks", "events", "host_spawns", "host_resumes"].map((table) => [
          table,
          state.storage.sql.exec(`SELECT * FROM ${table}`).toArray(),
        ]),
      ),
    ),
    org: await runInDurableObject(f.org, (_object, state) =>
      Object.fromEntries(
        ["executions", "execution_credentials", "host_enrollments", "host_enrollment_owners"].map((table) => [
          table,
          state.storage.sql.exec(`SELECT * FROM ${table}`).toArray(),
        ]),
      ),
    ),
  });
  const record = (id: string) =>
    runInDurableObject(f.org, (_object, state) => {
      const row = state.storage.sql
        .exec<{ identity: string; state: string }>("SELECT identity,state FROM spawn_reservations WHERE id=?", id)
        .one();
      return { identity: JSON.parse(row.identity), state: row.state } as StoredSpawnReservation;
    });
  return { ...f, input, body, snapshot, record };
}
function readInput(
  f: Awaited<ReturnType<typeof fixture>>,
  id: string,
  operation = "host.spawn.status",
  owner = false,
): ChannelAuthorization {
  return {
    ...f.input,
    actor: owner ? f.actor : f.input.actor,
    action: "workspace.read",
    resource: { ...f.input.resource, operation, targetId: id },
  };
}

describe("Organization inactive spawn reservation handlers", () => {
  for (const foreign of [false, true])
    it(`reserves ${foreign ? "foreign" : "own"} Host work without shared or execution effects and replays no secrets`, async () => {
      const f = await fixture(foreign);
      const before = await f.snapshot();
      const reserved = await f.org.reserveHostSpawn(f.input, f.body, "reserve-key");
      expect(reserved.ok).toBe(true);
      if (!reserved.ok) throw new Error("reservation denied");
      expect(reserved.value.state).toBe("reserved");
      expect(reserved.value.expiresAt).toBeLessThanOrEqual(f.input.credentialExpiresAt as number);
      expect(await f.org.reserveHostSpawn(f.input, f.body, "reserve-key")).toEqual(reserved);
      const stored = await f.record(reserved.value.reservationId);
      expect(stored.identity.hostOwnerPersonId).toBe(f.actor.personId);
      expect(stored.identity.requesterPersonId).toBe(foreign ? f.recipient.personId : f.actor.personId);
      expect(stored.identity.targetPrincipalId).toBe(f.principalId);
      expect(JSON.parse(stored.identity.canonicalDescriptor)).toContain("/repo");
      expect(JSON.parse(stored.identity.canonicalDescriptor)).toContain(f.body.brief);
      expect(await f.snapshot()).toEqual(before);
      const status = await f.org.hostSpawnReservation(readInput(f, reserved.value.reservationId));
      expect(status).toMatchObject({ ok: true, value: { state: "reserved" } });
      expect(JSON.stringify(status)).not.toContain("private brief");
      expect(JSON.stringify(reserved)).not.toMatch(/token|credential|secret|private brief|model-a/);
      await runInDurableObject(f.org, (_object, state) => {
        const audit = JSON.stringify(state.storage.sql.exec("SELECT * FROM audit").toArray());
        expect(audit).not.toContain("exact private brief");
        expect(audit).not.toContain("model-a");
      });
      expect(await f.org.reserveHostSpawn(f.input, { ...f.body, model: "model-b" }, "reserve-key")).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(
        await f.org.reserveHostSpawn(f.input, { ...f.body, brief: "exact private brief" }, "reserve-key"),
      ).toMatchObject({ ok: false, status: 409 });
    });

  for (const denial of [
    "nonmember",
    "foreign_org",
    "foreign_workspace",
    "wrong_generation",
    "viewer",
    "contributor",
    "expired_session",
    "valid_execution",
    "revoked_execution",
    "expired_execution",
    "grant_scope",
    "principal_management",
    "revoked_provenance",
  ])
    it(`denies reserve for ${denial} with no effect or reservation identifiers`, async () => {
      const f = await fixture(true);
      let input = f.input;
      if (denial === "foreign_org")
        input = { ...input, resource: { ...input.resource, organizationId: crypto.randomUUID() } };
      if (denial === "foreign_workspace")
        input = { ...input, resource: { ...input.resource, id: `${f.organizationId}:${crypto.randomUUID()}` } };
      if (denial === "wrong_generation") input = { ...input, generation: 2 };
      if (denial === "expired_session") input = { ...input, credentialExpiresAt: Date.now() - 1 };
      if (["valid_execution", "revoked_execution", "expired_execution"].includes(denial))
        input = { ...input, actor: { token: f.credential } };
      await runInDurableObject(f.org, (_object, state) => {
        const aggregate = JSON.parse(
          state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
        );
        if (denial === "nonmember") delete aggregate.workspaceMembers[f.workspaceId][f.recipient.personId];
        if (["viewer", "contributor"].includes(denial))
          aggregate.workspaceMembers[f.workspaceId][f.recipient.personId].role = denial;
        if (denial === "principal_management") aggregate.members[f.actor.personId].role = "member";
        state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        if (denial === "principal_management")
          state.storage.sql.exec(
            "UPDATE principals SET body=json_set(body,'$.sponsor.id',?) WHERE id=?",
            f.recipient.personId,
            f.principalId,
          );
        if (denial === "grant_scope")
          state.storage.sql.exec("UPDATE grants SET body=json_set(body,'$.actions',json('[]'))");
        if (["revoked_execution", "revoked_provenance"].includes(denial))
          state.storage.sql.exec(
            "UPDATE executions SET body=json_set(body,'$.status','revoked') WHERE id=?",
            f.executionId,
          );
        if (denial === "expired_execution")
          state.storage.sql.exec("UPDATE execution_credentials SET body=json_set(body,'$.expiresAt',0)");
      });
      const before = await f.snapshot();
      const result = await f.org.reserveHostSpawn(input, f.body, "denied");
      expect(result).toMatchObject({ ok: false, status: 404, reason: "resource_denied" });
      expect(JSON.stringify(result)).not.toMatch(/reservationId|executionId|private brief|model-a/);
      expect(await f.snapshot()).toEqual(before);
      await runInDurableObject(f.org, (_object, state) => {
        expect(
          state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='spawn_reservations'").toArray(),
        ).toEqual([]);
      });
    });

  for (const operation of ["host.spawn.status", "host.spawn.descriptor", "host.spawn.cancel"])
    for (const denial of [
      "nonmember",
      "foreign_org",
      "foreign_workspace",
      "wrong_generation",
      "expired_session",
      "execution",
      "foreign_participant",
      "invalid_role",
    ])
      it(`denies ${operation} for ${denial} without bytes or mutation`, async () => {
        const f = await fixture(true);
        const reserved = await f.org.reserveHostSpawn(f.input, f.body, "key");
        if (!reserved.ok) throw new Error("reservation denied");
        let input = readInput(f, reserved.value.reservationId, operation, true);
        if (denial === "foreign_org")
          input = { ...input, resource: { ...input.resource, organizationId: crypto.randomUUID() } };
        if (denial === "foreign_workspace")
          input = { ...input, resource: { ...input.resource, id: `${f.organizationId}:${crypto.randomUUID()}` } };
        if (denial === "wrong_generation") input = { ...input, generation: 2 };
        if (denial === "expired_session") input = { ...input, credentialExpiresAt: Date.now() - 1 };
        if (denial === "execution") input = { ...input, actor: { token: f.credential } };
        await runInDurableObject(f.org, (_object, state) => {
          const aggregate = JSON.parse(
            state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
          );
          if (denial === "nonmember") delete aggregate.workspaceMembers[f.workspaceId][f.actor.personId];
          if (denial === "invalid_role") aggregate.workspaceMembers[f.workspaceId][f.actor.personId].role = "invalid";
          if (denial === "foreign_participant") {
            const stranger = crypto.randomUUID();
            aggregate.members[stranger] = { ...aggregate.members[f.recipient.personId], personId: stranger };
            aggregate.workspaceMembers[f.workspaceId][stranger] = {
              ...aggregate.workspaceMembers[f.workspaceId][f.recipient.personId],
              personId: stranger,
            };
          }
          state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        });
        if (denial === "foreign_participant")
          input = await runInDurableObject(f.org, (_object, state) => {
            const aggregate = JSON.parse(
              state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
            );
            const stranger = Object.keys(aggregate.members).find(
              (id) => id !== f.actor.personId && id !== f.recipient.personId,
            );
            if (!stranger) throw new Error("stranger missing");
            return { ...input, actor: { kind: "person" as const, personId: stranger, githubId: "903" } };
          });
        const before = await f.snapshot();
        const prior = await f.record(reserved.value.reservationId);
        const result = await f.org.hostSpawnReservation(input);
        expect(result).toMatchObject({ ok: false, status: 404, reason: "resource_denied" });
        expect(JSON.stringify(result)).not.toMatch(/reservationId|descriptor|private brief|expiresAt|count|cursor/);
        expect(await f.record(reserved.value.reservationId)).toEqual(prior);
        expect(await f.snapshot()).toEqual(before);
      });

  it("fails closed at the bounded precursor cap without creating execution or Channel effects", async () => {
    const f = await fixture();
    const first = await f.org.reserveHostSpawn(f.input, f.body, "first");
    if (!first.ok) throw new Error("reservation denied");
    await runInDurableObject(f.org, (_object, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1023)
        INSERT INTO spawn_reservations(id,execution,workspace,generation,requester,request_key,host,identity,state,updated_at)
        SELECT s.id||n.x,s.execution||n.x,s.workspace,s.generation,s.requester,s.request_key||n.x,s.host,
        json_set(s.identity,'$.reservationId',s.id||n.x,'$.reservedExecutionId',s.execution||n.x,'$.idempotencyKey',s.request_key||n.x),
        'reserved',s.updated_at FROM spawn_reservations s CROSS JOIN n WHERE s.id=?`,
        first.value.reservationId,
      );
    });
    const before = await f.snapshot();
    expect(await f.org.reserveHostSpawn(f.input, f.body, "over-cap")).toMatchObject({
      ok: false,
      status: 503,
      reason: "authority_unavailable",
    });
    expect(await f.snapshot()).toEqual(before);
    await runInDurableObject(f.org, (_object, state) =>
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM spawn_reservations").one().n).toBe(1024),
    );
  });

  it("admits owner-only descriptor review and participant cancel without requiring a manager owner", async () => {
    const f = await fixture(true);
    const result = await f.org.reserveHostSpawn(f.input, f.body, "key");
    if (!result.ok) throw new Error("reservation denied");
    const id = result.value.reservationId;
    expect(await f.org.hostSpawnReservation(readInput(f, id, "host.spawn.descriptor"))).toMatchObject({
      ok: false,
      status: 404,
    });
    await runInDurableObject(f.org, (_object, state) => {
      const aggregate = JSON.parse(
        state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
      );
      aggregate.workspaceMembers[f.workspaceId][f.actor.personId].role = "viewer";
      state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
    });
    expect(await f.org.hostSpawnReservation(readInput(f, id, "host.spawn.descriptor", true))).toMatchObject({
      ok: true,
      value: { descriptor: (await f.record(id)).identity.canonicalDescriptor },
    });
    expect(await f.org.hostSpawnReservation(readInput(f, id, "host.spawn.cancel", true))).toMatchObject({
      ok: true,
      value: { state: "cancelled" },
    });
    expect(await f.org.hostSpawnReservation(readInput(f, id, "host.spawn.cancel", true))).toMatchObject({
      ok: true,
      value: { state: "cancelled" },
    });
  });

  it("issues exact owner consent before any execution exists and revokes it by reservation target", async () => {
    const f = await fixture(true);
    const result = await f.org.reserveHostSpawn(f.input, f.body, "key");
    if (!result.ok) throw new Error("reservation denied");
    const p = (await f.record(result.value.reservationId)).identity;
    const consentBody = {
      action: "terminal_control",
      operation: "host.spawn",
      targetId: p.reservationId,
      targetExecutionId: p.reservedExecutionId,
      hostId: p.hostId,
      fingerprint: p.fingerprint,
      recipient: p.requesterPersonId,
      expiresAt: p.expiresAt,
    };
    const before = await f.snapshot();
    const consent = await f.org.mutateConsent({
      actor: f.actor,
      workspaceId: f.workspaceId,
      body: consentBody,
      key: "consent",
      requestId: "consent",
      remove: false,
    });
    expect(consent.ok).toBe(true);
    if (!consent.ok) throw new Error("consent denied");
    expect((await f.record(p.reservationId)).state).toBe("consented");
    expect(await f.snapshot()).toEqual(before);
    expect(
      await f.org.issueMutationPermit({
        ...f.input,
        resource: {
          ...f.input.resource,
          targetId: p.reservationId,
          operation: `host.spawn:${p.reservationId}:${p.fingerprint}`,
        },
      }),
    ).toMatchObject({ ok: false });
    const removed = await f.org.mutateConsent({
      actor: f.actor,
      workspaceId: f.workspaceId,
      body: {},
      id: consent.value.id,
      key: "revoke",
      requestId: "revoke",
      expectedRevision: consent.policyRevision,
      remove: true,
    });
    expect(removed.ok).toBe(true);
    expect(
      await f.org.mutateConsent({
        actor: f.actor,
        workspaceId: f.workspaceId,
        body: {},
        id: consent.value.id,
        key: "revoke",
        requestId: "revoke",
        expectedRevision: consent.policyRevision,
        remove: true,
      }),
    ).toEqual(removed);
    expect((await f.record(p.reservationId)).state).toBe("cancelled");
    expect(await f.snapshot()).toEqual(before);
    await runInDurableObject(f.org, (_object, state) =>
      expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]),
    );
  });

  for (const denial of [
    "cancelled",
    "expired",
    "non_member",
    "foreign_workspace",
    "wrong_generation",
    "revoked_execution",
    "expired_grant",
    "insufficient_scope",
    "read_consent",
  ]) {
    it(`denies reservation consent for ${denial} with no shared or consent effect`, async () => {
      const f = await fixture(true);
      const reserved = await f.org.reserveHostSpawn(f.input, f.body, "denial-key");
      if (!reserved.ok) throw new Error("reservation denied");
      const p = (await f.record(reserved.value.reservationId)).identity;
      await runInDurableObject(f.org, (_object, state) => {
        if (["cancelled", "expired"].includes(denial))
          state.storage.sql.exec("UPDATE spawn_reservations SET state=? WHERE id=?", denial, p.reservationId);
        if (denial === "non_member" || denial === "wrong_generation") {
          const aggregate = JSON.parse(
            state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
          );
          if (denial === "non_member") delete aggregate.workspaceMembers[f.workspaceId][f.actor.personId];
          else
            state.storage.sql.exec(
              "UPDATE binding_operations SET body=json_set(body,'$.generation',2) WHERE json_extract(body,'$.workspaceId')=?",
              f.workspaceId,
            );
          state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        }
        if (denial === "revoked_execution")
          state.storage.sql.exec(
            "UPDATE executions SET body=json_set(body,'$.status','revoked') WHERE id=?",
            f.executionId,
          );
        if (denial === "expired_grant") state.storage.sql.exec("UPDATE grants SET body=json_set(body,'$.expiresAt',0)");
        if (denial === "insufficient_scope")
          state.storage.sql.exec("UPDATE grants SET body=json_set(body,'$.actions',json('[]'))");
      });
      const before = await f.snapshot();
      const prior = await f.record(p.reservationId);
      const result = await f.org.mutateConsent({
        actor: f.actor,
        workspaceId: denial === "foreign_workspace" ? `${f.organizationId}:${crypto.randomUUID()}` : f.workspaceId,
        body: {
          action: denial === "read_consent" ? "agent.private_transcript.read" : "terminal_control",
          operation: "host.spawn",
          targetId: p.reservationId,
          targetExecutionId: p.reservedExecutionId,
          hostId: p.hostId,
          fingerprint: p.fingerprint,
          recipient: p.requesterPersonId,
          expiresAt: p.expiresAt,
        },
        key: "denied-consent",
        requestId: "denied-consent",
        remove: false,
      });
      expect(result.ok).toBe(false);
      expect(await f.snapshot()).toEqual(before);
      expect(await f.record(p.reservationId)).toEqual(prior);
      await runInDurableObject(f.org, (_object, state) =>
        expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]),
      );
    });
  }

  for (const substitution of [
    "issuer",
    "inactive_issuer",
    "hostId",
    "targetId",
    "targetExecutionId",
    "fingerprint",
    "recipient",
    "expiresAt",
    "action",
  ])
    it(`rejects substituted reservation consent ${substitution} without mutation`, async () => {
      const f = await fixture(true);
      const result = await f.org.reserveHostSpawn(f.input, f.body, "key");
      if (!result.ok) throw new Error("reservation denied");
      const p = (await f.record(result.value.reservationId)).identity;
      const body: Record<string, unknown> = {
        action: "terminal_control",
        operation: "host.spawn",
        targetId: p.reservationId,
        targetExecutionId: p.reservedExecutionId,
        hostId: p.hostId,
        fingerprint: p.fingerprint,
        recipient: p.requesterPersonId,
        expiresAt: p.expiresAt,
      };
      if (substitution in body)
        body[substitution] =
          substitution === "expiresAt"
            ? Date.now() - 1
            : substitution === "action"
              ? "agent.private_screen.read"
              : "substituted";
      if (substitution === "inactive_issuer")
        await runInDurableObject(f.org, (_object, state) => {
          const aggregate = JSON.parse(
            state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
          );
          aggregate.members[f.actor.personId].status = "inactive";
          state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        });
      const before = await f.snapshot();
      const consent = await f.org.mutateConsent({
        actor: substitution === "issuer" ? f.recipient : f.actor,
        workspaceId: f.workspaceId,
        body,
        key: "bad-consent",
        requestId: "bad-consent",
        remove: false,
      });
      expect(consent.ok).toBe(false);
      expect(await f.snapshot()).toEqual(before);
      expect((await f.record(p.reservationId)).state).toBe("reserved");
      await runInDurableObject(f.org, (_object, state) =>
        expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]),
      );
    });
});
