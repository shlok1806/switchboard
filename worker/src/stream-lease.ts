/**
 * What authenticated a stream, by reference only: never a token, secret, digest or cookie.
 * Renewal re-decides from this reference with every check the original credential got except
 * the secret, which the stream proved once at admission (B4a-1 design, P3_IMPLEMENTATION_NOTES).
 * An execution's renewal ends when its credential rotates or is revoked (the generation moves
 * on); a Person's ends at the native session's own expiry and on directory disassociation.
 *
 * `ownerPersonId` is who owns the execution, from the Organization's own record. It never changes
 * and authorizes nothing: it only says whose share of the Channel's frame budget pays. A
 * subject without it still renews, but its frames are dropped.
 */
export type LeaseSubject =
  | { kind: "person"; personId: string; githubId: string; sessionExpiresAt: number }
  | {
      kind: "execution";
      executionId: string;
      credentialId: string;
      credentialGeneration: number;
      ownerPersonId?: string;
    };

/** Authority-issued eligibility only. Content/control need their own decisions. */
export interface StreamLease {
  workspace: string;
  generation: number;
  policyRevision: number;
  leaseExpiresAt: number;
}

/** What a live managed socket holds: the lease, and beside it the reference that renews it. */
export interface HeldLease {
  lease: StreamLease;
  subject: LeaseSubject;
}

/** Renewal starts this long before expiry, so one bounded authority call fits before it. */
export const LEASE_RENEW_AHEAD_MS = 2500;

/** The least time between two tries, so an unavailable authority is retried, not spun on. */
export const LEASE_RETRY_MS = 250;

/** How long an answer to a frame may still be sent, counted from before the Organization was asked. */
export const ANSWER_MS = 2000;

/**
 * Why `issueStreamPermit` refuses an execution whose verified actions leave out the frame's own:
 * the one refusal that stands until policy changes. Only this one is passed on to a client, which
 * drops what was refused. Every other refusal may be gone on the next try.
 */
export const STREAM_ACTION_DENIED = "stream_action_denied";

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

/** Exact shape check for a subject crossing the internal RPC boundary; extra fields deny. */
export function leaseSubject(value: unknown): value is LeaseSubject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  const keys = Object.keys(s).sort().join(",");
  if (s.kind === "person")
    return (
      keys === "githubId,kind,personId,sessionExpiresAt" &&
      typeof s.personId === "string" &&
      s.personId.length > 0 &&
      s.personId.length <= 200 &&
      typeof s.githubId === "string" &&
      /^[1-9][0-9]{0,19}$/.test(s.githubId) &&
      Number.isSafeInteger(s.sessionExpiresAt)
    );
  if (s.kind === "execution")
    return (
      (keys === "credentialGeneration,credentialId,executionId,kind" ||
        (keys === "credentialGeneration,credentialId,executionId,kind,ownerPersonId" &&
          typeof s.ownerPersonId === "string" &&
          s.ownerPersonId.length > 0 &&
          s.ownerPersonId.length <= 200)) &&
      typeof s.executionId === "string" &&
      s.executionId.length > 0 &&
      s.executionId.length <= 300 &&
      typeof s.credentialId === "string" &&
      s.credentialId.length > 0 &&
      s.credentialId.length <= 300 &&
      Number.isSafeInteger(s.credentialGeneration) &&
      (s.credentialGeneration as number) >= 1
    );
  return false;
}

/**
 * A renewed lease may replace the one a socket holds only when it is for the same Workspace
 * and generation, is at least as recent in policy, and is itself current. Renewal never
 * revives: the held lease must still be current when the reply is applied.
 */
export function leaseReplaces(
  held: StreamLease,
  renewed: StreamLease,
  binding: { version: number; state: string; workspace: string | null; generation: number },
  revisionFloor: number,
  now = Date.now(),
): boolean {
  return (
    streamLeaseCurrent(held, binding, revisionFloor, now) &&
    streamLeaseCurrent(renewed, binding, revisionFloor, now) &&
    renewed.workspace === held.workspace &&
    renewed.generation === held.generation &&
    renewed.policyRevision >= held.policyRevision
  );
}
