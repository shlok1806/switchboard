# Plan: Update visibility (slice 3 in `m1/OVERSEER.md`; builds OD-2 and OD-3)

Written against `bbff1dc` in `/Users/pranayskarpuram/code/switchboard-p3`. B4a-4a part 2 is not built yet, so line numbers may move (3.8). I only read code; I ran no test, build or mutation.

**In short.** When a linked Channel stores an Update, it also stores the verified native identity of its writer, in the same transaction. Managed reads then ask the Organization about that writer, not about "this agent's current execution". There is no new route, frame or public RPC method. Size, by estimate: about 190 source lines and one new test file, so one review sitting and no split.

**What changed since the first version**
- **Cost (B1):** authors are now checked as one list, not row by row. A page of new Updates costs the same few Organization calls whatever its number of rows or authors (3.4, 3.7). Presence, wake and old-Update rows still cost two calls each, as today.
- **Questions:** there are now nine. All need an answer before building, and silence settles none. Question 2 is rewritten. Question 9 (summary of an ended agent) is new. Memory notes are in question 5.
- **One recommendation changed:** question 4 (addressed Updates), from "hide" to "show".
- **Tests:** V22 to V27 and E1 to E3 are new, and mutations 1 and 13 now have a test that catches them.
- Section 9 answers each finding. Two of the critic's points are only partly right: the cure suggested in B1, and N5.

---

## 1. What a real person or agent sees after this slice

Written as if every recommendation in section 7 is accepted.

**On a linked Channel**
- A Person's Update posted after this slice appears in `GET /api/events`, for every reader that route already admits. The author is `{kind:"person", personId}`, with no login. Today it is hidden from everyone, its author included.
- An agent's Update posted after this slice stays in `GET /api/events` after its execution ends, and after the same agent starts a new execution. Today it disappears at that moment.
- `GET /api/agents/:id/summary` for an active agent also shows Updates from its earlier executions, if they ran under the same principal. For an ended agent it still answers 404 (question 9).
- Updates stored before this slice behave exactly as today (question 1).
- **The Dashboard changes, though its code does not.** It reads the same `GET /api/events` (`dashboard/src/data/http.ts:222`), so Persons' Updates appear on its next load, **without a name** until part 3:
  - the log row shows an empty name (`log.tsx:83`), and so do the task and home views (`format.ts:66`);
  - grouping by who wrote puts all Persons in one group, `person:undefined` (`ActivityView.tsx:46`);
  - filtering by a Person does not find these Updates (`filters.tsx:17`).
- The live stream and backlog do not change. They are part 3.

**An agent with the acceptance scenario's grant** (`task.read`, `task.claim`, `channel.update.write`; `m1/SPEC.md:115`) can post Updates but cannot read any. `GET /api/events` answers 404, even for its own Updates, because the route needs `channel.history.read`, `channel.update.read` and `agent.view`. That is today's rule and this slice keeps it.

**On an unlinked Channel:** nothing changes. The new table is neither created nor read there.

---

## 2. What the code does today

**Writing an Update** (`worker/src/channel.ts`)
- `#managedWrite` (`:2333`) gets `verified` (`:2370`) from `org.verifyExecution(token)` or from the native session. A mutation permit is issued through `decide()`. At commit, the consumed permit's actor must equal `verified`.
- `/api/updates` (`:2828-2889`) commits in one transaction: permit, Update budget, then `#postUpdate` (`:2844`, defined `:4754`).
- The `recordSource` callback returns early for agents (`:2849`). For Persons it writes `ManagedEffectProvenances` rows. Those last at most 24 hours and are cleared on every policy change, so they cannot serve as attribution.
- The stored Event names a Person only by login. The verified `personId` is not kept with the Event.

**Reading Updates**
| Place | Today |
|---|---|
| `worker/src/managed-history.ts:39-41` `managedStoredEvent` | Returns null for any author that is not an agent. This is the OD-2 gap |
| `worker/src/channel.ts:1565-1595` history projection | Needs `association.active === 1`, then checks `agent.view` / `history.author` for that one execution. First half of the OD-3 gap |
| `worker/src/organization.ts:1263` `consentTarget` | Finds only executions with status `active`. Second half of the OD-3 gap |
| `worker/src/organization.ts:2014-2049` target check | Also needs the agent's owner active in the Organization and Workspace, a valid grant and an active principal. `:2024-2030` refuses an Event older than the current execution |
| `worker/src/managed-summary.ts:126-152` | Same rule, through `managedAgentAttribution` |
| `worker/src/managed-projection.ts:53` `safeSharedEvent` | An Update with `to` is hidden from everyone |

**What a read costs** (`worker/src/managed-query.ts`)
- Every successful check adds its deadline (`:182`), and `boundary()` denies once any of them has passed (`:139`). So the whole read, release included, must finish within 2,000 ms of the first check.
- Checks run one after another: each visible row once when read, and once at release (`:259`).
- Each check is two calls between objects, not one. For an agent, the Organization calls back to the Channel (`organization.ts:975`). For a Person, the Channel first asks the identity directory (`channel.ts:1461`, `auth.ts:155`).
- Persons' rows and ended agents' rows are dropped today without a call. Checked row by row, each would cost two.
- The Dashboard asks for 1,000 rows on every open, with no fallback (`http.ts:222`). A failure there fails the whole load.

**Every read path that returns these Updates**
| Path | Before | After | Where `decide()` is reached |
|---|---|---|---|
| `GET /api/events`: forward, `ids`, tail, before, task, stored or merged | Updates by agents, from their current execution only | Plus stamped Updates by Persons and by ended executions | Reader: `channel.history.read`, `channel.update.read`, `agent.view`. Authors: 3.4. All through `authorizeChannelRead` → `channelDecision` → `decide()` (`organization.ts:2134`) |
| The same with `?agent=` | That agent's current execution | Also its ended executions; never a Person | Same |
| The same with `?type=wake` | Wakes | Unchanged | Unchanged |
| `source=local` | Empty | Unchanged | Unchanged |
| `GET /api/agents/:id/summary` | Current execution's Updates; 404 once ended | Active agent: earlier executions of the same principal too. Ended agent: question 9 | Route: `agent.view` on the agent. Authors: 3.4 |
| `prepareManagedQuery` (`channel.ts:1346`): `stream.event`, `stream.backlog`, `connector.channel` | As history; I found no caller outside the Channel | As history | Same |
| `GET /api/librarian` | Uses Updates for times only; returns neither text nor author | Unchanged | Unchanged |
| Legacy readers (Ask, MCP tools, history RPCs) | Closed on linked Channels | Unchanged | Not applicable |

**Documents that disagree with the code**
- `B4A4A_PLAN.md`, "Owner decisions and changes" point 2, is right about both gaps, but its line numbers have moved. `organization.ts:1992` is now `:2024-2030`.
- The comments at `managed-history.ts:40` and `organization.ts:74` become incomplete. The builder corrects both.

---

## 3. The design

### 3.1 New Channel table
New file `worker/src/managed-update-sources.ts`:

`managed_update_sources(event TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL)`

- `kind` is `person` (author = `personId`) or `execution` (author = `executionId`).
- It holds no login, GitHub ID, credential, digest or Update text.
- It is created by the first permitted Update, inside that Update's commit transaction. Reads never create it (rule R14). If it does not exist, the reader treats every row as unstamped.
- It is a separate table so that `events`, the raw 201 answer and the frozen legacy tests stay as they are.
- It has no expiry: a stamp lives as long as its Event, and nothing deletes Events. The existing Update budget bounds its growth.
- It is read with its own query, not a JOIN: one query per window, with the Event IDs passed as one JSON list (`json_each`, as `memory.ts:153` does). Existing test stubs answer `[]` to any SQL naming a `managed_` table, so those fixtures keep working.

### 3.2 Write path (`channel.ts`, about `:2844`)
- At the start of the `recordSource` callback, before the early return at `:2849`, insert the stamp from `verified`. The author never comes from the request body, the login or the Event.
- The insert shares the transaction with the permit, the budget and the Event. If it fails, nothing is stored.

### 3.3 Read path
One helper in the new module serves both history and the summary.

1. An Update with `to` follows the answer to question 4.
2. **No stamp:** today's code runs unchanged. An agent's row needs its active execution; a Person's row is omitted.
3. **Stamp present:** its Workspace must be the bound Workspace, and its kind must match the Event's author kind. Otherwise the row is omitted without asking the Organization.
4. **When a window is read** (at most 1,000 rows), the helper collects the distinct authors of the stamped rows this caller could show and sends them in **one** check. Rows whose author is refused are left out before counts and cursor.
5. **At release**, one fresh check lists every author still on the page. If any is refused, the whole page is withheld.

`safeUpdate(event, author)` in `managed-projection.ts` returns `{id, seq, at, actor, type:"update", payload:{text}}`, using the existing `SafeAttribution` type. If question 4 is answered (b) or (c), `payload` also carries `to`. `safeSharedEvent` is not changed, because `managed-projections.test.ts` fixes its behaviour. Presence and wakes keep today's code.

**Stamped rows must never be pinned.** `pinTarget` (`channel.ts:1438`) makes `current()` require an active association with that same execution, so pinning an ended author would turn the whole page into a 404. The release check replaces the pin.

**Executor** (`managed-query.ts`, about 15 lines): a constituent may carry an optional `authors` part with three functions: `admission(rows)` and `release(keys)` each return one authorization or null, and `admitted(answer)` receives the admission answer. Both checks use the executor's own `check`, so the binding, revision and deadline fences apply. The admission deadline is kept for the whole query, even if a row is dropped later.

### 3.4 Organization (`authorizeChannelRead`, `organization.ts:2202-2229`)
`ChannelAuthorization` gains an optional `authors: { list, all }`. An entry is `{kind:"execution", executionId, agentId}` or `{kind:"person", personId}`.

- It is accepted only with action `channel.update.read` and operation `history.authors`, for 1 to 1,001 well-formed entries (a full page and its lookahead row). Anything else is refused.
- **First the reader:** the normal `channelDecision` → `decide(reader, "channel.update.read", …)`. If it denies, the answer is that denial and no author is looked at.
- **Then the authors**, in the same synchronous step and at the same policy revision, through a new `#` method:
  - **Execution:** load that exact row, whatever its status. Require the same Workspace, `legacyChannel` and `legacyAgentId`. Then apply the answer to question 2.
  - **Person:** require a membership row for that Person in this Workspace. The row is kept, with status `revoked`, when a member is removed (`:3578-3595`). Then apply the answer to question 3.
  - **Summary only:** the request also carries `targetExecutionId`, the agent's current execution. Each listed execution must have the **same `principalId`** as that one.
- The answer lists the admitted authors. With `all: true` (release), one refused author refuses the whole check.
- The deadline is today's 2,000 ms cap, shortened by the reader's own credential, not by the author's grant.
- Event times are not compared. The stamp already names the execution, and the two objects have different clocks.
- `channelDecision` itself does not change, so mutation permits are untouched.

**Why a list, and does it respect the rules?** `P3_BATCH_PLAN.md:50` asks for a "fresh authority call per admission and result release" and forbids a positive cache.
- Nothing is reused here. Each window gets one fresh answer when read, the page gets another at release, and `decide()` runs in both.
- Pranay already approved this shape for part 3: "one Organization call covering all recipients and all distinct items (authors, tasks)" (`B4A4A_PLAN.md`, answer 1, under OD-7).
- Checking each author once and once again at release, as the critic suggested, would also respect the rule. But under OD-3 every ended execution is a separate author, so its cost grows for as long as the Channel lives. 100 authors would need 206 checks one after another.

### 3.5 Which decision authorizes what
| Step | Decision |
|---|---|
| Storing the Update and its stamp | The existing permit for `channel.update.write` |
| Opening the route | Unchanged: history, Update and agent-list reads |
| The authors of a window, and again of the page at release | `channel.update.read` for the reader, plus the author facts above |

### 3.6 Failure behaviour
| Event | Result |
|---|---|
| Author refused when read | Row left out before counts and cursor. One audit row per check, not one per Update as today |
| Author refused at release | 404; the whole page is withheld |
| Reader refused | 404 `resource_denied` |
| Reader revoked, or any policy change, during the read | 404; the whole page is withheld |
| Relink during the read | 404; the binding check fails |
| **Page too slow: more than 2,000 ms after the first check** | **404 `resource_denied`, the same as a refusal, with nothing partial. The reader cannot tell the two apart.** Existing tests fix this answer (`managed-query.test.ts:246-258`), so this slice keeps it. 3.7 says when it can happen |
| Organization unreachable | 503 `authority_unavailable`, nothing partial |
| Retry of a read | Safe |
| Retry of a POST | Stores a second Update, as today |
| Relinked to another Workspace | Old rows omitted |
| Relinked to the same Workspace | Stamped rows readable again |

### 3.7 Cost
Counted from the code, not measured. Checks for one page of history:

**8 + 2 × (rows still checked one by one)**

- The 8 are three to open the route, one for the authors of a full window, one for the authors at release, and three to close. Each further window holding stamped rows adds one.
- **Many distinct authors change nothing:** 3 or 300 authors on a page cost the same 8 checks.
- Rows still checked one by one are presence, wakes and unstamped Updates of agents that are active now. An agent writes a presence Event whenever it changes between live and idle (`agents.ts:1153`).

**An existing fault that this slice does not cure.** A Channel with many recent presence or wake rows by active agents can already exceed 2,000 ms and answer 404 today. This slice makes that less likely, because new Updates no longer cost anything per row. The same list check could carry presence and wakes, with no change in who sees what, but it would change expectations in `managed-history.test.ts:139-148`. **For the overseer:** schedule that before part 3, which loads the same pages.

**The builder** runs V23 and also times a page of 1,000 stamped Updates and a mixed page. A local time does not prove production, where the objects may be far apart; the fixed number of calls is the protection. If V23 cannot be met, stop and report. Do not cache decisions or lengthen the deadline.

### 3.8 Overlap with part 2
By its draft, part 2 edits `channel.ts` from about `:5735` on and `organization.ts:3023-3040`. This slice edits `channel.ts` near `:1565-1595` and `:2844-2849`, and `organization.ts` near `:67-77` and `:2202-2229`. Expect shifted lines, not conflicts. **Part 3 must use this helper and the Organization's author rule for live and backlog Events.**

### 3.9 A limit to remember: stamped Updates need their execution row
A stamped agent Update is readable only while its row in the Organization's `executions` table exists. Nothing deletes those rows today, but registration is refused at 1,024 of them (`organization.ts:2819-2824`). If a later slice prunes them, old Updates would vanish and OD-3 would be undone. **Note for B4a-6:** any pruning must first keep what this check needs (Workspace, Channel, agent ID, principal).

### 3.10 One agent ID, two principals
An agent ID is login/CLI/session. The same session can be registered again under a different principal, as long as the same Person owns it (`channel.ts:3690-3701`).
- **Summary:** shows only Updates whose execution has the current principal.
- **History:** shows both, under the same agent ID, and nothing marks the difference. `?agent=` returns both too.

---

## 4. Denied cases

"404" means `404 {"ok":false,"reason":"resource_denied"}`.

| Case | Exact answer |
|---|---|
| Nonmember, or member of another Organization or Workspace | 404 |
| Organization administrator who is not a Workspace member | 404 |
| Agent whose execution is revoked, or whose credential has expired | 404 |
| Agent whose grant lacks a needed read action, the scenario's grant included | 404 |
| Channel binding at another generation or Workspace | 404 |
| Reader revoked between read and release | 404, no Update text |
| Page too slow (3.6) | 404, no Update text |
| Organization unreachable | 503 `authority_unavailable` |
| Internal author check by a reader without the right | `ok: false`, and no list of authors |
| Allowed reader; stamp from another Workspace, another Channel, another agent, or of the wrong kind | 200; the row is absent; counts and cursor do not reveal it |
| Allowed reader; summary; stamp from another principal | 200; the row is absent |
| Allowed reader; Person's Update without a stamp | 200; row absent (question 1) |
| Allowed reader; Update with `to` and no stamp | 200; row absent (questions 1 and 4) |
| `ids=` naming a hidden Update | 200; row absent, same as an unknown ID |

---

## 5. Tests and mutation checks

**New file `worker/test/managed-update-visibility.test.ts`**, using the real Organization and Channel through `managedRequest` unless noted. Its agent reader holds `channel.history.read`, `channel.update.read` and `agent.view`, which is more than the scenario's grant.

- **V1** "shows a Person's Update to its author, a viewer and an agent by personId, with no login"
- **V2** "attributes by the verified Person when the body names someone else or a login is reused"
- **V3** "omits a Person's Update that has no stamp, without changing count or cursor"
- **V4** "keeps an agent's Update after its execution ends"
- **V5** "keeps Updates from an earlier execution after the same agent starts again, in history and summary"
- **V6** "keeps today's rule for an agent's Update without a stamp"
- **V7** "omits a stamp naming another agent's execution, another Channel's execution, or a Person never in the Workspace"
- **V8** "omits a stamp whose kind does not match the Event's author"
- **V9** "omits after a relink to another Workspace and shows again after a relink to the same one"
- **V10** "answers a uniform 404 for every reader denial" (each reader row of section 4, with the scenario's grant)
- **V11** "withholds the whole page when the reader is revoked before release"
- **V12** "answers 503 without content when the Organization is unreachable"
- **V13** "applies the rule for addressed Updates, by a Person and by an agent" (question 4)
- **V14** "leaves presence, wakes and memory notes of an ended execution as they were" (question 5)
- **V15** "stores the Update and its stamp together or not at all"
- **V16** "keeps the stamp across a policy invalidation"
- **V17** "creates no table on an unlinked Channel or on a managed read"
- **V18** "stores no login, credential or text in the stamp"
- **V19** "applies the revocation rule": run ended, run revoked, grant revoked while the run is active and after it ended, grant given again, grant expired, agent disabled, agent revoked, owner left (question 2)
- **V20** "applies the rule for a Person who left" (question 3)
- **V21** "pages past hidden rows with a correct cursor"
- **V22** "the author check itself refuses a reader without the right". Calls `authorizeChannelRead` directly with one execution author and one Person author: as a nonmember, a member of another Workspace, an administrator outside the Workspace, an agent without `channel.update.read`, and with a wrong generation. Each gets `ok: false` and no list. A control reader gets both authors.
- **V23** "a page of 1,000 Updates makes the same 8 checks for 3 authors and for 300". Counts calls with a stub authority on `tail=1000`.
- **V24** "checks every author on the page again at release". Stub authority: the last `history.authors` call comes after all reads, lists every author shown and asks for all. When it is refused, the page is a 404 with no text.
- **V25** "leaves an earlier principal's Updates out of the summary, and shows them in history"
- **V26** "refuses an author list that is empty, over 1,001 entries, malformed, or sent with another action or operation"
- **V27** "answers the ended agent's summary as decided" (question 9)

**Added to `worker/test/managed-query-executor.test.ts`:**
- **E1** "keeps the author check's deadline when the row that needed it is dropped"
- **E2** "releases only the authors of rows still on the page"
- **E3** "makes no author check for a window without stamped rows"

**Added to `worker/test/managed-projections.test.ts`:** **P1** "safeUpdate returns only the listed fields, and treats an addressed Update as decided".

**Mutation checks**
| # | Break this | Must fail |
|---|---|---|
| 1 | Answer the author list before, or whatever, `decide()` says about the reader | V22. V10 alone would not catch it, because the route's own checks still answer 404 |
| 2 | Stamp the author from the login or the body | V2 |
| 3 | Return Persons' Updates that have no stamp | V3, and existing `managed-history.test.ts:131` |
| 4 | Drop the stamp's Workspace comparison and the Organization's Workspace match | V9 |
| 5 | Drop the `legacyAgentId` match | V7 (agent case) |
| 6 | Drop the `legacyChannel` match | V7 (Channel case) |
| 7 | Drop the membership-row check | V7 (Person case) |
| 8 | Drop the kind comparison | V8 |
| 9 | Require status `active` for a stamped execution | V4, V5 |
| 10 | Put the login beside the `personId` | V1, P1 |
| 11 | Write the stamp outside the transaction | V15 |
| 12 | Clear stamps when provenance is cleared | V16 |
| 13 | Skip the author check at release | V24 |
| 14 | Ignore the answer to question 4 | V13, P1 |
| 15 | Use the new rule for presence, wakes or notes | V14 |
| 16 | Create the table in the constructor or on a read | V17 |
| 17 | Stamp only Persons | V4, V5 |
| 18 | Remove the question 2 rule, then the question 3 rule | V19, V20 (only if the chosen option hides something) |
| 19 | Check authors row by row | V23 |
| 20 | At release, accept a list with a refused author | V24 repeated with the real Organization, where the execution's record is changed after the first check without a new policy revision |
| 21 | Drop the principal comparison | V25 |
| 22 | Pin stamped rows | V4 |
| 23 | Drop the size, shape or operation check on the list | V26 |
| 24 | Forget the author check's deadline when a row is dropped | E1 |

If mutation 4 survives when only one of the two comparisons is removed, record that the other covers it.

---

## 6. Existing tests that would have to change

**None**, if question 1 is answered (a) and question 5 (a), as recommended.

- No file frozen by D5 changes under any answer.
- If question 1 is answered (b), the `{inactive: true}` half of `managed-history.test.ts:182-189` changes from `{events: [], cursor: 0}` to the one shared agent Update, under OD-3. That file was added after `0bfb31f`, so it is not frozen. The `{authorDenied: true}` half stays.
- If question 5 is answered (b), presence, wake and memory tests may change. The builder lists them before touching any.
- If any other expectation turns out to need changing, the builder stops and reports.

---

## 7. Questions for Pranay

**All nine need an answer before building.** Each decides who can see something.

**1. What happens to Updates stored before this slice?**
A Person's old Update was saved with only a login, not a verified identity, and nobody can see it today. An agent's old Update is visible only while that run is active. I expect only test data is affected, because `bulletin` must not be deployed before Package 3 merges; please confirm.
- (a) Old Updates stay as they are: a Person's stay hidden, and an agent's disappear when its run ends. **This is an exception to OD-2 and OD-3 for old Updates.**
- (b) An agent's old Updates also stay visible after its run ends, matched by time. This could show an Update the agent wrote while the Channel was not linked. Persons' old Updates stay hidden.
- (c) As (b), and people also see Persons' old Updates, marked "a Person, not verified".
- **Recommended: (a).** There is no proof of who wrote the old ones, and little or nothing real is lost.

**2. Does an agent's Update stay readable when the agent was stopped or lost its rights, not just when its run ended?**
Today its Updates vanish if its run is revoked, its grant is revoked or expires, the agent is disabled or revoked, or its owner leaves. "Revoke run" in the Dashboard is also the ordinary way for a manager to stop a run.
- (a) They stay readable in every one of these cases.
- (b) They are hidden if that run was revoked. A manager who only wanted to stop a run then also hides everything it wrote. Runs that ended by themselves stay visible, even if the grant is revoked.
- (c) They are hidden while the agent has no grant here. Revoking a grant only deletes it, so this hides **everything** the agent ever wrote here, from runs that ended long ago too. Giving a new grant brings it all back.
- (d) They are hidden only when the agent itself is revoked for good. Stopping a run, revoking a grant or disabling the agent hides nothing.
- **Recommended: (a).** Revoking stops future actions, and the team keeps its record. The catch is that I found no way to delete an Update, so nobody could take down a harmful one. If you want such a way, choose (d), which takes one deliberate step that cannot be undone.

**3. A Person writes an Update, then leaves the Workspace or the Organization. Can others still read it?**
Nothing a Person wrote is shown today, so there is no behaviour to keep.
- (a) Yes, under the same Person ID. Most readers cannot find out who that was, because the Channel's list of Persons shows only current members. Someone who manages members can still find the name in the Workspace's member list.
- (b) No, it is hidden while they are not a member, and returns if they rejoin.
- **Recommended: (a)**, for the same reason as question 2: the record should not change when someone leaves.

**4. Who can read an Update addressed to particular agents (`to`)?**
On linked Channels nobody can today, not even its author. On unlinked Channels everyone sees it, with the names of the agents it is for: addressing decides which agents are told, not who may read (ADR 0026).
- (a) Nobody, for now. The author gets "posted" (201) with the text and never sees it again, and the addressed agents are not told either, because delivery comes only in B4a-4b. **This is an exception to OD-2 and OD-3.**
- (b) Only the author and the addressed agents. Other members do not see it or learn that it exists. **This is also an exception, and it needs more code.**
- (c) Everyone allowed to read Updates there, with the names of the agents it is for.
- **Recommended: (c).** It follows your two rulings as written and matches unlinked Channels. The first version of this plan recommended (a).

**5. What about the other things an ended agent leaves behind?**
Three more kinds vanish when its run ends, and OD-3 names only Updates: presence ("live", "idle"), wakes, and **memory notes** (in `GET /api/memory` and in agent summaries). Notes are what agents write for each other to remember, such as dead ends.
- (a) All three keep vanishing.
- (b) Memory notes stay readable like Updates; presence and wakes keep vanishing.
- (c) All three stay readable.
- **Recommended: (a) for this slice, with memory notes in a slice of their own if you want them.** Losing notes is a real loss for later agents, but they use other code paths and would make this slice too large to review at once.

**6. Can someone who joins later read Updates written before they joined?**
There is no join-date check today, so they can read any visible Update.
- (a) Yes.
- (b) No, they see only what was written after they joined. This needs a stored date that does not exist yet.
- **Recommended: (a).** A new member needs the history to catch up.

**7. What happens to Updates when a Channel is unlinked or linked again?**
Today another Workspace never sees Updates from before, and the same Workspace sees them again if it is linked again. After an unlink, everyone with access to the repo sees every stored Update, and unlinking already asks for that to be acknowledged.
- (a) Keep all of this, now for Persons' Updates too.
- (b) Updates written while linked are hidden after an unlink. Repo members would see gaps, and unlinked Channels would behave differently.
- **Recommended: (a).** It is the rule people already accept when they unlink.

**8. What name does a reader see for a Person?**
The Channel returns only Person IDs today, never logins. The Dashboard shows an empty name for these Updates until part 3.
- (a) Only the Person ID. A program can tell Persons apart, but a human sees no name until part 3. A Person who has left stays an ID for most readers even then, unless part 3 adds a lookup for past members.
- (b) Also their current GitHub login, looked up by ID. A human sees a name at once. Every allowed reader, agents included, then learns the login, also of people who have left.
- **Recommended: (a).** It is what `/api/persons` does, and part 3 is the planned place for names.

**9. What does the summary page of an ended agent show?**
It answers 404 today. After this slice, the same Updates are readable in the history, with `GET /api/events?agent=<id>`.
- (a) It stays 404. People read an ended agent's Updates in the history, not on its own page.
- (b) It opens and shows only the agent's Updates, with no Tasks, notes or status. The Channel deletes most ended agents after 7 days, so the page would then answer 404 again unless we store more.
- **Recommended: (a).** The Updates are readable either way, and (b) adds a half-empty page that disappears after a week.

**What depends on the answers**
| Question | Parts of the plan |
|---|---|
| 1 | Step 2 of 3.3, V3, V6, section 6 |
| 2 | One condition in 3.4, V19 |
| 3 | One condition in 3.4, V20 |
| 4 | Step 1 of 3.3, `safeUpdate`, V13, P1 |
| 5 | V14; answers (b) and (c) add work |
| 6 | Nothing under (a); (b) needs new design |
| 7 | V9; (b) needs new design |
| 8 | `safeUpdate`, V1, P1 |
| 9 | V27; (b) needs new design |

**Independent of every answer:** the table, the write path, the list check, reader denials, failure behaviour, and all tests not named above.

**Two readings I kept from today, so that you can object:**
- "Anyone allowed to read Updates there" means anyone the route already admits, which includes needing `agent.view`.
- History shows an agent only by its agent ID, even if that ID has belonged to two principals of the same owner (3.10).

---

## 8. Records to update, and what I did not verify

**Builder**
- `m1/p3/P3_ROUTE_INVENTORY.md`: H02 (`:66`), H05 (`:69`), H19 (`:83`), C22 (`:178`), O09 (`:194`, the new operation `history.authors` and its list), W10 and W11 (`:238-239`, preparation text only), M02 (`:265`), and a short "Update visibility" section. No class changes. H31 (`:96`) is unchanged; say why.
- `m1/p3/P3_IMPLEMENTATION_NOTES.md`: a section for this slice, with the call count and the measured times.
- The two code comments named in section 2.

**Overseer**
- `STATUS.md` decision 11, `OVERSEER.md`, the log, and `DECISIONS.md` with Pranay's answers.
- **For part 3:** names for Persons in the Dashboard (section 1), and the cost of presence and wake rows (3.7).
- **For B4a-6:** pruning `executions` would undo OD-3 (3.9).

**Not verified**
- Anything at run time, including the times in 3.7 and the real distance between the objects in production.
- That no other existing test depends on a stamped agent Update vanishing.
- Whether the source inventory test needs an entry for the new file.
- That no production Channel is linked; I inferred it from `STATUS.md:10`.
- `status-comment.ts:180` puts a Task's latest Update in the GitHub issue comment, author login included. I did not check whether that runs on linked Channels. This slice does not touch it.
- I searched the implementation notes for the relevant parts and did not read them all.

---

## 9. Answers to the critic

| Finding | Verdict | What changed |
|---|---|---|
| B1 cost | Right about the fault; a different cure | One list check per window and one at release, instead of one check per author. Reason in 3.4. Each check is in fact two calls between objects, which makes the finding stronger. Call count in 3.7 and V23, too-slow row in 3.6. Presence and wakes remain an existing fault, reported in 3.7 |
| B2 silence | Right | "Silence is safe" is gone; all nine questions need answers. 1(a), 4(a) and also 4(b) are marked as exceptions |
| B3 question 2 | Right (`organization.ts:427`, `:592-594`) | Rewritten with the real effects; V19 covers each state |
| B4 missing questions | Right | Question 9 is new; memory notes are in question 5 |
| N1 mutation 1 | Right | V22 calls the authority directly. The two operations the critic named are now one, `history.authors`, and the test covers both kinds of author |
| N2 mutation 13 | Right | V24 |
| N3 principals | Right; it needs the same owning Person | Principal comparison in the summary, V25, and 3.10 for history |
| N4 Dashboard | Right | Moved to section 1 |
| N5 departed Person | Partly right | The Channel's list has active members only (`organization.ts:2516-2523`). But the Workspace roster lists revoked members with their names, to whoever may manage members (`:694-710`, `workspace-api.ts:265-277`). Questions 3 and 8 say so |
| N6 question 4 | Right | Option (b) added, and what the author sees under (a). My recommendation changed to (c) |
| N7 pins | Right | Rule in 3.3, mutation 22 |
| N8 pruning | Right | 3.9 and the note for B4a-6 |
| N9 scenario grant | Right | Section 1, section 4 and V10; the test reader's wider grant is stated in section 5 |
