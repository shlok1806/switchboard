VERDICT: REQUEST_CHANGES

COMMIT 0c55d77: OK  
COMMIT 67b21db: OK  
COMMIT ec51091: OK  
COMMIT 2501ea1: OK  
COMMIT 7b86184: OK  
COMMIT cd3946e: OK  
COMMIT 2c79148: FINDINGS (1)  
COMMIT 9eef838: FINDINGS (1)

Commit statuses reflect defects remaining at HEAD `9eef838`, including subsequent repairs.

1. **P2 should-fix — Roster release combines authorizations from different policy revisions.**

   `releaseRoster` obtains target `agent.view` authority at [worker/src/channel.ts:2153](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/channel.ts:2153), then awaits a separate mutation-authority RPC at [channel.ts:2168](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/channel.ts:2168). Release checks deadlines and local association, but never compares the two policy revisions.

   For example, revoke the target’s grant after the target-read decision and before the final `agent.role` permit decision. The manager can retain `agent.grant.manage`, so that permit succeeds; the local association can remain active. The handler then releases the captured target projection even though a fresh target-read check would fail the effective-authority requirement at [organization.ts:1252](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/organization.ts:1252). Neither an unexpired deadline nor unchanged binding establishes current target authority.

   **Required change:** Enforce a consistent policy revision across target-read and operation authorization before synchronous release, using the shared enforcement approach. Add a real-handler regression that revokes the target grant during the final permit await and asserts no Agent response bytes. Preserve the intentional end-response exception.

Round-2 dispositions:

- **Finding 1 — RESOLVED:** Managed roster responses use the SafeAgent allowlist at [channel.ts:2177](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/channel.ts:2177); marker tests cover ordinary mutations and cross-owner approval control.
- **Finding 2 — RESOLVED:** `registrationCurrent` preserves predecessor authority deadlines, and activation caps the apply permit accordingly ([organization.ts:1636](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/organization.ts:1636), [organization.ts:1809](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/organization.ts:1809)).
- **Finding 3 — RESOLVED:** Enrollment keys include execution identity, with immutable Host ownership retained separately ([registration-enrollments.ts:27](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/registration-enrollments.ts:27)).
- **Finding 4 — RESOLVED:** Pruning retains reservations referenced by unrevoked enrollments ([registration-reservations.ts:270](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/src/registration-reservations.ts:270)).
- **Finding 5 — NOT RESOLVED completely:** Authority waits are bounded and actor/rebinding races have coverage, but the compound response-release fence retains finding 1 above.

R17 compliance:

- Assertion replacements are limited to raw-Agent-field expectations in Package-3-added tests; equivalent mutation outcomes remain checked in storage.
- Marker and exact-key projection tests were added ([managed-xfix2.test.ts:33](/home/box/engineering-workspace/worktrees/switchboard-m1-p3/worker/test/managed-xfix2.test.ts:33)).
- Of 138 baseline test files, 137 remain byte-identical to `0bfb31f`. The sole exception is the previously authorized R16 file; it is unchanged by either new commit.
- Multiple same-Host attachments remain within the verified registration-completion protocol; no independent enrollment API or transport admission was added.

Validation: Worker `npm run typecheck` **passed, exit 0**. Runtime tests **not run** during this read-only review. No files modified. No package/configuration changes in the new commits. Requested B2/B3 review and confirmation files remain absent, so comparison against those documents was unavailable.