# M1 status (read this first)

Last updated 2026-12-22. One page: where M1 stands, what comes next and what is undecided. Details
live in `m1/p3/P3_IMPLEMENTATION_NOTES.md`; read only the section named for your slice.

## Branches
| Branch | State |
|---|---|
| `main` | `03f0040`, upstream. Never touched. |
| `bulletin` | `b53cf75`: P1, P2, upstream main and **P4 (management UI), merged**. |
| `bot/m1-p3-b4a` | P3 (enforcement) through B4a-1, plus bulletin merged in (M1-P3-76/77). **Not merged into bulletin** (P3_NO_MERGE). |

## Packages
- **P1, P2:** done, on bulletin.
- **P3 (enforcement): in progress.** B1–B3 done and reviewed (verdict GO, M1-P3-70). B4a is split into six slices:
  - B4a-0 done (M1-P3-73): the Nov 29 WIP is on merged P3, and its 19 failures are fixed.
  - B4a-1 done (M1-P3-74/75): stream eligibility leases renew by non-secret reference. Lapsed or refused sockets are reclaimed. Revocation is measured reaching a live stream in under 2 s. Notes: "B4a-1".
  - B4a-2 to B4a-6: not started (below).
- **P4 (Dashboard management UI): done**, merged into bulletin. Merged into P3, where review found one bypass, fixed in M1-P3-77. Notes: "P4 merge and its review".
- **P5:** not started.

## Next slice: B4a-2, authenticated managed upgrade + B1R-1
- Linked Channels admit WebSockets through a native credential actor (never a caller-asserted Person). At accept they grant SUB and a lease, and the 4403 close path applies.
- Admission must schedule the `stream-leases` renewal job, with a test.
- The lease subject must come only from the verified session or credential, never from a frame or query value.
- Plan already approved (reported by the session that will build it; not yet in the notes):
  1. Managed streams refuse credentials in the URL.
  2. `Channel.prepareManagedQuery` refuses Persons and accepts only agent credentials, which closes B1R-1.
  3. The branch is not merged into bulletin or deployed until B4a-4 lands.
- After B4a-2:
  - B4a-3: inbound frames W01–W09.
  - B4a-4: outbound recipients W10–W18, plus the R22 Directive provenance (moved here from B4a-1).
  - B4a-5: Host transport (R20).
  - B4a-6: adversarial matrices, plus `m1_agent_executions` retention (D4).
  - Then B4b and P3 completion.

## Open decisions (Pranay)
1. **P3 → bulletin merge** (P3_NO_MERGE). Not before B4a-4, per the B4a-2 plan.
2. **Renewal cost per open stream, and a per-user stream limit.** Must be settled before any deployment.
3. **Logged-out native sessions** keep a live stream until the session's own expiry. Sessions are stateless; membership and association are still re-checked at every renewal. This is accepted for now. Server-side session revocation would close it.
4. **Inventory PARTIAL rows** still have no `decide()`: Organization metadata and list (N01/N02, O12, D04), bootstrap and identity facts (O01, D01–D05), and `profiles` (D06). They need explicit exemptions or decisions in B4.

## Rules and tools
- `CLAUDE.md` holds the branch, commit and test rules (D5) and the gate commands.
- `.claude/agents/security-reviewer.md` is the read-only reviewer for each slice.
- `/finish-slice` closes a slice: gate, review, record, commit, push and stop. Only Pranay starts it.
- `.claude/settings.json` blocks every push to `main`.
