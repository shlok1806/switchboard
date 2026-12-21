/** Internal DO fetch only. The public Worker never forwards this path or body.
 * This protocol can only remove authority; it cannot supply an actor or a lease.
 */
export const POLICY_INVALIDATION_PATH = "/internal/m1/policy-invalidation";

export type PolicyInvalidation = {
  workspace: string;
  channel: string;
  revision: number;
};

export interface PolicyInvalidationAcknowledgment {
  workspace: string;
  revision: number;
  generation: number;
}

export function policyInvalidation(value: unknown): value is PolicyInvalidation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === 3 &&
    typeof row.workspace === "string" &&
    row.workspace.length > 0 &&
    row.workspace.length <= 200 &&
    typeof row.channel === "string" &&
    /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(row.channel) &&
    row.channel.length <= 201 &&
    Number.isSafeInteger(row.revision) &&
    (row.revision as number) >= 1
  );
}

/** An HTTP success without evidence of the exact fence is not an acknowledgment. */
export function acknowledgesPolicyInvalidation(value: unknown, row: PolicyInvalidation): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const acknowledgment = value as Partial<PolicyInvalidationAcknowledgment>;
  return (
    acknowledgment.workspace === row.workspace &&
    Number.isSafeInteger(acknowledgment.revision) &&
    (acknowledgment.revision ?? 0) >= row.revision &&
    Number.isSafeInteger(acknowledgment.generation) &&
    (acknowledgment.generation ?? -1) >= 0
  );
}
