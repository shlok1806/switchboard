# B4a-4a part 3, the live step: live Events, backlog and the Dashboard on linked Channels

Third version. Read against product code at `7413e81` (the product is the same as at `d487851`; only stream test fixtures changed). Nothing was run: no test, build or measurement. Paths are relative to `/Users/pranayskarpuram/code/switchboard-p3`.

**Base.** This is "Part 3" of `m1/p3/B4A4A_PLAN.md` (approved, OD-7), brought up to date for part 2, Update visibility and the first step of part 3 (`m1/p3/B4A4A_3A_PLAN.md`, called "3A"). Two slices are assumed built: 3A, and slice 3b, the GitHub comment without Update text (OD-24, OD-25).

**References that 3A will move.** Find these by name:
- `channel.ts`: everything after about line 1549.
- `organization.ts`: everything after about line 1959.
- `managed-query.ts`, `managed-history.ts`, `managed-update-sources.ts`: throughout.

**Words used here**
- **Stamped Update:** has a verified author in `managed_update_sources`.
- **Unstamped row:** a wake, a presence Event, or an old Update. It is visible only while its agent's current run is active.
- **Pump:** the one sender loop of a linked Channel.
- **Probe:** the Dashboard's small HTTP read that asks "may I still read this Channel?".
- **Refresh:** the Dashboard reading the Channel again, without a word, after a reconnect.

Pranay has answered both questions (section 9). No build waits for an answer.

---

## 1. What people and agents see

**Linked Channel**

| Who | Now | After |
|---|---|---|
| Person with the Organization sign-in | The Dashboard loads once, stays "reconnecting", never updates. A Person's Update is by "undefined". Every agent looks like "mine" | Updates, agents, presence and Tasks arrive live, normally within about a second. Reconnects by itself |
| Any reader of a Person's Update | "undefined" in two places | A login where the Workspace page already gives it to that reader, otherwise `Person 1a2b3c4d` |
| Any reader, top bar | Nobody else is listed | The same. No other Person's time or time zone is shown anywhere, because the Channel does not know it |
| Any reader, Person filter in Activity | Only an entry without a name | The reader, and the Persons who wrote an Update on the page. Never the list of members |
| Reader without `task.read` | Updates without Task numbers | The same live. No `task` frame, and nothing marks that a number was left out |
| Viewer who is removed | Nothing live to stop | Live traffic stops at once when the push lands, and within 2 s if it is lost. Their page is emptied about 10 s later and says they no longer have access, also if they were removed while the page was reloading |
| Agent whose grant has the reading rights and `channel.subscribe` | Socket gives only answers to its own frames | Also gets live Events, agents and Tasks, each by its own rights. **It is not sent the list of agents.** Part 4 must read that over HTTP (OD-27 (a); Pranay has been told) |
| Agent without the reading rights | Same | Nothing new, not even its own Updates (OD-21) |
| Person on the Workspace page who may read the Channel | Sees the Channel's name | The name is a link to `/<owner>/<repo>` |
| Organization admin who is not in the Workspace | Sees the name | The same, without a link |
| Person on `/<owner>/<repo>` without an Organization sign-in | Cannot get in from there | The same. They sign in at `/#/org` and follow that link |
| Someone about to revoke an agent for good | Not told that its Updates disappear | Told in the dialog |

**Unlinked Channel:** nothing changes: server, frames, stream, Dashboard and sign-in page.

**Limits to tell Pranay**
- Every policy change closes every socket of every linked Channel in the Organization. The end of an agent run is such a change. Dashboards show "reconnecting" for about a second.
- After a reconnect, the list of agents can be up to about 10 s old (OD-27 (a)). If that read itself fails, the list stays old until one succeeds.
- An agent's state can lag when more than 100 agents and Tasks change within the same 10 s: each further 100 wait 10 s more. Real changes go before mere signs of life.
- When an agent registers, its card appears at once. Its line in Activity comes with the refresh, **and a refresh follows only a reconnect**. Registering causes no reconnect, so without one the line comes when the person loads the page again (OD-27 (d)).
- One browser holds one session. Signing in at `/#/org` replaces the sign-in for unlinked Channels, and the reverse. That is so today.
- A GitHub comment that already quotes an Update keeps the quote until that comment is next edited (OD-24).
- `GET /api/agents` still makes two checks per agent and can answer 404 with very many. The agent list is then empty, as at a load today, and heartbeats fill it again.
- If names cannot be loaded, the reader is `Person 1a2b3c4d` to their own page, while a Claim still holds their login. Their own Claim then looks like somebody else's (`dashboard/src/lib/state.ts:40`), until names load.

---

## 2. What the code does today

**Channel (`worker/src/channel.ts`)**
- `broadcast()` (6619) sends nothing on a linked Channel, because `send()` (6607) refuses. Broadcasts wait for the commit during a registration (6620).
- `insert()` (6525) stores an Event and broadcasts at 6574. `#postUpdate` writes the stamp **after** that broadcast, in the same transaction.
- `#admitManagedStream` (5597) checks `after` and ignores it. A refusal is a 404 before the upgrade (5638), so the browser's socket never opens. The attachment holds exactly `managedLease`, `managedSubject`, `managedChannel`.
- `#sendManaged` (6175) is the only way to send on a linked socket. It checks lease, floor, `until` and `recipient()`, then sends, with no `await`.
- `#answerFrame` (6153) gives it a `recipient()` that reads `#socketExecution(ws)` (5976) again and compares it with `sameSender` (6733).
- `queueManagedEnd` (4186) sets `active=0` in the Channel **before** the Organization raises any revision. For a moment only the Channel's table knows that a run is over.
- `invalidateManagedPolicy` (1275) raises the floor and closes **every** socket with 4403, also one admitted under that very revision (5.3). `#renewManagedLeases` is at 1184, `#reclaimManaged` at 1241.
- The managed heartbeat (about 2961) updates `agents` with SQL and broadcasts nothing.
- A registration sets `active=1` only at 3983, after its Events and `agent` broadcast were released.
- `GET /api/tasks` and `/api/tasks/:n` (2036) return the Task as stored, with the login of a Person who holds the Claim.
- `GET /api/relay` (1894) needs only `workspace.read` and returns fixed settings.
- `GET /api/hosts` (1886) returns only `id`, `person`, `name` and `live`.

**Organization (`worker/src/organization.ts`)**
- `channelDecision` (1959) is synchronous and answers for at most 2,000 ms.
- `#admittedAuthors` (2278) does not depend on the reader, apart from an agent's own page.
- `#verifyCredentialReference` (989) has one `await`, a call back to the Channel. Everything after it is synchronous.
- `decide()` does not look at the target for the four reading rights.
- For a Person, all reading rights come together with the role (`principals.ts:13-36`, `humanActions` at `:38`). `workspace.read` without the others does not exist.
- `workspace()` (4140) writes a denied `workspace_denied` row for a reader who is not in the Workspace. The Workspace list calls it for **every** Workspace of the Organization (4225), and so does the Workspace page's roster (712).
- `audit()` (3380) merges equal denials within a minute into one row with a count.

**Dashboard**
- With an Organization session, join, Events, persons, agents and relay answer. Accounts is 404 and Tasks may be 503; both fall back to empty.
- `join` returns `{ person: { personId } }`, so `me` is `undefined` (`dashboard/src/data/http.ts:190`). `agent.person` is also `undefined`, so every agent is "mine".
- `GET /api/persons` returns every member as `{ personId }`, without a time zone. `withMe` (`http.ts:656`) compares undefined names and so keeps only the reader. The top bar shows a clock for each Person other than `me` (`nav.tsx:373-388`), and `clock` falls back to the reader's own time (`:358`).
- `cursor` is an encrypted text or `null`, and is sent as `after`. Admission answers 404, so the stream never opens.
- `onclose` (`http.ts`, `subscribe`) only tries again, for ever. Nothing asks whether the reader still has access.
- On `reload` the store closes the stream, then calls `snapshot()`. A refusal is retried for ever and the page stays (`store.tsx`, `reload`, `load`).
- `useScopedHistory`, `useEventsById` and `useEventDetail` (`dashboard/src/data/history.ts`) keep rows of their own, outside the store. The first reads again only when `loads` changes.
- A failed first load ends on the error page (`store.tsx:141`), titled "Could not reach the Channel" (`App.tsx:76`).
- The Workspace page prints the Channel's name as plain text (`dashboard/src/org/workspace.tsx:90`).

**Where documents disagree with the code**
- `STATUS.md` says Update visibility is next and not approved. It is built.
- The B4a-2 notes say the Dashboard "shows live". It does not.
- `OVERSEER.md` says `POST /api/persons`. It is `GET`.

---

## 3. Differences from the approved Part 3, and additions

| Approved | Now | Ruling or reason |
|---|---|---|
| Events with a `to` are denied | Only for unstamped rows | OD-13: "readable by everyone allowed to read Updates there" |
| "an author whose execution ended" is denied | Only for unstamped rows; an agent revoked for good stays hidden | OD-3: "An agent's Updates stay readable after its execution ends"; OD-11 |
| `event` is `managedStoredEvent` | `safeUpdate` for stamped Updates, `managedStoredEvent` for the rest | OD-2, OD-3; OD-18: "The server gives only the Person ID" |
| Task number not mentioned | Decided for each recipient | OD-20: "Only readers who may read Tasks see which Task an Update is about" |
| `person` filled "from the agent ID" | From `ownerPersonId`, by the Workspace page's rule | OD-18: "a GitHub login only where the Workspace page already gives it to that reader" |
| "Above 2,000 pairs, it splits into more calls" | At most 250 recipients a call, each with at most five `decide()` answers: 1,250 | Inside the approved number. Author and run facts do not depend on the reader, so they are shared |
| Heartbeats mark the agent | The same. If presence did not change, at most one frame per 15 s | Heartbeats come every 30 s, so nobody sees a difference |
| `decide()` for every recipient | The same, fresh. The identity directory is asked only at lease renewal, at most 5 s apart | `STATUS.md`, decision 3: "membership and association are still re-checked at every renewal" |
| "the roster is sent on each connection"; Dashboard refetches it after a reconnect | Not sent. The Dashboard reads the list again within about 10 s of every reconnect, and the whole page at most every 15 s | OD-27 (a). The rest of the page must be read too, because rows go when OD-11 or OD-20 hides them, and names when OD-18 no longer gives them |
| Recipient denials audited "one per minute as today" | One row for each connection and refused kind | OD-27 (b) |
| Over the output budget: "one `reload`" | Only Events cause it. Agents and Tasks have a budget of their own and wait | OD-27 (c) |
| Presence arrives live | One presence row, written while an agent registers, does not | OD-27 (d) |

**Additions that the approved Part 3 does not name**

| Addition | Reason |
|---|---|
| The Workspace page's Channel name becomes a link | Pranay asked for exact steps to see live updates on their Mac. Without it, a Person who signed in at `/#/org` has no way to the Channel but typing its address. The page already shows the name |
| A local demo script | The same request. The Dashboard has no screen to link a repo or accept an invitation |
| A removed viewer's page is emptied | Approved, answer 5: "A removed viewer is cut off". It only takes away |
| A 404 during a load is tried again | `OVERSEER.md`, "For the live step". The rights are asked afresh each time |
| Two sentences in the "Revoke for good" dialog | OD-11: "everything the agent wrote is then hidden from everyone". Text only |

**Dropped:** the sign-in button on a Channel's page. SPEC invariant 1: "Unlinked legacy Channels retain their existing access semantics in this milestone; do not silently change them."

---

## 4. Server design

### 4.1 Which decision authorizes each frame

Every right is a fresh `decide()` for **that recipient**, in one Organization step.

| Frame | Recipient needs | Also | Same value as |
|---|---|---|---|
| `event`, stamped Update | `channel.subscribe`, `channel.history.read`, `channel.update.read`, `agent.view` | Stamp is of the bound Workspace; author passes `#admittedAuthors` | `GET /api/events` |
| `event`, unstamped row | The same four | Run passes `#admittedRuns`; Event lies in the returned range; association active with the same execution at send | `GET /api/events` |
| `task` on an `event` | Also `task.read` | None | `GET /api/events` |
| `agent` | `channel.subscribe`, `agent.view` | Run passes `#admittedRuns`; association as above; not gone | `GET /api/agents` |
| `task` (build 2b) | `channel.subscribe`, `task.read` | None | `GET /api/tasks/:n`, the claimer's login included (OD-26) |
| `reload` | The four of `event` | More than 100 **visible** Events wait, or the Events' own budget is used up | No content |

For **every** frame to an agent's socket, that agent's own run must still be active in the Channel at the moment of sending.

A stamped Update never falls back to the unstamped rule. Everything else stays closed: `person`, `account`, `verdict`, `session.end`, Local Events, Relay, Directives, interrupts, private reads, terminal and Host.

### 4.2 Organization: `authorizeStreamFlush` (new public method, row O23)

```ts
authorizeStreamFlush(input: {
  resource: PolicyResource;          // operation "stream.flush", targetId "stream"
  generation: number;
  requestId: string;
  recipients: { subject: LeaseSubject; events: boolean; agents: boolean; tasks: boolean }[];
  authors: UpdateAuthor[];
  runs: RunEvents[];                 // 3A's type
}): NativeResult<{
  recipients: ({ deadline: number; events: boolean; agents: boolean; tasks: boolean } | null)[];
  authors: number[];                 // admitted positions
  runs: { position: number; from: number; until: number; deadline: number; target: TargetIdentity }[];
}>
```

- **Fully synchronous**, so all answers belong to one `policyRevision`. State is loaded once.
- **Validation:** exact operation and target; 1 to 250 recipients, each passing `leaseSubject`, and two may be the same subject (two tabs); 0 to 1,000 authors and 0 to 1,000 runs, by the validators of slice 3 and 3A. Otherwise 403 `invalid_flush`, revision 0, no facts.
- **Binding:** `channelLinked`, as in every other decision.
- **A recipient:** `channel.subscribe` first. If refused, `null`. Then only the kinds asked for.
- **A Person:** `validPerson`, and the session not expired. Membership and role are read fresh.
- **An execution:** the credential reference, by the same code as a renewal. The call back to the Channel is left out, because the Channel checks that fact itself before asking and **again at every send** (4.3, step 6). The execution's `legacyChannel` must be this Channel.
- **No recipient left with a right:** `authors` and `runs` are empty.

**Refactoring, with one copy of each rule and no change in behaviour**
1. The part of `channelDecision` that builds the reader's context and deadline becomes `#readerContext`. Both callers use it, then call `decide()`.
2. The synchronous tail of `#verifyCredentialReference` becomes `#credentialExecution`.
3. 3A's `#admittedRuns` also returns each run's grant deadline and identity. `authorizeChannelRead` still takes the earliest deadline and still returns only what 3A says.

**Audit:** one denied row for each recipient and kind that is asked for and refused, with reason and action. The pump asks once per connection (4.3), which gives OD-27 (b). As today, `audit()` merges equal refusals of the same subject within one clock minute into one row whose count says how many. No row for a hidden author or run: nobody asked for that author.

### 4.3 Channel: the pump (new `worker/src/managed-pump.ts`)

The pump decides nothing about access. It gets callbacks for reading rows, asking the Organization, and `#sendManaged`.

**Hold it in an ordinary field and call it with `?.`**, as `frameQueues?.` is. `managed-broadcast.test.ts` builds a Channel without its constructor, and a `#` field would throw there. `managed-pump.ts` never calls `ws.send`.

**Marks.** On a linked Channel `broadcast()` calls `managedPump?.mark(message)` and returns.

| Message | Mark |
|---|---|
| `event`, stored | "Events wait" |
| `event`, local | Nothing |
| `agent` | That agent |
| `task` | That Task number (build 2b; nothing before) |
| Anything else | Nothing |

Also mark an agent:
- after a managed heartbeat commits. It is a **slow** mark if presence did not change: sent at most every 15 s, and after all other marks;
- at 3983, when a registration sets `active=1`. The earlier broadcast came while the run was not active yet.

Marks for agents and Tasks go into a small set for each socket. With no linked socket open, marking does nothing.

**A mark never sends in the same step.** The flush starts from a timer, at most every 250 ms. Otherwise it would read an Update before its stamp is written, treat it as unstamped, hide it, and move past it.

**On the attachment:** one new field, `managedStream: { after, refused? }`.
- `after` is the cursor, a stored `seq`, written at admission in the same step as the accept.
- `refused` lists the kinds this connection was refused (below).
- `#reclaimManaged` clears the field together with the lease.

| `?after=` | Cursor |
|---|---|
| Missing | Newest stored `seq` |
| Beyond the newest | Newest stored `seq` |
| Otherwise | That number, and the pump is woken |

A socket without the field is set to the newest.

**One flush** (one at a time)
1. Take the sockets that are open and whose lease is current. Skip those resting. A socket that a push has just closed still holds a current lease (5.3), so "open" must be tested. For an agent's socket, `#socketExecution(ws)` must hold; keep its result as "the sender asked about".
2. Group them by cursor: at most 8 groups a flush, newest first, at most 1,000 rows in all. Read each window with 3A's `managedEventWindow`, forward, without a filter.
3. **Hide before asking,** as 3A's `runningAuthors` does: an unstamped row whose `at` is not a date, one whose agent has no active association, one that `managedStoredEvent` refuses, and a stamp that names no valid author. A mark of an agent without an active association is dropped. Otherwise one bad row would make the whole call `invalid_flush`, retried for ever for everybody.

   Then build **one list for all groups**:
   - each author of a stamped Update once;
   - **each agent once**, from unstamped rows and agent marks together. `from` is the earliest and `until` the latest time any of them needs. A mark needs only "now", and looks only at whether the run was admitted. 3A's validator refuses an agent named twice;
   - agents of rows first. Marks that would pass 1,000 runs wait for the next flush.
4. Note `askedAt`. Ask once for all recipients, through `authorityRequest`. More than 250 recipients are split, each call with its own `askedAt`.
5. When the answer arrives, drop it whole if its revision is below the floor. Otherwise `observeRevision`, as frames do. If the answer is newer than the leases, nothing is sent and the sockets end as they do today.
6. For each socket, Events first and in `seq` order, build **this recipient's** value and call `#sendManaged`.
   - Each unstamped row is compared with the returned range by its own time.
   - **A row a little ahead of the Organization's clock is not hidden, it waits.** The Organization cuts `until` at its own clock. If the run was admitted and the row's time is later than the returned `until` by at most 5,000 ms, stop at this row for this socket, keep the cursor, and flush again after 250 ms. The Organization's clock moves on, so the wait ends by itself: normally after milliseconds, and always within about 5 s. A row further ahead is hidden, as the read hides it, and the cursor passes it.
   - `until` is the earliest of `askedAt + ANSWER_MS`, the recipient's deadline and, for unstamped rows and agents, the run's deadline.
   - `recipient()` for a Person: socket open, same subject as asked, same binding operation, Workspace and generation.
   - `recipient()` for an agent: socket open, and `#socketExecution(ws)` is not null and `sameSender` as the one asked about. This is the same rule as `#answerFrame`. It sees a run that `queueManagedEnd` ended before any revision rose.
   - For unstamped rows and `agent` frames it also checks the **author's** association (4.1).
   - It does not check the lease, so a missing lease check in `#sendManaged` still shows in a test.
   - Agents and Tasks are read from storage at this moment.
7. The cursor moves only after a successful send, or silently past a row that is hidden from this recipient. When the window is exhausted and no row waits, it moves to the newest `seq` read in step 2.

**Output budget: two shares that never mix.** The approved total of 200 messages or 512 KB per 10 s stays.

| Share, per socket and 10 s | Limit | When it is used up |
|---|---|---|
| Events | 100 messages or 384 KB | One `reload`, cursor to the newest, rest for 30 s |
| Agents and Tasks | 100 messages or 128 KB | They stay in their set and wait. Never a `reload` |

- So whether a page is told to reload depends on Events alone, however many agents there are (OD-27 (c)).
- In the second share, real changes go first and slow marks last. Only the latest state of an agent or Task is sent.
- The first message of a share in an empty window is always sent. Otherwise one very long Task description could never go out.

**`reload` for a backlog:** if more than 100 Events (`MAX_STREAM_REPLAY`) visible to this recipient are in the window, or have been sent since it was last caught up, send one `reload` and move the cursor to the newest. Hidden rows never count.

**Refusals remembered:** a kind that is refused goes into `managedStream.refused`, and the pump does not ask for it again on that connection. A `null` counts as all kinds. It is on the attachment because an idle Channel hibernates; kept only in memory, the same connection would leave a row again and again. Any change of rights closes the socket, so this cannot hide a new right. No allowed answer is kept after its flush.

### 4.4 When something goes wrong

| What happens | Result |
|---|---|
| Organization slow, unreachable or refusing the whole call | Nothing sent, no cursor moves, marks stay. Retry after 250 ms, doubling to 5 s |
| Answer older than 2 s | Nothing sent, retry |
| Revocation while a check is pending, or between two sends | The floor rises and the next `#sendManaged` refuses |
| Revocation push lost | The next flush asks afresh and is refused. An idle socket ends at its renewal, within 5 s, having received nothing |
| Push lands just after a socket was accepted at that same revision | The socket is closed. The client connects again with the same `after`, so nothing is lost (5.3) |
| One recipient refused | Nothing for that socket. The others are not affected |
| Unlink or relink during a check | The binding differs, so nothing is sent. `prepareBinding` closes the sockets and clears the pump |
| An author's run ends while the check is pending | Its unstamped rows and agent frame are held back. Its stamped Updates still go out (OD-3) |
| The recipient's own run ends while the check is pending | That socket gets nothing more |
| Rolled-back write | A harmless mark: the flush finds no row |
| Hibernation | Cursors and refusals are on the attachments. A timer or call in flight keeps the object awake |
| Eviction | Marks are lost. Each renewal run compares the newest `seq` with the cursors and wakes the pump. An agent comes back with its next heartbeat, a Task with its next change or load |
| Slow client | The output budget bounds what is queued. I know of no backpressure signal for these sockets |
| Everybody reconnects | Each client waits a random 250 to 1,250 ms. One admission call each; backlogs with the same cursor share a window and one question |

**Known difference (OD-27 (d)):** the presence Event that a registration writes is stored before its run is active, so it is not sent live. The `agent` frame at 3983 shows the agent. The Event appears with the refresh after the next reconnect, or when the page is loaded again.

### 4.5 Cost

| Situation | Organization calls | Rows |
|---|---|---|
| Nobody watching, or nothing happening | 0, beside today's lease renewals | One `MAX(seq)` per renewal run |
| 20 Events within 250 ms, 50 sockets | 1 | Channel: the new rows and their stamps. Organization: the state once, about 5 rows for each agent recipient, 2 for each author, one scan of the runs |
| 50 agents heartbeating every 30 s | At most 4 a second | One scan of the runs each |
| One policy change, 50 Dashboards | 50 admissions, plus one refresh each, spread over 2 to 7 s | A normal page load, without a join |
| A policy change every second, 50 Dashboards | 50 admissions a second. Each Dashboard reads the list of agents about every 5 s, and the rest at most every 15 s | Two checks per agent and read. `history.runs` (3A) can make that cheaper later |

**The builder measures** one `authorizeStreamFlush` with 250 recipients, 100 authors and 100 runs, with 1,024 stored runs. Over 500 ms: lower the 250 until it fits, and record the numbers in the notes.

---

## 5. Dashboard design

**How it knows a Channel is linked:** `join` answers with `personId` and no `name`. Everything below exists only then; the unlinked path does not change.

**New `dashboard/src/data/linked.ts`**, used by `HttpChannelSource`. The constructor gets an optional fourth argument, because a frozen test calls it with three.

### 5.1 Names (OD-18)

- **Source:** the Workspace page's own answer, `GET /api/m1/workspaces/:id/roster` (`worker/src/workspace-api.ts:251-277`). The rule is therefore the same by construction, and the server does not change.
- **Finding the Workspace:**
  1. The Workspace page stores the ID in `sessionStorage`, under the repo's name, when it shows the link. A reader who follows the link in the same tab causes no search, and neither does a reload.
  2. The roster's `workspace.channel` must equal this repo. If not, or if the roster answers 404, forget the ID and search once.
  3. The search asks `GET /organizations`, then each one's `/workspaces`, following pages, until `channel` equals this repo. The result is stored. It runs at most once per page load.
- **Label:** `personFromLogin(login)` if a profile exists, otherwise `Person ` and the first 8 characters of the ID. If somebody else's label equals `me`, use the short ID.
- **`me`** is the reader's own label. An agent's `person` is the label of its `ownerPersonId`, so "mine" is right for agents even without names. For the reader's own Claims it is not (section 1, last limit).
- **Every** Event, agent and Person goes through one adapter: snapshot, older pages, scoped pages, `ids`, wakes, summary and live frames. An Event by `{ personId }` becomes `{ kind: "person", person: <label>, personId }`, which ends both "undefined" places.
- **When the names change, everything loaded is labelled again** from its `personId`, by one function that the store and the hooks in `history.ts` use. Otherwise an old login would stay on a row whose own read had failed. A chosen Person filter that is no longer offered is cleared, for the same reason.
- **Live:** an unknown ID causes one refetch, at most every 30 s, and shows the short ID meanwhile. A refetch **replaces** the map.

**Agent fields the server leaves out.** `secretMasking` and `canReceiveInterrupts` get `true`, which prints nothing. `proxyMode` stays **unknown**: the server does not say it, and an owner may have set it to raw. `AgentDetail.tsx:584` shows its "Proxy mode" row only if the mode is known. An unlinked Channel always sends it, so nothing changes there.

**Who appears where.** On a linked Channel `snapshot.persons` holds **only the reader**, with their own browser's time zone. `GET /api/persons` is not asked: it would give every member, and the Workspace page tells a viewer that only managers and admins see them.

| Place | Result on a linked Channel |
|---|---|
| Top bar (`nav.tsx:373`) | Nobody, as today |
| Account menu (`nav.tsx:402`), Now's date line (`NowView.tsx:57`) | The reader's own time, as today |
| Group lines in Now, Agents and Hosts (`NowView.tsx:56`, `AgentsView.tsx:136`, `HostsView.tsx:104`) | No time or place for other Persons; `GroupLine` prints one only if it is known |
| `approval.tsx:47`, `AgentDetail.tsx:533` | Zone unknown, nothing shown |
| Activity's Person filter (`ActivityView.tsx:324`) | The reader, and each Person who wrote an Update among the loaded Events. Found by the actor's `personId`, which only linked Events have |
| Tasks' Person filter (`TasksView.tsx:82`) | The reader, and holders already named on the cards. No change in the code |
| Host sharing (`HostsView.tsx:387`) | Would list nobody. It is not reached: the page already fails on any Host of a linked Channel, because the server leaves out `roots`. That page belongs to B4a-5 and is noted there |

**Found on the way:** once `me` is a real name, the "Start an Agent" sheet would accept the reader's own Host from before the link, read its missing `roots` and break the whole page. `useMyHosts` (`start-agent.tsx:61`) therefore leaves out a Host whose folders are unknown. The sheet then says what it says today.

**Audit rows that remain**

| When | Rows |
|---|---|
| A tab without a stored ID (typed address, bookmark, new tab) | One `workspace_denied` for each Workspace the reader is not in, in the Organizations searched. Opening the Organization's page writes the same rows today. Organization owners and admins cause none |
| A stored ID that is no longer valid | One |
| A removed Person's open tab | One for each refused kind of request (stream, read, probe) and minute. Then the page stops asking |

### 5.2 Load

- Join once. `snapshot()` does not join again, because each join writes a permit and audit rows.
- `after` is the newest `seq` on the page, or `0` for an empty page. Never the encrypted cursor.
- If a read fails with 404 after a successful join, try the whole snapshot again up to 3 times: after about 0.3, 1 and 2 s, with jitter.

### 5.3 Reconnect, and noticing that access is gone

- After 4403: wait a random 250 to 1,250 ms, then connect with `after` = the newest `seq` received. If that fails, today's backoff follows. The close event may be missing in a frozen test, so read `event?.code`.
- **The probe** is `GET /api/relay`: small, `workspace.read` only, and for a Person that right comes and goes with all the reading rights (`principals.ts:13-36`). It does not wait for the stream. It starts when
  1. a connection fails **before it opened**, right after a 4403 or for the second time in a row; or
  2. **a read that should replace a drawn page is refused with 401, 403 or 404,** at the first refusal. This is the case of a viewer who is removed during a `reload`: the page closed its own stream, so no connection fails. The snapshot keeps being retried meanwhile.

| Probe answers | Meaning |
|---|---|
| 200 | Access stands. Keep connecting or loading; count starts again |
| 401, 403 or 404 | Refused. Ask again after 2 s. **Three in a row: access is gone** |
| 503, another error, or no answer | Says nothing about access. Keep the page, ask again with the next failed connection or refused read |

- **When access is gone:** stop the stream, the loading, the probe and the refresh. Clear Events, agents, Tasks, persons, names, accounts and the stored Workspace ID. Show "You no longer have access to this Channel, or your sign-in has ended", with "Try again" and a link to `/#/org`. This is not today's page "Could not reach the Channel", which says other things.
- "Try again" loads the Channel again **without** reloading the page. If it is refused again, the same page stays. A page reload would end on the sign-in screen, whose button replaces the session.
- **How it is told:** a new optional method `watchAccess(gone)` on `ChannelSource`, which only a linked source has. The store listens from `start()`, so it also hears it while no stream exists. `ChannelState.status` gets the value `"gone"`. `nav.tsx:363` treats it as it treats `"error"`.

A removed viewer's page is empty about 6 s after the 4403, or after the first refused read. If the binding is being changed at that moment, a reader with access could be shown this page; "Try again" brings the Channel back.

**A connection that is closed as soon as it opened.** This happens to readers with full access. The Organization pushes a policy change after its commit has answered. A socket can be admitted under the new revision before the push lands, and `invalidateManagedPolicy` then closes it with 4403, because it closes every socket. An unacknowledged push is sent again by the alarm, first after about a second, so it can happen twice. The design handles it:
- The connection **opened**, so it does not count as a failure and never starts the probe. The next one comes after 250 to 1,250 ms.
- It received nothing, so `after` is unchanged and the next connection gets everything.
- If instead the next connection is refused before it opens, because the push raised the floor above its lease, the probe answers 200 and nothing is emptied. A probe that meets the same change is one refusal, and three are needed, 2 s apart.

### 5.4 Refresh after a reconnect

New optional method `resync()` on `ChannelSource`, for two groups of parts.

**The list of agents: at most about 10 s old after any reconnect (OD-27 (a)).**
- When the stream is live again, a timer of a random 2 to 7 s starts, then `GET /api/agents` is read. A managed read ends within 2 s, or is refused. A refused one is asked again after 1 s.
- **Reconnects that follow each other:** a later reconnect never postpones a timer that is running. One that comes after the read has begun starts a new timer. The 15 s limit below does not apply to this list.
- **What cannot be promised:** if the read itself keeps failing (server down, or a policy change during each read), the list stays older until one succeeds. It is tried again after 1 s, doubling to 10 s.

**Everything else: history, Tasks, names. At most every 15 s.** It runs with the same timer if the last full refresh began at least 15 s ago, otherwise when 15 s have passed.
- It reads as many history pages as are loaded, at most 5, and drops older ones.
- This removes rows of an agent revoked for good, Task numbers the reader lost, and old names, and it brings the late Activity line of 4.4. The scroll position and `loads` stay. A new counter, `refreshed`, makes the three hooks in `history.ts` read their own rows again.

**Both:** what arrived live since the read began wins over the read. A `reload` cancels a waiting refresh.

**What a failed part does**

| Part | 403 or 404 | 503, another error, or no answer |
|---|---|---|
| Names, agents, Tasks | Counted only if the stream stayed live during the read; otherwise a policy change caused it, and the next reconnect reads again. Asked once more after 1 s. If refused twice, **that part is cleared**: names become short IDs everywhere, agents and Tasks are empty | Keeps what it has |
| History | Tried again, as in 5.2. If it still fails, keeps what it has. A 404 can be a passing fault there, and the probe, not this read, says whether access is gone | Keeps what it has |

While history, Tasks or names have failed, they are read again after 5 s, doubling to 60 s.

### 5.5 Workspace page and dialog

- `org/workspace.tsx:90`: the Channel's name becomes a link to `/<owner>/<repo>` only if `roster.you.actions` contains `channel.history.read` and `channelKey` accepts the name. Its ID is stored as in 5.1. An Organization admin outside the Workspace has no such action; the link would lead them to a 404 and a sign-in page that replaces their session.
- `org/views.tsx:484`, added after today's text: "All its Updates then disappear for everyone, in every Workspace. A GitHub comment that already quotes one keeps the quote until that comment is next edited." It does not say "for good", because after an unlink everyone with access to the repo sees every stored Update (OD-17).

---

## 6. Denied cases

| Who or what | Exact answer |
|---|---|
| Nonmember, other Organization or Workspace, revoked or expired credential, no `channel.subscribe`, malformed `after`, wrong Origin | 404 `{"ok":false,"reason":"resource_denied"}` before the upgrade, as today |
| Recipient without history, Update or agent rights | No `event` and no `reload`. The socket stays open |
| Recipient without `agent.view` | Also no `agent` |
| Recipient without `task.read` | No `task` frame. Events carry no `task` key |
| Agent recipient whose own run has ended | Nothing at all |
| Update of an agent revoked for good, an Update stamped in another Workspace, a wrong stamp | No frame, cursor moves on |
| Unstamped row by a Person, an addressed one, one by an ended run, one from before the run, one with an unreadable time | No frame |
| Gone agent, or an agent whose run is not admitted | No `agent` frame |
| Rights lost while connected | Close 4403. Reconnecting gives the 404 above, and so do the reads and the probe |
| Malformed `authorizeStreamFlush` (internal only) | 403 `invalid_flush`, no facts |

A recipient cannot tell that a hidden row exists: no frame, no count, no `reload` and no cursor is ever shown. The time a flush takes can still depend on hidden rows, as for reads.

---

## 7. Tests and mutations

### 7.1 Tests

**`worker/test/managed-stream-flush.test.ts`** (real Organization)

| | Test |
|---|---|
| F1 | answers each recipient by its own rights: manager, viewer, agent with all rights, without `task.read`, without reading rights, removed member |
| F2 | gives the same authors and runs as `history.authors` and `history.runs`, for every case of those two suites |
| F3 | refuses an execution with a rotated credential, a revoked run, an expired grant, or a run on another Channel |
| F4 | refuses a Person whose session has expired |
| F5 | refuses malformed input, a wrong generation and another Channel, without facts |
| F6 | returns no author or run when no recipient has a right |
| F7 | writes one denied row for each refused kind, and none for a hidden author |

**`worker/test/managed-stream-live.test.ts`**

| | Test |
|---|---|
| L1 | sends an Update by a Person and by an agent to every reader, author included, once and in order |
| L2 | sends an addressed Update to all readers, and one by an ended run |
| L3 | sends nothing of an agent revoked for good, nor an Update stamped in another Workspace |
| L4 | gives the Task number only to the recipient who may read Tasks, with both on one flush |
| L5a | sends `agent` only with `agent.view` |
| L5b | sends `task` only with `task.read` (build 2b) |
| L6 | makes one Organization call for 50 sockets and 20 Events |
| L7 | sends nothing once the answer is 2 s old, counted from before the question |
| L8 | stops when the policy changes during the check, and between two sends (the test's stand-in for `send` raises the floor) |
| L9 | stops content within 2 s when the push is lost |
| L10 | sends nothing after an unlink, or for another operation, during the check |
| L11a | holds back an unstamped row and an agent whose run ends while the check is pending |
| L11b | sends nothing to an agent whose **own** run ends while the check is pending. The test sets `active=0` in the Channel's table only, so no revision rises, and checks that the socket is still open and that a Person's socket gets the Event |
| L12 | keeps the cursor and tries again after a failed check, and loses no Event written meanwhile |
| L13 | shows a heartbeat's presence at once, and an unchanged one at most every 15 s and after a real change |
| L14 | shows an agent when its registration completes, and never a gone agent |
| L15 | sends no person, account, verdict, Local Event or Directive |
| L16 | sends one `reload` past the Events' share, then rests. 400 agent marks cause no `reload` and at most 100 frames; **one Event after them, in the same 10 s, arrives without a `reload`** |
| L17 | asks once, not again, for a kind that was refused, **also after hibernation**; a new connection asks again |
| L18 | does not let the end of one agent's grant shorten another author's Events |
| L19 | holds a presence Event 400 ms ahead of the Organization's clock, then delivers it once and in order; passes one that is a minute ahead and delivers the Event behind it |

**`worker/test/managed-stream-backlog.test.ts`**

| | Test |
|---|---|
| K1 | starts at the newest without `after`, and with one beyond the newest |
| K2 | sends 100 visible Events, and `reload` alone for 101 |
| K3 | sends no `reload` for 5,000 hidden rows, and still delivers the visible Event behind them |
| K4 | resumes after hibernation and after eviction without a gap |
| K5 | delivers Events written while the backlog check is pending, once each |
| K6 | serves sockets with different cursors in one flush, with unstamped rows by **one** agent at different times in both groups, and a mark for that agent |
| K7 | goes on past a stored row with an unreadable time and rows by an agent that is not running, and asks about neither |
| K8 | loses nothing when a push closes a socket admitted at that same revision: the next one, with the same `after`, gets the Event. The test forces the order itself and does not use `open()`, which waits for the pushes |
| K9 | leaves nothing of the stream on a reclaimed socket |

**`worker/test/managed-stream-parity.test.ts`**
- P1: for a manager, a viewer, an agent with all rights and one without `task.read`, every `event`, `agent` and (build 2b) `task` value equals the HTTP read of the same reader, a claimer's login included. It covers stamped, addressed, old, wake, presence and Task-numbered rows.
- P2: what each reader does **not** receive is exactly what HTTP leaves out.

**`dashboard/test/linked-channel.test.tsx`**

| | Test |
|---|---|
| D1 | names people by the Workspace page's rule, for a manager and a viewer, in a load and in a live Event; no "undefined" in Activity, Now or a Task |
| D2 | marks only my own agents as mine, also without names |
| D3 | sends the newest `seq`, or `0`, and never the encrypted cursor |
| D4 | comes back quickly after 4403, and only then |
| D5 | retries a load that fails with 404 after joining, and joins once |
| D6 | drops hidden rows, lost Task numbers and ended agents at the refresh, in Activity and in an Agent's History, and keeps older pages and what arrived live |
| D7 | empties the page when access is gone, with a stream that **never opens again**: after a 4403; after a connection that just dropped; **and after a `reload` whose snapshot is refused, where no connection fails**. "Try again" stays on the page |
| D8 | replaces names instead of merging them, also on rows whose own read failed, and clears a chosen Person filter that is no longer offered |
| D9 | uses the Workspace the reader came from without searching; searches once if none is stored, or if the stored one has another Channel |
| D10 | renders the views with managed agents, without a "Proxy mode" row, and opens "Start an Agent" beside a Host whose folders are unknown |
| D11 | keeps the page when the server is down, when only the history read answers 404, and after a single refused probe |
| D12 | clears names, agents or Tasks that are refused twice on a live stream; keeps them on a 503, and when the stream dropped during the read |
| D13 | with five members, lists nobody in the top bar and shows no time or place beside another Person in Now and Agents; Activity's filter offers only the reader and the author of an Update on the page |
| D14 | reads the list of agents within 10 s of each reconnect, when three follow each other a second apart and when a full refresh ran 5 s before |
| D15 | connects again, asks no probe and keeps the page when a connection opens and is closed at once with 4403, twice |

**Added to `org.test.tsx`**
- O1: the link to the Channel for a reader with `channel.history.read`, and plain text for an Organization admin outside the Workspace.
- O2: the dialog's two sentences.

Add `managed-pump.ts` to the files that `managed-source-inventory.test.ts` scans.

### 7.2 Mutations

Each alone, in a scratch copy, beside an unmutated control.

| # | Break | Must fail |
|---|---|---|
| 1 | Send an Event without the recipient's `events` answer | P2 |
| 2 | Use the first recipient's answer for all | L4 |
| 3 | Skip the author answer | L3 |
| 4 | Do not compare the stamp's Workspace | L3 |
| 5 | Let a stamped Update fall back to the unstamped rule | L3 |
| 6 | Show the Task number to everyone | L4 |
| 7 | Send `task` without `task.read` (build 2b) | L5b |
| 8 | Send `agent` without `agent.view` | L5a |
| 9 | Ignore the run's range | P2 |
| 10 | Do not look at the author's association again at send | L11a |
| 11 | Ignore the answer's age | L7 |
| 12 | Count the age from the answer | L7 |
| 13 | Ignore the run's own deadline | L18 |
| 14 | Use the earliest run deadline for all rows | L18 |
| 15 | Accept an answer below the floor | L8 |
| 16 | Do not compare the binding operation at send | L10 |
| 17 | Move the cursor before sending | L12 |
| 18 | Move the cursor after a failed check | L12 |
| 19 | Count hidden rows toward `reload` | K3 |
| 20 | Send straight from `broadcast()` | L6 |
| 21 | Flush in the same step as the mark | L1 |
| 22 | Send the raw Agent | P1 |
| 23 | Send a gone agent | L14 |
| 24 | Do not mark on heartbeat | L13 |
| 25 | Do not mark when the registration completes | L14 |
| 26 | Remove the output budget | L16 |
| 27 | One shared budget for Events, agents and Tasks | L16 |
| 28 | Do not wake the pump from the renewal run | K4 |
| 29 | Keep the cursor only in memory | K4 |
| 30 | Forget refusals | L17 |
| 31 | Organization skips `channel.subscribe` | F1 |
| 32 | Organization skips the credential generation | F3 |
| 33 | Organization skips `legacyChannel` | F3 |
| 34 | Organization skips the session's expiry | F4 |
| 35 | Organization answers facts with no entitled recipient | F6 |
| 36 | Drop the input validation | F5 |
| 37 | Dashboard merges names | D8 |
| 38 | Dashboard keeps rows after access is gone | D7 |
| 39 | Dashboard searches although it has the Workspace's ID | D9 |
| 40 | Dashboard refresh keeps hidden rows | D6 |
| 41 | At send, do not look at an agent recipient's own run again | L11b |
| 42 | List an agent once for each cursor group | K6 |
| 43 | For an agent in two groups, use the first group's range | K6 |
| 44 | Probe only once the stream is live | D7 |
| 45 | Count an outage as a refusal | D11 |
| 46 | Judge access by the history read | D11 |
| 47 | Empty the page after one refusal | D11 |
| 48 | Keep names, agents or Tasks that were refused | D12 |
| 49 | Do not label loaded rows again when the names change | D8 |
| 50 | Do not read an Agent's own History again at a refresh | D6 |
| 51 | Use a stored Workspace without comparing its Channel | D9 |
| 52 | Let used-up agent frames cause a `reload` | L16 |
| 53 | Start the probe only from failed connections | D7 |
| 54 | Fill `persons` from `GET /api/persons` | D13 |
| 55 | Put Update authors into `persons` instead of only into the filter | D13 |
| 56 | Let the cursor pass a row slightly later than `until` | L19 |
| 57 | Wait for such a row without a bound | L19 |
| 58 | Ask about a row with an unreadable time | K7 |
| 59 | `#reclaimManaged` keeps `managedStream` | K9 |
| 60 | Keep refusals only in memory | L17 |
| 61 | Send unchanged heartbeats before real changes | L13 |
| 62 | Start at the newest although `after` is given | K8 |
| 63 | Let a later reconnect postpone the waiting read of the agents | D14 |
| 64 | Apply the 15 s limit to the list of agents | D14 |
| 65 | Count a refusal from a read during which the stream dropped | D12 |
| 66 | Count a connection that opened and was closed at once as failed | D15 |
| 67 | Show the Channel's link without `channel.history.read` | O1 |
| 68 | Show "Digest" when the mode is unknown | D10 |
| 69 | Offer a Host whose folders are unknown | D10 |

---

## 8. Existing expectations that change

None is in a file frozen by D5. All change in build 2a. OD-7 approved the plan that each quoted sentence comes from (`m1/p3/B4A4A_PLAN.md`).

| Where | Now | After | Sentence that allows it |
|---|---|---|---|
| `worker/test/managed-stream-admission.test.ts:129`, `:159`, `:805-809` | attachment keys equal `["managedChannel","managedLease","managedSubject"]` | the same with `"managedStream"` after `"managedLease"` | Part 3, Files: "cursors live on the attachment and survive hibernation" |
| `worker/test/managed-stream-frames.test.ts:105-110` | keys equal `["heard","managedChannel","managedLease","managedSubject"]` | the same with `"managedStream"` after `"managedLease"` | The same sentence |
| `managed-stream-admission.test.ts:165`, with `?after=0` | `expect(stream.messages).toEqual([])` | waits, then exactly the fixture's presence Event, equal to `GET /api/events` | Part 3, Files: "`#admitManagedStream` uses `after`"; answer 2: "The pump reads committed rows after it in `seq` order, checks, sends, then moves the cursor" |
| `managed-stream-admission.test.ts:784-785`, "sends no frame for a posted Update or a Directive" | `agent.messages` and `person.messages` equal `[]` | both get the Update, the agent also the presence Event before it. Still nothing for the Directive | Answer 5: "A linked Channel updates live: Updates, presence, agents, tasks"; Part 3: "Still closed: … all Relay, Directive, interrupt … traffic" |

Every other "no messages" assertion must hold unchanged: `managed-stream-acks.test.ts:142`, `:371`, `:390`, `:410`, `:472-473`, `:536`; `managed-stream-admission.test.ts:142`, `:811`; `managed-stream-frames.test.ts:102`, `:320`, `:338`, `:594`; `managed-stream-proxy.test.ts:226`. From reading they do: hook and proxy Events are local and give no mark, and no roster is sent. If one fails, **stop and report**; do not edit it.

The shared helper `managed-stream-cases.ts` is not changed by this step.

**Screenshots.** No picture among the 253 changes.
- `org-workspace` and `org-workspace-bob` draw "Operations", which has no repo in the demo data (`dashboard/src/org/mock.ts:178-186`), so they have no link.
- `org-agents` does not open the dialog.
- The Channel pages are drawn from the simulated Channel, which is not linked.

So the link, the dialog text and the "no longer have access" page have no picture. The builder looks at them at 1440 and 390 pixels in the demo of section 11. If a picture does change, stop and report.

---

## 9. Pranay's rulings on this plan

There is no open question, and no build waits.

- **OD-26:** the live `task` frame carries the same login as the read. A later slice of its own (5c in `OVERSEER.md`) applies OD-18's rule to Tasks.
- **OD-27:** all four differences are accepted, in the quoted words. How the design keeps them:

| Words | Where |
|---|---|
| (a) "After a reconnect the Dashboard re-reads the list of agents instead of being sent it, so it can be up to about 10 seconds old. Every policy change reconnects everybody." | 5.4, D14 |
| (b) "A stream refused a kind of update leaves one audit row per connection and kind, not one a minute. The log shows when it began, not how long it lasted." | 4.3 "Refusals remembered", L17. Connections of the same subject within one clock minute share a row with a count, as equal denials do today |
| (c) "When too much is waiting, only Events make a page reload. With several hundred agents, an agent's state may lag some seconds." | 4.3 "Output budget", L16. The true number: none up to 100 changes in 10 s, then 10 s for each further 100. If 300 agents change at the same moment, the last one shows after about 20 s |
| (d) "When an agent registers, its card appears at once, but its line in Activity comes at the next load or refresh." | 4.4 "Known difference" |

---

## 10. Files, builds and commits

Each build is one commit, with its own mutations, gate and review.

| Build | Files | Opens |
|---|---|---|
| 1. Organization | `organization.ts`; `managed-stream-flush.test.ts`; inventory row O23 (the inventory test demands it) | Nothing |
| 2a. Pump | new `managed-pump.ts`; `channel.ts`; `managed-update-sources.ts` (export the stamp lookup, so there is one copy); the live, backlog and parity tests; section 8; inventory | `event`, `agent`, `reload` |
| 2b. Tasks | `managed-pump.ts`, `channel.ts`; L5b, P1; inventory | `task` |
| 3. Dashboard data | new `linked.ts`; `http.ts`, `store.tsx`, `source.ts`, `history.ts`; `App.tsx` (the "no longer have access" page), `nav.tsx`; `ActivityView.tsx`, `TasksView.tsx`, `AgentDetail.tsx`, `start-agent.tsx`; `linked-channel.test.tsx` | Names and live views |
| 4. Link and local demo | `org/workspace.tsx`, `org/views.tsx`; new `scripts/linked-demo.ts`; `worker/package.json`; `org.test.tsx` | Link, dialog, demo |

- **Not touched:** `main.tsx`, `components/domain/join.tsx`, `lib/session.ts`, `org/source.ts`.
- **Order:** slice 3b (GitHub comment), 3A, then 1, 2a, 2b, 3, 4. The dialog's second sentence in build 4 is true only after slice 3b.

**Records**
- **Inventory:** W10, W11, C20, H06, O09, O21, new O23. The closed frames keep their classes.
- **Notes:** a new section with the 2 s and 5 s bounds, the reconnect on every policy change, the table in section 3, OD-26 and OD-27 with the numbers of section 9, the audit rows in 5.1, the reader's own Claim without names, the measured numbers, and a correction of the B4a-2 sentence.
- **For later slices, in the notes**
  - Part 4: the CLI must read the list of agents over HTTP.
  - B4a-5: the Hosts page fails on a linked Channel that has a Host.
  - On a linked Channel the menu entry "Share raw turns" cannot be switched back, because the Dashboard does not learn the mode. That is so today.
- **STATUS and OVERSEER:** this slice, the stale Update visibility text, and the limits in section 1.

---

## 11. Seeing it on a Mac

**What has to exist:** one script, `scripts/linked-demo.ts`, started by `npm run linked-demo` in `worker/`. The Dashboard has no screen to link a repo or to accept an invitation, and the dev-only sign-in gives only a legacy session, which a linked Channel refuses.

**What the script does**
1. Starts a stand-in for GitHub on `127.0.0.1`. It knows two people with numeric IDs: `alice`, admin of `demo/linked`, and `bob`. It answers the web and device sign-in, `/user`, the App installation and token, the permission check (with `user.id`) and one Issue. Its sign-in page has two buttons, and it redirects only to the demo Worker's own address. It also stands in for Jev, so no text leaves the Mac.
2. Makes throwaway secrets in memory: an RSA key, a session secret and the rest.
3. Starts `npm run dev` with `--ip 127.0.0.1 --port 8799`, a new temporary `--persist-to` folder, and an **empty** temporary file as `--env-file`.
   - **Every** setting and secret goes in as `--var`, as `cli/test/e2e.test.ts:376-416` does: `SESSION_SECRET`, `JEV_API_KEY`, `GITHUB_WEBHOOK_SECRET`, the four `GITHUB_APP_*`, `ALLOWED_REPOS`, `GITHUB_API_URL`, `GITHUB_WEB_URL`, `JEV_API_URL` and `DEV_FAKE_GITHUB:false`.
   - An `--env-file` alone would not do: `wrangler.jsonc` lists required secrets, so wrangler takes from the file only those and names already in `vars`. `SESSION_SECRET` is neither.
   - The environment is built from nothing: only `PATH`, `HOME`, `TMPDIR`, `LANG`, `TERM` and `WRANGLER_SEND_METRICS=false`. Otherwise wrangler would also take matching names from the shell.
   - wrangler warns that required secrets are missing, because it does not count `--var`. That is harmless; the script says so.
4. Through the public API, as Alice and Bob: signs both in, creates an Organization and a Workspace, invites Bob as a **viewer**, accepts, and links `demo/linked`.
5. Prints the steps below. On Ctrl-C it stops everything and deletes the folder.

**What guarantees that `.dev.vars` is not read**
- In the installed wrangler (4.143.1), `getVarsForDev` opens that file only inside `if (!envFiles?.length)` (`wrangler-dist/cli.js:185833`). The script always gives one `--env-file`, and `wrangler dev` passes it on (`:368599`).
- If a later wrangler changes that, it prints "Using secrets defined in …". The script watches for this line and stops with an error, and `--check` fails.
- Even then no real secret would be used for a name the script sets: `--var` wins over the file (`getBindings2`, `:186029`).

**Kept out of production:** it is in `scripts/`, which the Worker's entry `src/index.ts` does not import. It binds to `127.0.0.1`, takes no remote address, and never deploys. No product code is added for it.

**`npm run linked-demo -- --check`** does the same without a browser: opens Bob's stream, posts as Alice, checks that the Update arrives with a Person ID, removes Bob, checks 4403, a 404 on return and a 404 from the probe, and exits. The builder runs it and keeps the log.

**Steps for Pranay** (Chrome or Firefox; I expect Safari to refuse the `Secure` cookie on `http://localhost`)
1. In a terminal: `cd ~/code/switchboard-p3/worker && npm run linked-demo`. Wait for "Ready".
2. Window A: open `http://localhost:8799/#/org`, press "Sign in with GitHub", choose **alice**. Open the Organization, then the Workspace, then the link to `demo/linked`.
3. Window B, a private window or another browser: open the same address, `http://localhost:8799/#/org`, sign in as **bob**, and follow the same way to `demo/linked`.
4. In A, open Activity and post an Update. It appears in both without a reload. A shows `alice`. B shows `Person …`, because a viewer may not see member names. Neither top bar lists the other person.
5. In A, open `http://localhost:8799/#/org` again, go to the Workspace page and remove Bob. Follow the link back and post another Update.
6. B gets nothing more, and within about ten seconds its page is empty and says that access is gone.
7. Ctrl-C in the terminal. Nothing is left.

No agent appears in this walkthrough: agents come with `switchboard run` in part 4. Tests cover agent and presence frames.

---

## 12. Not verified

- Everything here comes from reading. In particular: the flush's real time, the size of the attachment with `managedStream`, and whether every Dashboard view renders a managed agent.
- That no other existing assertion changes. The full worker run in build 2a decides. Many stream tests compare the whole attachment before and after a frame; a cursor that moves in between would show there.
- That the clocks of a Channel and its Organization differ only by milliseconds in production. The 5 s bound of 4.3 is a safe guess.
- That `GET /api/agents` always ends within about 2 s. Its deadline says so; the last checks before release may add a little.
- That `wrangler dev` starts with exactly these options and that small environment, and that the seeding calls succeed in this order. The wrangler lines were read for the second version and not again.
- That a refused upgrade reaches the browser as a close without an open, and a push during admission as an open followed by a close. That is how browsers behave as far as I know; D7 and D15 use a stand-in for the socket, and step 6 of the walkthrough shows the first case for real.
- Cookie behaviour of Chrome, Firefox and Safari on `http://localhost`: general knowledge.
- Whether production delivers queued bytes after a 4403 close.
- Lease renewal cost and a per-user stream limit stay open (STATUS, decision 2), to be settled before any deployment.
- The read-only guard blocked three of my commands (one with `xargs`, two with a recursive or misread `grep`). I used `git grep` and plain commands instead. No secret file was read.

---

## 13. Answers to the critic's findings

### This round, blocking

- **F1. Accepted.** On a linked Channel `persons` holds only the reader, and `GET /api/persons` is no longer asked. The table "Who appears where" in 5.1 goes through every place. Only Activity's filter gains entries: authors of Updates on the page. Section 1 has the lines; D13, mutations 54 and 55. **Found on the way:** a real `me` would have broken the "Start an Agent" sheet (D10, mutation 69).
- **F2. Accepted.**
  - (c) Events have a share of their own, 100 of the 200 messages, so agents and Tasks can neither cause nor bring forward a `reload`. L16 has the Event after 400 marks. Mutation 27 is now "one shared budget"; the old one is 52. Section 9 gives the true lag.
  - (a) The list of agents has its own schedule: 2 to 7 s after each reconnect, never postponed, outside the 15 s limit. D14, mutations 63 and 64. The one exception, a read that keeps failing, is in section 1 and 5.4.
  - An agent's stream does not get the list, and part 4 must read it: sections 1 and 10.
  - **Also corrected for (b):** refusals were kept in memory only. An idle Channel hibernates, so one connection could have left a row again and again. They are now on the attachment (L17, mutation 60).
- **F3. Accepted.** The probe also starts when a read that should replace a drawn page is refused. The store hears "gone" through `watchAccess`, because no stream exists at that moment; this replaces the value on `ConnectionState`. D7, mutation 53. "Try again" no longer leaves the page.

### This round, not blocking

1. **Accepted.** 5.5, O1, mutation 67.
2. **Accepted.** New text in 5.5. It is true once slice 3b is built, which comes first (section 10).
3. **Accepted.** The row waits if it is at most 5 s ahead of the returned `until`. That needs no counter, because the Organization's clock ends the wait. L19, mutations 56 and 57.
4. **Accepted.** Step 3 of 4.3; K7, mutation 58.
5. **Accepted.** `#reclaimManaged` clears the field; K9, mutation 59. The field is now `managedStream`, which holds the cursor and the refusals, so that existing key lists gain only one name.
6. **Accepted.** The row is left out when the mode is unknown (5.1; D10, mutation 68).
7. **Accepted.** Sections 1 and 4.4 say it plainly.
8. **Answered: none changes.** The evidence is under "Screenshots" in section 8.

**A normal connection closed at once by a late push: yes, this happens,** and the design handles it (5.3, last paragraph; 4.3, step 1). It opened, so it never starts the probe, and nothing is lost. D15 and K8, mutations 66 and 62. One related correction: a refused read counts toward clearing a part only if the stream stayed live during it (D12, mutation 65). Otherwise a series of policy changes could have emptied the agent list of a reader with full access.

### First round, in short

- B1: the probe does not depend on the stream (5.3).
- B2: an agent recipient's own run is checked again at every send (4.3, step 6; L11b).
- B3: the sign-in button is gone; the walkthrough goes through `/#/org`.
- 1: the Workspace's ID is kept in `sessionStorage` (5.1).
- 2: names, agents and Tasks that are refused twice are cleared (5.4).
- 3: one entry for each agent in the question (4.3, step 3).
- 4: the probe is `GET /api/relay` (5.3).
- 5: limits and audit rows are written in sections 1 and 5.1.
- 6: the demo never reads `.dev.vars` (section 11).
- 7: every changed expectation is listed (section 8).
