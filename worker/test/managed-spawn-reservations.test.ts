import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MANAGED_OUTCOME_TTL_MS } from "../src/managed-retention";
import { AuthorityUnavailable } from "../src/policy-permits";
import { IntentConflict, InvalidIntent } from "../src/registration-intents";
import { type SpawnReservationIdentity, SpawnReservations } from "../src/spawn-reservations";

beforeEach(reset);
function fixture(now: number): SpawnReservationIdentity {
  return {
    schemaVersion: 1,
    reservationId: "reservation",
    reservedExecutionId: "execution",
    organizationId: "organization",
    workspaceId: "workspace",
    channelId: "channel",
    bindingGeneration: 1,
    requesterPersonId: "requester",
    requesterGithubId: "123",
    targetPrincipalId: "principal",
    hostId: "host",
    hostOwnerPersonId: "owner",
    provenanceEnrollmentIntentId: "enrollment",
    provenanceExecutionId: "provenance",
    canonicalDescriptor: '[1,"exact brief"]',
    fingerprint: "a".repeat(64),
    idempotencyKey: "key",
    createdAt: now,
    expiresAt: now + 600_000,
  };
}

describe("spawn precursor storage (not route admission)", () => {
  it("keeps an inactive immutable record and replays without renewing expiry or identifiers", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("spawn-immutable"), (_org, state) => {
      const store = new SpawnReservations(state.storage.sql);
      const now = Date.now();
      const input = fixture(now);
      const first = state.storage.transactionSync(() => store.reserve(input, now));
      expect(first.state).toBe("reserved");
      expect(first.consentId).toBeNull();
      expect(first.dispatchId).toBeNull();
      const retry = {
        ...input,
        reservationId: "retry",
        reservedExecutionId: "other",
        createdAt: now + 1,
        expiresAt: now + 600_001,
      };
      expect(state.storage.transactionSync(() => store.reserve(retry, now + 1))).toEqual(first);
      expect(() => state.storage.sql.exec("UPDATE spawn_reservations SET identity='{}'")).toThrow();
      expect(() => store.reserve({ ...input, fingerprint: "b".repeat(64) }, now)).toThrow(IntentConflict);
      expect(() => store.reserve({ ...input, canonicalDescriptor: '[1,"substituted brief"]' }, now)).toThrow(
        IntentConflict,
      );
      expect(() => store.reserve({ ...input, hostOwnerPersonId: "intruder" }, now)).toThrow(IntentConflict);
      expect(store.get(input.reservationId)).toEqual(first);
    });
  });

  it("rejects expired, oversized and unknown fields without inserting rows", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("spawn-validation"), (_org, state) => {
      const store = new SpawnReservations(state.storage.sql);
      const now = Date.now();
      const input = fixture(now);
      expect(() => store.reserve(input, input.expiresAt)).toThrow(AuthorityUnavailable);
      for (const change of [
        { canonicalDescriptor: "x".repeat(16 * 1024 + 1) },
        { idempotencyKey: "x".repeat(129) },
        { fingerprint: "not-a-fingerprint" },
        { expiresAt: now + 600_001 },
        { bindingGeneration: 0 },
        { credential: "must-not-store" },
      ])
        expect(() => store.reserve({ ...input, ...change }, now)).toThrow(InvalidIntent);
      expect(state.storage.sql.exec("SELECT * FROM spawn_reservations").toArray()).toEqual([]);
    });
  });

  it("cancels idempotently without resurrection and prunes only resolved records", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("spawn-cancel"), (_org, state) => {
      const store = new SpawnReservations(state.storage.sql);
      const now = Date.now();
      const input = fixture(now);
      store.reserve(input, now);
      const cancelled = store.cancel(input.reservationId, now + 1);
      expect(cancelled.state).toBe("cancelled");
      expect(store.cancel(input.reservationId, now + 2)).toEqual(cancelled);
      expect(store.reserve(input, now + 3)).toEqual(cancelled);
      store.reserve(
        { ...input, reservationId: "pending", reservedExecutionId: "pending-execution", idempotencyKey: "pending" },
        now,
      );
      state.storage.sql.exec(
        "UPDATE spawn_reservations SET state='applying',registration_intent='proof' WHERE id='pending'",
      );
      expect(() => store.cancel("pending", now + 4)).toThrow(IntentConflict);
      store.prune(now + MANAGED_OUTCOME_TTL_MS + 2);
      expect(store.get(input.reservationId)).toBeUndefined();
      expect(store.get("pending")?.state).toBe("applying");
    });
  });

  it("serializes dispatch on one Host while permitting multiple consent-wait reservations", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("spawn-host-fence"), (_org, state) => {
      const store = new SpawnReservations(state.storage.sql);
      const now = Date.now();
      const input = fixture(now);
      store.reserve(input, now);
      store.reserve(
        { ...input, reservationId: "second", reservedExecutionId: "second-execution", idempotencyKey: "second" },
        now,
      );
      state.storage.sql.exec("UPDATE spawn_reservations SET state='dispatch-prepared' WHERE id=?", input.reservationId);
      expect(() =>
        state.storage.sql.exec("UPDATE spawn_reservations SET state='dispatch-prepared' WHERE id='second'"),
      ).toThrow();
      expect(store.get("second")?.state).toBe("reserved");
    });
  });
});
