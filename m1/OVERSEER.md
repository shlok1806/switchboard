# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | B4a-4a part 2 is done and closed with M1-P3-98. If origin does not have that commit yet, the push is the one step left. Next in the queue: Update visibility |
| Step | Update visibility: 3, revise. It waits for Pranay's answers to ten questions; then `planner` with the answers and the second critic's findings, then a fresh critic |
| Plan file | `m1/p3/UPDATE_VISIBILITY_PLAN.md`, second version, a draft, not approved |
| Last critic verdict | REVISE (second critic, 2026-12-29) |
| Rulings the plan relies on | OD-2, OD-3, and the answers still to come |
| Slice starts from | the last pushed commit, M1-P3-98 |
| Next commit number | M1-P3-99 |
| Log folder | `~/code/m1-logs/update-visibility/` |
| Agent or gate running | none |
| Attempts | none |
| Waiting for Pranay | The ten questions below |
| Limit for this session | Pranay's goal of 2026-12-29: finish and push B4a-4a part 2, or stop with a question. Do not build the next slice; planning it is allowed. |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2", and the memory limit (OD-8) | **Done**, M1-P3-95 to 98 |
| 3 | Update visibility | OD-2 and OD-3, designed and built before part 3 | Next. Waits for Pranay's answers, then one revision and a fresh critic. Building it needs a new go-ahead: the goal of 2026-12-29 excludes it |
| 4 | B4a-4a part 3 | `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard. Its plan predates slice 3: revise it | Waits for slice 3 |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming. Notes for it: "B4a-4a part 2" in the implementation notes | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04. First split `managedRecipientLease` (notes, "B4a-4a part 2") | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, `m1_agent_executions` retention (D4), and the audit row for a refused frame (OD-9: ask Pranay again here). Pruning `executions` would undo OD-3 | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

**For part 3's plan** (found while planning slice 3, by reading, not measured):
- A history page with many wakes or unstamped Updates by active agents costs two checks a row inside one 2,000 ms
  deadline, so it can already answer 404 today. Presence adds little: a heartbeat on a linked Channel writes no Event.
- A page can also answer 503 after 10,000 rows read, when fewer than 1,001 of them are visible (`managed-query.ts:119`).
- The Dashboard's load has no fallback for either. Plan a fix before part 3, which loads the same pages.
- The Dashboard shows a Person's Update without a name.

**For part 4 and Package 5:** a run that streams needs `channel.subscribe` in its grant. The acceptance scenario's three
rights do not include it.

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-9 so far). Do not copy them here.

## Questions waiting for Pranay

**Slice 3.** Section 7 of `m1/p3/UPDATE_VISIBILITY_PLAN.md` has nine, in full with options. Each is about who can see
something, so each needs an answer before slice 3 is built. What waits: the revision and the build of slice 3, and
part 3 after it. Ask them with these corrections:
- **Question 2, option (c):** every grant has an end date, so under (c) everything the agent wrote also vanishes when
  its grant simply runs out.
- **Question 8:** its first sentence is false. An agent's ID starts with its owner's login (`agentIdFor`), so readers can
  already work out the login of a Person who has an active agent. Option (b) would newly reveal only people without
  one, and people who have left. Checked in the code.
- **Question 10, new: does a reader see which Task an Update is about?** Today the history on a linked Channel leaves the
  Task number out (`safeSharedEvent`), and the Task page keeps only Events with its number (`TaskDetail.tsx:64`), so an
  Update posted from a Task's page never appears there. Checked in the code. Options: (a) yes, for everyone who can
  read the Update; (b) yes, but only for readers who may also read Tasks; (c) no, as today: it appears in Activity only.
- **The two readings at the end of section 7** need an explicit yes as well.

### Second critic's findings on the slice 3 plan (REVISE), for the revision after the answers

- **B1, B2:** question 10 is missing and question 8 is wrong, as above. Correct section 1 too: Task pages do not show
  these Updates at all.
- **N1.** 3.6 is wrong about audit: denials are already merged by actor, action, Workspace, reason and minute. As
  designed, a refused author in a partly refused list leaves no row. Say what is written, and test it.
- **N2.** Presence Events are rare on linked Channels: correct 3.7.
- **N3.** Add the 503 after 10,000 rows read to 3.6.
- **N4.** Tests as worded would let mutations 5, 6, 4 and 20 survive: same Channel and same agent ID for V7, a second
  Workspace in the same Organization for V9, and a test of its own with the real Organization for 20.
- **N5.** The summary's `task.read` check for each Update stays for stamped rows; add a mutation.
- **N8.** Name the `targetId` for `history.authors`.

## Attempts

One row for each failure or finding that needed a fix, under one name, across builders and sessions.
Three attempts is a stop.

| Slice | Failure or finding | Attempts | What each showed |
|---|---|---|---|
| B4a-4a part 2 | Gate: reasons did not name the last gated commit | 1, solved | First gate on `2d926c2` (`gate-1229-110853-2d926c2-6378`): every step exited 0 and D5 was clean, but the three `--explained` reasons did not name `bbff1dc`, which had been gated during the setup. Only the reasons were reworded. The runner counts no failed step for it |

**For every later gate:** each `--explained` reason must name the commit of the last gate on other code.

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |
| B4a-4a part 2 | Plan `cdd941e`, helper move `d71fa66`, build `2d926c2` (M1-P3-97), records M1-P3-98 | **GATE PASSED** on `2d926c2`, `~/code/m1-logs/b4a-4a-2/gate-1229-112239-2d926c2-50011`: worker 2652 passed and 2 skipped (opt-in live tests), CLI 717, Dashboard 264, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 37 of 37 planned and 5 extra, `~/code/m1-logs/b4a-4a-2/mutants.log`; the overseer opened logs 1, 2, 3, 5, 6b and 31 | **VERDICT: GO** on `bbff1dc..2d926c2`. One low finding on a sentence in the plan, corrected in the notes, "B4a-4a part 2 review" |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

| Date | Decision | Reason |
|---|---|---|
| 2026-12-29 | Revise the part 2 plan once, after Pranay's answers, not before and again after | The answers change the same plan; one revision needs one fresh critic |
| 2026-12-29 | Asked the planner to go through every refusal that carries a current policy revision | A client drops a refused Event for good, and the approved rule is "sent only for a definite Organization refusal". It found passing conditions that the first version would have reported as final |
| 2026-12-29 | Checked every access choice in the part 2 plan against a ruling before building | OD-7 with `B4A4A_PLAN.md`, Part 2, OD-8 and OD-9 cover them all; the table is in this file's version of M1-P3-97 |
| 2026-12-29 | Two builders in sequence for part 2: the helper move, then the rest | The plan suggests a commit of its own for the move, so that its diff shows that no assertion changed |
| 2026-12-29 | The second critic's notes went to the builder with the plan, without a third version | The critic said READY and asked for exactly that |
| 2026-12-29 | A newly linked Channel may hold more than 16 million characters of legacy proxy text until its first accepted proxy frame: recorded as a known limit, not built | The approved plan describes it, the excess cannot grow, and it is reported to Pranay with the slice |
| 2026-12-29 | Ask the slice 3 questions after part 2 is pushed | Nothing in part 2 depended on them, and an open question would have held it up |
| 2026-12-29 | Accepted the builder's four differences from the plan | None changes behaviour: a filter in the test spies, helpers kept in the new test files, the order of two checks in `#frameSender` that cannot be told apart, and a larger diff than estimated |
| 2026-12-29 | The reviewer's low finding is corrected in the notes, not in the approved plan | The plan stays as the critic approved it, and the finding asks for no code change |
