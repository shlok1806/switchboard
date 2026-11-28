# B3b-part-1 completed per owner R20

- Implemented: inactive spawn reserve, exact owner consent issue/delete, participant status/cancel, owner-only descriptor review, safe Host list, reserve-release reauthentication and authority 503 preservation.
- Production: worker/src/channel.ts:1742; worker/src/organization.ts:867; worker/src/managed-channel.ts:231; worker/src/spawn-reservations.ts:77; worker/src/spawn-descriptor.ts:28; worker/src/hosts-api.ts:55; worker/src/policy.ts:283.
- Added real HTTP/RPC positives and denial matrices; added timeout, consent lifecycle, verified-enrollment deferred-route and no-effect regressions (worker/test/managed-spawn-http.test.ts:347; worker/test/managed-spawn-authority.test.ts:378; worker/test/managed-host-authority.test.ts:94; worker/test/managed-host-list.test.ts:70).
- B2R-1: test additions retained (worker/test/managed-agent-controls.test.ts:381).
- B2R-2: forged actor test additions retained (worker/test/managed-integration-actors.test.ts:300).
- B2R-3: stale inventory paragraph removed; H36 split updated (m1/p3/P3_ROUTE_INVENTORY.md:102).
- B2R-4: manager-side gate evidence, no implementer action.
- Deferred to B4a/B4b per R20: Host register/remove/allow metadata writes, stop/pause/resume, default Host selection, continuation dual authority, dispatch prepare/receipts/reconciliation, registration linkage, authenticated command transport/local fences and remaining matrix. All remain fail-closed.
- B2R-1/B2R-2/B1R-1 remain B4 confirm/complete items per R20.
- Pending DD-1/DD-2 items: none for part 1; owner decisions remain binding on B4.
- D5: only prior Host-list/spawn opening flips; exact old -> new ledger in m1/p3/P3_IMPLEMENTATION_NOTES.md under B3b. No further assertion loosened/deleted.
- Incompatible baseline expectations changed in this run: none. R16-pinned managed-registration.test.ts untouched; baseline comparison found only its previously authorized difference.
- Observed: worker npm run typecheck PASS; worker npm run lint PASS (265 files); git diff --check PASS.
- Runtime tests: NOT RUN, coordinator prohibits vitest/npm test here; manager gate and independent review remain required. No commit/push/merge/deploy.
