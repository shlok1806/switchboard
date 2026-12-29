# Overseer: restart point for the rest of Package 3

Kept by the overseer (`claude --agent overseer`, `.claude/agents/overseer.md`). It says where the work
stands so that a new session can continue. Git and the logs win over this file when they disagree.

## Now

| | |
|---|---|
| Branch | `bot/m1-p3-b4a` |
| Slice | Update visibility (queue 3) |
| Step | 4, build. The plan is approved and committed as M1-P3-99. One `builder` builds the whole plan, with the critic's notes 1 to 6 below |
| Plan file | `m1/p3/UPDATE_VISIBILITY_PLAN.md`, third version. Do not change it: the builder hook checks that it is the version the critic read |
| Last critic verdict | READY (third critic, 2026-12-29), eight non-blocking notes |
| Rulings the plan relies on | See "Every access choice in the plan, and its ruling" |
| Slice starts from | `d8fc761` (M1-P3-98), the last pushed commit |
| Next commit number | M1-P3-100, for the build |
| Log folder | `~/code/m1-logs/update-visibility/` |
| Agent or gate running | the builder, from right after M1-P3-99 |
| Attempts | none |
| Waiting for Pranay | One question, not asked yet; nothing waits for it |
| Limit for this session | Pranay's goal of 2026-12-29 (OD-22): build and push Update visibility and B4a-4a part 3, each with GATE PASSED, the D5 result and VERDICT: GO shown; or stop with a question; or 60 turns. Do not build part 4; planning it is allowed. |

Pranay approved the B4a-4a plan, `m1/p3/B4A4A_PLAN.md`, with its four parts. For each part that is still to
build, the planner checks that part against today's code and the decisions, and writes it out as a plan
file of its own. It does not start over.

## Queue

In this order. A slice starts when the one before it is pushed; planning ahead is allowed.

| # | Slice | Scope | State |
|---|---|---|---|
| 1 | B4a-4a part 1 | Audit retention and paging, touched-file cap, owner share | **Done**, M1-P3-88 to 90 |
| 2 | B4a-4a part 2 | `B4A4A_PLAN.md`, "Part 2", and the memory limit (OD-8) | **Done**, M1-P3-95 to 98 |
| 3 | Update visibility | OD-2 and OD-3, with OD-10 to OD-21 | Now, at step 4 |
| 4 | B4a-4a part 3 | First the history page's 404 and 503 on busy Channels (OD-23), then `B4A4A_PLAN.md`, "Part 3": live Events, backlog, the Dashboard, with names (OD-18). Its plan predates slice 3: revise it | Waits for slice 3. Building it is approved (OD-22) |
| 5 | B4a-4a part 4 | `B4A4A_PLAN.md`, "Part 4": CLI streaming. Notes for it: "B4a-4a part 2" in the implementation notes | May be planned, not built (OD-22) |
| 5b | Ended agents' memory notes | OD-15: they stay readable, under the same rules as Updates; notes stored before the slice stay as they are | |
| 6 | B4a-4b | Relay, Directives, interrupts: W12, W13, R22 provenance, inbound W02, W03, W04. First split `managedRecipientLease` (notes, "B4a-4a part 2") | |
| 7 | B4a-4c | Private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09 | |
| 8 | B4a-4d | Switchboard's MCP tools for managed agents, without writing their credential to disk (OD-6) | |
| 9 | B4a-5 | Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, the Host supervisor's header | |
| 10 | B4a-6 | Adversarial matrices, `m1_agent_executions` retention (D4), and the audit row for a refused frame (OD-9: ask Pranay again here) | |
| 11 | B4b | The inventory's remaining PARTIAL and BLOCKED rows (STATUS, open decision 4) | |
| 12 | P3 final review | The whole of P3 against `m1/SPEC.md`. Ends with a report. The merge into `bulletin` is Pranay's | |

**For part 3's plan** (found by reading, not measured):
- A history page with many wakes or old Updates by active agents costs two checks a row inside one 2,000 ms deadline, so it can
  already answer 404 today. It can also answer 503 after 10,000 rows read, when fewer than 1,001 of them are visible
  (`managed-query.ts:119`). The Dashboard's load has no fallback for either. **OD-23: fix this before live Events are
  built**, as a step of its own.
- It must use slice 3's helper, the author rule and the Task rule for live and backlog Events (slice 3 plan, 3.11).
- Names for Persons (OD-18). The Workspace page's rule is in `workspace-api.ts:251-277`. Until then the "By Agent" heading in
  `ActivityView.tsx:46` and the `aria-label` in `NowView.tsx:322` say "undefined" for a Person's Update.
- The "Revoke for good" dialog (`dashboard/src/org/views.tsx:483`) does not say that all the agent's Updates then disappear for
  everyone. Suggest one sentence, in part 3.
- To check: whether the Dashboard loads at all on a linked Channel. Its load needs `POST /api/persons` and `GET /api/relay`
  to answer (`dashboard/src/data/http.ts:214-242`), and `join` returns a Person ID where the Dashboard expects a name.
- **When part 3 is done, tell Pranay exactly how to see live updates on their Mac** with a local Worker and no production data.

**For other later slices:**
- Part 4 and Package 5: a run that streams needs `channel.subscribe` in its grant. The scenario's three rights do not include it.
- Slice 5b: `GET /api/memory` returns and filters notes by Task without asking for `task.read` (`channel.ts:1908-1931`).
- B4a-4c: `wake.capped` writes an Update outside the write path that adds the stamp (`wakes.ts:64`).
- B4a-4d: `cli/src/mcp-server.ts:173-174` returns `actor.person`, which a Person's Update on a linked Channel does not have.
- B4a-6: pruning `executions` or principals would undo OD-3.

## Owner decisions

In `m1/DECISIONS.md` (OD-1 to OD-23 so far). Do not copy them here.

## Questions waiting for Pranay

**1. Not asked yet. Should the Issue's status comment on GitHub keep quoting Updates on linked Channels?**
- Found: Switchboard copies the latest Update about a claimed Task into that comment, with the author's login or agent ID.
  Nothing in `#postUpdate` (`channel.ts:4762`) or `status-comment.ts:157-191` checks whether the Channel is linked. So anyone
  who can read the Issue can read that Update, people outside the Workspace included, and an Update of an agent revoked for
  good can stay quoted. Read in the code by the planner, the critic and me; not run. It is so today, and slice 3 does not change it.
- Options: (a) leave it; (b) on linked Channels the comment stops quoting Updates, and still shows the holder and the Steps
  done; (c) quote all but agents revoked for good. Recommended: (b), as a small slice of its own.
- Waits for it: nothing in slice 3 or part 3. Until it is answered, no report may say that a revoked agent's Updates are hidden
  from everyone without naming this exception.

## Slice 3: every access choice in the plan, and its ruling

| Choice | Ruling |
|---|---|
| A Person's Updates are readable, attributed by the verified Person ID, without a login | OD-2, OD-18 |
| An agent's Updates stay after its run ends, and after its run, grant or owner is gone; hidden once revoked for good | OD-3, OD-11 |
| Updates without a stamp stay as they are, and show no Task number | OD-10 |
| A Person's Updates stay after they leave; later joiners read older Updates | OD-12, OD-16 |
| Addressed Updates are readable, with their addressees | OD-13 |
| Presence, wakes and memory notes unchanged | OD-14 |
| Another Workspace never sees them; the same one does again; after an unlink everyone with the repo does | OD-17 |
| An ended agent's page stays 404 | OD-19 |
| The Task number and the Task filter need `task.read`, for every kind of row | OD-20 |
| Readers are those the history admits today; an agent's page shows one registered agent only | OD-21 |

No ruling was needed for one thing that does not change: an Update by a Person written while a Channel was unlinked stays hidden once
it is linked, because there is no verified identity (OD-2). Tell Pranay in the slice report.

**The critic's notes for the builder** (1 to 6), and for the report:
1. The Dashboard shows "undefined" in two places, not an empty name. Correct it in the notes, not in the plan.
2. Cite OD-17 and ADR 0055 for rows written while unlinked.
3. Freeze `part.shared` in `managed-query-registry.ts`, with a test and a mutation.
4. Extra mutations: E2, an old addressed Update stays hidden, and number 31 once for each of its two cases.
5. Say in the notes what the `author_hidden` audit row looks like to an administrator, and that a refused release writes one row, not two.
6. The notes for later slices above.
- For the report: on an agent's own page, a reader who may not read Tasks gets a 404 for the whole page. That is today's rule, and
  stricter than the words Pranay confirmed in OD-20.

## Attempts

One row for each failure or finding that needed a fix, under one name, across builders and sessions.
Three attempts is a stop.

| Slice | Failure or finding | Attempts | What each showed |
|---|---|---|---|
| B4a-4a part 2 | Gate: reasons did not name the last gated commit | 1, solved | First gate on `2d926c2` (`gate-1229-110853-2d926c2-6378`): every step exited 0 and D5 was clean, but the three `--explained` reasons did not name `bbff1dc`, which had been gated during the setup. Only the reasons were reworded. The runner counts no failed step for it |

**For every later gate:** each `--explained` reason must name the commit of the last gate on other code (now `2d926c2`).

## Evidence

| Slice | Commit | Gate | Mutations | Review |
|---|---|---|---|---|
| B4a-4a part 1 | `63a1b84`, records `a437f4b` | Passed, `~/code/m1-logs/b4a-4a-1/final/`; run by hand, before the gate runner existed | 30 of 30, `~/code/m1-logs/b4a-4a-1/finish/mutants.log` | GO, notes "B4a-4a part 1 review" |
| B4a-4a part 2 | Plan `cdd941e`, helper move `d71fa66`, build `2d926c2` (M1-P3-97), records `d8fc761` (M1-P3-98) | **GATE PASSED** on `2d926c2`, `~/code/m1-logs/b4a-4a-2/gate-1229-112239-2d926c2-50011`: worker 2652 passed and 2 skipped (opt-in live tests), CLI 717, Dashboard 264, 253 screenshots, lint, typecheck, build and hook tests exit 0. D5: 137 frozen files, 0 differ | 37 of 37 planned and 5 extra, `~/code/m1-logs/b4a-4a-2/mutants.log`; the overseer opened logs 1, 2, 3, 5, 6b and 31 | **VERDICT: GO** on `bbff1dc..2d926c2`. One low finding on a sentence in the plan, corrected in the notes, "B4a-4a part 2 review" |

The gate runner and the review hook keep their own record in `~/code/m1-logs/.evidence/`. The push hook
reads that, not this table.

## Decisions the overseer made alone

Those for B4a-4a part 2 are in this file's version of M1-P3-98.

| Date | Decision | Reason |
|---|---|---|
| 2026-12-29 | The history page fix (OD-23) is the first step of part 3, with a plan and commit of its own, before the live part | Pranay asked for it before live Events; a separate commit keeps each diff reviewable. No access changes |
| 2026-12-29 | The critic's notes 1 to 6 go to the builder with the plan, without a fourth version | The critic said READY and asked for exactly that; none changes who sees what |
| 2026-12-29 | One builder for the whole plan | The plan says not to split it: Task numbers must not be shown before the filter is closed |
| 2026-12-29 | The question on the status comment is asked with the next batch | Nothing in slice 3 or part 3 depends on it |

## Since the last full rewrite of this file (2026-12-29, slice 3 built)

- **Step now: 5 is done, 6 waits.** The builder's work is checked and committed as M1-P3-100. Checked by the overseer: the whole source
  diff; the diff of the two existing test files (only added lines, and one import); all 63 lines of `mutants.log` are CAUGHT; logs
  1, 19a, 22, 28 and 31b opened, and in each the named test failed because of the mutation; the new tests read, except the last few.
- **Flaky test, to be understood before the gate.** `managed-stream-acks.test.ts` (B4a-4a part 2, not frozen) failed once in three full
  worker runs of the builder, with "no socket". The same file failed 3 of 36 runs under load on a copy of `b6c9e77`, without this
  slice, and 0 of 36 with it (`builder-flaky-ack-test.log`). So this slice did not bring it in; the cause is not shown yet. Next: one
  `builder` finds and proves the cause, and fixes the code or the fixture in a commit of its own (M1-P3-101). No expectation may
  change. Attempt 1.
- **Accepted differences from the plan:** `admit` gets only rows not on the page yet; a list for an agent's own page never admits a
  Person; about 380 added source lines, not 260; a malformed list is refused as `invalid_authors` with no audit row. None changes who sees what.
- **For part 3's first step:** measured locally, a page of 1,000 Updates with 200 old ones among them took 1.3 to 2.0 s and could already
  answer 404 (notes, "Update visibility").

## Part 3, first step: the history page (OD-23)

- **Plan approved:** `m1/p3/B4A4A_3A_PLAN.md`, second version. First critic REVISE (largest Channels kept the 503; the timing test
  measured too easy a page), second critic READY. **Not built yet:** it waits until slice 3 is pushed. Two commits, half A first.
  Log folder `~/code/m1-logs/b4a-4a-3a/`. Not committed yet either; commit it with slice 3's records or on its own.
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
  not retry; an index still waiting for its daily budget; very large tables; more than 10,000 rows from earlier runs of resumed agents.
- **For the live step:** the Dashboard needs a retry after a 404 caused by a policy change.

The planner is at work on the live part, which becomes `m1/p3/B4A4A_3B_PLAN.md`.

## Part 3, live step: `m1/p3/B4A4A_3B_PLAN.md`

- First version saved; first critic REVISE. The planner is revising it. Blocking findings: a removed viewer's page was never emptied; an
  agent recipient's own run was not checked again at send; a new sign-in button on every Channel's page, unlinked ones included, had
  no ruling. Decided alone: **drop the button** (Persons sign in at `/#/org` and follow a new link on the Workspace page), because that
  changes nothing for unlinked Channels.
- **Question 2 for Pranay, not asked yet: who may see the login of a Person who has claimed a Task on a linked Channel?** Found: the
  Task stores the claimer's GitHub login, and `GET /api/tasks` gives it to everyone who may read Tasks, a viewer too. OD-18's rule was
  asked about Updates only. So a viewer can see "Person 1a2b3c4d" on an Update and "alice" on a Task. It is so today. Options: (a)
  leave it, and the live `task` frame carries the same login as the read; (b) only the Dashboard hides it, while the server still sends
  it; (c) the server gives the Person ID and the Dashboard adds the name by OD-18's rule, which needs a verified identity stored with
  each Claim: a slice of its own. Recommended: (a) now, (c) as a later slice. **Waits for it:** the `task` frame, in the plan's build 2.
- **Question 3 for Pranay, not asked yet: two differences from the approved Part 3.** (1) The list of agents is not sent on each
  connection; the Dashboard reads it again instead, with the same visible result. (2) When a stream is refused one kind of frame, the
  audit log gets one row for each connection and kind, not one a minute. Recommended: yes to both. **Waits for it:** builds 1 and 2.
- Question 1 (the status comment on GitHub) is above, under "Questions waiting for Pranay".
- Ask all three together, when nothing independent is left. Slice 3's gate, review and push, and the history page fix, wait for none.

### Update: second version of the live step's plan

- `m1/p3/B4A4A_3B_PLAN.md` now holds the planner's second version; a fresh critic is reading it. Builds: 1 Organization, 2a pump, 2b Tasks,
  3 Dashboard data, 4 link and demo.
- **Question 3 is now the plan's question 2, with four parts:** 2a the list of agents is not sent on each connection; 2b one audit row for
  each connection and refused kind; 2c only Events cause a reload when too much waits; 2d the Activity line of an agent that registers
  comes at the next load or refresh. Recommended: accept all four.
- **Corrected, what waits:** build 2a waits for that question, build 2b (the `task` frame) for question 2 above. Builds 1, 3 and 4 wait for
  neither, but 3 and 4 are pushed after 2a.

## The status comment on GitHub: Pranay answered in the chat (2026-12-29), confirmation being asked

- **Their words:** "On linked Channels, keep the GitHub status comment (status, holder, steps, history) but never include Update text,
  including the fallback that quotes the holder's latest Update. When an existing comment is next edited, the old quote must go too.
  Unlinked Channels stay as they are." This replaces question 1's options. It becomes an OD number once confirmed.
- **Checked in the code (read, not run):** Update text gets into the comment at one place only, `status-comment.ts:165-170`, from
  `latestUpdate` (anyone's, on the Task) or `holderUpdate` (the fallback). The history lines come from five `status.note` calls and hold
  claims, releases, takeovers and pull requests, no Update text. `sync` writes the whole comment each time, so the next edit removes an
  old quote. `lastUpdate` is also used by a Takeover's Event, which stays inside Switchboard.
- **For its plan:** what "linked" means while a binding is being changed (no quote, to be safe); a change between building the text and
  sending it; a Task that is never edited again keeps its old quote, to be said in the report; whether an Update should still cause
  an edit that changes nothing visible.
- **Asked with it:** after an unlink, may the comment quote again, Updates from the linked time included; and when to build it.
- The live step's dialog sentence ("Copies already in a GitHub Issue comment may stay there") stays true for old comments.

## State after Pranay's answers (2026-12-29)

- **Rulings OD-24 to OD-27 recorded.** Questions 1, 2 and 3 above are answered; nothing waits for Pranay.
- **The queue is now:** 3 Update visibility (step 6, gate) -> **3b the GitHub comment without Update text** (OD-24, OD-25; needs a plan, may be
  built and pushed) -> 4 part 3, first the history page (3A), then the live step (3B) -> 5 part 4 (plan only) -> 5b memory notes (OD-15) -> **5c logins
  on Tasks** under OD-18's rule (OD-26) -> 6 and on, as in the table.
- **Flaky stream test: solved in one attempt,** M1-P3-101. The fixture opened a socket before the last policy push had landed, and the push
  closed it (4403), as built. Checked by me: the diff, three traces, the forced orders (166 of 966 fail without the wait, 0 with it),
  load runs 6 of 72 against 0 of 72. No product code, assertion or existing time limit changed.
- **Live step's plan, second critic: REVISE,** to be revised once the gate is over. Blocking: F1, naming Persons makes the top bar show the
  reader's own clock time beside every other Person; F2, the plan does not do what OD-27 (a) and (c) say; F3, a viewer removed while a
  `reload` is loading keeps the page. Decided alone: F1 (a), the top bar lists nobody else on a linked Channel, as today, because that
  shows nobody more than now. F2: **the plan must be made to do what Pranay accepted,** not the other way round: a budget kept for Events, so
  agent and Task frames never cause a reload, and a refresh within about 10 s of a reconnect.
- **To tell Pranay about OD-27:** (a) an agent's own stream does not get the list either; the CLI has to read it over HTTP, for part 4. (d)
  "refresh" means the one after a reconnect; without one, the line comes when the person loads the page again.

## Gate 1 of Update visibility, and one question (2026-12-29)

- **GATE FAILED on `7413e81`** (`~/code/m1-logs/update-visibility/gate-1229-182104-7413e81-83349`), only because two reasons were missing.
  Every step passed: worker 2709 passed and 2 skipped, Dashboard 265, CLI 717, 253 screenshots, build, lint, typecheck, hooks. D5: 137
  frozen files, 0 differ. It counts as failed gate 1 of this step.
- I read the four changed existing test files again. `managed-projections.test.ts`: one import line now also names `safeUpdate`, for test P1,
  which the approved plan names (`UPDATE_VISIBILITY_PLAN.md:326`; OD-13, OD-20). `managed-query-executor.test.ts` and `managed-lease-renewal.test.ts`
  only gained lines. No assertion changed anywhere.
- **Question 4 for Pranay, being asked: may the shared stream test helper `managed-stream-cases.ts` change?** It existed before this slice, and no
  ruling or approved plan names it. Changed: `open()` waits until every policy push has landed, and the comment above it says so. No
  expectation changed. Options: (a) yes; (b) no: the change is taken out, and the tests stay flaky until another way is approved.
  Recommended: (a). **Waits for it:** gate 2, and with it the review and push of slice 3.
- Pranay in the chat, told of the two details about OD-27 (an agent's own stream gets no list; the late Activity line needs a reconnect or a
  page load): "answers stay the same".
- Meanwhile: planners for the live step's third version and for slice 3b (`m1/p3/GITHUB_COMMENT_PLAN.md`).
- **Question 4 answered: "Keep the fix" (OD-28).** Gate 2 runs once the working agents are done, with that reason and `2d926c2`.
- Slice 3b: `m1/p3/GITHUB_COMMENT_PLAN.md`, first version, a critic is reading it. **Question 5 for Pranay, not asked yet, nothing waits for it:** old
  quotes may stay visible in GitHub's edit history of a comment (known from GitHub's documentation, not checked). (a) accept; (b) delete the old
  comment and post a new one at the first edit after a link, a later slice. Recommended: (a).

## Slice 3b: plan approved, waits for slice 3's push

- `m1/p3/GITHUB_COMMENT_PLAN.md`: critic **READY**, no blocking finding. Access: OD-24 covers everything it does; OD-25 the order. It only removes text.
- **The critic's notes, for the builder with the plan:** (1) S5 must queue the Update while the Channel is unlinked, then link, then open the
  gate; otherwise mutation 6 survives. In its "still pending" half `mirror()` rejects, and the test expects that. (2) Section 3.2 in the
  notes: "one GitHub request, or two after a refused token, plus fetching tokens"; and "no new call starts; a call already admitted
  finishes" for a link under way. (3) The notes name `cli/test/e2e.test.ts:989-993`, `:1511-1512` too. (4) The dialog sentence is at
  `B4A4A_3B_PLAN.md:390` now.
- **For the slice's report:** an old quote built just before a link can still arrive just after it; the "edited" time shows that something
  happened; the summary an agent gives with `finish_task` still goes into the pull request's text, on linked Channels too.
- The live step's plan is in its third version, not read by a critic yet. Its critic runs beside slice 3's security review.
- Gate 2 of Update visibility runs on the commit that holds this line.
