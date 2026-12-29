# Plan: the history page reads fewer rows (half C of the history page fix, OD-23)

Second version. Base: `a79f89b`. Halves A (`d16211b`) and B (`f899ebb`) are committed, not yet gated or security-reviewed. This plan adds to `m1/p3/B4A4A_3A_PLAN.md` and does not change it.

**In one paragraph.** Before half B, a read walked the Events table from its starting point and could look at no more than 10,000 rows. Half C walks those same 10,000 rows first, but takes along only the rows that half B's rules let through. Only a page that is still not full goes on with half B's SQL, from where the walk stopped. So every page that was a 200 before half B is finished inside the walk. That follows from the design, not only from the measured cases.

## 1. What a person or agent sees

- **Linked Channel:** the same pages, bytes, `cursor` and `more`. Small pages, and a `tail=1000` that worked before half B, are as fast as then.
- **Unlinked Channel:** nothing changes.
- **Why it is needed:** without it, `tail=1` on a busy Channel reads 24,000 to 50,000 rows, and the whole table if an index is too large. The account has 5 million a day (ADR 0040).

## 2. What the code does today

| Where | What |
|---|---|
| `worker/src/managed-history.ts:104-196` | `managedEventWindow`. Pending index: plain SQL (`:166-169`). Otherwise it looks for up to 1,000 visible rows (`:145-162`), however far away they are |
| `managed-history.ts:66-73` | Only an empty window counts as the end. So a page that cannot be filled runs the whole search **twice**: M2 reads 101,000 rows for 50,000 Updates |
| `managed-history.ts:191-194` | Without a filter there are two scans, each with the full `LIMIT`. The merge keeps `limit` rows and drops the rest |
| `worker/src/managed-query.ts:241-290` | The loop of windows. It stops at `exhausted` (`:284`). An empty window that is not the end is allowed and costs no check |
| `managed-query.ts:250-277` | `boundary()` runs at least three times for each returned row, and each reads the revision floor. So a hidden row returned by the old SQL cost about 4 rows read: 40,040 for 10,000 |
| `worker/src/channel.ts:1595-1607` | The only caller, and a comment that becomes false (section 9) |

**One sentence in the notes is not exact.** They say the scan of `events_by_agent` always reads all Events of every running agent. The logs show less: M3 "calls older" with `tail=1` reads 24,174 rows, not 52,500. My explanation is that SQLite stops an agent's scan once 1,000 better rows are found. When there are fewer than 1,000 visible rows, it does read everything.

## 3. The design

**Files:** `worker/src/managed-history.ts` (about 50 lines), and in `channel.ts` one line, `page: query.limit`, and one comment. The executor, the Organization, routes, frames and indexes do not change.

### 3.1 The near walk

As long as fewer than 10,000 rows have been walked in this read, a window comes from this statement:

```sql
SELECT e.*, (<request's filter> AND <half B's visibility conditions>) AS shown
FROM events AS e <source> LEFT JOIN managed_update_sources AS s
  ON s.event = CASE e.type WHEN 'update' THEN e.id END
WHERE <the index's own terms> AND e.seq < ?6 ORDER BY e.seq DESC LIMIT ?7
```

- **`shown` is a column, not a condition.** So `LIMIT` bounds the rows walked, and the last row says where the walk stopped. Only rows with `shown = 1` go to the executor; NULL counts as hidden.
- **The conditions are the same strings** (`RUNNING`, `ADMITTED`, `update`, `other`) that half B's SQL uses. The join is left out if there is no stamp table. The `CASE` avoids looking up a stamp for other types.

| Request | Source of the walk | Terms in `WHERE` |
|---|---|---|
| No filter, or the needed index is too large | `NOT INDEXED` | only `seq` |
| `type=wake` | `INDEXED BY events_wakes` | `e.type = 'wake'` |
| `agent=`, with or without `task=` | `INDEXED BY events_by_agent` | the actor; `task` only in `shown` |
| `task=` | `INDEXED BY events_by_task` | the Task, not `verdict` |

A filtered walk passes only entries of its own index. Those are a subset of the table rows the old read passed, so it is never longer.

### 3.2 One window, several slices

`returned` is the number of rows this read has given to the executor so far, whether or not the projection kept them. **`wanted`** is `page - returned` while that is above 0. After that it is `returned`: as many again as all earlier windows brought in vain. It is at most `limit`.

One call of `readWindow` runs without an `await`:

1. Read a slice of `min(limit - held, rows left of the 10,000)`. The first is normally 1,000.
2. Keep the rows with `shown = 1`, and set the position to the last row **walked**.
3. Go on while all four hold: the slice was full, the 10,000 are not used up, `held < wanted`, and there is room for at least 500 more.
4. Return `{ rows, nextInternal: <last row walked>, exhausted: <the last slice was short> }`.

- **A slice is short** when it returned fewer rows than **its own** `LIMIT`, which is often below 1,000.
- A window never holds more than `limit` rows.
- The floor of 500 prevents thousands of tiny statements when 999 rows are held.
- Joining slices keeps the number of Organization checks low (3.5).

### 3.3 The far search

When the 10,000 are used up, the next window uses half B's statements unchanged, from where the walk stopped. One thing is new, the end:

- **`exhausted` is true if all scans together returned fewer than `limit` rows.** Then no scan reached its `LIMIT` and the merge cut nothing off. "Every scan was short" is not enough: 467 and 933 rows are both short, but the merge drops 400 of them.
- After the cut, this is the same as "the window holds fewer than `limit` rows". A full window is never the end.
- So a page that cannot be filled needs no second full search.

**Other ways to report a wrong end or position, checked in the code:**

| Case | Result |
|---|---|
| A slice limited by the rows held, or by the rest of the 10,000 | Compared with its own `LIMIT`, so a full small slice is not the end (mutation 53) |
| The 10,000 end exactly with the table | Not reported as the end. The far search finds nothing and reports it |
| An empty window that is not the end | `nextInternal` is the last row walked, so it always moves on; `managed-query.ts:286` would refuse a position that does not |
| An Event stored during a forward read | It has a higher `seq` than the cursor and comes with the next read. `seq` is `AUTOINCREMENT` (`channel.ts:272`) |
| No stamp table and no running agent | An end, as in half B: no row can be visible |
| Pending index | Keeps half B's rule: only an empty window is the end |

### 3.4 The states of the indexes

| State | Behaviour |
|---|---|
| Pending | Unchanged: plain SQL and its limit. It reads what it read before half B, and is still a 503 past 10,000 |
| Too large | Near walk over the table, then half B's `NOT INDEXED` statement. Small pages no longer read the whole table |
| Built | As above |

### 3.5 Why the goal is met

**1. Pages that were a 200 before half B.** They ended within 10,000 table rows. The walk passes the same rows in the same order.

- **Rows:** normally at most 999 beyond the row that fills the page. If earlier windows brought rows that the projection dropped, the walk may go on longer, but never past the 10,000.
- **Windows: never more than before half B,** so at most ten. Each starts with a slice of 1,000 rows, or with the rest of the 10,000.
- **After a window that leaves the page unfilled,** the next ends early only if it alone brings as many rows as all before it, or more than 500. With `tail=1` and one dropped row in each 1,000 Events, that is four windows instead of ten. Only a page that meets over 500 dropped rows, in a growing pattern, can still need all ten.
- **Checks: normally fewer, but not strictly never more.** A window asks at most two questions, as before: one about the authors of stamped Updates and one about running agents. `task.read` is asked once in a read. Windows now have other edges, so one window may mix both kinds where two old ones held one kind each. That can add at most about ten checks to a page.
- As before, a page whose checks take more than 2,000 ms in all is a 404.

**2. Pages that half B turned into a 200.** The limit of 10,000 counts only rows that half B would return too. Hidden rows of the walk are not counted, unlike in the builder's variant.

- **One exception:** a page that meets authors whom only the Organization refuses (revoked, or a grant that ran out). Such an author is left out after the window in which they are first met. Windows now end elsewhere, so up to 999 more rows of each such author may be counted.
- **To become a 503, the page must meet at least 9,000 rows that the SQL lets through and that are then dropped:** by the Organization (refused authors, rows from an agent's earlier run), or by the Channel's own JavaScript (unstamped Updates addressed to particular agents, stamps whose kind does not fit the Event, unreadable times). The opposite, a 503 that becomes a 200, is possible in the same way.
- **Checks compared with half B:** a page that needs both parts may have two more windows with rows, so up to four more checks. If its near rows are dropped, there may be more: three more windows in the even case above, and never more than ten near windows.
- No other page becomes an error through the limits.

**3. Rules and limits:** unchanged. The projection and the release checks still decide about every row.

**4. Pages that need the far search:** at most 10,000 more rows. Where the far search would have passed those rows anyway (M2, M3, M4), there are almost none.

### 3.6 Why not the other ideas

| Idea | Why not |
|---|---|
| Plain SQL for the first window or first few | Hidden rows count toward the 10,000, so pages near the limit become a 503. Each such window costs about 4,000 rows and 14 ms |
| Switch when few rows are visible | It cannot know what lies ahead. M3 "between", `after=0&limit=1`, was a 200 after five hidden windows. Switching early reads about 44,000 rows |
| Ask the new SQL for the remaining rows only | Helps only when enough visible rows are near, and the walk already covers that |
| A limit for each running agent | One statement per agent, up to 1,000. SQLite already stops early |
| Keep unused rows for the next window | They may belong to somebody refused meanwhile. After the walk, a second far window is rare |
| Walk to the end in slices | 1,000 statements for 1,000,000 Events, with every row passed to JavaScript |
| `wanted` jumps to 1,000 after the first unfilled window | Fewer checks, but every such page walks all 10,000 rows |

### 3.7 Authority and failures

No new decision. `channel.history.read`, `channel.update.read` and `agent.view` come before any Event is read. Then `history.authors`, `history.runs` or `history.author`, and `history.task`, each through `decide()`, and again at release. A denial, a revocation, a relink or an outage gives the same answer as in section 3.5 of the first plan. A retry starts a new walk.

### 3.8 The live step (`B4A4A_3B_PLAN.md`)

- **Rows of a flush:** all Events after the cursor, of any type, normally a handful, and at most 10,000 before the indexes are used.
- **A fault that 3B's sixth version has with half B:** step 7 of 4.3 moves the cursor "to the newest `seq` read in step 2". The SQL no longer returns hidden rows, so the cursor would stay in front of them, and every flush would read them again.
- **What 3B must do** (its seventh version is being written with exactly this):
  1. Step 2 passes `page: 1000`, and empty lists for the refused, because sockets share a window.
  2. Step 2 reads `max(seq)` in the same synchronous turn, before the window.
  3. Step 7, for each socket:

| What happened | Cursor |
|---|---|
| A row waits for the Organization's clock, or a send failed | Stays in front of that row |
| Everything was sent or is hidden from this recipient, and the window is not exhausted | `nextInternal`, and flush again without a new mark |
| The same, and the window is exhausted | That `max(seq)` |

- **The cursor also moves when no question was asked:** a flush with only hidden Events returns no row.
- Test K3 (5,000 hidden rows) then also covers this. Nothing else in 3B depends on half C.

## 4. Denied cases

Unchanged; B23 checks them. An outsider gets 404 `{"ok":false,"reason":"resource_denied"}` on a quiet and on a busy Channel, and no Event is read. A reader without `task.read` who uses `task=`, and `agent=` of a hidden agent, get the same empty page.

## 5. Rows and time

"Before" is `d16211b` and "now" is `f899ebb`, both measured. **"After" is calculated, not measured.** Each cell: rows read / median ms.

| Case | Before | Now | After |
|---|---|---|---|
| **M1** `tail=1000`, 1 to 1,000 agents | 51 to 119 ms | 51 to 126 ms | as before |
| **M2** `tail=1000` | 503 (40,300) | 101,000 / 43.5 | 51,000 / about 40 |
| M2 `after=0` | 503 | 51,000 / 20 | 51,000 / about 30 |
| M2 `tail=1` | 1,050 / 11 | 50,500 / 22.5 | 1,400 / 11 |
| **M3** older, `tail=1000` | 8,200 / 50.5 | 65,800 / 101 | 8,900 / 51 |
| M3 older, `tail=1` | 1,100 / 12 | 24,200 / 30 | 1,450 / 12 |
| M3 older, `after=0&limit=1` | 503 | 54,200 / 57 | 54,000 / about 65 |
| M3 newer, `tail=1000` | 503 | 63,300 / 100 | 63,000 / about 105 |
| M3 newer, `tail=1` | 503 | 54,200 / 59 | 54,000 / about 65 |
| M3 newer, `after=0` | 6,100 / 31 | 29,200 / 51 | 6,500 / 31 |
| M3 between, `tail=1000` | 503 | 81,500 / 113 | 51,000 / about 95 |
| M3 between, `after=0&limit=1` | 21,100 / 82 | 43,900 / 51 | 6,500 / about 18 |
| M3 between, `tail=1` | 1,100 / 11 | 40,200 / 47.5 | 1,450 / 11 |
| **M4** `tail=1000`; 100,000, 300,000, 1,000,000 | 503 | 101,000, 301,000, 1,001,000 / 24, 45, 118 | the same rows / about 10 ms more |
| M4 `agent=` | 503 | 100,600 … / 20.5 … | the same rows / about 10 ms more |
| M4 `tail=1`, any size | 1,100 / 10 | 100,500 … 1,000,500 / 19.5 … 114 | 1,450 / 11 |
| M4 `tail=50` | 503 | 100,800 … / 22.5 … | the same rows / about 10 ms more |
| **M5 (new)** 2,500 stamped Updates by 20 agents | not measured | not measured | one more stamp lookup for each Update walked |
| **M6 (new)** 50,000 calls by ended agents, newer than 100 visible rows, `tail=1000` | 503 | about 1,500 | about 11,500 / 10 to 15 ms more |

- The roughly 350 extra rows on small pages are the lookups of tables and running agents, once for each window.
- **M6 is the price of the guarantee:** a page that half B made cheap reads up to 10,000 rows more. Before half B it was a 503 that read 40,000.
- **What stays expensive:** a page that the nearest 10,000 Events cannot fill, behind many calls by agents that still run: about 50,000 to 65,000 rows for each load. No index finds presence Events by type, so any read must pass those calls.

## 6. Tests

All in `worker/test/managed-history-busy.test.ts`. `metered` also returns the rows read by each statement. "Near statements" are those with `AS shown`.

**Changed (all written in this slice)**

| Test | Change | Why |
|---|---|---|
| `MANY` | 10,500 becomes 20,500, titles too | The walk alone takes 10,000. Now each part meets more than 10,000 hidden rows, so a fault in either one gives the 503 |
| B20, no filter | **Checked:** fewer than 1,000 rows in all past 10,500 foreign Events. **Will check:** past 20,500, at most 10,100 rows from the near statements, and fewer than 1,000 from everything else | **The total bound gets looser, from fewer than 1,000 rows to about 11,000. This is the price of the near walk.** The indexed part keeps its bound. The margin of 100 is there because a stamp lookup counts too. The overseer accepted it in these words (`m1/OVERSEER.md`) |
| B20, `type=wake` | Only `MANY`; still fewer than 1,000 in all | Stricter |
| B13 | `agent=`, `task=` and `type=wake` also with **their own index too large**. For `type=wake` the other agent's `MANY` rows are then presence Events, so that ignoring `wake` in either form is seen. And `agent=&task=7` past `MANY` readable Updates by the same agent about Task 8 | Addition |
| B18 | Also with 10,000 calls by the running agent and 10,000 wakes by the ended one, all with Task 7, at both ends. The bytes must equal those of the quiet Channel, so near and far must agree | Addition |
| B19 | Three more cases for pages of 1,000. (a) 9,000 and (b) 10,000 foreign Events at both ends of 2,400 alternating rows: the switch falls inside and in front of them. (c) 10,000 at both ends of **1,400** alternating rows: the two scans return 467 and 933 | Addition |

**New**

| | Test |
|---|---|
| B24 | Reads only the nearest rows for a page that they fill, counted over statements on `events`. Visible rows are wakes by running agents, so no stamp lookup counts. **(a)** 100 visible rows in front of `MANY` calls by the same running agent: at most 1,100 for `tail=1`, `20` and `50`. **(b)** 2,500 visible rows in front of `MANY` calls, both by the same 20 agents in turn: at most 2,200 for `tail=1000`. **(c)** 5,500 calls, then 100 visible rows, then `MANY` calls, all by one running agent: at most 6,100 for `after=0&limit=1` |
| B25 | The bound of 1,100 for `tail=1`, each with 100 visible rows in front of `MANY` hidden ones in the same index: `agent=` and `task=` (calls), `type=wake` (wakes of an ended agent), and no filter with `events_by_agent` too large (calls) |
| B26 | Fills a page from slices of any density. 1 in 30, 3 in 10, 1 in 2 and 9 in 10 visible give exactly the expected rows. **Uneven:** 1 visible row, 999 hidden, then 1,100 visible: `tail=1000` gives exactly the newest 1,000. 300 visible among 9,000 (1 in 30) cost one question and one at release. 999 visible in front of 5,000 hidden take at most 12 statements on `events` |
| B27 | Searches the index once when the page cannot be filled: one statement with `events_said` past `MANY` old Updates |
| B28 | Asks more widely after rows that nobody sees. The newest 10,000 Events are ten blocks of 1,000 calls, each with one wake from the agent's earlier run in its middle. Behind them are two readable stamped Updates. `tail=1` gives the newer one and `more: true`, with exactly four `history.author` questions |

B28 counted by hand: the windows walk 1,999, 1,999, 3,994 and 2,008 rows, with 2, 2, 4 and 2 wakes. The fifth window is the far search.

**Mutations.** Each alone, in a scratch copy, beside an unmutated control. I followed each through its named test's data by reading; none was run.

| # | Break | Must fail |
|---|---|---|
| 35 | No near walk | B24 (a), `tail=1` |
| 36 | Near walk of 1,000 rows only | B24 (c) |
| 37 | Only the first window is near | B24 (b) |
| 38 | Near walk without its end at 10,000 | B20, no filter |
| 39 | A filtered request walks the table although its index is built | B20, `type=wake` |
| 40 | Next position is the last row returned, not walked | B14, `agent=` of the ended agent (nothing returned: 503 instead of an empty page), and B19 (b) |
| 41 | The end of the near walk counts as the end of the history | B12 |
| 42 | One slice for each window | B26, 1 in 30 (number of questions) |
| 43 | Every slice is 1,000 rows, whatever is held | B26, uneven (1,001 rows in a window: 503) |
| 44 | No floor of 500 | B26, 999 visible |
| 45 | The near walk returns hidden rows too | B12 |
| 46 | `shown` ignores the request's filter | B13, `agent=&task=7` |
| 47 | `wanted` is always 1,000 | B24 (a), `tail=1` |
| 48 | Near walk although an index is pending | B21 |
| 49 | The far search ends when **one** scan is short | B19 (b) |
| 50 | The far search needs an empty window to end | B27 |
| 51 | The far search ends when **every** scan is short, without looking at the sum | B19 (c): the first page has 750 rows |
| 52 | `wanted` does not grow: 1 once the page's number was returned | B28: nine questions instead of four |
| 53 | A slice is compared with 1,000 instead of its own `LIMIT` | B26, 1 in 30: the walk ends after the second slice |

**Mutations of half B to run again:** 18 to 34, 21b, 33b, and y1 to y5. Conditions now stand in two places, so **20 to 28, 21b, y2, y4 and y5 run twice: broken only in the near walk, and only in the far search.** The named tests stay, with these exceptions:

| # | Now | Why |
|---|---|---|
| 22, 23, 24, both parts | B13 with the index too large | With the index built, the walk of `agent=`, `task=` or `type=wake` ends after a few rows, and the far search never runs |
| 30 | B19 (b) | Only the far search merges, and the older B19 cases now end inside the walk |
| y2, far search | B18 with the 10,000 | The small Channel ends inside the walk |
| y4, both parts | B14, other Workspace | Its author is running, which B15's is not |

For the others the far search still meets about 10,500 hidden rows, more than the executor accepts, so the 503 shows the fault.

**Measurements.** M1 to M6 and the small pages, on `d16211b`, `f899ebb` and the new code in turn, two runs each, five reads by a Person and five by an agent. **The builder stops and reports if:**
- a page that was a 200 on `d16211b` reads more than 1.5 times as many rows **and** over 2,000 more;
- **in both runs, not only in one,** the median of such a page is more than 5 ms and more than 10% slower than on `d16211b`, or the median of any other page is over 25 ms slower than on `f899ebb`. Half B's noise was up to 17 ms at 1,000 agents;
- a page that is a 200 on `f899ebb` is not a 200;
- any other page reads over 11,000 rows more than on `f899ebb`;
- `rowsRead` shows that the near statement passes more table rows than its `LIMIT`;
- a test comes near its timeout because of the larger tables. No timeout is raised.

## 7. Existing tests that would have to change

**None** outside `managed-history-busy.test.ts`, and no frozen file. That file was written in halves A and B. The only looser expectation is B20's total without a filter (section 6). **No owner decision names it;** the overseer accepted it, so it belongs in the report to Pranay.

The stub tests use a Channel whose indexes are pending, and that path does not change. If another test fails, stop and report it.

## 8. Questions for Pranay

**None.** No access, scope or limit changes.

For the report:
- B20's looser total, as in section 6;
- the exception in 3.5;
- a busy Channel's page may still cost about 60,000 rows for each load. A new index for wakes and presence Events would solve that. It costs writes and changes a frozen test's count, so it is not part of this step.

## 9. Records

**Texts in the code and design that become false:**
- **`worker/src/channel.ts:1595`,** "Explicit exhaustion uses an empty SQL window, never a short window": say that the source reports its end itself, when its own query found fewer rows than it asked for.
- **`managed-history.ts:70`:** the comment now holds only for a pending index. The comment above `managedEventWindow` describes both parts.
- **`P3_QUERY_LAYER_DESIGN.md:92`,** "explicit; short window alone is insufficient": the executor never concludes an end from a short window; only the source may report one.

**Other records:**
- **`P3_QUERY_LAYER_DESIGN.md`, section 6:** a window may be made of several slices, and its next position may be a hidden row, which never leaves the executor. A source may report its end when all its scans together returned fewer rows than the window may hold.
- **`P3_IMPLEMENTATION_NOTES.md`:** a part "Half C" with the measured table, the exception, the bounds in 3.5, B20 and M6. In half B, correct the sentence about `events_by_agent`, "Small pages read more rows" and "Cost".
- **`P3_ROUTE_INVENTORY.md`:** no new route, frame or method. H02 stays true; run the inventory tests.
- **`m1/STATUS.md`, item 2:** replace "every load of the history may read the whole table" by: only a load that the nearest 10,000 Events cannot fill does. Keep the numbers for 100,000 and 300,000 Events, newly measured. Add the 50,000 to 65,000 rows for each load on a Channel with many calls by running agents.
- **`B4A4A_3B_PLAN.md`:** its seventh version takes in 3.8. The builder of half C does not touch it.
- **`m1/OVERSEER.md`:** by the overseer. The gate and the security review then cover A, B and C together.

## 10. Not verified

- I ran nothing. All "after" numbers are calculated from the logs, and the mutations were followed by reading only.
- That SQLite walks the near statement in `seq` order without sorting, uses the stamp table's index with the `CASE`, and counts `rowsRead` as assumed, the list of running agents included. B24 and the measurements show it.
- How many rows a stamp lookup counts for. No earlier measurement had stamped Updates, which is why M5 is new.
- How long an Organization check takes in production, and so what the extra checks in 3.5 cost there.
- How often real linked Channels have a page that the nearest 10,000 Events cannot fill.
- 3B's seventh version: I saw only the sixth in the tree.

## 11. Answers to the critic

1. **Accepted.** The end is now the sum of all scans (3.3), with B19 (c) and mutation 51. The search for similar faults is the table in 3.3. It led to one more rule, that a slice is compared with its own `LIMIT`, and to mutation 53.
2. **Accepted.** 3.8 has the three cases, and says that the cursor also moves when nothing was asked.
3. **Accepted.** `wanted` doubles through `returned` (3.2). 3.5 states the bounds: never more windows than before half B, but possibly up to about ten more checks. The growth has a price, also in 3.5: after dropped rows the walk may pass the row that fills the page by more than 999. B28 and mutation 52 are new.
4. **Accepted.** B26 has the uneven case, and mutation 43 names it.
5. **Accepted.** In B12 the far search simply finds the rows again. Mutation 40 now names B14 and B19 (b).
6. **Accepted.** B24 states its data in three parts. The bound in (b) is 2,200, because 20 agents may add a few rows to each statement.
7. **Accepted.** Section 6 says it plainly, with 10,100 for the walk. Section 7 adds that no owner decision names it.
8. **Accepted.** The exception in 3.5 now names the rows that the JavaScript drops, and rows from earlier runs.
9. **Accepted.** Both texts are in section 9, with a third at `managed-history.ts:70`.
10. **Accepted.** The time rule must hold in both runs.

**Found while checking the mutations:** three more would have survived or were caught only by accident. In the far search, 23 in B12 finds only rows about Task 7 anyway, and 24 is seen in B13 only with the right kind of row, so B13 now covers 22 to 24 with the index too large. Mutation 30 needs a page that reaches the far search. All are in section 6.
