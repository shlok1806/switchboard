# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | Update visibility (queue 3) is closed with the commit that holds this line, M1-P3-104, and pushed right after it. Then slice 3b |
| Step | Slice 3b, step 4, build: one `builder` with `m1/p3/GITHUB_COMMENT_PLAN.md` and the critic's notes below |
| Last critic verdict | `GITHUB_COMMENT_PLAN.md` READY; `B4A4A_3A_PLAN.md` READY; `B4A4A_3B_PLAN.md` third version, a critic is reading it |
| Plans that may not change | The two READY ones: the builder hook checks that they are the versions the critic read |
| Slice 3b starts from | M1-P3-104 |
| Next commit number | M1-P3-105, for the build of slice 3b |
| Log folder | `~/code/m1-logs/github-comment/` |
| Attempts | none on slice 3b |
| Waiting for Pranay | One question, not asked yet; nothing waits for it |
| Limit for this session | Pranay's goal of 2026-12-29 (OD-22, OD-25): build and push Update visibility, slice 3b and B4a-4a part 3, each with GATE PASSED, the D5 result and VERDICT: GO shown; or stop with a question; or 60 turns. Do not build part 4; planning it is allowed |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2", and the memory limit (OD-8) | **Done**, M1-P3-95 to 98 |
| 3 | Update visibility | OD-2 and OD-3, with OD-10 to OD-21 | **Done**, M1-P3-99 to 104 |
| 3b | The GitHub comment without Update text | OD-24, OD-25 | Next. Plan approved |
| 4 | B4a-4a part 3 | First step 3A, the history page's 404 and 503 on busy Channels (OD-23): plan approved. Then step 3B, live Events, backlog, the Dashboard with names (OD-18, OD-26, OD-27): plan in review | After 3b. Building it is approved (OD-22) |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming. Notes for it: "B4a-4a part 2" in the implementation notes | May be planned, not built (OD-22) |
| 5b | Ended agents' memory notes | OD-15: they stay readable, under the same rules as Updates; notes stored before the slice stay as they are | |
| 5c | Logins on Tasks | OD-26: OD-18's rule for names applies to claimed Tasks too | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04. First split `managedRecipientLease` (notes, "B4a-4a part 2") | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, `m1_agent_executions` retention (D4), and the audit row for a refused frame (OD-9: ask Pranay again here) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

**For later slices:**
- Part 4 and Package 5: a run that streams needs `channel.subscribe` in its grant. The scenario's three rights do not include it.
  An agent's own stream does not get the list of agents, so the CLI has to read it over HTTP (Pranay has been told).
- Slice 5b: `GET /api/memory` returns and filters notes by Task without asking for `task.read` (`channel.ts:1908-1931`).
- B4a-4c: `wake.capped` writes an Update outside the write path that adds the stamp (`wakes.ts:64`).
- B4a-4d: `cli/src/mcp-server.ts:173-174` returns `actor.person`, which a Person's Update on a linked Channel does not have.
- B4a-6: pruning `executions` or principals would undo OD-3.

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-28 so far). Do not copy them here.

## Questions waiting for Pranay

**1. Not asked yet; nothing waits for it. May old quotes stay visible in GitHub's edit history of a status comment?**
GitHub keeps earlier versions of an edited comment (known from its documentation, not checked), so an old quote is gone from the
comment but can still be opened there. It concerns only quotes from before the link or before slice 3b. (a) Accept; (b) at the first
edit after a link, delete the old comment and post a new one, a later slice. Recommended: (a). Ask with the next batch.

## Slice 3b: the GitHub comment

- Access: OD-24 covers everything the plan does, OD-25 the order. It only removes text.
- **The critic's notes, for the builder with the plan:** (1) S5 must queue the Update while the Channel is unlinked, then link, then open the
  gate; otherwise mutation 6 survives. In its "still pending" half `mirror()` rejects, and the test expects that. (2) Section 3.2 in the
  notes: "one GitHub request, or two after a refused token, plus fetching tokens"; and "no new call starts; a call already admitted
  finishes" for a link under way. (3) The notes name `cli/test/e2e.test.ts:989-993`, `:1511-1512` too. (4) The dialog sentence of the live
  step is at `B4A4A_3B_PLAN.md:390` now.
- **For the slice's report:** an old quote built just before a link can still arrive just after it; the "edited" time shows that something
  happened; the summary an agent gives with `finish_task` still goes into the pull request's text, on linked Channels too.

## Part 3, step 3A: the history page (OD-23)

- **Plan approved:** `m1/p3/B4A4A_3A_PLAN.md`, second version. Two commits, half A first. Log folder `~/code/m1-logs/b4a-4a-3a/`.
- **Access:** the plan changes nobody's access. It keeps OD-2, OD-3, OD-10 to OD-14, OD-17, OD-20 and OD-21, and OD-7 already allows one
  question about many authors.
- **The critic's notes, for the builder with the plan:**
  1. A page that is not full reads the table about twice, not once. Either let the new SQL say `exhausted` when it returns fewer
     rows than `limit` (sound there; then add a line to the design record; today's SQL keeps the old rule), or correct the numbers.
  2. Test that the admitted agents' grants shorten the deadline (B9, two grants ending within 2,000 ms at different times), with a
     mutation that ignores them.
  3. Stop and report also if any M1, M2 or M3 case does not answer 200 in all five reads after its decided step.
  4. A `history.runs` answer without `runs` admits nobody, and at release withholds the page. One stub case each.
  5. Take the latest active run first and compare its Channel afterwards, as `consentTarget` does: B3 gets "latest run elsewhere,
     older run here", with a mutation. A `startedAt` that is not finite means "nothing inside". Update line 150 of
     `P3_QUERY_LAYER_DESIGN.md` together with line 164.
- **To tell Pranay in the report, what still fails:** a run ending or another policy change during a load is a 404 and the Dashboard does
  not retry until 3B; an index still waiting for its daily budget; very large tables; more than 10,000 rows from earlier runs of
  resumed agents.
- Measured locally in slice 3: a page of 1,000 Updates with 200 old ones among them took 1.3 to 2.0 s and could already answer 404.

## Part 3, step 3B: live Events and the Dashboard

- `m1/p3/B4A4A_3B_PLAN.md`, third version; a fresh critic is reading it. Two critics said REVISE before (findings and answers in its section 13).
  Builds: 1 Organization, 2a pump, 2b Tasks, 3 Dashboard data, 4 link and demo.
- **For its builder, from slice 3's security review:** one test through `prepareManagedQuery` with a revoked author and a stamp from another
  Workspace, and a mutation that drops `shared`, before `stream.event` and `stream.backlog` get a real recipient.
- OD-27: the plan must do what the words Pranay accepted say. They were told two more details in the chat (an agent's own stream gets no list;
  the late Activity line needs a reconnect or a page load) and wrote "answers stay the same".
- **When part 3 is done, tell Pranay exactly how to see live updates on their Mac** with a local Worker and no production data.

## Attempts

One row for each failure or finding that needed a fix, under one name, across builders and sessions.
Three attempts is a stop.

| Slice | Failure or finding | Attempts | What each showed |
|---|---|---|---|
| B4a-4a part 2 | Gate: reasons did not name the last gated commit | 1, solved | First gate on `2d926c2`: every step exited 0 and D5 was clean, but the three `--explained` reasons did not name `bbff1dc` |
| Update visibility | Flaky stream test, "no socket" | 1, solved | The fixture opened a socket before the last policy push had landed, and the push closed it (4403), as built. Forced order: 166 of 966 tests fail without the wait, 0 with it. Load: 6 of 72 runs against 0 of 72. M1-P3-101 |
| Update visibility | Gate: two reasons missing | 1, solved | Gate on `7413e81`: every step exited 0 and D5 was clean. OD-28 allows the change to the shared helper |

**For every later gate:** each `--explained` reason must name the commit of the last gate on other code (now `9c27165`).

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |
| B4a-4a part 2 | Plan `cdd941e`, helper move `d71fa66`, build `2d926c2` (M1-P3-97), records `d8fc761` (M1-P3-98) | **GATE PASSED** on `2d926c2`, `~/code/m1-logs/b4a-4a-2/gate-1229-112239-2d926c2-50011`: worker 2652 passed and 2 skipped (opt-in live tests), CLI 717, Dashboard 264, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 37 of 37 planned and 5 extra, `~/code/m1-logs/b4a-4a-2/mutants.log`; the overseer opened logs 1, 2, 3, 5, 6b and 31 | **VERDICT: GO** on `bbff1dc..2d926c2`. One low finding on a sentence in the plan, corrected in the notes, "B4a-4a part 2 review" |
| Update visibility | Plan `b6c9e77`, build `d487851` (M1-P3-100), fixtures `db55f15` (M1-P3-101), records `7413e81`, `9c27165` and M1-P3-104 | **GATE PASSED** on `9c27165`, `~/code/m1-logs/update-visibility/gate-1229-185252-9c27165-35031`: worker 2709 passed and 2 skipped, CLI 717, Dashboard 265, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 63 and the 4 forced orders of the flaky test, `~/code/m1-logs/update-visibility/mutants.log`; the overseer opened logs 1, 19a, 22, 28 and 31b | **VERDICT: GO** on `d8fc761..9c27165`. No finding, three observations, notes "Update visibility review" |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

Those for B4a-4a part 2 are in this file's version of M1-P3-98, those for the build of Update visibility in the version of M1-P3-103.

| Date | Decision | Reason |
|---|---|---|
| 2026-12-29 | The history page fix (OD-23) is the first step of part 3, with a plan and commits of its own, before the live part | Pranay asked for it before live Events; a separate commit keeps each diff reviewable. No access changes |
| 2026-12-29 | Critics' notes go to the builder with an approved plan, without another version | The critics said READY; none of the notes changes who sees what |
| 2026-12-29 | 3B: no sign-in button on a Channel's page; Persons sign in at `/#/org` and follow a link on the Workspace page | The button would have changed unlinked Channels too, without a ruling |
| 2026-12-29 | 3B: on linked Channels the top bar lists nobody else, as today | A list would show the reader's own clock time beside others, and members a viewer does not see today |
| 2026-12-29 | 3B: the design is changed to do what OD-27 says, not the other way round | Pranay accepted those words |
| 2026-12-29 | The three observations of slice 3's review need no fix before the push | The reviewer said GO with nothing to fix. The first becomes a test in 3B, the second is defence in depth, the third is told to Pranay |

## Since the refresh of this file (M1-P3-104)

- **Slice 3 is pushed** (`1ff61db`). The builder of slice 3b is at work on `m1/p3/GITHUB_COMMENT_PLAN.md`, from `1ff61db`.
- **3B's plan, third critic: REVISE, one blocking finding.** Agents, Tasks and unchanged heartbeats share one part of the output budget, so an
  agent's state can lag on a small Channel too (Task frames carry whole Issue texts). OD-27 (c) speaks of several hundred agents only. The
  planner is writing the fourth version: changed agents first, room kept for them, true numbers. Seven smaller points go with it.
- **Attempts, "the plan does not do what OD-27 (c) says":** 1, third version: Events got a part of their own, which solved the reloads but not
  the lag. 2, fourth version, under way. A third failure is a stop: ask Pranay.
- **Slice 3b is built** (M1-P3-105). Checked by the overseer: the whole source diff, all 20 new tests, all ten lines of `mutants.log` CAUGHT, logs 1,
  2, 4 and 6 opened, each failing in the named test because of the mutation. No existing test changed. Builder's runs: worker 2729 passed and
  2 skipped, lint and typecheck 0. Next: the gate (`github-comment`), then the security review of `1ff61db..<HEAD>`.
- **Question 2 for Pranay, not asked yet; nothing in 3b or part 3 waits for it. When should this older gap be fixed?** On a linked Channel, an agent that
  ends normally keeps its Tasks held for ever: `agent.end` (`channel.ts:2991-3021`) sets it to Gone with SQL and never calls `presenceChanged`, so its
  Claims do not turn Stale, and a Takeover answers 409 "which is not Gone". The silence check skips agents that are Gone already. Seen by the
  builder in a test run and confirmed by me in the code. Only the same agent, resumed, can still release the Task. Options: (a) a small slice of its
  own after part 3; (b) before part 3; (c) in B4b. Recommended: (a), before part 4, because agents that stream and claim Tasks make it common.
- **3B's plan, fourth version, is saved.** A fresh critic reads it beside slice 3b's security review. It keeps room for changed agents that Tasks and
  heartbeats cannot use, and gives true figures.
- **Question 3 for Pranay, not asked yet (the plan's Q1): how long may a live Task lag when very many change at once?** After a bulk edit or a first
  sync, 200 Tasks of 3 KB take 60 to 70 s to arrive, 200 of 10 KB about 4 minutes; one Task arrives at once; loading the page shows
  everything. OD-27 (c) does not mention Tasks. (a) accept; (b) give Tasks more room, above the approved 200 messages or 512 KB for 10 s; (c) send Tasks
  without their text, a slice of its own. Recommended: (a). **Waits for it:** build 2b only. Ask once the critic has checked the figures.
- The gate of slice 3b (`github-comment`) runs on the commit that holds this line.
