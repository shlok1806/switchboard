import type { PersonActor, PolicyResource } from "../../shared/src/m1";
import { MANAGED_OUTCOME_TTL_MS, MANAGED_RECORD_CAP } from "./managed-retention";
import { AuthorityUnavailable, resourceKey } from "./policy-permits";

/** Immutable native provenance, never a credential or a reusable authorization. */
export interface ManagedEffectProvenance {
  id: string;
  actor: PersonActor;
  credentialExpiresAt: number;
  workspace: string;
  generation: number;
  targetExecutionId: string;
  action: string;
  resource: PolicyResource;
  requestId: string;
  createdAt: number;
  expiresAt: number;
}

/** Construct only inside a managed commit. No schema work on legacy paths. */
export class ManagedEffectProvenances {
  constructor(private sql: SqlStorage) {
    ManagedEffectProvenances.createTable(sql);
  }

  /** The table, created on a linked Channel only (link commit or load), never by a legacy path. */
  static createTable(sql: SqlStorage): void {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS managed_effect_provenance (id TEXT PRIMARY KEY, body TEXT NOT NULL, expires_at INTEGER NOT NULL)",
    );
  }

  /** Called in the enqueue transaction, before any callback can dispatch. */
  record(value: ManagedEffectProvenance, now = Date.now()): void {
    if (
      !Number.isFinite(now) ||
      !value.id ||
      value.id.length > 256 ||
      !value.targetExecutionId ||
      value.targetExecutionId.length > 256 ||
      !value.requestId ||
      value.requestId.length > 200 ||
      value.actor.kind !== "person" ||
      !value.actor.personId ||
      !value.actor.githubId ||
      value.actor.personId.length > 256 ||
      value.actor.githubId.length > 256 ||
      !value.action ||
      value.action.length > 100 ||
      resourceKey(value.resource).length > 2000 ||
      value.workspace !== value.resource.id ||
      !Number.isSafeInteger(value.generation) ||
      value.generation < 1 ||
      !Number.isFinite(value.credentialExpiresAt) ||
      value.createdAt !== now ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= now ||
      value.expiresAt > value.credentialExpiresAt ||
      value.expiresAt > now + MANAGED_OUTCOME_TTL_MS
    )
      throw new AuthorityUnavailable();
    this.sql.exec("DELETE FROM managed_effect_provenance WHERE expires_at<=?", now);
    const prior = this.sql
      .exec<{ body: string }>("SELECT body FROM managed_effect_provenance WHERE id=?", value.id)
      .toArray()[0];
    // Even an identical replay cannot replace/extend the original lifetime.
    if (prior) throw new AuthorityUnavailable();
    if (
      this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM managed_effect_provenance").one().n >= MANAGED_RECORD_CAP
    )
      throw new AuthorityUnavailable();
    // Explicit allowlist: extra caller properties can never persist credentials.
    const body: ManagedEffectProvenance = {
      id: value.id,
      actor: { kind: "person", personId: value.actor.personId, githubId: value.actor.githubId },
      credentialExpiresAt: value.credentialExpiresAt,
      workspace: value.workspace,
      generation: value.generation,
      targetExecutionId: value.targetExecutionId,
      action: value.action,
      resource: {
        kind: value.resource.kind,
        organizationId: value.resource.organizationId,
        id: value.resource.id,
        channel: value.resource.channel,
        targetId: value.resource.targetId,
        ownerPersonId: value.resource.ownerPersonId,
        operation: value.resource.operation,
        hostId: value.resource.hostId,
      },
      requestId: value.requestId,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
    };
    this.sql.exec(
      "INSERT INTO managed_effect_provenance VALUES(?,?,?)",
      value.id,
      JSON.stringify(body),
      value.expiresAt,
    );
  }

  /** Missing legacy provenance is a permanent denial, never reconstructed. */
  resolve(
    id: string,
    workspace: string,
    generation: number,
    targetExecutionId: string,
    now = Date.now(),
  ): ManagedEffectProvenance | null {
    if (!Number.isFinite(now)) return null;
    const row = this.sql
      .exec<{ body: string }>("SELECT body FROM managed_effect_provenance WHERE id=? AND expires_at>?", id, now)
      .toArray()[0];
    if (!row) return null;
    const value = JSON.parse(row.body) as ManagedEffectProvenance;
    return value.workspace === workspace &&
      value.generation === generation &&
      value.targetExecutionId === targetExecutionId &&
      now < value.credentialExpiresAt
      ? value
      : null;
  }

  remove(id: string): void {
    this.sql.exec("DELETE FROM managed_effect_provenance WHERE id=?", id);
  }

  /** Managed Directive queues cannot retain or revive rows with no native evidence.
   * Call only from the linked branch, in the same transaction as enqueue/pruning.
   * Interrupts still awaiting a result have no queue row, so their live evidence
   * is retained until settlement, expiry, execution end or invalidation.
   */
  pruneDirectiveQueues(workspace: string, generation: number, now = Date.now()): void {
    if (!Number.isFinite(now) || !Number.isSafeInteger(generation) || generation < 1) throw new AuthorityUnavailable();
    this.sql.exec("DELETE FROM managed_effect_provenance WHERE expires_at<=?", now);
    for (const table of ["directive_holds", "directive_deliveries"] as const) {
      this.sql.exec(
        `DELETE FROM ${table} WHERE NOT EXISTS (
          SELECT 1 FROM managed_effect_provenance p WHERE p.id=${table}.id
          AND p.expires_at>? AND json_extract(p.body,'$.credentialExpiresAt')>?
          AND json_extract(p.body,'$.workspace')=? AND json_extract(p.body,'$.generation')=?
          AND json_extract(p.body,'$.resource.targetId')=${table}.agent
        )`,
        now,
        now,
        workspace,
        generation,
      );
    }
  }

  endExecution(executionId: string): void {
    this.sql.exec(
      "DELETE FROM managed_effect_provenance WHERE json_extract(body,'$.targetExecutionId')=?",
      executionId,
    );
  }

  clear(): void {
    this.sql.exec("DELETE FROM managed_effect_provenance");
  }
}
