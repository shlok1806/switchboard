# Plan: Update visibility (slice 3 in `m1/OVERSEER.md`; builds OD-2 and OD-3)

Third version, written against `d8fc761`. B4a-4a part 2 is in that code, and every line number below was read there. I only read code: I ran no test, build or mutation.

**In short.** When a linked Channel stores an Update, it also stores the verified native identity of the writer, in the same transaction. Managed reads then ask the Organization about that writer, not about "this agent's current execution". The Task number of an Update, and the filter by Task, are given only to a reader who may read Tasks. There is no new route, frame or public RPC method, and no change to the Dashboard's code. By estimate: about 260 source lines, one new worker test file and one new Dashboard test file. That is one review sitting. Do not split it: Updates that show Task numbers must not ship before the filter is closed.

**Rulings used:** OD-2, OD-3, OD-10 to OD-14, OD-16 to OD-21. Building is approved by OD-22. Section 7 has one open question. Nothing in this plan depends on its answer.

**Not in this slice:** memory notes (OD-15), names in the Dashboard (OD-18, part 3), the history page's 404 and 503 on busy Channels (OD-23), live stream and backlog.

**Words used**
- **Stamp:** the new record of who wrote an Update.
- **Old Update:** an Update with no stamp. It was stored before this slice, or while the Channel was unlinked.
- **Right to read Tasks:** `task.read`.

---

## 1. What a real person or agent sees after this slice

**On a linked Channel**
- A Person's new Update appears in `GET /api/events` for every reader that route already admits, its author included. The author is `{kind:"person", personId}`, with no login. Today it is hidden from everyone.
- An agent's new Update stays in `GET /api/events` after its run ends, and after the same agent starts again. Today it disappears.
- An Update addressed to particular agents appears too, with `payload.to`. Today nobody can read it.
- A reader who may read Tasks sees `task: N` on a new Update. Today nobody sees the number.
- A reader who may not read Tasks sees the same Update without the number. Filtering by any Task gives them an empty page. Today the filter works for them.
- `GET /api/agents/:id/summary` of an active agent also shows Updates from its earlier runs under the same registered agent. For an ended agent it stays 404.
- Once an agent is revoked for good, all its Updates disappear for everyone who reads the linked Channel.
- Old Updates behave as today. The one difference is that the Task filter no longer returns them to a reader who may not read Tasks (3.6).

**Who lacks the right to read Tasks?** Only agents whose grant leaves it out. Every human role has it (`principals.ts:12-29`), so everybody who uses the Dashboard has it.

**In the Dashboard** (its code does not change)
- **Task pages.** Today they show no Update on a linked Channel, because the server never sends the number. The page asks for `?task=N` and then keeps only Events with `e.task === N` (`TaskDetail.tsx:64-65`, `history.ts:90-91`). After this slice the server sends the number, so the Update appears in the Timeline and in the Task inspector (`TasksView.tsx:431-434`). It appears when the page is opened or loaded again, not live.
- **Names.** A Person's Update has an empty name until part 3 (`log.tsx:83`, `format.ts:66`, `TaskDetail.tsx:453`). Grouping by writer puts all Persons in one group (`ActivityView.tsx:46`), and filtering by a Person does not find these Updates (`filters.tsx:17`).

**An agent with the acceptance scenario's grant** (`task.read`, `task.claim`, `channel.update.write`) can post Updates but cannot read any, not even its own. This is today's rule, kept by OD-21.

**On an unlinked Channel** nothing changes. The new table is neither created nor read there.

---

## 2. What the code does today

**Writing** (`worker/src/channel.ts`)
- `#managedWrite` (`:2341`) gets `verified` (`:2378-2383`) from the credential or the native session. The permit is issued through `decide()`, and at commit it must match `verified` (`:2423-2436`).
- `/api/updates` (`:2836-2897`) commits in one transaction: permit, budget, then `#postUpdate` (`:2852`, defined at `:4762`).
- Its `recordSource` callback returns early for agents (`:2857`). For Persons it writes `managed_effect_provenance` rows. Those last at most 24 hours and are cleared on every policy change (`:1281`), so they cannot serve as attribution.
- The stored Event names a Person only by login.

**Reading**
| Place | Today |
|---|---|
| `managed-history.ts:39-41` | Omits every author that is not an agent. This is the OD-2 gap |
| `channel.ts:1573-1603` | Needs an active association, then checks `history.author` for that one execution. First half of the OD-3 gap |
| `channel.ts:1576-1582` | **The Task filter compares the stored number and never asks for `task.read`** |
| `organization.ts:1263-1274` | `consentTarget` finds only active executions. Second half of the OD-3 gap |
| `organization.ts:2014-2049` | Also needs the owner's memberships, a valid grant and an active principal, and refuses an Event older than the execution |
| `managed-summary.ts:126-152` | The same rule. Then `task.read` for each Update that names a Task |
| `managed-projection.ts:52-54` | Hides an addressed Update and never returns the number |

**What a read costs** (`managed-query.ts`)
- Every successful check adds its deadline (`:182`), and `boundary()` denies once any has passed (`:139`). So the read, release included, must finish within 2,000 ms of the first check.
- Checks run one after another. Each is two calls between objects: for an agent reader the Organization calls back to the Channel (`organization.ts:975`), and for a Person the session is read again first (`channel.ts:1468-1479`).

**Every read path that returns Updates**
| Path | After this slice |
|---|---|
| `GET /api/events`: forward, `ids`, tail, before, after, task, agent, stored or merged | New Updates by Persons and by ended executions, under the rules of section 3 |
| `?type=wake`, `source=local` | Unchanged |
| `GET /api/agents/:id/summary` | Active agent: earlier executions of the same principal too |
| `prepareManagedQuery` (`channel.ts:1354`): `connector.channel`, `stream.*`, `local.history` | As history. No caller outside the Channel found. All but `local.history` need `task.read` for the whole read |
| `GET /api/librarian` | Unchanged. It uses Updates for times only and returns no text or author. The whole read needs `task.read` |
| Legacy readers | Closed on linked Channels, unchanged |

**Where documents and code disagree**
- **OD-20 says that on an agent's own page, a reader who may not read Tasks does "not see Updates about a Task at all, as today".** The code is stricter: the summary needs `task.read` for its Tasks part (`managed-summary.ts:97`), so such a reader gets a 404 for the whole page. An existing test fixes this (`managed-composed-query-policy.test.ts:84-147`). The ruling still holds, and this slice keeps the 404.
- `STATUS.md` decision 11 still says that ten questions are unanswered.
- The comments at `managed-history.ts:40` and `organization.ts:74` become incomplete. The builder corrects both.

---

## 3. The design

### 3.1 New Channel table
New file `worker/src/managed-update-sources.ts`:

`managed_update_sources(event TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL)`

- `kind` is `person` (author = `personId`) or `execution` (author = `executionId`). No login, GitHub ID, credential or text.
- It is created inside the commit of the first permitted Update, as `ManagedUpdateBudgets` does. **Reads never create it.** A read that finds no table treats every row as having no stamp, using the same catch as `managedAssociation` (`channel.ts:4140-4152`).
- It has no expiry, and nothing clears it: not a policy change, an unlink or a relink.
- It is read with its own query, passing the Event IDs as one JSON list (`json_each`, as `memory.ts:153` does). Test stubs answer `[]` to any SQL that contains `managed_`, so they keep working.

### 3.2 Write path (`channel.ts:2852-2857`)
Insert the stamp as the first statement of the `recordSource` callback, before the early return, from `verified` only. The author never comes from the body, the login or the Event. If the insert fails, the transaction fails: 503, and nothing is stored.

### 3.3 The rules for one row
The same helper in the new module serves history and summary.

1. **The caller's own filters come first:** agent, Task, wakes only, or the summary's agent.
2. **No stamp: today's code, unchanged** (OD-10). A Person's row is omitted. An addressed row is omitted. An agent's row needs its active execution. No number is shown to anyone.
3. **Stamp present:** its Workspace must be the bound Workspace (OD-17) and its kind must match the Event's author kind. Otherwise the row is omitted. It never falls back to rule 2.
4. **The author must be admitted by the Organization** (3.5). Otherwise the row is omitted, before counts and cursor.
5. **What is returned:** `safeUpdate(event, author, showTask)` in `managed-projection.ts` gives `{id, seq, at, actor, type:"update", payload:{text, to?}, task?}`.
   - `actor` is `{kind:"agent", agentId}` or `{kind:"person", personId}` (OD-18, OD-21).
   - `to` is present only when the Update is addressed (OD-13).
   - `task` is present only when the reader may read Tasks (OD-20). When it is left out, nothing marks its absence: the row looks exactly like one that names no Task.

`safeSharedEvent` does not change, because `managed-projections.test.ts` fixes it. Presence, wakes and memory notes keep today's code (OD-14). No join date is compared (OD-16).

**Rows with a stamp must never be pinned.** `pinTarget` (`channel.ts:1446`) makes `current()` require an active association, so pinning an ended author would turn the page into a 404. The release check replaces the pin.

**Constraint for the builder:** the history tests run on a bare object made from `Channel.prototype`, so the read path must not call a `#` method of `Channel`. Put the code in the module.

### 3.4 Executor (`managed-query.ts`)
A constituent may carry an optional `shared` part. All three functions use the executor's own `check`, so the binding, revision and deadline fences apply.

| Function | When | Used for |
|---|---|---|
| `open(check)` | Once, after the constituent's own check and before its first window | The Task right, when the request filters by Task |
| `admit(rows, check)` | Once per window, before any row is projected | One check for all authors in the window. The Task right, if not asked yet and an admitted row names a Task |
| `release(keys)` | At release, with the rows still on the page | Returns the checks to repeat. One refusal withholds the whole page |

- The deadlines of `open` and `admit` are kept for the whole read, even if the rows that needed them are dropped.
- The release order is: per-row checks, shared checks, constituents, then the outer scope.

### 3.5 The author check (`organization.ts:2202-2229`)
`ChannelAuthorization` (`:67`) gains an optional `authors: { list, all }`. An entry is `{kind:"execution", executionId, agentId}` or `{kind:"person", personId}`.

- **Accepted only with** action `channel.update.read`, operation `history.authors`, `targetId` exactly `"authors"`, and 1 to 1,001 well-formed entries (a full page and its lookahead row). The operation without a list, or a list with anything else, is refused before any decision.
- **First the reader:** `channelDecision` → `decide(reader, "channel.update.read", …)`. If it denies, that denial is the answer and no author is looked at.
- **Then the authors,** in the same synchronous step and at the same policy revision, in a new `#admittedAuthors`:
  - **Execution:** the row exists, whatever its status. Its Workspace, `legacyChannel` and `legacyAgentId` match. Its principal exists in this Organization and its status is **not `revoked`**. Nothing else is looked at (OD-11): not the run's status, the grant, `disabled`, or the owner's memberships.
  - **Person:** a membership row for this Person exists in this Workspace, whatever its status (OD-12). Removing a member keeps the row with status `revoked` (`:3583-3600`). Use `Object.hasOwn`.
  - **Summary only:** the request also carries `targetExecutionId`, the agent's current execution. Each listed execution must have the same `principalId` (OD-21).
- The answer adds `authors`: the positions of the admitted entries. With `all: true` (release), one refused author refuses the whole check.
- The deadline is today's 2,000 ms cap, shortened by the reader's own credential and grant, never by the author's.
- Event times are not compared: the stamp already names the execution, and the two objects have different clocks.
- `channelDecision` does not change, so mutation permits are untouched.

**Why "revoked for good" is the principal's status.** `principal.update` to `revoked` needs someone who manages the agent, and every later update is refused (`:411-423`). No other code writes that status. It raises the policy revision, so a read in flight is withheld.

**Why a list respects the rules.** `P3_BATCH_PLAN.md:50` asks for a fresh call per admission and per release, and forbids a positive cache. Each window gets one fresh answer, the page gets another at release, and `decide()` runs in both. OD-7 approved the same shape for part 3 (`B4A4A_PLAN.md`, answer 1).

### 3.6 The Task right (OD-20)
**The check:** action `task.read`, `targetId` `"tasks"`, operation `history.task`, through the ordinary `authorizeChannelRead` → `decide()`. One answer covers every number, because `decide()` never looks at the number and a grant's only constraint is a list of actions (`executions.ts:48`). If a later slice limits a grant to some Tasks, this must become a check for each number. Put that in a comment.

**With a Task filter**
- The right is asked in `open`, before any Event is read.
- **Refused:** no Event is read, and the answer is 200 with an empty page. It is the same for every number, whether or not anything matches.
- **Allowed:** the filter works as today. The right is asked again at release even if nothing matched, because "nothing matched" is information too.

**Without a Task filter**
- The right is asked at most once, in the first window where an admitted row names a Task.
- Refused: the rows are shown without the number.
- Allowed: the numbers are shown. The right is asked again at release if any row on the page shows one. A refusal then withholds the page.

**What the Task filter returns, by kind of row**
| Row | Reader may read Tasks | Reader may not | Ruling |
|---|---|---|---|
| New Update | Returned, with the number | Nothing | OD-20 |
| Old Update by an agent whose run is active | Returned as today, without the number | **Nothing. This is a change** | OD-10, then OD-20 |
| Old Update by a Person, addressed, or by an ended run | Hidden, as today | Nothing | OD-10 |
| Wake or presence | Never matches: neither carries a number (`wakes.ts:46-56`, `agents.ts:1163-1165`) | Nothing | OD-14, OD-20 |

OD-10 and OD-20 do not conflict. OD-10 says which old Updates can be read, and that stays the same without the filter. OD-20 closes the filter itself. One effect: an old Update never appears on a Task page, because it carries no number.

**Other ways the number could leak**
| Way | Result |
|---|---|
| Counts, `more`, `cursor` under a refused filter | Same for every number: `events: []`, `more: false` for stored, today's `unavailable` for merged and local, and the caller's own `cursor` or `null` |
| A cursor from another query | 404, as today: it is bound to its selectors (`managed-history-selectors.ts:111`) |
| `ids=` | Returns the Update without the number. `ids` with `task` is 404, as today |
| `type=wake` with `task` | 404, as today |
| `task` with `agent`, `before`, `after`, `tail` or `source` | The same empty page |
| Error status | A refused filter reads no rows, so it can never give the 503 of the 10,000-row limit |
| Word search in `connector.channel` | Searches the returned fields only, and the whole read needs `task.read` |
| The summary | 404 for the whole page (section 2) |
| The number written in the Update's text | Stays: it is what the author wrote |
| The Issue's status comment on GitHub | Section 7 |

### 3.7 The summary (`managed-summary.ts:126-152`)
- Candidates are Updates by the page's agent. Old Updates keep today's rule. New Updates use the author check with `targetExecutionId`.
- **The `task.read` check for each Update that names a Task stays, for both kinds.** If it is refused, the whole Update is dropped, not only its number.
- An addressed Update is shown with `to` (OD-13). `SummaryUpdate` in `shared/src/summary.ts:20` gains an optional `to`.
- An ended agent's page stays 404 with no new code (OD-19): the route check needs an active execution.

### 3.8 Which decision authorizes what
Every read check goes executor → `authorizeQuery` (which reads a Person's session again) → `authorizeChannelRead` → `channelDecision` → `decide()` for the reader.

| Step | Decision |
|---|---|
| Storing the Update and its stamp | The existing permit for `channel.update.write` |
| Opening the route, and closing it | Unchanged: `channel.history.read`, `channel.update.read`, `agent.view` |
| The authors of a window, and of the page at release | `channel.update.read`, plus the author facts of 3.5 |
| The Task number and the Task filter, at admission and at release | `task.read` |

### 3.9 Failure behaviour
| Event | Result |
|---|---|
| Author refused when read | Row left out before counts and cursor |
| Author refused at release | 404; the whole page is withheld |
| `task.read` refused when read | Number left out, or an empty page under the filter |
| `task.read` refused at release, after it was allowed | 404; the whole page is withheld |
| Reader refused | 404 `resource_denied` |
| Any policy change or relink during the read | 404; the whole page is withheld |
| More than 2,000 ms after the first check | 404, the same as a refusal, with nothing partial. Existing tests fix this |
| **10,000 rows read before the page is full** | **503 `managed_read_unavailable`, with nothing partial (`managed-query.ts:119`, `:195`, `:211`).** An existing limit. This slice makes it rarer, because more rows are visible. OD-23 deals with it |
| Organization unreachable | 503 `authority_unavailable` |
| Retry of a read | Safe |
| Retry of a POST | Stores a second Update, as today |
| Relinked to another Workspace | Rows with a stamp are omitted |
| Relinked to the same Workspace | Rows with a stamp are readable again |
| Unlinked | Everyone with access to the repo sees every stored Update, a revoked agent's included (OD-17) |

**What the audit log gets.** Today each refused author writes a denial, merged into one row per actor, action, Workspace, reason and minute (`organization.ts:3364-3394`). A list that is only partly refused is an allowed check, so without extra code it would write nothing.
- **When a list has a refused author, write one denial** with reason `author_hidden` and `targetId` `authors`. The same merging applies: at most one row per reader, Workspace and minute, with a count. It does not say which author.
- A refused `task.read` writes the ordinary denial, merged the same way. An agent without the right that reads often leaves one such row a minute.
- An allowed read writes no row, as today.

### 3.10 Cost
Counted from the code, not measured. For one page of history:

**6 + 1 per window with stamped rows + 1 at release + 2 if a Task number or filter is involved + 2 × (rows still checked one by one)**

- The 6 are three checks to open and three to close.
- A Channel with exactly 1,000 new Updates: **8** checks, or **10** when any names a Task. With more than 1,000, `tail=1000` reads a second window for its lookahead row: 9, or 11.
- At most 10 windows fit in the 10,000-row limit, so the fixed part never exceeds **19**, whatever the number of authors.
- Rows still checked one by one are wakes, presence, and old Updates of active agents. Presence Events are rare on linked Channels: a heartbeat updates the agent's row and writes no Event (`channel.ts:2946-2970`). They come mainly from registering and from going silent.

**The builder** runs V23, and times a page of 1,000 stamped Updates and a mixed page. A local time does not prove production. If the call counts cannot be met, stop and report. Do not cache decisions or lengthen the deadline.

### 3.11 For later slices
- **Part 3** must use this helper, the author rule and the Task rule for live and backlog Events.
- **B4a-6:** a stamped agent Update is readable only while its row in `executions`, and its principal's row, exist. Nothing deletes them today, but registration is refused at `MANAGED_RECORD_CAP` executions (`organization.ts:2821`). Pruning them would undo OD-3.
- **B4a-4c:** `wake.capped` makes the Channel write an Update for an agent (`wakes.ts:64`) outside this write path. It is closed on linked Channels today. The slice that opens it must add the stamp, or those Updates vanish when the run ends.
- **OD-15's slice:** `GET /api/memory` returns and filters notes by Task without asking for `task.read` (`channel.ts:1908-1931`), while the summary does ask.

---

## 4. Denied cases

"404" means `404 {"ok":false,"reason":"resource_denied"}`.

| Case | Exact answer |
|---|---|
| Nonmember; member of another Organization or Workspace; administrator who is not in the Workspace | 404 |
| Agent whose run is revoked or whose credential expired | 404 |
| Agent whose grant lacks a needed read right, the scenario's grant included, even for its own Update | 404 |
| Channel binding at another generation or Workspace | 404 |
| Reader revoked between read and release | 404, no Update text |
| Page too slow | 404, no Update text |
| Organization unreachable | 503 `authority_unavailable` |
| Allowed reader without `task.read`, no filter | 200; the Update without `task` |
| The same reader with `task=N`, any N | 200; `events: []`, the same body for every N |
| The same reader, `/api/agents/:id/summary` | 404 |
| Summary of an ended agent | 404 |
| Update of an agent revoked for good | 200; the row is absent for every reader |
| Stamp from another Workspace, Channel or agent, or of the wrong kind | 200; the row is absent; counts and cursor do not reveal it |
| Stamp naming a Person who was never in the Workspace | 200; the row is absent |
| Summary; stamp from another principal | 200; the row is absent |
| Old Update by a Person, or addressed | 200; the row is absent |
| `ids=` naming a hidden Update | 200; the same body as for an unknown ID |
| Internal author check by a reader without the right | `ok: false`, and no `authors` |

---

## 5. Tests and mutation checks

**New file `worker/test/managed-update-visibility.test.ts`.** Real Organization and Channel through `managedRequest`, unless marked "stub".
- Build on `queryExecutionFixture` and `b2Request`.
- Readers: a second native Person who is a Workspace member and owns no agent; an agent with all read rights; an agent without `task.read`.
- To change something between the read and the release, wrap the Channel's Organization stub, as `permits` does (`managed-stream-cases.ts:206`).

*Who sees what*
- **V1** "shows a Person's Update to its author, a viewer and an agent by personId, with no login"
- **V2** "attributes by the verified Person when the body names someone else or a login is reused"
- **V3** "omits a Person's Update that has no stamp, without changing count or cursor"
- **V4** "keeps an agent's Update after its execution ends"
- **V5** "keeps Updates from an earlier execution after the same agent starts again, in history and summary"
- **V6** "keeps today's rule for an agent's Update without a stamp, and shows no Task number on it"
- **V7a** "omits a stamp naming another agent's execution on the same Channel and Workspace"
- **V7b** "omits a stamp naming an execution of the same agent ID on another Channel"
- **V7c** "omits a stamp naming a Person who was never in the Workspace"
- **V7d** "does not admit an execution of another Workspace of the same Organization". Calls `authorizeChannelRead` directly, with the same Channel and agent ID
- **V8** "omits a stamp whose kind does not match the Event's author"
- **V9** "omits a Person's Update after a relink to a second Workspace of the same Organization, and shows it again after a relink to the first". The writer and the reader are members of both
- **V10** "answers a uniform 404 for every reader denial": each reader row of section 4, with the scenario's grant
- **V13** "shows an addressed Update with its addressees to every reader, by a Person and by an agent, in history and summary, and hides an old one"
- **V14** "leaves presence, wakes and memory notes of an ended execution as they were"
- **V19** "hides an agent's Updates only once the agent is revoked for good". Visible after: run ended, run revoked, grant revoked during and after the run, grant expired, agent disabled, owner removed from the Workspace, owner removed from the Organization. Hidden from every reader after the agent is revoked
- **V20** "keeps a Person's Update after they leave the Workspace, and after they leave the Organization"
- **V21** "pages past hidden rows with a correct cursor"
- **V25** "leaves an earlier principal's Updates out of the summary, and shows them in history"
- **V27** "answers 404 for the ended agent's summary, and finds its Updates with the agent filter"
- **V29** "shows an Update from before a member joined"

*Storage and failure*
- **V11** "withholds the whole page when the reader is revoked before release"
- **V12** "answers 503 without content when the Organization is unreachable"
- **V15** "stores the Update and its stamp together or not at all"
- **V16** "keeps the stamp across a policy change"
- **V17** "creates no table on an unlinked Channel or on a managed read"
- **V18** "stores no login, credential or text in the stamp"
- **V22** "the author check itself refuses a reader without the right". Calls `authorizeChannelRead` directly as a nonmember, a member of another Workspace, an outside administrator, an agent without `channel.update.read`, and with a wrong generation. Each gets `ok: false` and no `authors`. A control reader gets both kinds of author
- **V23** (stub) "makes the same 8 checks for 3 authors and for 300, and 10 when an Update names a Task", with exactly 1,000 rows
- **V24** (stub) "asks about every author on the page again at release, and withholds the page when that is refused"
- **V24b** "refuses a release list with one hidden author". Real Organization: between read and release, the principal's stored status becomes `revoked` with no new policy revision. The answer is 404
- **V26** "refuses an author list that is empty, over 1,001 entries, malformed, or sent with another action, operation or target"
- **V28** "writes one merged audit row for hidden authors, with a count, and none for a page without any"

*Task numbers*
- **T1** "shows the Task number to a reader who may read Tasks, in plain, ids, tail and agent reads"
- **T2** "gives a reader without task.read the Update with exactly the fields of one that names no Task"
- **T3** "answers every Task filter alike to a reader without task.read". Compares the whole body for a number with matches and one without, across `tail`, `before`, `after`, `agent` and each `source`. The matches include an old Update of an active agent, and a wake row given a number by hand
- **T4** (stub) "asks for task.read before reading any Event when filtering by Task": no Event query when refused
- **T5** (stub) "withholds the page when task.read is refused at release", in two cases: a page that shows a number, and a filter that matched nothing
- **T6** "still returns an old Update of an active agent under the Task filter to a reader who may read Tasks, without a number"
- **T7** (stub) "drops the whole Update from the summary when task.read is refused for its Task", for a new and an old Update. A stub is needed: with the real Organization the page is already a 404

**Added to `worker/test/managed-query-executor.test.ts`:**
- **E1** "keeps a shared check's deadline when the row that needed it is dropped"
- **E2** "asks at release only about rows still on the page"
- **E3** "makes no shared check for a window that needs none"

**Added to `worker/test/managed-projections.test.ts`:** **P1** "safeUpdate returns only the listed fields: addressees when there are any, the Task number only when asked".

**New file `dashboard/test/task-updates.test.tsx`:** **D1** "shows an Update that carries the Task's number on the Task's page, and leaves out one without it", using the server's shape (`actor: {kind:"person", personId}`). It is a new file because `tasks.test.tsx` is frozen.

**Mutation checks**
| # | Break this | Must fail |
|---|---|---|
| 1 | Answer the author list whatever `decide()` says about the reader | V22 |
| 2 | Stamp the author from the login or the body | V2 |
| 3 | Return Persons' Updates that have no stamp | V3 |
| 4a | Drop the Channel's comparison of the stamp's Workspace | V9 |
| 4b | Drop the Organization's Workspace match | V7d |
| 5 | Drop the `legacyAgentId` match | V7a |
| 6 | Drop the `legacyChannel` match | V7b |
| 7 | Drop the membership-row check | V7c |
| 8 | Drop the kind comparison | V8 |
| 9 | Require status `active` for a stamped execution | V4 |
| 10 | Put the login beside the `personId` | V1 |
| 11 | Write the stamp outside the transaction | V15 |
| 12 | Clear stamps when provenance is cleared | V16 |
| 13 | Skip the author check at release | V24 |
| 14 | Hide addressed Updates that have a stamp | V13 |
| 15 | Return addressed Updates without `to` | P1 |
| 16 | Use the new rule for presence, wakes or notes | V14 |
| 17 | Create the table in the constructor or on a read | V17 |
| 18 | Stamp only Persons | V5 |
| 19a | Drop the check that the principal is not `revoked` | V19 |
| 19b | Also hide when the principal is `disabled` | V19 |
| 19c | Also hide when there is no valid grant | V19 |
| 19d | Also hide when the owner is no longer a member | V19 |
| 20 | Require an active membership for a Person author | V20 |
| 21 | Check authors row by row | V23 |
| 22 | At release, accept a list with a refused author | V24b |
| 23 | Drop the principal comparison in the summary | V25 |
| 24 | Pin stamped rows | V4 |
| 25 | Drop the size, shape, action, operation or target check on the list (one run each) | V26 |
| 26 | Forget a shared check's deadline when a row is dropped | E1 |
| 27 | Show the Task number without asking for `task.read` | T2 |
| 28 | Filter by Task without asking for `task.read` | T3 |
| 29 | Close the filter only for Updates that have a stamp | T3 |
| 30 | Read the Events before asking for `task.read` under a filter | T4 |
| 31 | Skip the `task.read` check at release | T5 |
| 32 | Answer a refused filter with 404 only when something matches | T3 |
| 33 | Drop the summary's `task.read` check for stamped rows | T7 |
| 34 | In the summary, drop only the number instead of the Update | T7 |
| 35 | Write no audit row for a partly refused list | V28 |
| 36 | Show the number on old Updates | V6 |

---

## 6. Existing tests that would have to change

**None.**
- No file frozen by D5 changes. The two worker files that gain tests were added after `0bfb31f`.
- Existing history, summary and matrix tests use rows without a stamp, whose behaviour stays, or readers who have `task.read`. This is from reading.
- `managed-history-selectors.test.ts` runs `task=1` through the new check. Its stub allows it, or refuses it at release, and both give the answers it expects.
- If any other expectation turns out to need changing, the builder stops and reports.

---

## 7. Open question for Pranay

Found while looking for every way a Task number can be seen. No ruling covers it. The behaviour exists today, and this slice does not change it. **Nothing in this plan depends on the answer, so building need not wait.**

**Switchboard copies the latest Update about a claimed Task into the Issue's status comment on GitHub. Should it keep doing that on linked Channels?**
The comment quotes the Update's text and names the author by GitHub login or agent ID (`status-comment.ts:157-191`, called from `channel.ts:4796` and `claims.ts:370`). From the code, this also runs on linked Channels. So anyone who can read the Issue sees that Update and its Task, including people outside the Workspace. An Update of an agent revoked for good can stay quoted there, although OD-11 says "hidden from everyone".
- (a) Leave it as it is. OD-11 and OD-20 then apply to what is read through Switchboard, not to the copy on GitHub.
- (b) On linked Channels, the comment stops quoting Updates. It still shows who holds the Task and which Steps are done.
- (c) Keep quoting, but not an agent that was revoked for good. A comment already written changes only when it is next updated.
- **Recommended: (b), as a small slice of its own.** A private Workspace should not publish its Updates to everyone who can read the repo. The cost is that people who follow only the Issue no longer see progress in words.

---

## 8. Records to update, and what I did not verify

**Builder**
- `m1/p3/P3_ROUTE_INVENTORY.md`: H02 (`:66`), H05 (`:69`), H19 (`:83`), C22 (`:178`), O09 (`:194`, operations `history.authors` and `history.task`), W10 and W11 (`:238-239`, preparation text only), M02 (`:265`), and a short "Update visibility" section. No class changes. H31 (`:96`) is unchanged; say why.
- `m1/p3/P3_IMPLEMENTATION_NOTES.md`: a section for this slice, with the call counts, the measured times and 3.11.
- The two code comments named in section 2.

**Overseer**
- `STATUS.md` decision 11 and next slice, `OVERSEER.md`, and the log.
- `OVERSEER.md` queue: the notes of 3.11 for part 3, B4a-4c, B4a-6 and slice 5b, and the question in section 7.

**Not verified**
- Anything at run time, including the times in 3.10 and the distance between the objects in production.
- That the Dashboard loads on a linked Channel. From reading, the calls it needs are all admitted, but nobody has run it, and `join` returns a Person ID where the Dashboard expects a name. `OVERSEER.md` already lists this for part 3.
- That no other existing test depends on a stamped agent Update vanishing.
- That the status comment is really written on a linked Channel. I followed the calls but found no test for it.
- I read the part 2 section of the implementation notes in full, and only the headings of the rest.

---

## 9. Answers to the findings

| Finding | Verdict | What changed |
|---|---|---|
| B1, question 10 missing | Right | OD-20 is a rule: 3.6, section 4, T1 to T7, mutations 27 to 34 and 36 |
| B1, Task pages | Right | Section 1: they show none of these Updates today, because the server never sends the number. No Dashboard code change is needed. D1 covers it |
| B2, question 8 wrong | Right: an agent ID starts with its owner's login (`shared/src/agents.ts:172-178`) | The question is gone (OD-18). The server returns a Person ID for a Person and the agent ID for an agent, and no new name |
| N1, audit | Right | 3.9 says what is written. A partly refused list writes one merged row. V28, mutation 35 |
| N2, presence | Right | 3.10 corrected, with the code that shows it |
| N3, 503 after 10,000 rows | Right | Added to 3.9 |
| N4, tests that let mutations survive | Right | V7 is split into four tests that each differ in one fact only. V9 uses a second Workspace in the same Organization and a writer in both. V24b is a test of its own with the real Organization |
| N5, the summary's `task.read` | Right, with an addition | The check stays (3.7), with T7 and mutations 33 and 34. With the real Organization such a reader already gets a 404 for the page, so only a stub can show that the check matters |
| N8, `targetId` | Right | It is `"authors"`, and the Organization refuses anything else (3.5, V26) |
| Overseer: `?task=N` without `task.read` | Right (`channel.ts:1576-1582`) | Closed before any Event is read, for every kind of row (3.6) |

**Also corrected since the second version**
- "8 checks" holds for exactly 1,000 rows. A longer Channel needs one more, for the lookahead row.
- All line numbers are from after part 2.
- The section on overlap with part 2 is gone.
