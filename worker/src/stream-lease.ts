/** Authority-issued eligibility only. Content/control need their own decisions. */
export interface StreamLease {
  workspace: string;
  generation: number;
  policyRevision: number;
  leaseExpiresAt: number;
}

/** Synchronous boundary; never extends the authority's absolute deadline. */
export function streamLeaseCurrent(
  lease: StreamLease | null | undefined,
  binding: { version: number; state: string; workspace: string | null; generation: number },
  revisionFloor: number,
  now = Date.now(),
): boolean {
  return !!(
    lease &&
    binding.version === 1 &&
    binding.state === "linked" &&
    lease.workspace === binding.workspace &&
    Number.isSafeInteger(lease.generation) &&
    lease.generation === binding.generation &&
    Number.isSafeInteger(lease.policyRevision) &&
    lease.policyRevision >= 1 &&
    lease.policyRevision >= revisionFloor &&
    Number.isFinite(now) &&
    Number.isFinite(lease.leaseExpiresAt) &&
    now < lease.leaseExpiresAt
  );
}
