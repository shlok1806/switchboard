# B3b reservation design review resolution

## Round 1

All six findings accepted; none rebutted. References below are to the revised design.

- **B3D-1 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:60` defines required targetPrincipalId in record/fingerprint and session/target-grant TTL caps; `:85` chooses a Host-owner-managed principal with both Persons checked; `:145` binds registration to the reserved execution and principal without bypassing managesPrincipal.
- **B3D-2 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:39` separates advisory metadata bootstrap from trusted enrollment, checks immutable ownership even after attachment expiry, and forbids enrollment writes from metadata registration; H36 mapping at `:216` follows this rule.
- **B3D-3 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:93` names pre-consent/status/review/cancel operations; `:109` aligns reservation targetId and exclusive consent matching; `:121` excludes Host operations from admin bypass and requires role action AND owner-or-consent instead of an early allow. No new action vocabulary.
- **B3D-4 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:153` requires live local spawn plus dispatched reservation and exact descriptor/model comparison before TXN-1; `:160` adds both requester and receiving-owner continuation checks and predecessor-owner recipient consent with capped deadlines.
- **B3D-5 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:166` specifies bounded prepare/confirm/send/abort fences, durable proof, timeout reconciliation and no ambiguous redispatch; `:178` specifies reservation-aware consent DELETE and terminal linked cancellation from cancelRegistration.
- **B3D-6 → RESOLVED** — `m1/p3/P3_B3B_RESERVATION_DESIGN.md:93` names exact methods/paths, MANAGED_OPERATIONS IDs, actions and H36 SOURCE_INVENTORY classification; `:280` records all requested inventory-test old → new expectations and preserves pending/1 and linked/2 denials.

ADR draft synchronized with these decisions. No implementation or test assertions changed.
Validation: read-only source inspection and git diff --check; no tests, typecheck or lint run (documents-only scope).
Independent Antigravity design re-review and GO remain required before the B3b build.
