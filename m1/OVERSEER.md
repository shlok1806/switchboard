# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | B4a-4a part 2: send fence, acks and inbound `proxy` |
| Step | 1, plan. Not started. |
| Plan file | none yet. It will be `m1/p3/B4A4A_2_PLAN.md` |
| Last critic verdict | none |
| Rulings the plan relies on | none yet |
| Slice starts from | the last pushed commit |
| Log folder | `~/code/m1-logs/b4a-4a-2/` |
| Agent or gate running | none |
| Attempts | none |
| Waiting for Pranay | nothing |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2" | Next |
| 3 | Update visibility | OD-2 and OD-3, designed and built before part 3 | Needs a plan |
| 4 | B4a-4a part 3 | `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard. Its plan predates slice 3: revise it | Waits for slice 3 |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04 | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, and `m1_agent_executions` retention (D4) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-7 so far). Do not copy them here.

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
