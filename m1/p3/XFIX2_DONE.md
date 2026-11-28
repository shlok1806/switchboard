# XFIX2 — R17 implementation complete; runtime/review gates pending

- P1-1 DONE: shared SafeAgent allowlist for every managed roster mutation response, trusted target identity, current-policy/binding/association release fence (`worker/src/channel.ts:2145`).
- P1-2 DONE: compound apply deadline includes predecessor consent and registration grant/session deadlines (`worker/src/organization.ts:1636`, `:1809`).
- P2-3 DONE: migrated Host key supports separate verified execution attachments; immutable owner tombstones stay bounded; revocation is per execution (`worker/src/registration-enrollments.ts:22`, `:65`; `worker/src/organization.ts:1087`).
- P2-4 DONE: active enrollment completion provenance survives pruning; revoked terminal proof remains TTL-bounded (`worker/src/registration-reservations.ts:262`).
- P2-5 DONE: bounded lifecycle/ownership RPCs; fresh release checks; end delivery timeout returns 503 with committed inactive state and durable retry (`worker/src/channel.ts:2145`, `:3404`).
- Regression cases: all response fields/markers, cross-owner control without private-read consent, consent-expiry-before-TXN-2, sequential/resumed same-Host registration, migration/ownership immutability, independent revocation, active provenance pruning, authority timeout and revoke/rebind during delivery (`worker/test/managed-xfix2.test.ts:33`; `worker/test/managed-continuation.test.ts:138`; `worker/test/managed-registration-enrollments.test.ts:137`; `worker/test/managed-verified-control.test.ts:79`, `:111`).
- R17/D5 changed assertions, all in `worker/test/managed-agent-controls.test.ts`: :160 old response proxyMode → SafeAgent + stored proxyMode; :195 old response nickname → SafeAgent + stored nickname; :228/:236 old response model/effort → SafeAgent + stored model/effort; :256/:294 old response approval/denial → SafeAgent + stored approval/denial; :344 old response role → SafeAgent + stored role. Full old/new line mapping and reasons: `m1/p3/P3_IMPLEMENTATION_NOTES.md:1927`.
- Other existing assertions preserved; no baseline test file changed by XFIX2; pinned `worker/test/managed-registration.test.ts` untouched.
- Worker `npm run typecheck`: PASS (exit 0). Worker `npm run lint`: PASS (exit 0; 252 files). `git diff --check`: PASS.
- Worker `npx vitest run`: attempted, exit 1 at config startup (EROFS writing shared node_modules/.vite-temp); NO runtime tests executed.
- Manager runtime suite and independent M1-P3-XREVIEW-3 remain pending; no independent-review verdict claimed.
- Not done: no B3/B4 work, deployment, merge or commit. No new pending DD-1/DD-2 operation or owner-level escalation.
- Implementation notes and changed route inventory updated (`m1/p3/P3_IMPLEMENTATION_NOTES.md:1915`; `m1/p3/P3_ROUTE_INVENTORY.md:350`).
