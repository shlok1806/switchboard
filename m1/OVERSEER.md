# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | B4a-4a part 2: send fence, acks and inbound `proxy` |
| Step | 1, plan. Not started. |
| Attempts | none |
| Builder running | no |
| Waiting for Pranay | nothing |

Part 2 already has an approved plan, `m1/p3/B4A4A_PLAN.md`, "Part 2". Step 1 for it is to check that plan
against today's code and the critic, not to write a new one.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2" | Next |
| 3 | Update visibility | OD-2 and OD-3 below, designed and built before part 3 | Needs a plan |
| 4 | B4a-4a part 3 | `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard. Its plan predates slice 3: revise it | Waits for slice 3 |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04 | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, and `m1_agent_executions` retention (D4) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

## Owner decisions (2026-12-29)

- **OD-1. The R22 defaults are confirmed.** A delivery that comes too late, after the sender's own
  session or credential has expired, is dropped. Its evidence is kept for at most 24 hours.
- **OD-2. On linked Channels, Updates written by a Person are readable by anyone allowed to read Updates
  there.** They are attributed by verified native identity, never by login alone.
- **OD-3. An agent's Updates stay readable after its execution ends.**
- **OD-4. P2R-2: contributors cannot start agent runs in M1.**
- **OD-5. H23, `GET /api/accounts`, stays permanently denied on linked Channels in M1.**
- **OD-6. New slice B4a-4d, before Package 5:** Switchboard's MCP tools for managed agents, without writing
  their credential to disk.
- **OD-7. The B4a-4a plan:** routine audit rows are kept 14 days and the rest 90; 40% of the frame budget per
  owner; 30 s batches; four parts; the Dashboard changes in part 3; MCP tools off until B4a-4d. At most
  5,000 touched files on linked Channels, oldest dropped.

Earlier rulings are in `m1/STATUS.md`, the plans in `m1/p3/` and the notes (R10 to R23).

**For whoever plans slice 3.** OD-2 and OD-3 say who may read these Updates. What they leave open is a
question for Pranay, not a design choice. Known so far:
- Stored Person Updates name only a GitHub login. What happens to those already stored without a
  verified identity?
- Does OD-3 also cover an execution that was revoked, and an agent whose grant or principal was revoked?
- Presence Events vanish in the same way as Updates. OD-3 names only Updates.

## Questions waiting for Pranay

None.

## Attempts

One row for each failure or finding that needed a fix, under one name, across builders and sessions.
Three attempts is a stop.

| Slice | Failure or finding | Attempts | What each showed |
|---|---|---|---|

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

| Date | Decision | Reason |
|---|---|---|
