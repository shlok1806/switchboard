import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { signNativeSession } from "../src/session";
import type { SpawnReservationIdentity } from "../src/spawn-reservations";
import { M1_ORIGIN, M1_SECRET, nativeFetch, nativeIdentity } from "./m1-helpers";
import { b2Effects } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);

async function foreignReservation() {
  const f = await verifiedRegistrationFixture();
  const requester = await nativeIdentity("1902", "requester");
  const stranger = await nativeIdentity("1903", "stranger");
  await runInDurableObject(f.org, (_object, state) => {
    const aggregate = JSON.parse(
      state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
    );
    for (const person of [requester.actor, stranger.actor]) {
      // R19 design: requester and Host owner must both manage the owner-sponsored
      // principal, so a foreign requester is an Organization admin. The stranger is not.
      aggregate.members[person.personId] = {
        ...aggregate.members[f.actor.personId],
        personId: person.personId,
        role: person.personId === requester.actor.personId ? "admin" : "member",
      };
      aggregate.workspaceMembers[f.workspaceId][person.personId] = {
        ...aggregate.workspaceMembers[f.workspaceId][f.actor.personId],
        personId: person.personId,
        role: person.personId === requester.actor.personId ? "manager" : "contributor",
      };
    }
    state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
  });
  const reserved = await f.org.reserveHostSpawn(
    {
      actor: requester.actor,
      action: "agent.execution.start",
      generation: 1,
      credentialExpiresAt: Date.now() + 300000,
      requestId: "review-http",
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
    },
    {
      host: f.hostId,
      cli: "claude-code",
      cwd: "/repo",
      targetPrincipalId: f.principalId,
      brief: "owner-private-descriptor",
    },
    "review-http",
  );
  if (!reserved.ok) throw new Error("foreign reservation denied");
  const identity = await runInDurableObject(
    f.org,
    (_object, state) =>
      JSON.parse(
        state.storage.sql
          .exec<{ identity: string }>(
            "SELECT identity FROM spawn_reservations WHERE id=?",
            reserved.value.reservationId,
          )
          .one().identity,
      ) as SpawnReservationIdentity,
  );
  const path = `/r/${f.repo}/api/spawn-reservations/${identity.reservationId}`;
  return { ...f, requester, stranger, identity, path };
}

describe("B3R-2 real Worker HTTP participant boundaries", () => {
  for (const operation of ["descriptor", "cancel"] as const) {
    for (const who of ["owner", "requester", "stranger"] as const) {
      it(`${operation} admits only the authorized ${who} participant over HTTP`, async () => {
        const f = await foreignReservation();
        const token = who === "owner" ? f.token : f[who].token;
        const response = await nativeFetch(f.path + (operation === "descriptor" ? "/descriptor" : ""), token, {
          method: operation === "descriptor" ? "GET" : "DELETE",
        });
        const admitted = who === "owner" || (operation === "cancel" && who === "requester");
        expect(response.status).toBe(admitted ? 200 : 404);
        const text = await response.text();
        if (admitted) expect(text).toContain(f.identity.reservationId);
        if (admitted && operation === "descriptor") expect(text).toContain("owner-private-descriptor");
        else expect(text).not.toContain("owner-private-descriptor");
        await runInDurableObject(f.org, (_object, state) => {
          const row = state.storage.sql
            .exec<{ state: string }>("SELECT state FROM spawn_reservations WHERE id=?", f.identity.reservationId)
            .one();
          expect(row.state).toBe(admitted && operation === "cancel" ? "cancelled" : "reserved");
        });
      });
    }
  }

  it("creates and revokes exact host.spawn consent through the native HTTP router", async () => {
    const f = await foreignReservation();
    const p = f.identity;
    const before = await b2Effects(f);
    const path = `/api/m1/workspaces/${f.workspaceId}/consents`;
    const response = await nativeFetch(path, f.token, {
      method: "POST",
      headers: { "Idempotency-Key": "owner-consent" },
      body: JSON.stringify({
        action: "terminal_control",
        operation: "host.spawn",
        targetId: p.reservationId,
        targetExecutionId: p.reservedExecutionId,
        hostId: p.hostId,
        fingerprint: p.fingerprint,
        recipient: p.requesterPersonId,
        expiresAt: p.expiresAt,
      }),
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { value: { id: string }; policyRevision: number };
    expect(result.value.id).toBeTypeOf("string");
    const removed = await nativeFetch(`${path}/${result.value.id}`, f.token, {
      method: "DELETE",
      headers: { "Idempotency-Key": "owner-revoke", "If-Match": String(result.policyRevision) },
    });
    expect(removed.status).toBe(200);
    expect(await b2Effects(f)).toEqual(before);
    await runInDurableObject(f.org, (_object, state) => {
      expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]);
      expect(
        state.storage.sql
          .exec<{ state: string }>("SELECT state FROM spawn_reservations WHERE id=?", p.reservationId)
          .one().state,
      ).toBe("cancelled");
    });
  });

  for (const failure of ["not_owner", "host", "execution", "fingerprint", "recipient"] as const) {
    it(`rejects host.spawn consent ${failure} substitution at the HTTP boundary`, async () => {
      const f = await foreignReservation();
      const p = f.identity;
      const before = await b2Effects(f);
      const response = await nativeFetch(
        `/api/m1/workspaces/${f.workspaceId}/consents`,
        failure === "not_owner" ? f.requester.token : f.token,
        {
          method: "POST",
          headers: { "Idempotency-Key": "deny-consent" },
          body: JSON.stringify({
            action: "terminal_control",
            operation: "host.spawn",
            targetId: p.reservationId,
            targetExecutionId: failure === "execution" ? "foreign" : p.reservedExecutionId,
            hostId: failure === "host" ? "foreign/host" : p.hostId,
            fingerprint: failure === "fingerprint" ? "foreign" : p.fingerprint,
            recipient: failure === "recipient" ? f.stranger.actor.personId : p.requesterPersonId,
            expiresAt: p.expiresAt,
          }),
        },
      );
      expect(response.status).toBe(failure === "not_owner" ? 403 : 400);
      expect(await response.text()).not.toContain("owner-private-descriptor");
      expect(await b2Effects(f)).toEqual(before);
      await runInDurableObject(f.org, (_object, state) => {
        expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]);
        expect(
          state.storage.sql
            .exec<{ state: string }>("SELECT state FROM spawn_reservations WHERE id=?", p.reservationId)
            .one().state,
        ).toBe("reserved");
      });
    });
  }

  for (const path of ["/api/skill-files", "/api/skills/guide"]) {
    it(`rejects an expired native session before ${path} writes through HTTP`, async () => {
      const f = await queryExecutionFixture();
      const token = await signNativeSession(
        M1_SECRET,
        M1_ORIGIN,
        f.actor,
        "alice",
        Date.now() - 30 * 24 * 60 * 60 * 1000,
      );
      const before = await b2Effects(f);
      const response = await nativeFetch(`/r/${f.repo}${path}`, token, { method: "POST", body: "{}" });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      expect(await b2Effects(f)).toEqual(before);
    });
  }

  for (const failure of ["not_owner", "consent_id", "workspace"] as const) {
    it(`denies HTTP host.spawn consent revocation with ${failure} substitution`, async () => {
      const f = await foreignReservation();
      const p = f.identity;
      const issued = await f.org.mutateConsent({
        actor: f.actor,
        workspaceId: f.workspaceId,
        key: "delete-negative",
        requestId: "delete-negative",
        remove: false,
        body: {
          action: "terminal_control",
          operation: "host.spawn",
          targetId: p.reservationId,
          targetExecutionId: p.reservedExecutionId,
          hostId: p.hostId,
          fingerprint: p.fingerprint,
          recipient: p.requesterPersonId,
          expiresAt: p.expiresAt,
        },
      });
      if (!issued.ok) throw new Error("consent fixture denied");
      const before = await b2Effects(f);
      const workspace = failure === "workspace" ? `${f.organizationId}:foreign` : f.workspaceId;
      const id = failure === "consent_id" ? crypto.randomUUID() : issued.value.id;
      const response = await nativeFetch(
        `/api/m1/workspaces/${workspace}/consents/${id}`,
        failure === "not_owner" ? f.requester.token : f.token,
        {
          method: "DELETE",
          headers: { "Idempotency-Key": "deny-delete", "If-Match": String(issued.policyRevision) },
        },
      );
      // Gate 0 contract (M1_ARCHITECTURE_PROPOSAL §7): nonmembers get a uniform 404 for a
      // Workspace they cannot see; an authorized member's denial keeps its 403 reason.
      expect(response.status).toBe(failure === "consent_id" ? 400 : failure === "workspace" ? 404 : 403);
      expect(await response.text()).not.toContain("owner-private-descriptor");
      expect(await b2Effects(f)).toEqual(before);
      await runInDurableObject(f.org, (_object, state) => {
        expect(
          state.storage.sql.exec("SELECT id FROM owner_consents WHERE id=?", issued.value.id).toArray(),
        ).toHaveLength(1);
        expect(
          state.storage.sql
            .exec<{ state: string }>("SELECT state FROM spawn_reservations WHERE id=?", p.reservationId)
            .one().state,
        ).toBe("consented");
      });
    });
  }
});
