import type { NativeResult } from "../../shared/src/m1";
import { type ManagedEffectProvenance, ManagedEffectProvenances } from "./managed-effect-provenance";
import { appendManagedOutcome } from "./managed-retention";
import type { ChannelAuthorization } from "./organization";
import { authorityRequest, LocalMutationPermits, type MutationPermit } from "./policy-permits";
import { type StreamLease, streamLeaseCurrent } from "./stream-lease";

interface EffectBinding {
  version: number;
  state: string;
  workspace: string | null;
  generation: number;
}

/** Channel-owned delayed-effect boundary. Evidence is never an authorization cache.
 * The caller supplies only synchronous local predicates and a synchronous effect.
 * Recipient identity/queue correlation must be checked by current(), on BOTH sides
 * of the authority await. A missing recipient lease cannot be repaired here.
 */
export async function dispatchManagedEffect(options: {
  sql: SqlStorage;
  transaction: (write: () => boolean) => boolean;
  binding: () => EffectBinding;
  lease: () => StreamLease | undefined;
  id: string;
  targetExecutionId: string;
  current: (evidence: ManagedEffectProvenance) => boolean;
  issue: (input: ChannelAuthorization) => Promise<NativeResult<MutationPermit>>;
  effect: () => boolean;
}): Promise<boolean> {
  const binding = { ...options.binding() };
  if (binding.version !== 1 || binding.state !== "linked" || !binding.workspace) return false;
  const evidence = new ManagedEffectProvenances(options.sql);
  const permits = new LocalMutationPermits(options.sql);
  const resolve = () => {
    const live = options.binding();
    if (
      live.version !== 1 ||
      live.state !== "linked" ||
      live.workspace !== binding.workspace ||
      live.generation !== binding.generation
    )
      return null;
    const source = evidence.resolve(
      options.id,
      binding.workspace as string,
      binding.generation,
      options.targetExecutionId,
    );
    return source &&
      options.current(source) &&
      streamLeaseCurrent(options.lease(), live, permits.revisionFloor(binding.workspace as string))
      ? source
      : null;
  };
  const source = resolve();
  if (!source) return false;
  const requestId = crypto.randomUUID();
  try {
    const result = await authorityRequest(() =>
      options.issue({
        actor: source.actor,
        action: source.action,
        resource: source.resource,
        generation: source.generation,
        requestId,
        targetExecutionId: source.targetExecutionId,
        credentialExpiresAt: source.credentialExpiresAt,
      }),
    );
    if (!result.ok) return false;
    return options.transaction(() => {
      const latest = resolve();
      const lease = options.lease();
      // One consistent authority revision for recipient eligibility and effect.
      // A newer receipt never silently upgrades an older recipient lease.
      if (!latest || !lease || lease.policyRevision !== result.policyRevision) return false;
      permits.observeRevision(latest.workspace, result.policyRevision);
      permits.install(result.value);
      if (
        !permits.consume(result.value.id, {
          actor: latest.actor,
          action: latest.action,
          resource: latest.resource,
          requestId,
          generation: latest.generation,
          policyRevision: result.policyRevision,
        })
      )
        return false;
      // Reserve bounded audit capacity before an irreversible socket effect.
      // This records intent, never claims that the remote machine applied it.
      appendManagedOutcome(options.sql, "managed_outcome_outbox", result.value.id, {
        actor: latest.actor,
        action: latest.action,
        resource: latest.resource,
        requestId,
        policyRevision: result.policyRevision,
        outcome: "external_intent",
        at: Date.now(),
      });
      // Storage and predicates can consume time even without yielding. Fence again
      // after consumption, immediately before the actual effect.
      if (
        !resolve() ||
        options.lease()?.policyRevision !== result.policyRevision ||
        Date.now() >= result.value.expiresAt
      )
        return false;
      // No await between the final fence and synchronous dispatch.
      return options.effect();
    });
  } catch {
    // Includes RPC outage/timeout. A late receipt never dispatches an effect.
    return false;
  }
}
