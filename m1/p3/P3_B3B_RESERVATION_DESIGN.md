# B3b cross-owner Host spawn reservation design

Status: proposed for independent Antigravity (Gemini) review; **no build before GO**.
Authority: owner R19, R10–R15, R17, DD-1; Package 3 only. Documents only.
All prescriptions below are proposed behavior, not claims of shipped implementation.

## 1. Existing seams and bounded extension

Existing registration reservations are Organization-local, explicitly non-authorizing
correlation records (`worker/src/registration-reservations.ts:5`); their immutable
payload includes execution, Host, owner, actor, request and dual permit IDs
(`worker/src/registration-reservations.ts:9`). Their lifetime is at most 30 seconds
(`worker/src/registration-reservations.ts:123`). Channel TXN-1 consumes both permits
and writes only a prepared intent (`worker/src/channel.ts:3335`); Task synchronization
precedes activation and TXN-2 reads live local state (`worker/src/channel.ts:3390`).
Organization activation creates an execution, but it is unusable until apply and
completion (`worker/src/organization.ts:1876`). Completion verifies applied proof
and current authority before issuing credentials (`worker/src/organization.ts:2004`).

Reuse these phases, proofs, cancellation and receipt primitives. Add a small
Organization-local **spawn reservation** precursor, linked one-to-one to the existing
registration reservation when the CLI session becomes known. It reserves an execution
ID, not an active execution or credential. Do not stretch the existing 30-second
registration TTL over human consent. Do not create a parallel registration algorithm.
No new DO/service binding, Channel rename, CLI adapter or session-ID change.

The current registration request allowlist is not a spawn fingerprint (it excludes
model, permission mode and brief: `worker/src/registration-intents.ts:62`). Introduce
a separate canonical spawn descriptor rather than silently reusing that serializer.
The current pending-registration Host uniqueness index serializes registrations on
one Host (`worker/src/registration-reservations.ts:79`); retain it as a short-lived
409 contention fence, not a permanent one-execution-per-Host restriction.

## 2. Ownership and authority

**Execution owner is the Host owner for this minimal extension.** The requester is
recorded separately as the Person asking for work; requesting a spawn does not acquire
ownership of the resulting agent, its private session, or its machine. This preserves
native AgentId/session ownership: the supervisor constructs AgentId with its configured
Person (`cli/src/host/supervisor.ts:443`), and prepared registration binds owner to
verified actor (`worker/src/channel.ts:3317`). Foreign hosting here means another
Person requests an agent on the owner's machine, not a transfer of agent identity.

Resolve Host owner from Organization's immutable Host-owner record plus a current
verified enrollment attachment, never by splitting a supplied HostId or trusting a
login. Existing owner immutability and per-execution attachments are in
`worker/src/registration-enrollments.ts:40` and `:69`; current use verifies execution,
membership and completed provenance (`worker/src/organization.ts:1074`). Missing,
revoked, ambiguous or mismatched evidence denies. A caller Host reference is a lookup
hint only. New Host metadata registration cannot enroll a Host; bootstrap still
requires the owner's verified-handoff registration.

The Host owner can cancel reservations, revoke machine consent, revoke their execution
and remove its enrollment. The requester can cancel their own pending reservation or
withdraw their request; after completion, they cannot revoke another owner's execution
merely because they requested it. Authorized execution revocation through existing
policy remains possible; it never grants machine input or private read rights.
Host-owner consent revocation cancels pending work and prevents further control; for an
already active agent it withdraws the requester's machine authority, without pretending
to undo completed registration. Execution termination is a separate authorized operation.
R17 attachments remain independently revocable; ending one does not transfer Host
ownership or revoke unrelated attachments. Choose and bind one exact active provenance
attachment at reservation time; its revocation invalidates that pending reservation.

START remains manager-only, including own-Host starts. Both requester START authority
and Host owner's verified-handoff START authority are required; an owner unable to
start can consent but completion still denies. Leads retain subtree/own-Person limits
(`worker/src/hosts.ts:595`, `:789`); no new delegated START exception.
A Workspace grant/admin role or local allow-list alone never controls a foreign Host.
Read/screen consent never authorizes input, approvals, stop, pause, resume or spawn.

## 3. Reservation record, fingerprint and consent

Create lazily in Organization, in a synchronous decide-authorized transaction with
redacted audit. Fields: schemaVersion, reservationId, reservedExecutionId,
organizationId, workspaceId, channelId, bindingGeneration, requesterPersonId and
verified numeric identity, optional requestingExecutionId/principalId, hostId,
hostOwnerPersonId, provenanceEnrollmentIntentId/executionId, canonicalDescriptor,
fingerprint, idempotencyKey, createdAt, expiresAt, state, consentId, dispatchId,
linkedRegistrationReservationId/intentId, updatedAt and terminalReason enum.
Immutable identity/descriptor fields; mutable lifecycle fields only. IDs confer no
bearer authority. Do not preallocate or alter the eventual native AgentId/sessionId.

Fingerprint = SHA-256 of versioned fixed-order JSON array of: org, Workspace,
Channel, generation, exact resolved Host, verified Host owner, provenance attachment,
requester Person, requesting execution/principal (or null), CLI kind, normalized
absolute cwd, permissionMode with explicit default, nickname/model/brief (explicit
null for omission), predecessor AgentId **and current executionId** (or null),
librarian boolean, Lead AgentId/executionId (or null). Reject unknown input fields.
Include exact brief bytes; never audit brief/cwd/model or the descriptor. Any change
requires a new reservation and consent. Default Host selection happens before freeze.
Bounds reuse spawn parsing limits (`worker/src/hosts-api.ts:240`; wire fields:
`shared/src/hosts.ts:147`); descriptor cap 16 KiB, key/IDs 256 bytes, fingerprint
fixed 64 hex characters. Fingerprint is request correlation, never a credential digest.

Unique (workspace,generation,requester,idempotencyKey); exact retry returns recorded
non-secret state, changed fingerprint returns 409. Unique reservedExecutionId and
linked registration intent. One dispatched unfinished reservation per Host; multiple
waiting reservations allowed within cap, dispatch races yield 409 without side effects.
Use 10-minute absolute reservation expiry capped by requester credential/grant expiry;
consent expires no later, never renewed by replay. Cap 1,024 records, terminal retention
24 hours; prune expired terminal rows, retain unresolved completion evidence and refuse
new records with 503 at capacity. These constants follow existing bounded record
practice (`worker/src/managed-retention.ts:2`); this longer precursor TTL is new.

Expose reservation prepare/status/cancel as managed spawn protocol operations through
the shared facade, not bare actor-free RPCs. POST spawn without a reservation creates
one and returns 202 with requester-visible status; it does not dispatch. Consent uses
the existing consent API with targetId=reservationId and kind=terminal_control,
scoped additionally to operation=host.spawn and fingerprint. Consent IDs cannot be
used as execution-target consents later. Host owner reviews the exact descriptor via
an owner-only fresh policy check; ordinary status returns IDs/state only.

Consent issuance calls **decide(actor, workspace.read, resource, ctx)** with
operation=consent.issue, targetId=reservationId, hostId, workspace/org/Channel and
ownerPersonId=verified Host owner. Extend trusted consentIssuance context to resolve
an inactive reservation, not an arbitrary nonexistent execution. Existing issuance
uses workspace.read and verified owner context (`worker/src/policy.ts:256`), while
the current resolver requires an existing execution (`worker/src/organization.ts:912`).
Require active org AND Workspace issuer membership, exact enrollment owner equality,
current requester, binding, unexpired reservation and exact fingerprint in decide().
No admin bypass. Write consent/state/audit atomically; bump policy revision on revoke.
Do not add action vocabulary. Spawn execution uses agent.execution.start with exact
operation=host.spawn:<reservationId>:<fingerprint>, targetId=reservedExecutionId,
hostId and ownerPersonId. Extend decide's control predicate to require the scoped
terminal_control consent in addition to START, not instead of it (existing separate
control predicate/consent branch: `worker/src/policy.ts:230`, `:269`).

Consent grants only this spawn. Subsequent private reads and machine control require
fresh target-execution authority and separate exact consent; no automatic conversion.
Audit reserve/consent/revoke/dispatch/prepare/activate/apply/complete/cancel/expire
using correlation IDs, actors, generation/revision, timestamps and outcome enum only.
No credentials, codes, hashes of credentials or raw prompts in Channel storage/audit.

## 4. State machine and exact-effect fences

| State | Visibility and transition |
| --- | --- |
| reserved | Org-only inactive execution identity; requester/Host owner may inspect scoped status; no roster, Event, Host frame or execution credential. |
| consented | Owner consent recorded; still no shared effect. Requester explicitly retries dispatch; consent alone launches nothing. |
| dispatched | Fresh START + exact consent check; one-use <=2s permit consumed with local pending-spawn intent/outcome; only then bounded Host frame dispatch. No Agent registration yet. |
| registration-prepared | Owner's verified handoff binds the same reservedExecutionId and spawn descriptor to the normal registration reservation; TXN-1 consumes BOTH permits, immutable intent only. |
| activating/applying | Current requester START, owner handoff/start, consent, provenance, generation, exact descriptor and dual-consumption proof checked; activation issues fresh apply receipt. TXN-2 runs existing registration on live state. |
| active | Organization verifies durable apply proof, completes matching reservation/enrollment, issues credential once. Fresh release check returns SafeAgent only. |
| cancelled/expired/failed | No future dispatch, activation or credentials; retained non-secret tombstone. Already committed effects are reported accurately, never represented as rolled back. |

“Registration completion activates only the matching reservation” means public usable
activation only at completion. Internal existing activation-before-TXN-2 remains; no
usable credentials while incomplete (`worker/src/organization.ts:1876`). Bind the spawn
reservation ID/fingerprint into immutable registration payload/proof and the exact
permit operation. Resource keys already include target, owner, operation and Host
(`worker/src/policy-permits.ts:33`); extend operations rather than omit fingerprint.

After every await reread binding/local state and current authority. Complete Task
sync before apply permit. Compare authority revisions across compound checks and
consume permits with write/outcome synchronously; no await between final check and
send. Registration reads **live** Claims/deliveries/Directives/Tasks at TXN-2, not a
reservation-time snapshot. No Person join, queue drain, Agent, Event, Task, enrollment,
waiter resolution or broadcast in TXN-1. Existing enrollment evidence is written only
by proof-checked Organization completion (`worker/src/organization.ts:2004`), derived
from TXN-2 verified-handoff proof; do not add another enrollment writer.

Expiry, cancellation by requester/owner, consent revocation, changed Host/requester/
owner/fingerprint/provenance/parent/binding/generation or inactive authority blocks
all later phases. Consumed permits never refunded; expired/cancelled registration
requires a new handoff and new reservation/consent. Idempotent cancellation cannot
resurrect or erase an applied record. Concurrent cancellation/dispatch is serialized
by Organization authority and existing permit invalidation/deadline fences; revoke
completion uses the common <=2s invalidation deadline, never per-Host serial waits.

Crashes before TXN-2 leave no registration shared effects. Recover from durable proof,
not an in-memory waiter; replay observes state and never redispatches a launched spawn
or returns a secret. Crash after TXN-2/lost completion retries the existing completion
proof idempotently; no second registration algorithm, queue drain or Event append.
Authority denial ends/fences the incomplete execution and records applied-failed;
never claim already committed registration was undone. Pre-apply timeout expires the
intent with zero registration effects. Organization timeout/unavailable always bounded
503, without granting permission or replaying a command.

A dispatched command may already have launched a process: zero **external** effects
cannot be promised after dispatch. CLI keeps an expiring launch correlation, refuses
expired/duplicate/mismatched commands and terminates an unregistered launch on timeout;
late registration fails closed. No orphan receives managed credentials. B4 supplies
managed transport leases, authenticated Host result correlation and local rechecks;
B3b must not open an unfenced command transport to make tests pass.

Status contract: 400 malformed bounded input; 401 invalid authentication; 403 known
Workspace operation denied without identifying a target; 404 for hidden/missing
Host/reservation/agent, foreign scope or target-specific denial; 409 only after
visibility admission for conflict, used key with different descriptor or invalid
transition; 503 bounded authority/capacity failure. Do not replace a timeout with 404.
Successful reservation/status/cancel 202/200/200; spawn uses existing 201 with Agent or
202 pending contract (`worker/src/hosts-api.ts:245`). Nonmembers get no IDs/counts/
cursors/descriptor bytes, and inaccessible reservation IDs cannot become an oracle.

## 5. H36 family mapping and B4 boundary

All descriptors use the shared facade plus decide and existing extra limits, not
independent role/membership authorization. Bare Host RPCs stay deny-by-default.

| Family | Policy/action and exact resource; extra ceiling; reservation |
| --- | --- |
| list | workspace.read, host.list; allowlisted minimal Host summary/counts only after admission/release; roots/allow entries owner-only; none. |
| register/update | workspace.manage, host.register:<HostId>:<descriptor hash>; verified enrolled owner only, no bootstrap ownership from POST; exact permit at local metadata commit; none. |
| remove | workspace.manage, host.remove:<HostId>; enrolled owner only, invalidate pending work, exact commit permit; none. |
| allow | workspace.manage, host.allow:<HostId>:<change hash>; enrolled owner only plus existing signed machine-local protocol; exact intent/commit permits; none. |
| own spawn | agent.execution.start, exact Host/descriptor; manager + verified owner + local roots/mode/capacity/librarian constraints; no consent-wait precursor, normal prepared registration still mandatory. |
| foreign spawn | agent.execution.start plus exact reservation terminal_control; same local ceilings, requester and owner checks above; precursor required. |
| stop | agent.execution.revoke, host.stop:<executionId>; exact enrolled Host, target owner/terminal_control, Lead subtree, local allow; exact permit before effect; none. |
| pause/resume | agent.execution.revoke for pause; agent.execution.start for resume; host.pause/resume:<executionId>; exact Host-owner consent for non-owner, local limits; resume uses existing paused session/registration protocol, never a foreign fresh-spawn shortcut. |

Each control predicate belongs in decide as an additional constraint, including admin
paths. Host-local signed allow changes remain required (`worker/src/hosts-api.ts:207`);
server receipts never substitute for local proof. Existing local requester, realpath
roots/mode checks are `cli/src/host/check.ts:60`, `:98`, `:133`; supervisor dispatches
frames and capacity-checks resume (`cli/src/host/supervisor.ts:307`, `:532`). B4 must
bind UUID requester/owner/execution/reservation plus fingerprint to authenticated
frames; login is display/local mapping only, never native ownership proof. Machine
capacity and trust keys remain local. Do not change adapters or Host launch semantics.
Stop/pause/resume pending result release rechecks exact execution/Host/request/revision;
spawn returns SafeAgent via same-revision target-read + operation release fence.
Unlinked paths retain the loaded-binding synchronous skip before any new work;
generation-zero sockets remain untagged. Command frames W16 remain B4; B3b HTTP intent handlers may return pending/503 until a
fenced transport is available, but must not be declared complete machine control.

## 6. Test and saved-WIP plan

For **each** H36 family add positive real managed HTTP/RPC-handler tests and negative
matrix: nonmember, foreign org, foreign Workspace, revoked execution, expired execution,
wrong generation (including change during final permit await), insufficient role and
scope. Use valid execution actors before denying human-only operations; no helper-only
coverage. Assert zero unauthorized reads/counts/cursors and unchanged Host/spawn/resume/
Agent/Task/Event/queue/enrollment tables, zero frames/waiters/Relay before admission.
Test exact permit consumption, duplicate receipt, expiry and authority timeout =>503.

Owner/control cases: own Host succeeds without cross-owner consent; foreign manager
with local allow still denies absent consent; admin cannot override; issuer not owner,
inactive issuer, another Host/reservation/fingerprint/recipient, expired/revoked consent,
read/screen-for-control all deny. Verify two attachments on one immutable Host owner,
independent revocation, unknown Host metadata cannot enroll, no trust-key replacement.
Foreign reservation success through reserve/owner consent/dispatch/real registration/
completion; test each mismatch field, expiry/cancel at every await, competing requests,
changed idempotency payload, lost response, lost completion, duplicate frame and restart.
Assert single apply/Event/queue effect, no replay secret, no usable incomplete execution,
no private SafeAgent markers after release denial. CLI tests exercise real local frame
handler: roots/mode/allow/capacity, stale lease/generation, deduplication and launch expiry
in B4. Test unlink/relink fences and unchanged unlinked fast synchronous branch.

Saved WIP is evidence only; not applied here:
`/home/box/engineering-workspace/engineering-ops/projects/switchboard-m1/wip/p3_51_b3b_wip.patch`
and sibling `p3_51_b3b_wip_untracked.tgz`. Keep B2R-1 additions at
`worker/test/managed-agent-controls.test.ts:380` onward and B2R-2 additions at
`worker/test/managed-integration-actors.test.ts:299` onward as-is. Keep B2R-3 stale
inventory correction; replace H36 design-blocked wording with actual per-family
implementation/gate state only when built. Mark saved notes B3b blocker **RESOLVED BY
OWNER RULING R19**, retaining history and this design's review requirement.

D5 ledger for archived `worker/test/managed-host-authority.test.ts`:
lines 9–11/24: blanket closed-family explanation/title -> opened-family tests with
exact positive fixtures plus preserved advisory-only denial fixtures.
Lines 47–49: blanket 404/no-change -> authorized-family success/expected exact effect
ONLY for newly positive cases; retain all three assertions in negative cases. The
archived fixture has advisory-only Host ownership, so it must STILL deny owner/control
writes; do not simply flip its expected status. List positive replacement cases with
exact built line numbers in B3b notes/DONE. Lines 52–72 remain negative unchanged:
agent.execution.start is not a consent kind; fabricated non-reservation target cannot
receive terminal_control. Add valid reservation consent positives separately.
No other assertion loosening. Tests at 0bfb31f byte-identical; R16 pinned
`worker/test/managed-registration.test.ts` untouched. R17 SafeAgent adjustments only
within its explicit allowance, with exact old/new ledger if any are needed.

## 7. Build sizing and architectural judgment

Continue existing M1-P3-B3b in three Codex runs, each gateable, not three new packages:
1. Organization precursor/storage/consent policy: organization.ts, policy.ts,
   shared/src/m1.ts and small spawn-reservation module; approximately +350–550 lines,
   +250–400 handler/storage tests; risk exact-target/idempotency and provenance fences.
2. H36 facade/Channel/Hosts intent hooks and registration linkage: managed-channel.ts,
   policy-permits.ts as needed, channel.ts, hosts-api.ts, hosts.ts,
   registration-reservations.ts/intents.ts; approximately +450–700/-80 lines,
   +400–600 tests; risk no effects before receipt and live-state apply ordering.
3. Complete per-family negative/race/recovery tests, WIP carry-forward and inventory/
   notes/D5 ledger; approximately +350–550 test lines and +80–150 doc lines; manager
   gates and independent review. Write m1/p3/B3b_DONE.md only after scope complete,
   explicitly identifying B4 transport dependencies and actual test results.
B4 owns CLI/frame lease work (approximately +150–300 implementation and +200–350 tests),
not silently folded into B3b. Reassess estimates if review changes the protocol.

**No disproportionate architectural problem.** One bounded precursor allows consent
before session identity exists, then joins the existing dual-permit prepared-intent
protocol without changing ownership or the registration algorithm. Short per-Host
registration serialization is intentional and retryable. No distributed rollback or
exactly-once process launch is claimed. Antigravity must check ownership semantics,
pre-dispatch consent, activation visibility, timeout/replay and the B3b/B4 seam before GO.

Validation: tests/typecheck/lint not run (documents-only task explicitly prohibits tests).
