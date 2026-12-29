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
- **3A, half B is being built** from `28bebed` (one builder, plan 3.3, B12 to B23, mutations 20 to 34 and 9b, M2 to M4, the three fixtures of OD-31).
- **3B's plan, fifth version, is saved** and a fifth critic reads it. New in it: an agent's first change in a window goes before Tasks, its later ones after them; a rest
  holds back Events only; agents and Tasks are read again 2 to 7 s after the first connection. No question is open in it. If the critic says READY: check the rulings quoted in
  its sections 8 and 9, record them here, commit the plan.
- **To do when half B's builder is done:** `m1/STATUS.md`, open decision 14, still lists questions that OD-29, OD-30 and OD-32 answered; add slice 4b there.
- **3B's plan, fifth critic: REVISE, and this is a STOP for that plan.** Blocking: in the second share, first changes give way to later changes and slow marks, but not the
  other way round. 60 first changes and then 40 later ones fill all 100 messages, so a Task that changes next waits up to 10 s, against "ten messages in every window" and OD-29's
  "one changed Task arrives at once". Only with more than 50 agents changing in 10 s. I checked it against the table in 4.3: it is so.
  **Attempts, "the second share of the output budget does not keep room for everybody it promises":** third version (agents behind other marks), fourth version (agents behind agents
  that change constantly; it also did not keep the Tasks' ten), fifth version (Tasks behind later changes). I count them as one failure, because the cause is the same: limits that hold in one order of arrival only.
  Three fixes, so no sixth version before Pranay has answered. This replaces "solved at attempt 2" above.
- **QUESTION 5 for Pranay (not asked yet), the sending budget.** (a) recommended: one more revision with one rule checked at every send, "first changes + later changes and slow marks + Tasks beyond the tenth
  are at most 90 a window", and a test that tries every order of arrival instead of single examples; keeps all times they accepted. (b) fixed room for each kind, never shared: simplest, but the times of OD-27 and OD-29 get longer, about twice for
  300 agents or 200 short Tasks. (c) accept that one Task can be up to 10 s late when more than 50 agents change in 10 s, and correct the text.
  **Waits:** 3B's plan and so all of its builds. **Does not wait:** 3A (half B, gate, review, push), the plan of slice 4b.
- **For the same revision, not blocking (fifth critic):** (2) clear marks whose Task is deleted, whose run is not admitted or whose kind was refused, with a test that counts calls; (3) read Tasks with the same 2 to 7 s timer after every
  reconnect, otherwise a Task can be about 17 s old; (4) section 9 contradicts 4.3 about Tasks beside many agents; (5) mutations 4, 5, 15 and 17 can survive, sharpen L3, L8 and L12, and skip a socket whose lease is newer than the answer;
  (6) "first Task of a window" instead of "first message".
- **Slice 4b (OD-30):** the planner writes the first version now, `m1/p3/ENDED_CLAIMS_PLAN.md`.
- **Slice 4b's plan, first version, is saved** (`m1/p3/ENDED_CLAIMS_PLAN.md`); a fresh critic reads it. It has two questions for Pranay, neither blocks the build:
  **Q6** a Person claims a Task for their own agent that has already ended (works today, not Stale): leave it (recommended), refuse it, or mark it at once. **Q7** repair agents that ended before the slice: no
  (recommended, nothing is deployed) or a one-time repair.
- **Correction, to tell Pranay:** this file and my question before OD-30 said that only the same agent, resumed, can release such a Task. The agent's own Person can too (`claims.ts`, `held`; checked). Nobody can take it over: that
  part was right. OD-30 does not depend on it.
- **Asked in the chat:** question 5, the sending budget. An answer there is confirmed once with AskUserQuestion.
- **Slice 4b's plan, critic: REVISE** (attempt 1). Blocking, checked by me: `agent.end` needs `agent.view` (`channel.ts`, about 3003), and an agent with SPEC step 3's three rights does not have it. `ops-helper` gets 404 when it ends itself, nothing is
  written, and its Tasks turn Stale only through silence, after about 10 minutes. The other findings go into the second version with the answers: E7 with two ends by the owner, both permits held; `safeSharedEvent` tested directly for mutation 10; the
  Librarian feed shows `claim.recovered`; a Task in review also turns Stale (checked, `stale-claims.ts:80`), as on unlinked Channels; where the change is visible; three more rows in the table (a Paused agent's end is for B4a-5); exact refusal bodies in E5;
  both facts missing in Q6 (it can happen by accident; nobody can release if the owner left).
- **QUESTION 8: may an agent's run end itself without the right to view agents?** (a) no, as today; grant `agent.view` if wanted. (b) yes, its own run only, and it sees nothing about other agents (recommended: OD-30 does not
  work for the scenario's agent otherwise). Changes who can do something, so it needs a ruling.
- **Questions 5 to 8 are being asked now with AskUserQuestion.** Waiting for them: 3B's sixth version, 4b's second version. Not waiting: 3A.
- **Questions 5 to 8 are answered: OD-33 to OD-36.** No question is waiting. Two planners write now: 3B's sixth version (OD-33: one rule, every order tested; attempt 4 on the budget, allowed by OD-33; if a gap of the
  same kind is found again, stop and ask) and 4b's second version (OD-34 to OD-36).
- **Slice 4b's plan, second version, is saved; a second critic reads it.** New: an agent's own end skips only `agent.view`, gets a fixed `{"ok":true}`, and the false 404 after a successful own end goes. Two new questions, neither blocks:
  **Q9** a run without `channel.update.write` ends itself? No, as today (recommended), or a new rule in `decide()`. **Q10** the heartbeat's false 404 for an agent without `agent.view`, which makes the wrapper drop its end: fix in part 4 as a
  condition for closing it (recommended), or in 4b.
- **For the next edit of 3B's plan:** one test of the Dashboard's "Take over, for me" with and without loaded names (400 `invalid_holder` when `me` is not a login). **For B4a-5:** an end sent for a Paused agent must leave it Paused.
- **3B's plan, sixth version, is saved; a sixth critic reads it.** One function `fits` decides every send of the second share, with a proof for every order and a test of every reachable state. I checked the message conditions by
  hand: 50 first changes and ten Tasks always have room. New limit to tell Pranay: OD-29's times hold beside at most 50 changing agents in each 10 s; with 90 or more changing in **every** window, 200 short or 3 KB Tasks take a little over 3 minutes, 10 KB ones about 5.
- **For 3B's build 3 (Dashboard):** the Takeover test named above goes into the builder's brief if the plan does not have it.
- **Slice 4b's plan, second version: READY** (second critic, nothing blocking). Do not change the file. Commit it when no builder works. Rulings it rests on: OD-30 ("the Claims of an agent that ends normally on a linked Channel are fixed right after
  part 3"), OD-34 ("may always end its own current run, and only that one, without the right to view agents. It sees nothing about other agents"), OD-35, OD-36; who may take over: `M1_ARCHITECTURE_PROPOSAL.md` section 7, H17, ADR 0002.
  **For its builder's brief:** (3) E8 waits until `m1_agent_execution_ends` is empty and the policy push has arrived before the owner's permit is issued, asserts "the new run is live" and "its Claim is not Stale", and in E7 and E8 the hold catches only
  the commit permits; (4) O7: a revocation, and a relink, during the delivery still give exactly `{"ok":true}`; (5) an owner demoted to viewer: 404, nothing written, a row in section 4's list in the notes and a case beside E6; one line in the notes
  that `append` hands the Events to the Relay, whose `current()` is false here. **For its closing report:** a Task in review also turns Stale when its agent ends; it will be the usual case. It serves SPEC step 4.
- **Corrected facts for the two waiting questions.** **Q9:** a run without `channel.update.write` cannot send heartbeats either, so it turns Gone about 10 minutes after it **registered**, even while it works. **Q10:** the false 404 comes at **every** heartbeat of an agent
  without `agent.view`, not only at the end. If part 4 let the wrapper register again, every heartbeat would start a new run, end the last one, and close every socket of the Channel. Part 4's closing test must show that a three-rights run
  keeps its run over several heartbeats and that its end arrives.
- **3A, half B is committed as M1-P3-110.** On the tree: worker lint, typecheck and the full worker run passed (2,789 passed, 2 skipped). 9b, 20 to 34, seven more and 12 to 19 again: all CAUGHT. I read the source diff, the diffs of the three
  old test files (only what OD-31 allows), B20 to B22, and the logs of 9b, 27, 28 and 30. **Not yet run: full gate, D5, security review.**
- **The plan's stop condition is met, and I decided: not accepted, a third step ("half C").** No page fails that worked, but pages read far more rows: with 50,000 tool calls by running agents, `tail=1` reads about 24,000 to 40,000 rows instead of 1,100 and `tail=1000`
  65,800 instead of 8,200; with 50,000 old hidden Updates `tail=1` reads 50,500. The free plan allows 5 million rows a day for the account, so 50 to 100 loads would use it up. The builder's idea, today's SQL for the first window, does
  not help `tail=1000`, which always needs a second one. The planner amends the 3A plan; then critic, builder, and only then the gate and the review over the whole slice `4ec78e6..HEAD`. Neither access nor scope changes.
- **3B's plan, sixth version: READY** (sixth critic, nothing blocking) **and approved by me, except the link in build 4 (Q11).** It is in M1-P3-111; do not change it. The budget failure is closed at attempt 4. Rulings checked by me in its sections 1, 3, 5.1, 6, 8 and 9:
  Events for every reader with the Updates' rights OD-2, OD-3, OD-13; revoked for good OD-11; Task numbers OD-20; no own Updates without the reading rights OD-21; names OD-18; Task frames with the login as today OD-26; reconnects, audit rows, lag and the
  registration's line OD-27; Tasks' lag OD-29; the one rule OD-33; what streams and what stays closed OD-7 (Part 3 of `B4A4A_PLAN.md`). The changed expectations in its section 8 each quote a line of the approved Part 3.
- **For 3B's builders (sixth critic, tests only):** build 1: F1 gets an agent with the reading rights but without `channel.subscribe` (mutation 31). Build 2a: P2 gets an agent with `channel.subscribe` but without `channel.update.read` or `channel.history.read`: nothing for a
  Person's Update, nothing for its own, no `reload` for 101 Events, while another socket gets them in the same flush (mutation 1); P2's old rows include one by an agent running now from before its `startedAt` (9); L18 asserts that the expiring agent's own row and
  frame are not sent after its grant ended (13); L22 has a refused send with the socket still open, then the counts equal what was received; the retry delay after a refused send belongs to that socket only. Build 3: D14 with eight reconnects a second
  apart, the delay fixed at 7 s, the full refresh 1 to 2 s before (63, 64, 104); the Takeover test. To tell Pranay: 200 Tasks above 48 KB each take about 33 minutes.
- **QUESTION 11: may the Workspace page's Channel name become a link** to `/<owner>/<repo>` for a Person who may read that Channel? (a) yes (recommended): otherwise they must type the address. (b) no. Changes no access; it is an addition that the approved Part 3 does
  not name. Only 3B's build 4 waits. **Waiting to be asked together: Q9, Q10, Q11.**
- **Half C's plan is saved** (`m1/p3/B4A4A_3A_C_PLAN.md`); a critic reads it. A read first walks the nearest 10,000 rows, as before half B, taking only the visible ones along, and searches the index only for a page still not full.
- **3B's plan is NOT approved after all: it has a fault with half B,** found by half C's planner and to be corrected in a seventh version once half C's plan is READY. Its pump moves the cursor "to the newest seq read in step 2"; half B's SQL no longer returns hidden rows, so the cursor
  would stay in front of them and every flush would read them again. The sixth critic did not see it, because it read `28bebed`, before half B. The seventh version also takes in the test notes above, then needs a fresh critic. Q11 stays as it is.
- **Half C's plan, critic: REVISE** (attempt 1), two blocking points, the first checked by me in `managedEventWindow`: (1) the far search may report the end when each of two scans is short but together they pass the limit, so readable rows would be cut; the right rule is the **sum** before
  the cut; (2) the third instruction for the live step would move the cursor past a waiting row. Eight smaller points, tests mostly. **B20's total bound does get looser** (from under 1,000 rows to about 11,000 for a page that the near 10,000 cannot fill): I accept
  that, in these words; it is the price of the near walk, and the indexed part keeps its bound.
- **Two planners write now:** half C's second version, and 3B's seventh version (cursor in three cases, `max(seq)`, `page: 1000`, the test notes of the sixth critic, the Takeover test).
- **3B's plan, seventh version, is saved; a seventh critic reads it** against `a79f89b`. New: a cursor with three cases, `newest` read before the window, a second read in the same flush behind very many hidden rows, "Take over" for oneself not offered while the
  name is not loaded, the link alone in build 4b (Q11). Build 1 does not need half C, but nothing of 3B is built before 3A is pushed.
- **Half C's plan, second version, is with a second critic.** When READY: commit the plans, then one builder.
- **3B's plan, seventh critic: ASK PRANAY, only because of Q11;** nothing blocking, the cursor design is sound. For the eighth version, after the answer to Q11: (1) mutations 4 and 5 survive L3, because half B's SQL hides the rows first: L3's two foreign rows again with
  `events_said` pending, and an Update by a running agent with a stamp of the wrong kind; do not record them as equivalent, the pump's own Workspace comparison counts while an index is pending (OD-17); (2) `myLogin = personFromLogin(profile.login)`, D16 with a capital letter;
  (3) K3e holds off the lease alarm, or wants the next flush within 1 s; (4) an answer that does not count starts a flush after 250 ms, L8 checks it; (5) if the refused frame was not an Event, the cursor moves as step 7 says, L22 checks it; (6) 4b after 4a;
  (7) references to half C's second version. L18: the other author's row comes first and must arrive in the same flush.
- **Q9, Q10 and Q11 are asked together as soon as half C's builder runs** (or if its critic says REVISE).
- **Half C's plan, second version: READY** (second critic, nothing blocking) and approved by me: it makes no choice about access or scope; it carries out OD-23. Being built now by one builder. The critic's seven notes are in the builder's brief: a missing case and mutation 54 (a far window smaller than 1,000), `type=wake&after=0&limit=1` in B25,
  B18 with calls and wakes at each end, lookups listed separately from rows of `events`, "over 250" instead of "over 500" in 3.5, 3B's rule about the same reader.
- **Reason for B20's looser total, for the gate:** the test was written in this slice (M1-P3-110). Before: fewer than 1,000 rows read in all past 10,500 foreign Events. Now: past 20,500, at most 10,100 by the near walk and fewer than 1,000 by everything else. Not weaker in what it protects: the indexed part
  must still not read the table (mutation 31), and the walk has a bound of its own (mutation 38).
- **Questions 9, 10 and 11 are answered: OD-38, OD-39 and OD-37.** No question is waiting. The builder of half C works from `f942415`. The planner writes 3B's eighth version (OD-37 and the seventh critic's seven points).
- **Queue, part 4:** OD-39 is a condition for closing it.
- **3B's plan, eighth version, is saved** (OD-37, the seventh critic's points, five more tests that half B's SQL had made blind); an eighth critic reads it. The builder of half C is still at work.
- **3B's plan, eighth version: READY** (eighth critic, nothing blocking) **and approved by me.** Do not change the file. Rulings as listed for the sixth version above, and OD-37 for the link; what was added since then to who sees or does something is only that link, and that "Take over" for oneself is not offered where the server
  would answer 400. Commit it when no builder works. Order after 3A is pushed: builds 1, 2a, 2b, 3, 4, each with its own gate and review.
- **For 3B's builders (eighth critic; replaces the test notes of the sixth and seventh, which the plan now holds):** 2a: L8, L16, L23 and every test that moves the pump's clock set `leaseExpiresAt` beyond the simulated time and assert at the end that the socket is open and its lease current (126); a refused
  `reload` send leaves cursor, count and rest unchanged and gives the socket its own retry delay, with a case in L12 or K2; the `world()` comparisons in the acks, frames and proxy tests must hold unchanged, stop and report; the reclaim is at `channel.ts:1200`; compare the reader's contract
  with half C as committed. Build 4: the demo script stops with an error at "serving the stopgap page"; a note that the link can give a 404 while a link of the repo is unfinished.
- **Told to Pranay in the chat:** 33 minutes for 200 Tasks above 48 KB, and the Tasks' times beside more than 50 changing agents.
- **3A, half C is committed as M1-P3-113.** On the tree: worker lint, typecheck and the full worker run passed (2,813 passed, 2 skipped). 58 mutations, all CAUGHT; number 50 survived a first version of B27, which was strengthened, and both runs are in `mutants.log`. I read the source diff, every removed test
  line, B27, B29, B21, the records, and the logs of 18, 27 (far), 40, 51 and 54.
- **Decided alone:** (1) the one time limit that was passed (M1, 20 agents, 500 stored runs, 11 and 21 ms slower in two runs) is noise: another program used four of eight cores, and six more runs do not repeat it; the rows of `events` are the same as before half B; (2) `iif` in the near statement is a
  difference from the plan without a change of meaning, with its own mutation z1; (3) pages that need the far search are up to 27 ms slower than in half B.
- **3B's plan, eighth version, is committed with this record.** Now: full gate for `b4a-4a-3a`, with reasons for four test files; last gate on other code: `44b68a5`. Then the security review of `4ec78e6..HEAD`.
- **3A's first full gate FAILED on `0caa0a3`** (log `~/code/m1-logs/b4a-4a-3a/gate-1229-234455-0caa0a3-26112`). Only `worker-vitest`: 2 failed, 2,811 passed. Both are B18 in `managed-history-busy.test.ts`, "Test timed out in 5000ms"; no wrong result. All other steps passed, D5 137 files, 0 differ. **Failed gates on this step: 1.**
  - Shown: B18 took 1.5 and 2.8 s when its file ran alone; the suite took 109 s in this gate, 47 to 60 s in most others. Two earlier gates needed 111 and 187 s and had no such failure. B18 stores several hundred rows, each in its own call into the Channel. Not shown: what slowed the Mac.
  - **Decided alone:** no `--cause`, no longer timeout, no rerun. The test was written in this slice and is too heavy; a builder makes it cheaper without fewer rows, queries, readers or assertions. This is fix attempt 1 for "B18 too slow".
- **"B18 too slow", fix attempt 1: not enough** (uncommitted, kept: `putAll` stores B18's rows in one call; 172 digests of the stored tables equal; 13 mutations repeated, all CAUGHT). Measured: 70 to 80% of B18 is its 48 page requests, not the storing as I had guessed. Eight busy loops beside the suite give the gate's
  duration and the same timeout. The Mac ran on battery during the gate.
- **Fix attempt 2, decided alone (test shape):** B18 becomes one case for each reader and each half of its requests (without and with a filter), for both amounts of hidden rows: eight cases. Every case stores all rows; every request, reader, expected list, byte comparison and `rowsWritten` stays. My earlier "do not split" meant
  that no check may get lost; none compares the readers or the requests with each other. The 5 s limit stays, but it now holds for each case: Pranay is told that. If B18 still fails after a third attempt: stop and ask.
- **Seen by the builder, unexplained:** a few 404s after stalls of about 2 s on a loaded machine (the product's 2,000 ms limit, fails closed). Load average 83 at 02:09 after its work: check for leftover programs before the next gate.
- **"B18 too slow", fix attempt 2: committed as M1-P3-116.** Eight cases. Requests and expected lists of old and new test are the same 144 lines (`e-requests.log`). Slowest case 0.5 s alone, 2.1 s beside eight busy loops, where the suite took 113 to 115 s (failed gate: 109 s). Full worker run 2,819 passed, 2 skipped, and the same
  three times under load. y2 (near, far) and four new breaks s1 to s4 CAUGHT by B18 through assertions. I read the diff, the request log and the logs y2 (far) and s1. Next: second full gate.
