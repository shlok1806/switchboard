# B4a-4a part 3, first step: the history page on busy Channels (OD-23)

Second version. Read against `d487851`; all `file:line` references are to that commit. Nothing was run: the read-only guard also refused an in-memory SQLite. Paths are relative to `/Users/pranayskarpuram/code/switchboard-p3`.

The fix has two halves:
- **A. Fewer questions.** The Channel asks the Organization about all running agents of a window in one check. Today it makes two checks for each row.
- **B. Fewer rows.** The Channel's SQL leaves out rows that stored facts already hide from every reader, so they no longer use up the 10,000-row limit.

No reader sees a row more or a row less. No existing test expectation changes. There is no question for Pranay.

An "unstamped" row is a wake, a presence Event, or an Update stored without a verified author. A reader sees it only while its agent's run is active.

## 1. What a person or agent sees

**Linked Channel**

| | Before | After |
|---|---|---|
| Dashboard's first load (`tail=1000`) with a few hundred unstamped rows by running agents on the page | 404, sometimes or always; the Dashboard does not load | The page, however many agents are running |
| The same load on a Channel with more than 10,000 stored Events of any type and fewer than 1,001 visible ones | 503 every time | The page |
| `agent=` or `task=` on a Channel with more than 10,000 Events, when fewer rows match than the page holds (the Dashboard asks for 200) | 503 every time | The page |
| `type=wake` past 10,000 other Events | 503 | The page |
| A Channel where an agent posted more than 10,000 Updates and was then revoked for good | Can be 503 for everyone, for good | The page |

A page that worked before has the same status, rows, order, `cursor` and `more`.

**What still fails after this step:**
- **A policy change anywhere in the Organization while the page is being read is a 404.** Every end of an agent's run is one (`organization.ts:953`). So are changes to members, grants, agents and links, and runs started through the Organization's API (`:627`). An agent that registers on the Channel changes nothing by itself (`:2605-3040`), unless it replaces an earlier run, which then ends. The Dashboard does not retry (`dashboard/src/data/http.ts:222`), so the person must reload. A shorter read meets this less often.
- **While a history index waits for the daily write budget, a request that needs it behaves as today,** 503 included. Each index waits for a later UTC day and a restart of the Channel object, so this lasts days, and longer on a Channel that never goes idle. A Channel that had these indexes from the start is not affected.
- **A linked Channel that had more than 80,000 Events by agents when its index was first tried** gets the page, but by reading the whole table. On a very large one the read can pass 2,000 ms and is then a 404 (3.6).

**Unlinked Channel:** nothing changes. The legacy readers are not touched, and no table or index is added.

## 2. What the code does today

**The path.** The Dashboard loads `GET /api/events?tail=1000` with no fallback (`http.ts:222`). `join` and `/api/relay` are the other two requests that can stop the load. The history plan is built at `worker/src/channel.ts:1549-1687` and run by `runManagedQuery` (`worker/src/managed-query.ts:140-312`).

**Cause 1: two checks a row, one after another.**
- An unstamped row is checked in its projection (`channel.ts:1595-1611`), and again at release (`managed-query.ts:276`, `:290`).
- Every answer carries a deadline of at most 2,000 ms (`organization.ts:1962`, `:1999`). The earliest binds the whole read (`managed-query.ts:158`, `:201`), and passing it is a 404.
- Measured locally (`~/code/m1-logs/update-visibility/builder-timing.log`): 200 such rows among 1,000 took 1.25 to 2.0 s, and 500 always failed.
- Each check reads the JSON of every stored run without an index (`consentTarget`, `organization.ts:1291-1303`), so it gets slower as runs pile up. Nothing deletes runs before B4a-6. Registration stops at 1,024 stored runs (`:2895`), but `execution.start` has no such limit in the code I read (`:525-590`).
- The question differs between two rows of one agent only in `eventAt`. The Organization refuses an Event from before the current run's start or after its own clock (`:2051-2058`).

**Cause 2: the 10,000-row limit.** `QUERY_CANDIDATE_CAP` (`managed-query.ts:137`) counts every row the SQL returns (`:238-242`). The SQL returns every row of every type: `managed-history.ts:66-72` for `after=` and `type=wake`, `channel.ts:1625-1633` for the other selectors. The caller's filters run afterwards, in the projection (`channel.ts:1561-1565`, `:1589`). So these all count:
- types the history never shows (only `update`, `presence` and `wake` can appear: `managed-history.ts:39-53`, `managed-projection.ts:47-60`);
- rows that do not match `agent=`, `task=` or `type=wake`;
- Persons' Updates without a stamp;
- anything without a stamp by an agent that is not running;
- rows by an author the Organization refuses.

**Cause 3: the pins.** Each agent whose unstamped row is on the page is pinned (`channel.ts:1447-1453`, `:1610`). From then on every fence runs one SQL query for each pinned agent (`:1433-1438`, `:4155-4167`). There are about five fences a row, so 1,000 rows and 100 agents make about 500,000 queries.

**An agent can be refused and still look active.** The Channel sets `active=0` only when the run ends or the agent goes Gone (`channel.ts:738-746`, `:4186-4200`). An agent revoked for good, or whose grant ran out, keeps `active=1` until then.

**What can be reused**
- `SharedChecks` (`managed-query.ts:88-95`) and `managedUpdateReads` (`managed-update-sources.ts:83`). Slice 3 already asks about up to 1,001 authors in one check (`history.authors`, `organization.ts:2246-2270`).
- Four partial indexes: `events_by_agent` (`channel.ts:314`), `events_by_task` (`:322`), `events_wakes` (`:323`), `events_said` (`:325`). `this.historyIndexes` (`:589`) says which are built. An index over more than 80,000 Events is never built (`INDEX_BUILD_CEILING`, `:342`, `:403-405`) and is named in `tooLarge`. An index built while the Channel was small keeps growing and stays.
- `insert` always fills `actor_kind` and `actor_id` (`:6554-6570`).

**Where documents and code disagree**
- `m1/OVERSEER.md` cites the limit at `managed-query.ts:119`; it is at `:137` and `:238`.
- `m1/STATUS.md` still says that Update visibility is next and not approved. It is built.

## 3. The design

### 3.1 Which rule applies to which row (unchanged)

| Row | Rule | Asked how, after this step |
|---|---|---|
| Update with a stamp | Slice 3's rules | `history.authors`, as now |
| Update without a stamp, not addressed, by an agent with an active association | Exact-target `agent.view`, Event inside the current run | One check for all such agents of the window |
| Wake or presence by such an agent | Same | Same |
| Unstamped and addressed; unstamped by a Person; unstamped by an agent that is not running; `github` and `relay` actors; every other type | Hidden | Never asked |

### 3.2 Half A: one question for all running agents

**Why one check for all, and not one check per agent with a new index on runs**

| | One per agent, with an index | One for all (chosen) |
|---|---|---|
| Calls for a full page | 3 for each running agent: 300 for 100 agents | 3 |
| Number of agents that fits in 2,000 ms | Limited; at the old log's 0.9 ms a check, about 700 locally | Every number a page can hold: 1,000 a window, 1,001 at release |
| When a Person reads | Each call also asks the one global identity directory (`channel.ts:1470`, `auth.ts:155`): a burst of 300 | 3 |
| Stored runs | Needs a new index in the Organization, and a change to `consentTarget`, which also serves consents and private reads | One scan of the runs per check; no index, `consentTarget` untouched |
| Already approved | No | Yes: `B4A4A_PLAN.md`, answer 1, approved by OD-7. The live step needs the same check |

The price is a new list field in the Organization, with its own validation and tests.

**The field**, in `ChannelAuthorization`:

```ts
/** The Events of one running agent that a check is about: those from `from` to `until`. */
export interface RunEvents { agentId: string; executionId: string; from: number; until: number }

/**
 * Only for `history.author` and `history.runs`. `all` refuses the whole check unless every agent is
 * admitted and every range lies inside its agent's current run.
 */
runs?: { list: readonly RunEvents[]; all: boolean };
```

**The question the Channel asks**
- **Two or more agents:** action `agent.view`, operation `history.runs`, target `agents`, with the list.
- **One agent:** today's `history.author`, with the same target, `targetExecutionId` and `eventAt` (its oldest row), plus a list of that one agent. This keeps the operation that existing tests and the inventory name.

**In `authorizeChannelRead`** (`organization.ts:2230`), beside the `validAuthors` check. A list is refused with 403 `invalid_runs` and `policyRevision: 0` unless:
- the action is `agent.view`;
- the operation is `history.runs` with target `agents`, or `history.author` with exactly one entry that matches `targetId` and `targetExecutionId`;
- there are 1 to 1,001 entries (`MAX_UPDATE_AUTHORS`), with valid texts, no Agent ID twice, finite times and `until >= from`;
- `all` is a boolean.

`history.runs` without a list is refused the same way.

**Then, in this order:**
1. `channelDecision` decides about the reader through `decide()`, as now. A refused reader learns nothing about any agent. With a list, `history.author` skips only the time check at `:2051-2058`, because step 3 does it.
2. A new `#admittedRuns` applies today's target rules (`:2043-2076`) to each agent: it is the latest active run for that Agent ID in the Workspace, on this Channel; its execution ID matches; its owner is an active member of the Organization and the Workspace; its principal and grant give at least one action.
   - The two rule groups become two small `#` methods. `channelDecision` calls the same ones, in today's order, so there is one copy of each rule.
   - The runs come from **one** query, with the conditions and order of `consentTarget`. The first row for each Agent ID wins.
   - The policy ceilings are read once.
3. For each admitted agent the range is cut to the run: `from = max(from, startedAt)` and `until = min(until, now)`. `from > until` means that none of these Events is in the run.
4. The answer always carries `value.runs`: `{ position, from, until }` for each admitted agent. The deadline is the earliest of the reader's own and the admitted agents' grants.
5. With `all: true`, one refused agent or one cut range refuses the whole check.

`decide()` runs once per check, freshly, as for `history.authors`. For `agent.view` it does not look at the target (`policy.ts`, `decide`), so asking it for each agent would give the same answer each time.

**Audit.** One denied row for each distinct reason in a check (`target_enrollment_required`, `historical_enrollment_required`), naming the first agent it applies to. Today's rows are already merged by reader, action, reason and minute, whatever the target (`organization.ts`, `audit`), so the record is the same and only its count is lower.

**New file `worker/src/managed-running-authors.ts`.** `runningAuthors({ input, association, pin })` returns:
- `admit(events, check)`. Groups the Events by agent. It skips an agent whose association is not active, an agent already refused in this read, and an Event whose `at` is not a date. It asks one check with `all: false`. Then it reads each association again and remembers the Events inside the returned range, with their agent and run.
- `admits(event)`. True only if remembered **and** the association is still active with the same run. This is today's second look (`channel.ts:1608-1609`).
- `refused()`. The agents that an answered list left out, or the one agent of a refused `history.author`. An agent whose Events are only outside its run is **not** refused: a later window may hold Events inside it. A refused `history.runs` as a whole adds nobody.
- `release(keys)`. One check with `all: true`, over the rows on the page.
- `settle()`. Pins the released agents.

The real Organization always returns `runs` when it was asked with a list. If an allowed one-agent answer has none, the Channel takes it as today: allowed as asked. Only stub tests reach that.

**In `channel.ts`** the events constituent gets one `shared` object made of both helpers:
- `open`: slice 3's.
- `admit`: slice 3's first. Then `running.admit` with the rows that are `wanted`, for which `updates.find(id) === undefined`, and for which `managedStoredEvent(event)` is not null. Those are exactly the rows asked about today.
- `release`: both lists.
- `settle`: `running.settle`.
- In the projection, `:1595-1611` becomes `if (update === undefined && !running.admits(event)) return null;`. The JavaScript rules stay the only thing that admits a row.

**In the executor** (`managed-query.ts`), one addition: `SharedChecks.settle?(): void`, called once after the last release check and before the existing final `boundary()`. The pins still hold at the final fence and in `managedQueryResponse`, but no longer at every row. The order of the release checks does not change.

No answer is kept beyond the request.

### 3.3 Half B: leave out rows that nobody can see

A new function `managedEventWindow` in `worker/src/managed-history.ts` replaces the SQL at `managed-history.ts:66-72` and `channel.ts:1625-1633`. `ids=` keeps its own path.

A row is returned only if it matches the caller's filter **and** one of these is true:
1. It is an `update` with a stamp of the Workspace bound now, and its author was not already refused in this read.
2. It is an `update` without any stamp, a `wake` or a `presence`, by an agent with an active association that was not already refused in this read.

The JavaScript already requires both, so the SQL can only leave out what would be hidden anyway. Put the conditions on `type` and actor in terms of their own, so that SQLite tests them before it looks up a stamp.

| Request | Indexed scan |
|---|---|
| No filter | (a) `events_said`, `e.type IN ('update','directive') AND e.type = 'update'`. (b) `events_by_agent`, `e.actor_kind='agent' AND e.actor_id IN` the running agents, `e.type IN ('wake','presence')` |
| `type=wake` | `events_wakes`, `e.type = 'wake'`, actor among the running agents |
| `agent=X`, with or without `task=N` | `events_by_agent`, `e.actor_kind='agent' AND e.actor_id = X`, and `e.task = N` if given |
| `task=N` | `events_by_task`, `e.task = N AND e.type <> 'verdict'` |

Each scan is `SELECT e.* FROM events AS e INDEXED BY <index> … WHERE … AND e.seq < ? ORDER BY e.seq DESC LIMIT ?`, or `>` and ascending for forward reads. With two scans, merge by `seq` in the read's direction and keep the first `limit`. **The next position is the last row kept after the merge**, never the end of one scan. An empty window still means exhausted.

**Which SQL a read uses.** Decided once per read, from the indexes that its row in the table needs:

| State of those indexes | SQL |
|---|---|
| One is pending (in neither `built` nor `tooLarge`) | Today's SQL and today's limit, with no other lookup |
| None pending, one in `tooLarge` | The same conditions in **one** statement with `NOT INDEXED` |
| All built | The indexed scans above |

**Why a plain table walk when an index is too large.** I looked for another existing index:
- For wakes there is `events_wakes`; for one agent's Updates there is `events_updates_by_actor`, which always exists (`channel.ts:299-304`).
- No other index covers `presence`. The table must be walked for those rows anyway, and one walk finds everything else too.
- A new index for linked Channels would need the same write budget, a place to build it and a change of schema. That is more than this step needs.

The walk follows `seq`, stops when the window is full, and the next window starts where it stopped. So one request reads each Event about once: at most the size of the table. `type=wake` and `task=` do not need `events_by_agent` and keep their own index.

**Details**
- **Running agents:** `SELECT agent FROM m1_agent_executions WHERE active=1`, read for each window, minus `running.refused()`, passed as a JSON list to `json_each`. If the list is empty, skip scan (b).
- **Missing tables:** look up `managed_update_sources` and `m1_agent_executions` in `sqlite_master` once per read. Without the first, drop condition 1 and the "without any stamp" test. Without the second, the list is empty. Reads create nothing.
- **Refused authors:** `managedUpdateReads` gets `refused(): readonly string[]`. After an answer to a window's `history.authors`, it adds `JSON.stringify([kind, author, agentId ?? null])` for each author the answer left out. It adds nothing when the whole check was refused.
  - The SQL compares `json_array(s.kind, s.author, CASE s.kind WHEN 'execution' THEN e.actor_id END) NOT IN (SELECT value FROM json_each(?))`.
  - The Agent ID must be part of the key: a wrong stamp must not hide another agent's own Updates. Use `json_array`, not `||`, because a NULL there would hide the row.
- Both refused lists are refusals used inside one read whose revision cannot change. They are not a positive cache.

Build no index here, and do not add to `HISTORY_INDEXES`: the frozen `history-indexes.test.ts` counts them. Do not use `#` methods or fields of `Channel` on this path: the stub tests build a Channel without its constructor.

The limits of 1,000 and 10,000 stay, and count the rows the SQL returns.

### 3.4 Which decision authorizes what

| Step | Decision |
|---|---|
| The read | `channel.history.read`, `channel.update.read`, `agent.view`, before any Event is read; again at release |
| Stamped Update | `history.authors`, for each window; again at release |
| Unstamped row | `history.runs` or `history.author`: the reader through `decide()`, then each agent's current facts; for each window, and again at release |
| Task number or filter | `history.task`, as now |

### 3.5 Failure behaviour

| What happens | Answer |
|---|---|
| Reader denied at the start | 404 `resource_denied`, no Event read |
| An agent refused when a window is read | Its rows are left out, as now, and it is not asked about again in this read |
| Reader or author refused at release | 404, whole page withheld |
| Run of an agent on the page ends before release | 404. A retry gives the page without its unstamped rows |
| Revocation, relink, unlink or any other policy change during the read | 404 |
| Organization not reachable or slow | 503 `authority_unavailable`, nothing partial |
| More than 2,000 ms since the first check | 404 |
| 10,000 rows returned and the page not full | 503 `managed_read_unavailable`, nothing partial |

**One small difference in timing.** The grant deadline of an admitted agent now binds the read even if its rows are dropped later, as for the reader's own. It matters only when that grant runs out within the same two seconds. Then the page is a 404 and a retry works.

### 3.6 Numbers

W is the number of windows that return rows. A full `tail=1000` page has 2, because it needs row 1,001.

| | Today | After |
|---|---|---|
| Checks for unstamped rows | 2 per row | 1 per window, and 1 at release |
| All checks of a page, one after another | Up to 2,006 measured | At most 10 + 2W: 14 for a full page with stamped rows, unstamped rows and Task numbers |
| Scans of the stored runs | 1 per check | 1 per window, and 1 at release |
| Association queries in the fences | About 5 × rows × agents | A few per agent, and one per unstamped row |
| Rows the SQL returns | Up to 10,000 of any type | Visible rows, plus the exceptions below |
| Rows SQLite reads | Up to 10,000 | All Updates and Directives with their stamps, plus the running agents' own Events in each window; or one agent's or one Task's Events; or the whole table if an index is too large |

**Number of running agents supported:** every number. A window holds at most 1,000 rows, so at most 1,000 agents, and a page with its lookahead row at most 1,001. There is no number above that to decide about.

**What can still fail**
1. A policy change or a run ending during the read: 404 (section 1).
2. An index still pending: as today (section 1).
3. An index too large on a very large table: the walk may pass 2,000 ms, and is then a 404.
4. More than 10,000 returned rows that turn out hidden: 503. That needs one of these:
   - more than 10,000 unstamped rows from earlier runs of agents that are running again;
   - more than 10,000 unstamped addressed Updates by running agents;
   - about ten or more refused authors or refused agents, each met for the first time in a window it fills alone.

**What the builder measures, and what is already decided.** Use a scratch test outside the tree, with a log in the slice's log folder. Five reads each by a Person and by an agent. The threshold is 1,000 ms.

| Case | If it is over the threshold |
|---|---|
| **M1.** 2,500 visible presence Events, `tail=1000`, by 1, 20, 100, 300 and 1,000 running agents, with 0, 500 and 1,024 stored runs in all (leave out impossible pairs) | Read the principals and the grants with one query each instead of one per agent |
| **M2.** 50,000 hidden old Updates behind 100 visible ones | No further step; today it is a 503 |
| **M3.** 50,000 `tool.call` rows by 20 running agents, beside 2,500 visible rows. Managed telemetry writes such rows (`channel.ts:2526`), and scan (b) reads them all | Keep the rows of scan (b) that the merge did not use for the next window, instead of reading them again |
| **M4.** `events_by_agent` really too large: 100,000 and 300,000 Events by agents, with 100 visible rows; no filter and `agent=` | No further step; today it is a 503 |

After the decided step, **ship and write the measured numbers into the notes.** For M4, also record `rowsRead` and the table size at which the read would pass 2,000 ms. **Stop only** if a page that today answers 200 now fails or takes longer than today.

### 3.7 What a reader can learn

Nothing new. There is no early stop and no "incomplete" mark. `cursor` and `more` still come only from admitted rows. The 503 that today tells a reader "there are many hidden rows" becomes rarer. The time a page takes still depends on hidden rows, and the design claims nothing about timing (`P3_QUERY_LAYER_DESIGN.md:200`).

## 4. Denied cases

| Who | Answer |
|---|---|
| Nonmember, other Organization, other Workspace, administrator without membership, revoked or expired run, missing right, wrong generation | 404 `{"ok":false,"reason":"resource_denied"}`, the same on a quiet and on a busy Channel, with no Event read |
| Reader without `task.read` using `task=` | The same empty page for every number, no Event read |
| Reader asking for `agent=` of an agent that is hidden or does not exist | The same empty page |
| A list of runs on any other check, or malformed (internal RPC only) | 403 `invalid_runs`, no fact about any agent |

## 5. Tests

**New file `worker/test/managed-history-busy.test.ts`.** Real Organization and Channel unless marked "stub". Fill large tables with `WITH RECURSIVE`, always with `actor_kind` and `actor_id`.

| | Test |
|---|---|
| B1 | (stub) asks one question per window and one at release for 1,000 rows by 40 agents, and `history.author` when there is one agent |
| B2 | makes the same number of checks for a full page (two windows) by 3 and by 100 running agents |
| B3 | shows exactly the unstamped rows that one question per row admits. Compares with a direct `history.author` call per Event: this run; an earlier run; a time after the Organization's clock; an unreadable time; an ended run; two active runs with one Agent ID; a run on another Channel; an owner who left; an expired grant |
| B4 | shows a resumed agent's Events from this run and not from its earlier one, when one question covers both; alone, and beside another agent |
| B5 | still shows an agent's Events, reading forward, when its whole first window is from before its run |
| B6 | (stub) withholds the page when one running author is refused at release |
| B7 | withholds the page when the run of an author on the page ends after its release check. The test ends it in the Channel's table only, so that no policy change hides the fault |
| B8 | (stub) drops the rows of a run that ends after the answer and before its rows are prepared |
| B9 | the Organization answers a list: whole, cut at both ends, nothing inside, one agent left out, refused with `all`, no `runs` for a refused reader |
| B10 | refuses a malformed list, a list on any other check, and `history.runs` without one |
| B11 | writes one `historical_enrollment_required` row for a cut range, and none for a whole one |
| B12 | answers past 10,500 `tool.call` Events **by a running agent**: `tail=1000`, `after=0`, `agent=` that agent, `task=` their Task, `type=wake` |
| B13 | answers `agent=`, `task=` and `type=wake` past 10,500 **readable** Updates by another running agent about another Task |
| B14 | answers past 10,500 hidden rows, each kind in turn: old Updates by Persons, wakes of ended agents, old Updates of ended agents, Updates stamped in another Workspace |
| B15 | answers past 10,500 stamped Updates of an agent revoked for good |
| B16 | answers past 10,500 unstamped wakes of an agent revoked for good whose run is still active on the Channel; alone, and beside another running agent |
| B17 | keeps another agent's Updates on a later window after a wrong stamp was refused |
| B18 | gives the same bytes with and without hidden rows of every kind, for `stored`, `merged`, `after=`, `agent=`, `task=` and `type=wake` |
| B19 | returns every row once and in order when Updates, wakes and presence alternate, in pages of 3, forward and backward |
| B20 | reads fewer than 1,000 rows (sum of `rowsRead`): no filter past 10,500 Events of other types by Persons and by an ended agent; `type=wake` past 10,500 `tool.call` Events by a running agent |
| B21 | uses today's scan while an index is pending: the same small page, and 503 past 10,000; also when another index is too large |
| B22 | answers past 10,500 hidden rows when `events_by_agent` is too large: `tail=1000`, `after=0`, `agent=`. The index is dropped and named in `tooLarge` |
| B23 | answers an outsider alike on a quiet and on a busy Channel |

**Added to `managed-query-executor.test.ts`**
- E1: settles once, after the last release check and before the final fence.

**Mutations.** Each alone, in a scratch copy, beside an unmutated control.

| # | Break | Must fail |
|---|---|---|
| 1 | Organization ignores `startedAt` for a list | B4 |
| 2 | Organization does not cut a range at its own clock | B3 |
| 3 | Organization accepts a cut range although `all` is true | B9 |
| 4 | Organization accepts a list with a refused agent although `all` is true | B9 |
| 5 | Organization leaves `runs` out of the answer | B4 |
| 6 | Organization finds the run by its ID only, not as the latest active one | B3 |
| 7 | Organization skips the owner's membership for a list | B3 |
| 8 | Organization skips the principal and the grant for a list | B3 |
| 9 | Organization gives a refused reader an answer about the agents | B9 |
| 10 | Drop the validation of the list | B10 |
| 11 | Drop the audit row for a cut range | B11 |
| 12 | Channel ignores the range in the answer | B4 |
| 13 | Ask per agent instead of once | B2 |
| 14 | Leave the running authors out of `release` | B6 |
| 15 | Executor never calls `settle` | E1 |
| 16 | `settle` pins nothing | B7 |
| 17 | `admits` does not look at the association again | B8 |
| 18 | Projection trusts the SQL and skips `admits` | B4 |
| 19 | Treat an agent with no Event inside its run as refused | B5 |
| 20 | Do not leave out refused running agents | B16 |
| 21 | Remove the type condition from the SQL | B12 |
| 22 | Do not push `agent=` into the SQL | B13, `agent=` |
| 23 | Do not push `task=` into the SQL | B13, `task=` |
| 24 | Do not push `type=wake` into the SQL | B13, `type=wake` |
| 25 | Return unstamped rows of agents that are not running | B14, ended agents |
| 26 | Return unstamped Updates by Persons | B14, Persons |
| 27 | Do not compare the stamp's Workspace | B14, other Workspace |
| 28 | Do not leave out refused stamped authors | B15 |
| 29 | Key refused authors without the Agent ID | B17 |
| 30 | Take the next position from one scan instead of the merge | B19 |
| 31 | Replace `INDEXED BY …` by `NOT INDEXED` when the index is built | B20, no filter |
| 32 | Read `type=wake` through `events_by_agent` | B20, `type=wake` |
| 33 | Use the new SQL although an index is pending | B21 |
| 34 | Fall back to today's SQL when an index is too large | B22 |

## 6. Existing tests that would have to change

**Expectations: none.** No frozen file changes: among the `managed-*` files in `worker/test`, only `managed-registration.test.ts` existed at `0bfb31f`. These tests limited the design, and still hold:
- `managed-history.test.ts:141-148`: at least two `history.author` calls with `targetExecutionId`, `eventAt` and the agent as target. That is why one agent is still asked about that way. The stub's answer has no `runs`.
- `managed-history-selectors.test.ts:28-42`: three rows by one agent and the same kind of stub answer. Same reason.
- `managed-query.test.ts:393`: exactly one `history.author` call for one refused row.
- `managed-query.test.ts:376-387`: 503 at 10,001 returned rows and 200 at 10,000. The stub stays on today's SQL, so this still tests the limit.
- `managed-update-visibility.test.ts:1238-1254`: 8 or 10 checks for a page of stamped Updates.

**Three fixtures that do not describe the real state.** `CLAUDE.md` allows fixing such a fixture. No assertion is touched.

| Fixture | Change | Why |
|---|---|---|
| `worker/test/managed-helpers.ts:28`, `bareChannel` | Add `historyIndexes: { built: new Set(), tooLarge: new Set() }` | A Channel always has this field. Empty sets mean "pending", which is true for a Channel without storage |
| `worker/test/managed-update-visibility.test.ts:232-256`, `store` | Also write `actor_kind` and `actor_id` | The real `insert` always does (`channel.ts:6554-6570`) |
| `worker/test/managed-history-selectors.test.ts:223-231` | The same two columns | The same |

If any other existing test fails, stop and report it. Do not edit it.

## 7. Questions for Pranay

**None.** Every row keeps the rule it has under OD-2, OD-3, OD-10, OD-14 and OD-20, and nothing new is revealed. One check for many authors is already approved (OD-7).

**For the report, not a question:**
- An administrator sees lower counts in the audit log. A hidden earlier run was counted once per Event, and is now counted once per window.
- On a linked Channel whose index is too large, every page load may read the whole Events table. The free plan allows 5 million rows read a day for the account (`docs/adr/0040-ask-the-channel-a-read-only-mcp-connector.md:15`), so a load on a table of 100,000 Events is about 2% of it. The Channel answers nothing else while that query runs.

## 8. Files, records, and what was not verified

**Files.** Estimate: about 320 added source lines and 700 test lines.

| File | Change |
|---|---|
| `worker/src/managed-running-authors.ts` | New |
| `worker/src/managed-history.ts` | `managedEventWindow` |
| `worker/src/managed-update-sources.ts` | `refused()` |
| `worker/src/managed-query.ts` | `settle`; `runs` in the answer's type |
| `worker/src/channel.ts` | History constituent only |
| `worker/src/organization.ts` | `runs` in the type, `channelDecision` and `authorizeChannelRead`; `#admittedRuns` |
| Tests | Sections 5 and 6 |

**Two commits, half A first,** so that each can be reviewed in one sitting. Each half works alone.
- Half A: tests B1 to B11 and E1, mutations 1 to 19.
- Half B: tests B12 to B23, mutations 20 to 34, and the three fixtures.
- M1 can be measured after half A, the other cases after half B.

**Records**
- `P3_IMPLEMENTATION_NOTES.md`: a new section with the measured table, and what can still fail.
- `P3_QUERY_LAYER_DESIGN.md`, section 4 (line 164): the check of an author's Events may cover a range and several agents; the Organization returns the part of each range inside the agent's current run.
- `P3_QUERY_LAYER_DESIGN.md`, section 6 (line 186): a candidate is a row that the source returns. The source may leave out rows that stored facts alone hide from every reader. The limits, and what a limit failure reveals, are unchanged. The limit no longer bounds the rows SQLite reads.
- `P3_ROUTE_INVENTORY.md`: rows H02, O09 (the operation `history.runs`) and C22. No new route, frame or public method.
- `m1/STATUS.md`: the next slice, and under "Before any deployment": linking a Channel with more than 80,000 Events by agents (rows read and time, from M4).
- `m1/OVERSEER.md`: by the overseer.

**The same fault elsewhere, for a note.** Read in the code, not fixed here:

| Surface | Fault |
|---|---|
| An agent's own page | Reads every Update on the Channel to find that agent's last ones (`managed-summary.ts:36-50`). 503 past 10,000 Updates or memory notes when too few match |
| Librarian feed | The worst. Reads every Event from the start (`managed-librarian.ts:155`): 503 past 10,000 Events of any type. It also makes at least two checks for each Update or claim |
| `GET /api/agents` | Two checks per running agent, one after another, and cause 3. 404 with hundreds of agents; the Dashboard then shows an empty list |
| `GET /api/memory` | Two checks per running agent, one after another (`channel.ts:1925-1940`). It has no total deadline, so it gets slow rather than failing |
| Stream backlog and the connector (closed today) | Their Events part gets this fix. Their agents part still pins each agent early, so cause 3 remains. The live step must deal with it |

`history.runs` can serve these later.

**For the live step:** the Dashboard has no retry for a 404 caused by a policy change during a load. When a run ends, such a change comes just as open Dashboards are told to reconnect.

**Not verified**
- No test, timing or query was run. The numbers in 3.2 and 3.6 come from the old log and from reading.
- That SQLite accepts each `INDEXED BY` with these conditions, an alias, a list of agents and a joined stamp. B12, B13 and B20 show it.
- The time of a table walk, and of one scan of 1,024 stored runs (the critic extrapolated 8 to 9 ms). M1 and M4 show it.
- The global identity directory: each check by a Person asks it once (`auth.ts:155`). That is at most 14 calls in a row for a full page, where today it can be 2,006. How it behaves in production with many Dashboards loading at once is unknown.
- Production delays between a Channel, its Organization and the directory. The checks run one after another, so 14 delays must fit in 2,000 ms. Local times prove nothing about them.

## 9. Answers to the critic's findings

1. **Accepted.** An index that is too large now leads to the same conditions with `NOT INDEXED`; today's SQL stays only while an index is pending (3.3). The test is split into B21 and B22, with mutations 33 and 34, and M4 measures 100,000 and 300,000 Events. I compared other existing indexes: none covers `presence`, so one walk is the simplest. The cost is in 3.3, 3.6 and 7. Section 1 names the pending days and the very large tables. One correction: the wait ends only after a new day **and** a restart of the object, because managed reads never retry the build.
2. **Accepted, and the approach changed.** One check now covers all running agents, instead of an index on runs; the comparison is in 3.2. The supported number is every number a page can hold, so nothing is left above it. M1 uses 2,500 visible rows and 0, 500 and 1,024 stored runs, and 3.6 says what to do if a case is too slow. One addition: `execution.start` has no 1,024 limit in the code I read, so stored runs can exceed it, which is another reason not to depend on one scan per agent.
3. **Accepted.** B12 names a running agent as the author, and B20 names the authors of its rows. `type=wake` uses `events_wakes` (B20, mutation 32). M3 measures 50,000 `tool.call` rows, with a decided next step. Scan (b) stays on `events_by_agent`, because `presence` has no other index and the wakes then cost nothing extra.
4. **Accepted.** A running agent refused once is left out for the rest of the read (3.2, 3.3; B16, mutation 20). An agent with only earlier Events in a window is not treated as refused, because a forward read may reach its current run later (B5, mutation 19). Rows from before the run stay listed in 3.6.
5. **Accepted, with a correction.** Section 1 says it plainly. Every end of a run is a policy change (`organization.ts:953`). A start is one only through the Organization's API (`:627`) or when it replaces a run; registration on the Channel raises no revision (`:2605-3040`).
6. **Accepted.** Mutation 31 says `NOT INDEXED`. Line 164 of the design record is in section 8. The directory is under "Not verified"; the burst is gone, because a page now makes at most 14 checks.
7. **Accepted.** References corrected: `channel.ts:314`, `:342`, `managed-librarian.ts:155`.

**Found while revising:** the first version's mutations 16 and 17 (do not push `agent=` or `task=` into the SQL) would have survived. Their test used types that the type condition removes anyway. B13 now uses readable Updates.
