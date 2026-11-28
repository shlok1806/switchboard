import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MANAGED_RECORD_CAP } from "../src/managed-retention";
import { AuthorityUnavailable } from "../src/policy-permits";
import { RegistrationEnrollments } from "../src/registration-enrollments";
import { type RegistrationReservation, RegistrationReservations } from "../src/registration-reservations";

beforeEach(reset);
function fixture(now: number): RegistrationReservation {
  return {
    reservationId: "reservation",
    intentId: "intent",
    organizationId: "org",
    workspaceId: "workspace",
    channelId: "channel",
    generation: 1,
    actorPersonId: "owner",
    actorGithubId: "123",
    principalId: "principal",
    executionId: "execution",
    agentId: "agent",
    hostId: "host",
    ownerPersonId: "owner",
    requestId: "key",
    request: '{"cli":"claude-code","sessionId":"session"}',
    startPermitId: "start",
    handoffPermitId: "hand",
    policyRevision: 1,
    createdAt: now,
    expiresAt: now + 30_000,
  };
}
describe("Host enrollment storage (not handler admission or applied proof)", () => {
  it("rejects reservation and activation alone and idempotently records completion", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("enrollment-complete"), (_org, state) => {
      const reservations = new RegistrationReservations(state.storage.sql);
      const enrollments = new RegistrationEnrollments(state.storage.sql);
      const now = Date.now();
      const p = fixture(now);
      const reserved = reservations.reserve(p, now);
      expect(() => enrollments.complete(reserved, now)).toThrow(AuthorityUnavailable);
      const activated = reservations.activate(p, now);
      expect(() => enrollments.complete(activated, now)).toThrow(AuthorityUnavailable);
      expect(enrollments.get("org", "workspace", "host")).toBeUndefined();
      // Storage-only fixture: the future handler must verify the applied proof
      // before calling complete. This is not evidence of R4 handler provenance.
      const completed = reservations.complete(p, now);
      const row = state.storage.transactionSync(() => enrollments.complete(completed, now));
      expect(row).toEqual({
        organizationId: "org",
        workspaceId: "workspace",
        hostId: "host",
        ownerPersonId: "owner",
        intentId: "intent",
        executionId: "execution",
        createdAt: now,
        revokedAt: null,
      });
      expect(enrollments.complete(completed, now + 1)).toEqual(row);
      expect(enrollments.get("foreign", "workspace", "host")).toBeUndefined();
      expect(enrollments.get("org", "foreign", "host")).toBeUndefined();
      expect(enrollments.get("org", "workspace", "foreign")).toBeUndefined();
      expect(() => enrollments.complete({ ...completed, payload: { ...p, executionId: "foreign" } }, now)).toThrow(
        AuthorityUnavailable,
      );
    });
  });
  it("does not resurrect revoked enrollment and prunes only after bounded retention", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("enrollment-revoke"), (_org, state) => {
      const reservations = new RegistrationReservations(state.storage.sql);
      const enrollments = new RegistrationEnrollments(state.storage.sql);
      const now = Date.now();
      const p = fixture(now);
      reservations.reserve(p, now);
      reservations.activate(p, now);
      const completed = reservations.complete(p, now);
      enrollments.complete(completed, now);
      enrollments.revokeExecution("foreign", now + 1);
      expect(enrollments.get("org", "workspace", "host")?.revokedAt).toBeNull();
      enrollments.revokeWorkspace("foreign", "workspace", now + 1);
      expect(enrollments.get("org", "workspace", "host")?.revokedAt).toBeNull();
      enrollments.revokeExecution("execution", now + 2);
      enrollments.revokeExecution("execution", now + 3);
      expect(enrollments.get("org", "workspace", "host")?.revokedAt).toBe(now + 2);
      expect(() => enrollments.complete(completed, now + 3)).toThrow(AuthorityUnavailable);
      enrollments.prune(now + 86_400_001);
      expect(enrollments.get("org", "workspace", "host")).toBeDefined();
      enrollments.prune(now + 86_400_002);
      expect(enrollments.get("org", "workspace", "host")).toBeUndefined();
    });
  });
  it("rolls back enrollment with its caller completion transaction", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("enrollment-rollback"), (_org, state) => {
      const reservations = new RegistrationReservations(state.storage.sql);
      const enrollments = new RegistrationEnrollments(state.storage.sql);
      const now = Date.now();
      const p = fixture(now);
      reservations.reserve(p, now);
      reservations.activate(p, now);
      expect(() =>
        state.storage.transactionSync(() => {
          enrollments.complete(reservations.complete(p, now), now);
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      expect(reservations.get(p.reservationId)?.state).toBe("activated");
      expect(enrollments.get("org", "workspace", "host")).toBeUndefined();
    });
  });

  it("caps retained enrollment rows and frees only revoked rows past retention", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("enrollment-cap"), (_org, state) => {
      const enrollments = new RegistrationEnrollments(state.storage.sql);
      const now = Date.now();
      // Storage-only inputs: these rows never authorize a handler. Real-handler
      // fixtures elsewhere obtain enrollment exclusively through registration.
      for (let n = 0; n < MANAGED_RECORD_CAP; n++) {
        const payload = {
          ...fixture(now),
          hostId: `host-${n}`,
          intentId: `intent-${n}`,
          executionId: `execution-${n}`,
        };
        enrollments.complete({ payload, state: "completed", updatedAt: now }, now);
      }
      const next = { payload: { ...fixture(now), hostId: "overflow" }, state: "completed" as const, updatedAt: now };
      expect(() => enrollments.complete(next, now)).toThrow(AuthorityUnavailable);
      enrollments.revokeWorkspace("org", "workspace", now + 1);
      expect(() => enrollments.complete(next, now + 2)).toThrow(AuthorityUnavailable);
      expect(enrollments.complete(next, now + 86_400_001)?.hostId).toBe("overflow");
      expect(state.storage.sql.exec("SELECT * FROM host_enrollments").toArray()).toHaveLength(1);
    });
  });
});

describe("XFIX2 enrollment migration and independent attachments", () => {
  it("migrates the single-Host key, preserves proof, and permits another verified execution only for the immutable owner", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName("enrollment-key-migration"), (_org, state) => {
      const now = Date.now();
      state.storage.sql.exec(`CREATE TABLE host_enrollments (
        organizationId TEXT NOT NULL, workspaceId TEXT NOT NULL, hostId TEXT NOT NULL,
        ownerPersonId TEXT NOT NULL, intentId TEXT NOT NULL, executionId TEXT NOT NULL,
        createdAt INTEGER NOT NULL, revokedAt INTEGER,
        PRIMARY KEY(organizationId,workspaceId,hostId))`);
      state.storage.sql.exec(
        "INSERT INTO host_enrollments VALUES(?,?,?,?,?,?,?,NULL)",
        "org",
        "workspace",
        "host",
        "owner",
        "intent",
        "execution",
        now,
      );
      const enrollments = new RegistrationEnrollments(state.storage.sql);
      expect(enrollments.get("org", "workspace", "host", "execution")?.intentId).toBe("intent");
      const payload = { ...fixture(now), intentId: "intent-two", executionId: "execution-two" };
      const row = enrollments.complete({ payload, state: "completed", updatedAt: now }, now);
      expect(row?.executionId).toBe("execution-two");
      enrollments.revokeExecution("execution", now + 1);
      expect(enrollments.get("org", "workspace", "host", "execution-two")?.revokedAt).toBeNull();
      expect(() =>
        enrollments.complete(
          {
            payload: {
              ...payload,
              intentId: "foreign-intent",
              executionId: "foreign",
              ownerPersonId: "foreign-owner",
              actorPersonId: "foreign-owner",
            },
            state: "completed",
            updatedAt: now,
          },
          now,
        ),
      ).toThrow(AuthorityUnavailable);
      enrollments.revokeExecution("execution-two", now + 2);
      enrollments.prune(now + 86_400_003);
      expect(state.storage.sql.exec("SELECT * FROM host_enrollments").toArray()).toHaveLength(0);
      expect(() =>
        enrollments.complete(
          {
            payload: {
              ...payload,
              intentId: "takeover",
              executionId: "takeover",
              ownerPersonId: "foreign-owner",
              actorPersonId: "foreign-owner",
            },
            state: "completed",
            updatedAt: now,
          },
          now + 86_400_004,
        ),
      ).toThrow(AuthorityUnavailable);
    });
  });
});
