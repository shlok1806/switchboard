# B3b cross-owner Host spawn reservation design
Status: proposed for independent Antigravity (Gemini) review; **no build before GO**. Authority: owner R19, R10–R15, R17, DD-1;
Package 3 only. Documents only. All prescriptions below are proposed behavior, not claims of shipped implementation.

## 1. Existing seams and bounded extension
Existing registration reservations are Organization-local, explicitly non-authorizing correlation records
(`worker/src/registration-reservations.ts:5`); their immutable payload includes execution, Host, owner, actor, request and dual
permit IDs (`worker/src/registration-reservations.ts:9`). Their lifetime is at most 30 seconds
(`worker/src/registration-reservations.ts:123`). Channel TXN-1 consumes both permits and writes only a prepared intent
(`worker/src/channel.ts:3335`); Task synchronization precedes activation and TXN-2 reads live local state
(`worker/src/channel.ts:3390`). Organization activation creates an execution, but it is unusable until apply and completion
(`worker/src/organization.ts:1876`). Completion verifies applied proof and current authority before issuing credentials
(`worker/src/organization.ts:2004`).

Reuse these phases, proofs, cancellation and receipt primitives. Add a small Organization-local **spawn reservation** precursor,
linked one-to-one to the existing registration reservation when the CLI session becomes known. It reserves an execution ID, not an
active execution or credential. Do not stretch the existing 30-second registration TTL over human consent. Do not create a parallel
registration algorithm. No new DO/service binding, Channel rename, CLI adapter or session-ID change.

The current registration request allowlist is not a spawn fingerprint (it excludes model, permission mode and brief:
`worker/src/registration-intents.ts:62`). Introduce a separate canonical spawn descriptor rather than silently reusing that
serializer.

The current pending-registration Host uniqueness index serializes registrations on one Host
(`worker/src/registration-reservations.ts:79`); retain it as a short-lived 409 contention fence, not a permanent
one-execution-per-Host restriction.

## 2. Ownership and authority
**Execution owner is the Host owner for this minimal extension.** The requester is recorded separately as the Person asking for
work; requesting a spawn does not acquire ownership of the resulting agent, its private session, or its machine. This preserves
native AgentId/session ownership: the supervisor constructs AgentId with its configured Person (`cli/src/host/supervisor.ts:443`),
and prepared registration binds owner to verified actor (`worker/src/channel.ts:3317`). Foreign hosting here means another Person
requests an agent on the owner's machine, not a transfer of agent identity.

Resolve Host owner from Organization's immutable Host-owner record plus a current verified enrollment attachment, never by splitting
a supplied HostId or trusting a login. Existing owner immutability and per-execution attachments are in
`worker/src/registration-enrollments.ts:40` and `:69`; current use verifies execution, membership and completed provenance
(`worker/src/organization.ts:1074`). Missing, revoked, ambiguous or mismatched evidence denies. A caller Host reference is a lookup
hint only. Metadata bootstrap is distinct: POST /api/hosts uses workspace.manage and host.register:<HostId>:<descriptor hash>.
Organization looks up immutable host_enrollment_owners (worker/src/registration-enrollments.ts:41). If present, only that UUID owner
may update metadata, even with no active attachments. If absent, only a manager creating their verified session's
hostIdFor(login,name) may write advisory metadata, not either enrollment table; this is not proof of ownership. This breaks the
bootstrap cycle: registration requires local Host metadata (worker/src/channel.ts:3225, :3873), then verified-handoff completion
enrolls it. Unenrolled metadata remains unusable for spawn/control; admins cannot take it over.

The Host owner can cancel reservations, revoke machine consent, revoke their execution and remove its enrollment. The requester can
cancel their own pending reservation or withdraw their request; after completion, they cannot revoke another owner's execution
merely because they requested it. Authorized execution revocation through existing policy remains possible; it never grants machine
input or private read rights. Host-owner consent revocation cancels pending work and prevents further control; for an already active
agent it withdraws the requester's machine authority, without pretending to undo completed registration. Execution termination is a
separate authorized operation. R17 attachments remain independently revocable; ending one does not transfer Host ownership or revoke
unrelated attachments. Choose and bind one exact active provenance attachment at reservation time; its revocation invalidates that
pending reservation.

START remains manager-only, including own-Host starts. Both requester START authority and Host owner's verified-handoff START
authority are required; an owner unable to start can consent but completion still denies. Leads retain subtree/own-Person limits
(`worker/src/hosts.ts:595`, `:789`); no new delegated START exception. A Workspace grant/admin role or local allow-list alone never
controls a foreign Host. Read/screen consent never authorizes input, approvals, stop, pause, resume or spawn.

## 3. Reservation record, fingerprint and consent

Create lazily in Organization, in a synchronous decide-authorized transaction with redacted audit. Fields: schemaVersion,
reservationId, reservedExecutionId, organizationId, workspaceId, channelId, bindingGeneration, requesterPersonId and verified
numeric identity, targetPrincipalId (required), hostId, hostOwnerPersonId, provenanceEnrollmentIntentId/executionId,
canonicalDescriptor, fingerprint, idempotencyKey, createdAt, expiresAt, state, consentId, dispatchId,
linkedRegistrationReservationId/intentId, updatedAt and terminalReason enum. Immutable identity/descriptor fields; mutable lifecycle
fields only. IDs confer no bearer authority. Do not preallocate or alter the eventual native AgentId/sessionId.

Fingerprint = SHA-256 of versioned fixed-order JSON array of: org, Workspace, Channel, generation, exact resolved Host, verified
Host owner, provenance attachment, requester Person, targetPrincipalId, CLI kind, normalized absolute cwd, permissionMode with
explicit default, nickname/model/brief (explicit null for omission), predecessor AgentId **and current executionId** (or null),
librarian boolean, Lead AgentId/executionId (or null). Reject unknown input fields. Include exact brief bytes; never audit
brief/cwd/model or the descriptor. Any change requires a new reservation and consent. Default Host selection happens before freeze.
Bounds reuse spawn parsing limits (`worker/src/hosts-api.ts:240`; wire fields: `shared/src/hosts.ts:147`); descriptor cap 16 KiB,
key/IDs 256 bytes, fingerprint fixed 64 hex characters. Fingerprint is request correlation, never a credential digest.

Unique (workspace,generation,requester,idempotencyKey); exact retry returns recorded non-secret state, changed fingerprint returns
409. Unique reservedExecutionId and linked registration intent. One dispatched unfinished reservation per Host; multiple waiting
reservations allowed within cap, dispatch races yield 409 without side effects. Use 10-minute absolute expiry capped by requester
session credential expiry, target principal active AgentGrant.expiresAt and predecessor-consent expiry (when required); consent
expires no later, never renewed by replay. Cap 1,024 records, terminal retention 24 hours; prune expired terminal rows, retain
unresolved completion evidence and refuse new records with 503 at capacity. These constants follow existing bounded record practice
(`worker/src/managed-retention.ts:2`); this longer precursor TTL is new.

Managed own/foreign POST /api/agents/spawn requires target principalId, validated and frozen as targetPrincipalId (new managed-only
input; existing wire lacks it: shared/src/hosts.ts:147). **Choose Host-owner-managed principal**: both requester and Host owner must
manage that same principal at reserve, dispatch and completion, with active effectiveActions/grant and separate START checks. A
requester-sponsored principal not managed by the Host owner denies; no sponsorship bypass is introduced. Current managesPrincipal
permits active sponsor or org admin (worker/src/principals.ts:63); prepareRegistration and registrationCurrent check the registering
owner today (worker/src/organization.ts:1673, :1826). Keep those checks and additionally recheck requester; consent cannot fix a
principal-management failure.

Exact managed paths (all beneath existing /r/:repo prefix), facade IDs and actions:

| HTTP | MANAGED_OPERATIONS ID; operation; action; visibility |
| --- | --- |
| POST /api/agents/spawn (no reservationId) | hostSpawnReserve; host.spawn.reserve; agent.execution.start; requester manager; foreign: inactive precursor only; own: immediate dispatch record; no consent required yet |
| POST /api/agents/spawn (reservationId) | hostSpawnDispatch; host.spawn:<reservationId>:<fingerprint>; agent.execution.start; exact owner/consent + role |
| GET /api/spawn-reservations/:id | hostSpawnStatus; host.spawn.status; workspace.read; requester or verified Host owner, IDs/state only |
| GET /api/spawn-reservations/:id/descriptor | hostSpawnDescriptor; host.spawn.descriptor; workspace.read; verified Host owner only |
| DELETE /api/spawn-reservations/:id | hostSpawnCancel; host.spawn.cancel; workspace.read; requester or verified Host owner |

These resources include org/Workspace/Channel/generation, hostId, reservation targetId, reservedExecutionId and fingerprint;
Organization supplies trusted owner/participant context to decide(). Non-manager owners can review/cancel; no admin visibility
bypass. Reserve/status/review/cancel are not control effects. Cancel uses an exact mutation permit at its synchronous Org commit;
reads recheck before release. Add all new paths to SOURCE_INVENTORY as H36 facade-or-denial, and H36 subrows in P3_ROUTE_INVENTORY;
existing H36 source classifications are worker/test/managed-source-inventory.ts:25–29.

Consent uses existing POST /api/m1/workspaces/:w/consents and DELETE counterpart: kind/action=terminal_control,
operation=host.spawn, targetId=reservationId, targetExecutionId=reservedExecutionId, hostId, fingerprint, recipient=requester,
enrollmentIntentId and ownerPersonId from trusted provenance. Extend input allowlist and OwnerConsent, not action vocabulary.
Issuance calls decide(workspace.read) with operation=consent.issue and trusted reservation resolution, active org+Workspace issuer
membership, exact Host owner equality, current requester/grant, binding and expiry. Write consent/state/audit atomically. Current
issuance assumes active execution (worker/src/organization.ts:912); add reservation discriminator for creation AND deletion. Spawn
resource.targetId is reservationId too; targetExecutionId separately binds the reserved execution (own Host uses the same exact
dispatch record without consent wait). Match reservation ID, operation, Host, fingerprint, recipient, execution and provenance in
both channelDecision and decide. Existing consent lookup and policy compare targetId (worker/src/organization.ts:1321;
worker/src/policy.ts:293). A host.spawn consent is explicitly rejected for ALL non-spawn operations, including reads,
terminal.input, approval, stop, pause and resume; no generic consent fallback.

Update BOTH channelDecision's resolver/control classification and decide(), where current lists only cover terminal/approval
(worker/src/organization.ts:1281; worker/src/policy.ts:227). Owner-only host.register/remove/allow use workspace.manage, active
memberships + action role + strict owner (bootstrap exception above); no consent substitution. All Host operations explicitly
excluded from admin bypass currently at worker/src/policy.ts:237. Host spawn/stop/pause/resume are control effects: require action
in member-role actions AND (owner==actor OR exact terminal_control). Do not return early from owner_or_consent before the
action-role check (current early return: worker/src/policy.ts:298). START stays manager-only even for owner or consent holder.

Consent grants only this spawn. Subsequent private reads and machine control require fresh target-execution authority and separate
exact consent; no automatic conversion. Audit reserve/consent/revoke/dispatch/prepare/activate/apply/complete/cancel/expire using
correlation IDs, actors, generation/revision, timestamps and outcome enum only. No credentials, codes, hashes of credentials or raw
prompts in Channel storage/audit.

## 4. State machine and exact-effect fences

| State | Visibility and transition |
| --- | --- |
| reserved | Org-only inactive execution identity; requester/Host owner may inspect scoped status; no roster, Event, Host frame or execution credential. |
| consented | Owner consent recorded; still no shared effect. Requester explicitly retries dispatch; consent alone launches nothing. |
| dispatch-prepared / dispatched | Fresh START + exact consent; <=2s provisional fence then durable local prepare, Org confirmation, and exact one-use send permit; no registration yet. |
| registration-prepared | Owner's verified handoff binds the same reservedExecutionId and spawn descriptor to the normal registration reservation; TXN-1 consumes BOTH permits, immutable intent only. |
| activating/applying | Current requester START, owner handoff/start, consent, provenance, generation, exact descriptor and dual-consumption proof checked; activation issues fresh apply receipt. TXN-2 runs existing registration on live state. |
| active | Organization verifies durable apply proof, completes matching reservation/enrollment, issues credential once. Fresh release check returns SafeAgent only. |
| cancelled/expired/failed | No future dispatch, activation or credentials; retained non-secret tombstone. Already committed effects are reported accurately, never represented as rolled back. |

“Registration completion activates only the matching reservation” means public usable activation only at completion. Internal
existing activation-before-TXN-2 remains; no usable credentials while incomplete (`worker/src/organization.ts:1876`). Extend managed
registration allowlist (currently only principalId/workspaceId: worker/src/channel.ts:3131) with
spawnReservationId/reservedExecutionId, never trusted as authority. prepareRegistration binds the frozen targetPrincipalId and
reservedExecutionId instead of its unconditional UUID (worker/src/organization.ts:1719); registrationCurrent rechecks both. Bind the
spawn reservation ID/fingerprint into payload/proof and exact permit operation. Resource keys already include target, owner,
operation and Host (`worker/src/policy-permits.ts:33`); extend operations rather than omit fingerprint.

Before TXN-1, Channel validates registration.spawn against a live local pending spawn AND dispatched Org reservation.
Missing/expired/unknown spawn denies, never falls through Hosts.spawned's current silent no-op (worker/src/hosts.ts:555). Compare
cli, cwd, nickname, model, continues/from, librarian and host exactly with frozen descriptor; mode/brief are launch fields verified
by dispatch fingerprint, not registration claims. Include model and reservation correlation in immutable intent serialization (model
is absent today: worker/src/registration-intents.ts:62). Session/resumed/usage/historyHost remain bounded registration fields,
cannot override descriptor; reject unknown fields.

For from, decide(agent.handoff.cross_owner) for requester at reserve/dispatch and registering owner at prepare/apply/completion.
Require predecessor-owner handoff consent for target execution/Host owner if different, separately from requester's access; cap all
deadlines by both consents. Current checks cover registering actor only (worker/src/channel.ts:3174;
worker/src/organization.ts:1802); extend trusted handoff recipient/execution context and recheck predecessor identity, not just
AgentId.

Dispatch recovery: Org consented (own: reserved with owner authorization) -> dispatch-prepared issues a <=2s provisional permit and
per-Host fence. Channel consumes it with durable local pending intent ONLY after live offline/capacity/roots/mode/generation checks,
no frame yet. On rejection, idempotent abort cancels reservation; lost abort/ack expires provisional fence within <=2s. Org confirms
dispatched only with matching durable local proof and fresh authority, then issues exact <=2s one-use send permit. Channel rechecks
and consumes synchronously with dispatch marker/send; crash ambiguity never redispatches. Proof must be recorded before provisional
deadline; late proof denied, stale local intent cancelled. Local failure after confirm sends idempotent abort; lost abort permits no
new send after 2s, marks failed via bounded reconciliation (<=2s), releases Host fence, and fences any late registration. B4 launch
expiry/correlation prevents an ambiguous old launch from gaining credentials. A send confirmation/proof or abort is required by
send-permit expiry; without it, reconcile to failed and release the fence within that same <=2s deadline, even on RPC loss (no late
registration). Confirmed successful dispatched waits retain the fence only until registration or bounded reservation expiry, not a
stuck provisional lock. No distributed rollback or retry of an ambiguous command.

Consent DELETE resolves persisted reservation-target consent without active execution, decides owner-only revoke, atomically cancels
nonterminal reservation, invalidates permits and audits revision; already active remains active but loses consent.
cancelRegistration also terminally cancels linked spawn reservation (extend worker/src/organization.ts:1984), including
TXN-1/activation failure; retries cannot reuse it. Reconciliation/replay is idempotent and never refunds permits or mints new
handoffs.

After every await reread binding/local state and current authority. Complete Task sync before apply permit. Compare authority
revisions across compound checks and consume permits with write/outcome synchronously; no await between final check and send.
Registration reads **live** Claims/deliveries/Directives/Tasks at TXN-2, not a reservation-time snapshot. No Person join, queue
drain, Agent, Event, Task, enrollment, waiter resolution or broadcast in TXN-1. Existing enrollment evidence is written only by
proof-checked Organization completion (`worker/src/organization.ts:2004`), derived from TXN-2 verified-handoff proof; do not add
another enrollment writer.

Expiry, cancellation by requester/owner, consent revocation, changed Host/requester/
owner/fingerprint/provenance/parent/binding/generation or inactive authority blocks all later phases. Consumed permits never
refunded; expired/cancelled registration requires a new handoff and new reservation/consent. Idempotent cancellation cannot
resurrect or erase an applied record. Concurrent cancellation/dispatch is serialized by Organization authority and existing permit
invalidation/deadline fences; revoke completion uses the common <=2s invalidation deadline, never per-Host serial waits.

Crashes before TXN-2 leave no registration shared effects. Recover from durable proof, not an in-memory waiter; replay observes
state and never redispatches a launched spawn or returns a secret. Crash after TXN-2/lost completion retries the existing completion
proof idempotently; no second registration algorithm, queue drain or Event append. Authority denial ends/fences the incomplete
execution and records applied-failed; never claim already committed registration was undone. Pre-apply timeout expires the intent
with zero registration effects. Organization timeout/unavailable always bounded 503, without granting permission or replaying a
command.

A dispatched command may already have launched a process: zero **external** effects cannot be promised after dispatch. CLI keeps an
expiring launch correlation, refuses expired/duplicate/mismatched commands and terminates an unregistered launch on timeout; late
registration fails closed. No orphan receives managed credentials. B4 supplies managed transport leases, authenticated Host result
correlation and local rechecks; B3b must not open an unfenced command transport to make tests pass.

Status contract: 400 malformed bounded input; 401 invalid authentication; 403 known Workspace operation denied without identifying a
target; 404 for hidden/missing Host/reservation/agent, foreign scope or target-specific denial; 409 only after visibility admission
for conflict, used key with different descriptor or invalid transition; 503 bounded authority/capacity failure. Do not replace a
timeout with 404. Successful reservation/status/cancel 202/200/200; spawn uses existing 201 with Agent or 202 pending contract
(`worker/src/hosts-api.ts:245`). Nonmembers get no IDs/counts/ cursors/descriptor bytes, and inaccessible reservation IDs cannot
become an oracle.

## 5. H36 family mapping and B4 boundary
All descriptors use the shared facade plus decide and existing extra limits, not independent role/membership authorization. Bare
Host RPCs stay deny-by-default.

| Family | Policy/action and exact resource; extra ceiling; reservation |
| --- | --- |
| list | workspace.read, host.list; allowlisted minimal Host summary/counts only after admission/release; roots/allow entries owner-only; none. |
| register/update | workspace.manage, host.register:<HostId>:<descriptor hash>; immutable owner or advisory bootstrap rule in §2; no enrollment from POST; exact permit at local metadata commit; none. |
| remove | workspace.manage, host.remove:<HostId>; immutable owner only, invalidate pending work, exact commit permit; none. |
| allow | workspace.manage, host.allow:<HostId>:<change hash>; immutable owner only plus existing signed machine-local protocol; exact intent/commit permits; none. |
| own spawn | agent.execution.start, exact Host/descriptor; manager + verified owner + local roots/mode/capacity/librarian constraints; same frozen dispatch record allocated/authorized immediately, no owner-consent wait; normal prepared registration mandatory. |
| foreign spawn | agent.execution.start plus exact reservation terminal_control; same local ceilings, requester and owner checks above; inactive consent-wait precursor required. |
| stop | agent.execution.revoke, host.stop:<executionId>; exact enrolled Host, target owner/terminal_control, Lead subtree, local allow; exact permit before effect; none. |
| pause/resume | agent.execution.revoke for pause; agent.execution.start for resume; host.pause/resume:<executionId>; exact Host-owner consent for non-owner, local limits; resume uses existing paused session/registration protocol, never a foreign fresh-spawn shortcut. |

Each control predicate belongs in decide as an additional constraint, including admin paths. Host-local signed allow changes remain
required (`worker/src/hosts-api.ts:207`); server receipts never substitute for local proof. Existing local requester, realpath
roots/mode checks are `cli/src/host/check.ts:60`, `:98`, `:133`; supervisor dispatches frames and capacity-checks resume
(`cli/src/host/supervisor.ts:307`, `:532`). B4 must bind UUID requester/owner/execution/reservation plus fingerprint to
authenticated frames; login is display/local mapping only, never native ownership proof. Machine capacity and trust keys remain
local. Do not change adapters or Host launch semantics.

Stop/pause/resume pending result release rechecks exact execution/Host/request/revision; spawn returns SafeAgent via same-revision
target-read + operation release fence.

Unlinked paths retain the loaded-binding synchronous skip before any new work; generation-zero sockets remain untagged. Command
frames W16 remain B4; B3b HTTP intent handlers may return pending/503 until a fenced transport is available, but must not be
declared complete machine control.

## 6. Test and saved-WIP plan
For **each** H36 family add positive real managed HTTP/RPC-handler tests and negative matrix: nonmember, foreign org, foreign
Workspace, revoked execution, expired execution, wrong generation (including change during final permit await), insufficient role
and scope. Use valid execution actors before denying human-only operations; no helper-only coverage. Assert zero unauthorized
reads/counts/cursors and unchanged Host/spawn/resume/ Agent/Task/Event/queue/enrollment tables, zero frames/waiters/Relay before
admission. Test exact permit consumption, duplicate receipt, expiry and authority timeout =>503.

Owner/control cases: own Host succeeds without cross-owner consent; foreign manager with local allow still denies absent consent;
admin cannot override; issuer not owner, inactive issuer, another Host/reservation/fingerprint/recipient, expired/revoked consent,
read/screen-for-control all deny. Verify two attachments on one immutable Host owner, independent revocation, unknown Host metadata
cannot enroll, no trust-key replacement. Foreign reservation success through reserve/owner consent/dispatch/real registration/
completion; test each mismatch field, expiry/cancel at every await, competing requests, changed idempotency payload, lost response,
lost completion, duplicate frame and restart. Assert single apply/Event/queue effect, no replay secret, no usable incomplete
execution, no private SafeAgent markers after release denial. CLI tests exercise real local frame handler:
roots/mode/allow/capacity, stale lease/generation, deduplication and launch expiry in B4. Test unlink/relink fences and unchanged
unlinked fast synchronous branch.

Saved WIP is evidence only; not applied here:
`/home/box/engineering-workspace/engineering-ops/projects/switchboard-m1/wip/p3_51_b3b_wip.patch` and sibling
`p3_51_b3b_wip_untracked.tgz`. Keep B2R-1 additions at `worker/test/managed-agent-controls.test.ts:380` onward and B2R-2 additions
at `worker/test/managed-integration-actors.test.ts:299` onward as-is. Keep B2R-3 stale inventory correction; replace H36
design-blocked wording with actual per-family implementation/gate state only when built. Mark saved notes B3b blocker **RESOLVED BY
OWNER RULING R19**, retaining history and this design's review requirement.

D5 ledger for archived `worker/test/managed-host-authority.test.ts`: lines 9–11/24: blanket closed-family explanation/title ->
opened-family tests with exact positive fixtures plus preserved advisory-only denial fixtures. Lines 47–49: blanket 404/no-change ->
authorized-family success/expected exact effect ONLY for newly positive cases; retain all three assertions in negative cases. The
archived fixture has advisory-only Host ownership, so it must STILL deny owner/control writes; do not simply flip its expected
status. List positive replacement cases with exact built line numbers in B3b notes/DONE. Lines 52–72 remain negative unchanged:
agent.execution.start is not a consent kind; fabricated non-reservation target cannot receive terminal_control. Add valid
reservation consent positives separately.

No other assertion loosening. Tests at 0bfb31f byte-identical; R16 pinned `worker/test/managed-registration.test.ts` untouched. R17
SafeAgent adjustments only within its explicit allowance, with exact old/new ledger if any are needed.

D5 ledger also covers worker/test/managed-route-inventory.test.ts:135–142: H36 null -> workspace.read (list), workspace.manage
(register/allow/remove), agent.execution.start (spawn/resume), agent.execution.revoke (stop/pause). At :217–218, :252–290, linked/1
blanket 404 for GET /api/hosts -> 200 with safe empty projection in this fixture; bodyless POST /api/agents/spawn -> 400 malformed
input after admission, not success. Update corresponding exact response-body assertions, add valid principal/Host reservation
positives separately. Keep pending/1 and linked/2 404 and no-effect assertions unchanged; preserve advisory-only ownership
negatives.

Add real-handler regressions for Host-owner principal management versus requester-only sponsorship, model/spawn substitution, first
advisory registration through enrollment, metadata update after all attachments end, non-manager owner review/cancel, admin config
and control denial, consent target equality/non-reuse, predecessor recipient mismatch, local dispatch refusal/lost
ack/abort/deadline, and reservation-consent DELETE before execution exists. Assert no shared effects/bytes/frames and prompt fence
release.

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

B4 owns CLI/frame lease work (approximately +150–300 implementation and +200–350 tests), not silently folded into B3b. Reassess
estimates if review changes the protocol.

**No disproportionate architectural problem.** One bounded precursor allows consent before session identity exists, then joins the
existing dual-permit prepared-intent protocol without changing ownership or the registration algorithm. Short per-Host registration
serialization is intentional and retryable. No distributed rollback or exactly-once process launch is claimed. Antigravity must
check ownership semantics, pre-dispatch consent, activation visibility, timeout/replay and the B3b/B4 seam before GO.

Validation: tests/typecheck/lint not run (documents-only task explicitly prohibits tests).
