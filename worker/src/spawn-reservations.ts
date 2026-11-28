import { MANAGED_OUTCOME_TTL_MS, MANAGED_RECORD_CAP } from "./managed-retention";
import { AuthorityUnavailable } from "./policy-permits";
import { IntentConflict, InvalidIntent } from "./registration-intents";

export const SPAWN_RESERVATION_TTL_MS = 10 * 60 * 1000;
export type SpawnReservationState =
  | "reserved"
  | "consented"
  | "dispatch-prepared"
  | "dispatched"
  | "registration-prepared"
  | "activating"
  | "applying"
  | "active"
  | "cancelled"
  | "expired"
  | "failed";

/** Organization-local correlation, never a credential or independent authority.
 * Instantiate lazily. Callers own transactionSync and must resolve trusted Host
 * provenance, decide(), current grants and binding before every transition.
 * This primitive deliberately exposes no RPC and cannot dispatch a command.
 */
export interface SpawnReservationIdentity {
  schemaVersion: 1;
  reservationId: string;
  reservedExecutionId: string;
  organizationId: string;
  workspaceId: string;
  channelId: string;
  bindingGeneration: number;
  requesterPersonId: string;
  requesterGithubId: string;
  targetPrincipalId: string;
  hostId: string;
  hostOwnerPersonId: string;
  provenanceEnrollmentIntentId: string;
  provenanceExecutionId: string;
  canonicalDescriptor: string;
  fingerprint: string;
  idempotencyKey: string;
  createdAt: number;
  expiresAt: number;
}
export interface StoredSpawnReservation {
  identity: SpawnReservationIdentity;
  state: SpawnReservationState;
  consentId: string | null;
  dispatchId: string | null;
  linkedRegistrationIntentId: string | null;
  updatedAt: number;
  terminalReason: "cancelled" | "expired" | "authority_denied" | "dispatch_failed" | null;
}
const identityKeys: readonly (keyof SpawnReservationIdentity)[] = [
  "schemaVersion",
  "reservationId",
  "reservedExecutionId",
  "organizationId",
  "workspaceId",
  "channelId",
  "bindingGeneration",
  "requesterPersonId",
  "requesterGithubId",
  "targetPrincipalId",
  "hostId",
  "hostOwnerPersonId",
  "provenanceEnrollmentIntentId",
  "provenanceExecutionId",
  "canonicalDescriptor",
  "fingerprint",
  "idempotencyKey",
  "createdAt",
  "expiresAt",
];
const terminal = ["active", "cancelled", "expired", "failed"];

export class SpawnReservations {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS spawn_reservations (
      id TEXT PRIMARY KEY, execution TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL,
      generation INTEGER NOT NULL, requester TEXT NOT NULL, request_key TEXT NOT NULL,
      host TEXT NOT NULL, identity TEXT NOT NULL, state TEXT NOT NULL,
      consent_id TEXT, dispatch_id TEXT, registration_intent TEXT UNIQUE,
      updated_at INTEGER NOT NULL, terminal_reason TEXT,
      UNIQUE(workspace,generation,requester,request_key));
      CREATE UNIQUE INDEX IF NOT EXISTS spawn_host_dispatch_fence
        ON spawn_reservations(workspace,host)
        WHERE state IN ('dispatch-prepared','dispatched','registration-prepared','activating','applying');
      CREATE TRIGGER IF NOT EXISTS spawn_identity_immutable BEFORE UPDATE OF
        id,execution,workspace,generation,requester,request_key,host,identity ON spawn_reservations
        BEGIN SELECT RAISE(ABORT, 'immutable_spawn_reservation'); END;`);
  }

  get(id: string): StoredSpawnReservation | undefined {
    const row = this.sql
      .exec<{
        identity: string;
        state: SpawnReservationState;
        consentId: string | null;
        dispatchId: string | null;
        linkedRegistrationIntentId: string | null;
        updatedAt: number;
        terminalReason: StoredSpawnReservation["terminalReason"];
      }>(
        `SELECT identity,state,consent_id AS consentId,dispatch_id AS dispatchId,
      registration_intent AS linkedRegistrationIntentId,updated_at AS updatedAt,
      terminal_reason AS terminalReason FROM spawn_reservations WHERE id=?`,
        id,
      )
      .toArray()[0];
    return row ? { ...row, identity: JSON.parse(row.identity) as SpawnReservationIdentity } : undefined;
  }

  /** Exact-key replay observes the original non-secret record; never renews TTL.
   * Fingerprint covers every immutable request field. Generated correlation IDs
   * and timestamps on a retry are ignored rather than replacing the first row.
   */
  reserve(input: SpawnReservationIdentity, now = Date.now()): StoredSpawnReservation {
    if (Object.keys(input).some((key) => !identityKeys.includes(key as keyof SpawnReservationIdentity)))
      throw new InvalidIntent();
    const fixed = Object.fromEntries(
      identityKeys.map((key) => [key, input[key]]),
    ) as unknown as SpawnReservationIdentity;
    for (const key of identityKeys) {
      const value = fixed[key];
      if (["schemaVersion", "bindingGeneration", "createdAt", "expiresAt"].includes(key)) {
        if (!Number.isSafeInteger(value)) throw new InvalidIntent();
      } else if (
        typeof value !== "string" ||
        !value ||
        new TextEncoder().encode(value).length >
          (key === "canonicalDescriptor" ? 16 * 1024 : key === "idempotencyKey" ? 128 : 256)
      )
        throw new InvalidIntent();
    }
    if (
      fixed.schemaVersion !== 1 ||
      fixed.bindingGeneration < 1 ||
      !/^[0-9a-f]{64}$/.test(fixed.fingerprint) ||
      !/^[1-9][0-9]{0,19}$/.test(fixed.requesterGithubId) ||
      !Number.isSafeInteger(now) ||
      fixed.createdAt > now ||
      fixed.expiresAt <= fixed.createdAt ||
      fixed.expiresAt > fixed.createdAt + SPAWN_RESERVATION_TTL_MS
    )
      throw new InvalidIntent();
    this.prune(now);
    const previous = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM spawn_reservations WHERE workspace=? AND generation=? AND requester=? AND request_key=?",
        fixed.workspaceId,
        fixed.bindingGeneration,
        fixed.requesterPersonId,
        fixed.idempotencyKey,
      )
      .toArray()[0];
    if (previous) {
      const stored = this.get(previous.id);
      if (
        !stored ||
        stored.identity.fingerprint !== fixed.fingerprint ||
        stored.identity.canonicalDescriptor !== fixed.canonicalDescriptor ||
        stored.identity.organizationId !== fixed.organizationId ||
        stored.identity.channelId !== fixed.channelId ||
        stored.identity.hostId !== fixed.hostId ||
        stored.identity.hostOwnerPersonId !== fixed.hostOwnerPersonId ||
        stored.identity.targetPrincipalId !== fixed.targetPrincipalId ||
        stored.identity.provenanceEnrollmentIntentId !== fixed.provenanceEnrollmentIntentId ||
        stored.identity.provenanceExecutionId !== fixed.provenanceExecutionId ||
        stored.identity.requesterGithubId !== fixed.requesterGithubId
      )
        throw new IntentConflict();
      return stored;
    }
    if (now >= fixed.expiresAt) throw new AuthorityUnavailable();
    if (this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM spawn_reservations").one().n >= MANAGED_RECORD_CAP)
      throw new AuthorityUnavailable();
    this.sql.exec(
      "INSERT INTO spawn_reservations VALUES(?,?,?,?,?,?,?,?,'reserved',NULL,NULL,NULL,?,NULL)",
      fixed.reservationId,
      fixed.reservedExecutionId,
      fixed.workspaceId,
      fixed.bindingGeneration,
      fixed.requesterPersonId,
      fixed.idempotencyKey,
      fixed.hostId,
      JSON.stringify(fixed),
      now,
    );
    return this.get(fixed.reservationId) as StoredSpawnReservation;
  }

  /** Only pre-effect records can expire without applied-proof reconciliation.
   * In-flight evidence is retained and capacity fails closed; later integration
   * must reconcile it rather than erase an ambiguous send or registration.
   */
  prune(now = Date.now()): void {
    if (!Number.isSafeInteger(now)) throw new AuthorityUnavailable();
    this.sql.exec(
      `UPDATE spawn_reservations SET state='expired',terminal_reason='expired',updated_at=?
      WHERE state IN ('reserved','consented') AND json_extract(identity,'$.expiresAt')<=?`,
      now,
      now,
    );
    this.sql.exec(
      `DELETE FROM spawn_reservations WHERE state IN ('cancelled','expired','failed')
      AND registration_intent IS NULL AND updated_at<=?`,
      now - MANAGED_OUTCOME_TTL_MS,
    );
  }

  /** Called only inside the authority's decide-checked consent transaction. */
  consent(id: string, consentId: string, now = Date.now()): StoredSpawnReservation {
    const stored = this.get(id);
    if (
      !stored ||
      !Number.isSafeInteger(now) ||
      !consentId ||
      consentId.length > 256 ||
      stored.identity.expiresAt <= now ||
      !["reserved", "consented"].includes(stored.state)
    )
      throw new IntentConflict();
    if (stored.consentId && stored.consentId !== consentId) throw new IntentConflict();
    this.sql.exec(
      "UPDATE spawn_reservations SET state='consented',consent_id=?,updated_at=? WHERE id=?",
      consentId,
      now,
      id,
    );
    return this.get(id) as StoredSpawnReservation;
  }

  cancel(id: string, now = Date.now()): StoredSpawnReservation {
    const stored = this.get(id);
    if (!stored || !Number.isSafeInteger(now)) throw new AuthorityUnavailable();
    if (terminal.includes(stored.state)) return stored;
    // Effect-bearing states need reconciliation, never cancellation-as-rollback.
    if (!["reserved", "consented"].includes(stored.state)) throw new IntentConflict();
    const expired = now >= stored.identity.expiresAt;
    this.sql.exec(
      "UPDATE spawn_reservations SET state=?,terminal_reason=?,updated_at=? WHERE id=?",
      expired ? "expired" : "cancelled",
      expired ? "expired" : "cancelled",
      now,
      id,
    );
    return this.get(id) as StoredSpawnReservation;
  }
}
