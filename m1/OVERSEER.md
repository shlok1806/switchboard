# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | 3b is closed with the commit that holds this line, M1-P3-107, and pushed right after it. Then part 3, step 3A, the history page |
| Step | 3A, step 4, build: one `builder` with `m1/p3/B4A4A_3A_PLAN.md` and the critic's notes below, half A first, then half B, a commit each |
| Last critic verdict | `B4A4A_3A_PLAN.md` READY; `B4A4A_3B_PLAN.md` fourth version, a critic is reading it |
| Plan that may not change | `B4A4A_3A_PLAN.md`: the builder hook checks that it is the version the critic read |
| 3A starts from | M1-P3-107 |
| Next commit number | M1-P3-108, for half A |
| Log folder | `~/code/m1-logs/b4a-4a-3a/` |
| Attempts | none on 3A |
| Waiting for Pranay | Three questions, not asked yet. 3A waits for none; 3B's build 2b waits for the third |
| Limit for this session | Pranay's goal of 2026-12-29 (OD-22, OD-25): build and push Update visibility (done), slice 3b (done) and B4a-4a part 3, each with GATE PASSED, the D5 result and VERDICT: GO shown; or stop with a question; or 60 turns. Do not build part 4; planning it is allowed |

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
| 3b | The GitHub comment without Update text | OD-24, OD-25 | **Done**, M1-P3-105 to 107 |
| 4 | B4a-4a part 3 | First step 3A, the history page's 404 and 503 on busy Channels (OD-23): plan approved. Then step 3B, live Events, backlog, the Dashboard with names (OD-18, OD-26, OD-27): plan in review | Now, 3A. Building it is approved (OD-22) |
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

Told in the chat, not formally asked yet. Ask all three together once the critic has checked the figures of the third.

**1. May old quotes stay visible in GitHub's edit history of a status comment?** GitHub keeps earlier versions of an edited comment (known
from its documentation, not checked), so an old quote is gone from the comment but can still be opened there. It concerns only quotes from
before the link or before slice 3b. (a) Accept; (b) at the first edit after a link, delete the old comment and post a new one, a later
slice. Recommended: (a). Nothing waits for it.

**2. When should this older gap be fixed?** On a linked Channel, an agent that ends normally keeps its Tasks held for ever: `agent.end`
(`channel.ts`, about 2996) sets it to Gone with SQL and never calls `presenceChanged`, so its Claims do not turn Stale, and a Takeover answers 409
"which is not Gone". The silence check skips agents that are Gone already. Seen by the builder in a test run and confirmed by me in the
code. Only the same agent, resumed, can still release the Task. (a) A small slice of its own after part 3; (b) before part 3; (c) in B4b.
Recommended: (a), before part 4, because agents that stream and claim Tasks make it common. Nothing waits for it.

**3. How long may a live Task lag when very many change at once?** (3B's plan, section 9, Q1.) After a bulk edit or a first sync, 200 Tasks of 3 KB
take 60 to 70 s to arrive, 200 of 10 KB about 4 minutes; one Task arrives at once; loading the page shows everything. OD-27 (c) does not
mention Tasks. (a) Accept; (b) give Tasks more room, above the approved 200 messages or 512 KB for 10 s; (c) send Tasks without their text, a
slice of its own. Recommended: (a). **Waits for it:** 3B's build 2b only.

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
- **3B needs one thing from it:** an admitted run comes back with a range even when `from` is later than the cut `until`.
- **To tell Pranay in the report, what still fails:** a run ending or another policy change during a load is a 404 and the Dashboard does
  not retry until 3B; an index still waiting for its daily budget; very large tables; more than 10,000 rows from earlier runs of
  resumed agents.
- Measured locally in slice 3: a page of 1,000 Updates with 200 old ones among them took 1.3 to 2.0 s and could already answer 404.

## Part 3, step 3B: live Events and the Dashboard

- `m1/p3/B4A4A_3B_PLAN.md`, fourth version; a fresh critic is reading it. Three critics said REVISE before (findings and answers in its section 13).
  Builds: 1 Organization, 2a pump, 2b Tasks (waits for question 3), 3 Dashboard data, 4 link and demo.
- The test that slice 3's security review asked for (stamped Updates through `prepareManagedQuery`) is in build 1, as V1.
- **Attempts, "the plan does not do what OD-27 (c) says":** 1, third version: Events got a part of their own, which solved the reloads but not the
  lag of agents. 2, fourth version: room kept for changed agents, being checked. A third failure is a stop: ask Pranay.
- Pranay was told two more details about OD-27 in the chat (an agent's own stream gets no list; the late Activity line needs a reconnect or
  a page load) and wrote "answers stay the same".
- **When part 3 is done, tell Pranay exactly how to see live updates on their Mac** with a local Worker and no production data.

## Attempts

One row for each failure or finding that needed a fix, under one name, across builders and sessions.
Three attempts is a stop.

| Slice | Failure or finding | Attempts | What each showed |
|---|---|---|---|
| B4a-4a part 2 | Gate: reasons did not name the last gated commit | 1, solved | First gate on `2d926c2`: every step exited 0 and D5 was clean, but the three `--explained` reasons did not name `bbff1dc` |
| Update visibility | Flaky stream test, "no socket" | 1, solved | The fixture opened a socket before the last policy push had landed, and the push closed it (4403), as built. Forced order: 166 of 966 tests fail without the wait, 0 with it. Load: 6 of 72 runs against 0 of 72. M1-P3-101 |
| Update visibility | Gate: two reasons missing | 1, solved | Gate on `7413e81`: every step exited 0 and D5 was clean. OD-28 allows the change to the shared helper |
| 3b | Gate: one reason missing | 1, solved | First gate on `44b68a5`: every step exited 0 and D5 was clean. The runner asks about a `return;` in a test file, new ones included |

**For every later gate:** each `--explained` reason must name the commit of the last gate on other code (now `44b68a5`). Look for `return;` in new
tests before the first run.

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |
| B4a-4a part 2 | Plan `cdd941e`, helper move `d71fa66`, build `2d926c2` (M1-P3-97), records `d8fc761` (M1-P3-98) | **GATE PASSED** on `2d926c2`, `~/code/m1-logs/b4a-4a-2/gate-1229-112239-2d926c2-50011`: worker 2652 passed and 2 skipped (opt-in live tests), CLI 717, Dashboard 264, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 37 of 37 planned and 5 extra, `~/code/m1-logs/b4a-4a-2/mutants.log`; the overseer opened logs 1, 2, 3, 5, 6b and 31 | **VERDICT: GO** on `bbff1dc..2d926c2`. One low finding on a sentence in the plan, corrected in the notes, "B4a-4a part 2 review" |
| Update visibility | Plan `b6c9e77`, build `d487851` (M1-P3-100), fixtures `db55f15` (M1-P3-101), records `7413e81`, `9c27165` and `1ff61db` | **GATE PASSED** on `9c27165`, `~/code/m1-logs/update-visibility/gate-1229-185252-9c27165-35031`: worker 2709 passed and 2 skipped, CLI 717, Dashboard 265, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 63 and the 4 forced orders of the flaky test, `~/code/m1-logs/update-visibility/mutants.log`; the overseer opened logs 1, 19a, 22, 28 and 31b | **VERDICT: GO** on `d8fc761..9c27165`. No finding, three observations, notes "Update visibility review" |
| 3b, GitHub comment | Build `4547ee2` (M1-P3-105), records `44b68a5` and M1-P3-107 | **GATE PASSED** on `44b68a5`, `~/code/m1-logs/github-comment/gate-1229-193754-44b68a5-31818`: worker 2729 passed and 2 skipped, CLI 717, Dashboard 265, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 10 of 10, `~/code/m1-logs/github-comment/mutants.log`; the overseer opened logs 1, 2, 4 and 6 | **VERDICT: GO** on `1ff61db..44b68a5`. No finding, notes "GitHub status comment review" |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

Older ones are in this file's versions of M1-P3-98 and M1-P3-103.

| Date | Decision | Reason |
|---|---|---|
| 2026-12-29 | The history page fix (OD-23) is the first step of part 3, with a plan and commits of its own, before the live part | Pranay asked for it before live Events; a separate commit keeps each diff reviewable. No access changes |
| 2026-12-29 | Critics' notes go to the builder with an approved plan, without another version | The critics said READY; none of the notes changes who sees what |
| 2026-12-29 | 3B: no sign-in button on a Channel's page; Persons sign in at `/#/org` and follow a link on the Workspace page | The button would have changed unlinked Channels too, without a ruling |
| 2026-12-29 | 3B: on linked Channels the top bar lists nobody else, as today | A list would show the reader's own clock time beside others, and members a viewer does not see today |
| 2026-12-29 | 3B: the design is changed to do what OD-27 says, not the other way round | Pranay accepted those words |
| 2026-12-29 | The three observations of slice 3's review need no fix before the push | The reviewer said GO with nothing to fix. The first is a test in 3B, the second is defence in depth, the third was told to Pranay |
| 2026-12-29 | The Claims of a normally ended agent are not fixed in slice 3b | Older than the slice and outside its scope; asked as question 2 |

## Since the refresh of this file (M1-P3-107)

- Slice 3b is pushed (`4ec78e6`). The builder of 3A, half A, is at work from that commit.
- **Question 4 for Pranay, to ask with the other three: may half B of 3A correct three existing test fixtures that do not describe the real state?**
  (The plan's section 6; no assertion is touched, no file is frozen.) `managed-helpers.ts` `bareChannel` gets the field `historyIndexes` that every real Channel
  has; the `store` helpers in `managed-update-visibility.test.ts` and `managed-history-selectors.test.ts` also write the two actor columns that the real
  `insert` always writes. (a) Yes; (b) no: then half B needs another way to test, and the plan goes back. Recommended: (a). **Waits for it:** half B.
- **3B's plan, fourth critic: ASK PRANAY,** nothing blocking. The figures were recalculated and hold; no quiet access choice; nothing can wait for ever. Six
  small findings go into a fifth version together with the answers: (1) "50 agents" is true for 50 changes, so either count an agent's
  second change in a window under the slow marks' limit, with a test of agents that flip at every flush, or say it so; (2) a rest holds back
  Events only, not agents and Tasks; (3) the timer that reads agents and Tasks again also starts after the first connection and after a `reload`;
  (4) one very large Task may pass the 512 KB once: say it; (5) tell Pranay the agent figures, 30 s for 300 and 50 s for 500 at one moment;
  (6) two test names become false and are renamed, and line numbers moved by 5. The OD-27 (c) finding counts as solved at attempt 2.
- **Question 3 has a fourth option:** (d) when many Tasks wait, the Dashboard reads its Task list again by itself, without reloading the page.
- **All four questions are being asked now.**

## After Pranay's answers of the evening (2026-12-29)

- **OD-29 to OD-32 recorded; no question is waiting.** All four of the questions above are answered. New slice in the queue, **4b: the Claims of a normally ended
  agent** (OD-30), after part 3 and before part 4. It may be built and pushed; it needs a plan.
- **3A, half A: code and tests are built, records not yet, nothing committed.** The builder stopped because pages of one row got slower: with 1,024 stored
  runs, `limit=1` takes 14 ms instead of 12 with one running agent, 18 to 20 instead of 10 with 300, 29 instead of 10 with 1,000. Pages of 20 rows and more are
  faster than before, and all M1 cases answer 200 in 48 to 129 ms, where all but one were a 404.
- **Decided alone: the small-page cost is accepted.** The plan's stop rule was ours, not Pranay's; it changes neither access nor scope; at most about 20 ms, for
  1,000 running agents, against pages that failed. Told to Pranay. The decided step (one query for principals and grants) saved 2 ms and is not built.
- **3B's plan, fifth version:** the planner writes it now, with the fourth critic's six findings and OD-29.
- **3A, half A is committed as M1-P3-108:** worker lint, typecheck and the full worker run passed on the tree (2,761 passed, 2 skipped); 43 mutations, 42 caught, one
  equivalent (`7-one-rule`). I read the whole source diff, the parity test B3 and the test of a refused reader, and the logs of mutations 3, 9, 14 and 17. **Not yet run: full gate, D5, security review;** they come
  after half B, over the whole slice from `4ec78e6`. The 43 mutations need no repeat unless half B changes what they cover.
- **Open point for half B's builder:** mutation 9 (a refused reader gets an answer about the agents) was caught by a crash, not by the leak itself. A sharper form, 9b, must return the
  agents' ranges to a refused reader.
- **Next:** half B (plan 3.3 and following; fixtures allowed by OD-31), then gate, D5, review, push. The planner writes 3B's fifth version meanwhile.
