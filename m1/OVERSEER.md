# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | B4a-4a part 2: send fence, acks and inbound `proxy` |
| Step | 6, full gate on M1-P3-97 (the build). Then 7: a fresh security review of `bbff1dc..<HEAD>` |
| Plan file | `m1/p3/B4A4A_2_PLAN.md`, second version, approved and committed (M1-P3-95, `cdd941e`). Any change to it needs a new critic |
| Last critic verdict | READY (second critic, 2026-12-29). Its notes N1 to N6 are all followed in the build |
| Rulings the plan relies on | Checked, see "Rulings checked for part 2" |
| Slice starts from | `bbff1dc`, the last pushed commit (origin has it) |
| Next commit number | M1-P3-98 |
| Log folder | `~/code/m1-logs/b4a-4a-2/` |
| Agent or gate running | the gate, started right after M1-P3-97 |
| Attempts | none |
| Waiting for Pranay | Nothing for part 2. Ten questions for slice 3, below: ask them when part 2 is pushed, or sooner if part 2 stops |
| Limit for this session | Pranay's goal of 2026-12-29: finish and push this slice, or stop with a question. Do not build the next slice; planning it is allowed. |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

### Looked at before committing M1-P3-97 (step 5)

- Existing tests: `managed-stream-frames.test.ts` and `managed-source-inventory.test.ts` changed only where section 6 of
  the plan says so, each with an approved line; the rest is new cases and exact titles.
- `mutants.log`: 37 of 37 planned CAUGHT, and 5 extra. Logs opened: 1, 2, 3, 5, 6b and 31. In each, the named test failed
  because of the mutation (an ack sent that should not have been, an Event given away, a raw frame recorded, old
  Events lost).
- The builder's own runs: worker 2652 passed, 2 skipped (the opt-in live tests), lint and typecheck clean.

### Rulings checked for part 2

"Approved" is `B4A4A_PLAN.md`, Part 2, approved as OD-7. Each quote was compared with that file.

| Choice in the plan | Ruling |
|---|---|
| A sender gets acks on its own socket, after the commit | Approved: "ack only after commit"; "`hook.ack` lists the frame's IDs and returns Events only when the sender's own agent and execution made them" |
| An ID that someone else used is acked without its Event | Approved: "an ID already used by another agent (no Event returned)" |
| `proxy.ack`, one per Event | Approved: "`proxy.ack` keeps its current shape, one per event" |
| Refusals: who, when and what | Approved: "sent only for a definite Organization refusal, always as `resource_denied`". The narrower rule in 3.4 only makes the Channel say less |
| No answer to limits, outages and malformed frames | Approved: "Rate limits, outages and malformed frames get no answer; the CLI retries" |
| Inbound `proxy` opens, one Event or a batch of at most 50 | Approved: "open `proxy`. Accept the current one-event shape and a managed batch `events: [...]` (at most 50). One bad event refuses the frame" |
| `proxy.raw` refused in every mode | Approved, denied cases: "`proxy.raw` in any mode" |
| Permit for `frame.proxy` | Approved: "`issueStreamPermit` also allows `frame.proxy`" |
| `frame.proxy` rows are routine, 14 days | Approved, owner decisions, point 1, and decision A |
| At most 16 million characters of proxy text, oldest forgotten first | OD-8 |
| No audit row for a refused frame | OD-9 |
| Seven changed expectations in tests that are not frozen (plan, section 6) | The approved lines above, and "update the closed-frame lists in the non-frozen stream tests" |

### For the report to Pranay

- A newly linked Channel that still remembers legacy proxy text can hold more than 16 million characters until its first
  accepted proxy frame. The excess cannot grow.
- A run that streams needs `channel.subscribe` in its grant; the acceptance scenario's three rights do not include it.
- Nobody uses the new replies in practice until part 4, because the shipped CLI does not stream managed runs yet.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2", and the memory limit (OD-8) | In progress: gate |
| 3 | Update visibility | OD-2 and OD-3, designed and built before part 3 | Second plan saved, `m1/p3/UPDATE_VISIBILITY_PLAN.md`; second critic said REVISE, below. Next: Pranay's answers to ten questions, then one revision with answers and findings, then a fresh critic. Not to be built in this session |
| 4 | B4a-4a part 3 | `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard. Its plan predates slice 3: revise it | Waits for slice 3 |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming. Notes for it: "B4a-4a part 2" in the implementation notes | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04 | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, `m1_agent_executions` retention (D4), and the audit row for a refused frame (OD-9: ask Pranay again here) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

**For part 3's plan** (found while planning slice 3, by reading, not measured):
- A history page with many wakes or unstamped Updates by active agents costs two checks a row inside one 2,000 ms
  deadline, so it can already answer 404 today. Presence adds little: a heartbeat on a linked Channel writes no Event.
- A page can also answer 503 after 10,000 rows read, when fewer than 1,001 of them are visible (`managed-query.ts:119`).
- The Dashboard's load has no fallback for either. Plan a fix before part 3, which loads the same pages.
- The Dashboard shows a Person's Update without a name.

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-9 so far). Do not copy them here.

## Questions waiting for Pranay

None for part 2: Q1 and Q2 were answered on 2026-12-29 (OD-8, OD-9).

**Slice 3, not asked yet.** Section 7 of `m1/p3/UPDATE_VISIBILITY_PLAN.md` has nine, in full with options. Each is about
who can see something, so each needs an answer before slice 3 is built. Ask them with these corrections:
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

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |
| B4a-4a part 2, helper move | M1-P3-96, `d71fa66` | With M1-P3-97. Before that: lint, typecheck and the three affected files, 78, 80 and 13 cases before and after, `~/code/m1-logs/b4a-4a-2/helpers/` | None needed: no protection changed | Not yet |
| B4a-4a part 2, build | M1-P3-97 | Running | 37 of 37 planned and 5 extra, `~/code/m1-logs/b4a-4a-2/mutants.log` | Not yet |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

| Date | Decision | Reason |
|---|---|---|
| 2026-12-29 | Revise the part 2 plan once, after Pranay's answers, not before and again after | The answers change the same plan; one revision needs one fresh critic |
| 2026-12-29 | Asked the planner to go through every refusal that carries a current policy revision | A client drops a refused Event for good, and the approved rule is "sent only for a definite Organization refusal". It found passing conditions that the first version would have reported as final |
| 2026-12-29 | Two builders in sequence for part 2: the helper move, then the rest | The plan suggests a commit of its own for the move, so that its diff shows that no assertion changed |
| 2026-12-29 | N1 to N3 go to the builder with the plan, without a third version | The critic said READY and asked for exactly that. N1 makes a test stricter; N2 and N3 are a comment and records |
| 2026-12-29 | N4 is recorded as a known limit, not built | The approved plan describes it, the excess cannot grow, and it is reported to Pranay with the slice |
| 2026-12-29 | Ask the slice 3 questions after part 2 is pushed, not now | Nothing in part 2 depends on them, and an open question would hold up part 2 while Pranay is away |
| 2026-12-29 | Accepted the builder's four differences from the plan | None changes behaviour: a filter in the test spies, helpers kept in the new test files, the order of two checks in `#frameSender` that cannot be told apart, and a larger diff than estimated |
