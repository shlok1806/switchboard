# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | B4a-4a part 2: send fence, acks and inbound `proxy` |
| Step | 4, build. First a builder for the test helper move only (plan, section 5, "First, move shared helpers"), looked at and committed on its own; then a builder for the rest of the plan |
| Plan file | `m1/p3/B4A4A_2_PLAN.md`, second version, approved. Any change to it needs a new critic |
| Last critic verdict | READY (second critic, 2026-12-29). Six non-blocking notes, below |
| Rulings the plan relies on | Checked, see "Rulings checked for part 2" |
| Slice starts from | `bbff1dc`, the last pushed commit (origin has it) |
| Next commit number | M1-P3-95 is the plan commit; then 96, the helper move |
| Log folder | `~/code/m1-logs/b4a-4a-2/` |
| Agent or gate running | none at this commit. Next: the first builder, and a fresh critic on the slice 3 plan |
| Attempts | none |
| Waiting for Pranay | Nothing for part 2. The nine questions of slice 3 are not asked yet: a critic reads their new wording first |
| Limit for this session | Pranay's goal of 2026-12-29: finish and push this slice, or stop with a question. Do not build the next slice; planning it is allowed. |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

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

### Second critic's notes on part 2

- **N1, for the builder.** Mutation 31 would survive P18 as written. P18 must start with memory already over the
  limit, as on a newly linked Channel, fail the frame at the last step, and expect every old Event still there.
- **N2, for the builder.** The comment at `worker/src/hook-capture.ts:209-211` becomes false: correct it (a seventh
  source file, comment only), and say in the notes that the matching B4a-3 line is replaced.
- **N3, for the builder.** Two more closes for the inventory: `channel.ts:5759` (1008, no lease) and `:6221`
  (echoes the client's own code and reason to that client).
- **N4, for the notes and the report.** A newly linked Channel that still remembers legacy proxy text can hold more
  than 16 million characters until its first accepted proxy frame. The excess cannot grow.
- **N5, for the notes.** A run that streams needs `channel.subscribe` in its grant (part 4 and Package 5).
- **N6.** `scoped_execution` is at `organization.ts:2135`. The title of the test at
  `managed-stream-frames.test.ts:1356` is no longer exact and may be corrected.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2", and the memory limit (OD-8) | In progress: build |
| 3 | Update visibility | OD-2 and OD-3, designed and built before part 3 | Second plan saved, `m1/p3/UPDATE_VISIBILITY_PLAN.md`; needs a fresh critic, then Pranay's answers to its nine questions. Not to be built in this session |
| 4 | B4a-4a part 3 | `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard. Its plan predates slice 3: revise it | Waits for slice 3 |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04 | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, `m1_agent_executions` retention (D4), and the audit row for a refused frame (OD-9: ask Pranay again here) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

**For part 3's plan** (found while planning slice 3, by reading, not measured): a history page with many presence or
wake rows by active agents costs two checks a row inside one 2,000 ms deadline, so it can already answer 404 today.
Plan a fix before part 3, which loads the same pages. The Dashboard also shows a Person's Update without a name.

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-9 so far). Do not copy them here.

## Questions waiting for Pranay

None for part 2: Q1 and Q2 were answered on 2026-12-29 (OD-8, OD-9).

**Slice 3, not asked yet.** Nine questions, in section 7 of `m1/p3/UPDATE_VISIBILITY_PLAN.md`: old Updates, agents
that were stopped or revoked, a Person who left, addressed Updates, what else an ended agent leaves behind, late
joiners, unlinking and relinking, which name is shown, and the summary of an ended agent. Each is about who can
see something, so each needs an answer before slice 3 is built.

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
| 2026-12-29 | Revise the part 2 plan once, after Pranay's answers, not before and again after | The answers change the same plan; one revision needs one fresh critic |
| 2026-12-29 | Asked the planner to go through every refusal that carries a current policy revision | A client drops a refused Event for good, and the approved rule is "sent only for a definite Organization refusal". It found passing conditions that the first version would have reported as final |
| 2026-12-29 | Two builders in sequence for part 2: the helper move, then the rest | The plan suggests a commit of its own for the move, so that its diff shows that no assertion changed |
| 2026-12-29 | N1 to N3 go to the builder with the plan, without a third version | The critic said READY and asked for exactly that. N1 makes a test stricter; N2 and N3 are a comment and records |
| 2026-12-29 | N4 is recorded as a known limit, not built | The approved plan describes it, the excess cannot grow, and it is reported to Pranay with the slice |
