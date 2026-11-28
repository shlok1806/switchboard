# 0059 (draft): Reserve a foreign Host spawn before requesting owner consent

Status: proposed, 2026-11-28; owner ruling R19. Independent Antigravity (Gemini)
design GO is required before implementation. No runtime behavior changes here.

## Context

[FACT-CODE] Current consent resolution needs an existing execution
(`worker/src/organization.ts:912`), but Host spawn precedes registration
(`worker/src/hosts.ts:401`, `:535`). A supplied Host name or Channel allow-list
cannot establish native machine ownership. Organization verifies completed enrollment
provenance and current execution/member state (`worker/src/organization.ts:1074`).

[FACT-CODE] Prepared registration already consumes dual receipts before shared
registration effects (`worker/src/channel.ts:3335`), activates with fresh apply
authority (`worker/src/organization.ts:1877`) and verifies applied proof before
completion/credential issuance (`worker/src/organization.ts:2007`). Existing Host
ownership is immutable with multiple execution attachments
(`worker/src/registration-enrollments.ts:40`, `:69`).

## Decision

[DECISION] Add a bounded Organization-local inactive spawn reservation precursor,
with reserved execution ID, verified Host owner, requester, exact Host, canonical
spawn fingerprint including mandatory targetPrincipalId, expiry and binding generation.
TTL is capped by requester session and target AgentGrant expiry, not a nonexistent human grant. Owner consent targets this exact
reservation through decide() using workspace.read/consent.issue and terminal_control
kind; execution start still requires its separate START policy. Host-owner-managed target principal is required: both requester and Host owner must
manage it with live effective authority; preserve existing managesPrincipal checks. No action vocabulary,
DO or service binding is added. Consent grants only this spawn, never later input,
approval or private-read authority. Unknown ownership and unavailable authority deny.

[DECISION] The Host owner owns the resulting execution/agent; the requester is a
separate attribution and authority subject. This preserves native identity construction
(`cli/src/host/supervisor.ts:443`). Host owners control their machine; requesters can
cancel pending requests but acquire no ownership or general revocation power over
another owner's execution. Workspace/admin authority cannot replace Host consent or
local roots, mode, capacity, owner and allow-list limits.

[DECISION] Join the precursor one-to-one to the existing verified-owner prepared-intent
protocol when the native session is known. Recheck exact consent, requester and owner
authority, enrollment provenance, fingerprint and generation at dispatch, registration
activation/apply/completion and result release. Both original permits are consumed
before TXN-1's immutable intent; TXN-2 uses live queue/Task state. No additional
enrollment writer or alternate registration algorithm. Consumed permits are not refunded.

[DECISION] Expiry, cancellation, revocation and mismatch forbid subsequent effects;
retries observe durable proof without replaying commands or secrets. Already dispatched
process launch and committed registration cannot be undone atomically across machines.
Use fenced expiry, local termination of unregistered launches, existing reconciliation
and truthful applied-failed state. B4 owns authenticated command leases/local checks;
B3b must not bypass that gate. Unlinked behavior remains unchanged.

The full fields, state/status contracts, test matrix, WIP/D5 ledger and implementation
sizing are in `m1/p3/P3_B3B_RESERVATION_DESIGN.md:1`.

[DECISION] Separate advisory Host metadata bootstrap from enrollment. Immutable owner
records protect updates after attachments end; before first enrollment, a manager can
create only their verified session's own advisory Host metadata. This creates no trust.
All Host operations exclude admin bypass; owner config requires strict owner equality,
control requires both member-role action and owner-or-exact-consent. Spawn consent
matches reservation targetId, reserved execution and fingerprint only; never later control.

[DECISION] Specify reserve/dispatch/status/descriptor/cancel facade operations and HTTP
paths in the design §3. Non-manager owners can review/cancel via workspace.read.
Bind spawn and every descriptor field (including model) before registration TXN-1;
reuse the reserved execution ID. Continuation requires independent requester and receiving
Host-owner handoff authority with predecessor-owner consent and capped deadlines.

[DECISION] Dispatch uses <=2s prepare/confirm/send fences with durable local proof,
idempotent abort and deadline-based reconciliation. Missing confirmation fails closed,
releases the fence and never redispatches ambiguous sends. Reservation-consent deletion
works before an execution exists and cancels pending work; registration cancellation
also terminally closes its spawn reservation. See design §4 for exact phase fences.

## Consequences

[DECISION] Human consent can precede execution identity without an authorizing active
execution or broad reusable machine grant. A short Organization precursor and extra
policy checks are accepted; pending state is bounded and capacity fails closed.
Registration's existing per-Host in-flight exclusion remains a retryable 409 fence
(`worker/src/registration-reservations.ts:79`), compatible with R17 multiple completed
attachments. No distributed transaction or exactly-once process launch is claimed.

## Alternatives considered

[DECISION] Consent to a nonexistent execution cannot prove target correlation. An
unscoped Host allow-list or admin override breaks DD-1. Fingerprint-only consent was
not selected by the owner; R19 selected reserve-first. Giving the requester ownership
would require changing native session/AgentId ownership and is unnecessary for foreign
Host requests. A parallel registration pipeline would duplicate existing security
fences and recovery machinery.
