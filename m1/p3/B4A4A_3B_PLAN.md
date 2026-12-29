# B4a-4a part 3, the live step: live Events, backlog and the Dashboard on linked Channels

Eighth version. Product code and tests read at `f942415`, whose product code and tests are those of `a79f89b`. **All line numbers belong to that code.** Nothing was run: no test, build or measurement. Paths are relative to `/Users/pranayskarpuram/code/switchboard-p3`.

**Base.** This is "Part 3" of `m1/p3/B4A4A_PLAN.md` (approved, OD-7), brought up to date for part 2, Update visibility and the first step of part 3 (`m1/p3/B4A4A_3A_PLAN.md`, called "3A"). Slice 3b, the GitHub comment without Update text (OD-24, OD-25), is built (M1-P3-105).

**3A has three halves:**
- **Half A** (`d16211b`) and **half B** (`f899ebb`) are committed, not yet gated or security-reviewed. I read both.
- **Half C** (`m1/p3/B4A4A_3A_C_PLAN.md`, second version) is approved and being built. It changes the reader of the history once more, and the pump is written against that reader (4.3, "Reading the Events after a cursor"). **Build 2a starts only when half C is committed.** Build 1 does not need it.

**References that half C moves.** Find these by name: everything in `managed-history.ts`, and `channel.ts` after about line 1595, where a comment changes and the call of `managedEventWindow` gets one more line.

**Words used here**
- **Stamped Update:** has a verified author in `managed_update_sources`.
- **Unstamped row:** a wake, a presence Event, or an old Update. It is visible only while its agent's current run is active.
- **Hidden row:** a stored Event that a recipient may not see. Most are hidden from everybody by stored facts, and the reader's SQL leaves those out.
- **Pump:** the one sender loop of a linked Channel.
- **Window:** what one read of the reader returns. For the output budget, "window" means 10 seconds of a socket's share.
- **Probe:** the Dashboard's small HTTP read that asks "may I still read this Channel?".
- **Refresh:** the Dashboard reading the Channel again, without a word, after a reconnect.

**No question waits for Pranay.** Everything this plan needs is answered (OD-26, OD-27, OD-29, OD-33, OD-37; section 9).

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
| Person on the Workspace page who may read the Channel | Sees the Channel's name | The name is a link to `/<owner>/<repo>` (OD-37) |
| Organization admin who is not in the Workspace | Sees the name | The same, without a link |
| Person on `/<owner>/<repo>` without an Organization sign-in | Cannot get in from there | The same. They sign in at `/#/org`, then follow the link on the Workspace page or type the address |
| Someone about to revoke an agent for good | Not told that its Updates disappear | Told in the dialog |

**Unlinked Channel:** nothing changes: server, frames, stream, Dashboard and sign-in page.

**Limits to tell Pranay**
- Every policy change closes every socket of every linked Channel in the Organization. The end of an agent run is such a change. Dashboards show "reconnecting" for about a second.
- After a reconnect, the lists of agents and Tasks can be up to about 10 s old (OD-27 (a) says so for agents). If such a read itself fails, that list stays old until one succeeds. The same holds for agents and Tasks that change in the short moment between the loading of a page and the opening of its stream (5.4).
- **An agent's state, in a Channel with up to 50 agents:** the first change of each agent within 10 s shows at once, whatever other agents, Tasks and heartbeats do meanwhile. Only an agent that changes **again** within the same 10 s can wait, and only until those 10 s are over, if very much else happened in them.
- **With more agents:** if hundreds change at the same moment, the last one shows after at most about 10 s for 100 agents, 20 s for 200, 30 s for 300 and 50 s for 500.
- **A Task** can lag longer when many or long ones change at once, for example after a bulk edit on GitHub, because its whole text is sent. The last of 200 short ones shows after about 30 to 40 s, of 200 with 3 KB each after about 60 to 70 s, of 200 with 10 KB each after about 4 minutes. Loading the page again shows everything at once. Pranay has accepted this (OD-29). **200 Tasks above 48 KB each take about 33 minutes,** because only one goes out every 10 s (the overseer has told Pranay).
- **Those times hold while at most 50 agents change within the same 10 s.** One changed Task still arrives at once, whatever agents do. But when more agents change, many waiting Tasks get less room: 40 Tasks per 10 s beside 60 agents, ten beside 90 or more. If 90 or more agents change in **every** 10 s, the 200 Tasks take a little over 3 minutes when they are short or 3 KB, and about 5 minutes at 10 KB. If 300 agents and 200 short Tasks change once at the same moment, the agents are done after about 30 s and the Tasks after about 60 s. The words of OD-29 do not mention this combination, so Pranay should be told.
- **Behind very many hidden Events a reconnect costs reads.** A page can only name the newest Event it has received. If thousands of hidden ones were stored after it, each reconnect passes them again. Nobody sees this, but it counts toward the 5 million rows a day of the free plan (4.5).
- When an agent registers, its card appears at once. Its line in Activity comes with the refresh, **and a refresh follows only a reconnect**. Registering causes no reconnect, so without one the line comes when the person loads the page again (OD-27 (d)).
- **A refresh keeps at most five pages of history:** the newest 5,000 Events in Activity, and the newest 1,000 of one Agent's or one Task's own history. Somebody who had loaded more loses the older ones from the page and gets them back by loading older Events again.
- **After an unlink,** an open page of that Channel says that access is gone, and "Try again" does not bring it back. A reader with access to the repo has to sign in the ordinary way on the Channel's page.
- One browser holds one session. Signing in at `/#/org` replaces the sign-in for unlinked Channels, and the reverse. That is so today.
- A GitHub comment that already quotes an Update keeps the quote until that comment is next edited (OD-24).
- `GET /api/agents` still makes two checks per agent and can answer 404 with very many. The agent list is then empty, as at a load today, and heartbeats fill it again.
- If names cannot be loaded, the reader is `Person 1a2b3c4d` to their own page, while a Claim still holds their login. Until names load, their own Claim looks like somebody else's (`dashboard/src/lib/state.ts:40`), and they cannot take a Task over for themselves, only for one of their agents (5.1).

---

## 2. What the code does today

**Channel (`worker/src/channel.ts`)**
- `broadcast()` (6624) sends nothing on a linked Channel, because `send()` (6612) refuses. Broadcasts wait for the commit during a registration (6625).
- `insert()` (6530) stores an Event and broadcasts at 6579. `#postUpdate` writes the stamp **after** that broadcast, in the same transaction.
- `peekSeq` (just after `insert`) gives every new Event a higher `seq` than any before it.
- `#admitManagedStream` (5602) checks `after` and ignores it. A refusal is a 404 before the upgrade (5671), so the browser's socket never opens. The attachment holds exactly `managedLease`, `managedSubject`, `managedChannel`.
- `#sendManaged` (6180) is the only way to send on a linked socket. It checks lease, floor, `until` and `recipient()`, then sends, with no `await`.
- `#answerFrame` (6160) gives it a `recipient()` that reads `#socketExecution(ws)` (5981) again and compares it with `sameSender` (6738).
- `#commitFrame` (6055) also refuses a permit that is older than the socket's lease: "a lease renewed under a newer policy, whose push has not arrived, outdates a permit decided before that policy". `#refuseFrame` answers only if both have the same revision. A lease renewal does **not** raise the floor (1190); a frame's permit raises it without closing any socket (6066).
- `streamLeaseCurrent` (`stream-lease.ts:53`) refuses a lease whose policy revision is below the floor. The renewal run then reclaims that socket (1202).
- `queueManagedEnd` (4191) sets `active=0` in the Channel **before** the Organization raises any revision. For a moment only the Channel's table knows that a run is over.
- `invalidateManagedPolicy` (1281) raises the floor and closes **every** socket with 4403, also one admitted under that very revision (5.3). `#renewManagedLeases` is at 1190, `#reclaimManaged` at 1251.
- The managed heartbeat (2966) updates `agents` with SQL and broadcasts nothing. **It has no rate limit,** so a run may change its agent's presence as often as it likes.
- A registration sets `active=1` only at 3988, after its Events and `agent` broadcast were released.
- `GET /api/tasks` and `/api/tasks/:n` (2041) return the Task as stored, with the login of a Person who holds the Claim. The list asks GitHub only until the first sync has succeeded (`tasks.ts`, `ensureSynced`).
- `GET /api/relay` (1899) needs only `workspace.read` and returns fixed settings.
- `GET /api/hosts` (1891) returns only `id`, `person`, `name` and `live`.
- A Takeover (`task.takeover`, 3223-3231) accepts a Person as the new holder only if the name is the caller's own login, **in lower case** (`session.ts:159`). Anything else is 400 `invalid_holder`.
- `prepareManagedQuery` (1361) serves `connector.channel`, `stream.event` and `stream.backlog` with the same history constituent (`:1667`, `:1774`). Its author checks sit in `shared` (1580), and `connector.channel` keeps them only because its wrapper spreads the part (1836-1854). Nothing outside the Channel calls it, and no test sends stamped Updates through it.

**The reader of the history (`worker/src/managed-history.ts`)**
- `managedEventWindow` (104) returns only rows that stored facts do not hide from everybody. **Hidden rows never reach the caller,** so the last row returned says nothing about how far the read has looked.
- **Its condition for a stamped Update (`ADMITTED`) compares only the Workspace** and the authors refused so far. An Update stamped in another Workspace is left out; one whose stamp has the wrong kind is returned.
- If a needed index is still to be built, it runs plain SQL (165) and returns every row, hidden ones included.
- Each window also reads the list of tables and the agents with an active run (131-140, 170-175). `m1_agent_executions` has one row for each agent that ever registered in the Channel (3956) and no index on `active`, so that is one row read for each of them.

**Tasks and agents, for the output budget**
- A Task holds the whole Issue text **and** its Steps, which repeat lines of that text (`worker/src/tasks.ts:101-114`).
- A reconcile runs every 5 minutes (`tasks.ts:41`) and writes each new or changed Issue (`:329-345`, `:422-446`). Each write broadcasts the whole Task (`:531-545`). An unchanged Issue writes nothing (`:446`).
- **A deleted Task broadcasts no `task`** (`tasks.ts:483`), only a `task.remove` Event, which no linked reader gets. The Dashboard does not act on that Event on unlinked Channels either: the card stays until the Tasks are read again.
- `safeAgent` (`worker/src/managed-projection.ts:6`) has eight short fields. With today's ID formats an `agent` frame is about 450 bytes. Only its `presence`, `startedAt`, run and `lastSeenAt` can change.
- `agents.ts` also broadcasts an agent when its name, role, model, proxy mode or open approval prompt changes (`:613`, `:694`, `:715`, `:739`, `:787`, `:945`). A linked reader sees none of these.
- The Dashboard shows `lastSeenAt` only for an agent that is Gone or Stale, and in a tooltip (`CanvasView.tsx:83`, `AgentDetail.tsx:219`).

**Organization (`worker/src/organization.ts`)**
- `channelDecision` (2063) is synchronous and answers for at most 2,000 ms.
- `#admittedAuthors` (2419) does not depend on the reader, apart from an agent's own page.
- `#admittedRuns` (2380) returns an entry for every admitted run, also when no Event is inside its range.
- `#verifyCredentialReference` (1036) has one `await`, a call back to the Channel. Everything after it is synchronous.
- `decide()` does not look at the target for the four reading rights.
- For a Person, all reading rights come together with the role (`principals.ts:13-36`, `humanActions` at `:38`). `workspace.read` without the others does not exist.
- `workspace()` (4281) writes a denied `workspace_denied` row for a reader who is not in the Workspace. The Workspace list calls it for **every** Workspace of the Organization (4366), and so does the Workspace page's roster (759).
- `audit()` (3521) merges equal denials within a minute into one row with a count.

**Identity directory:** a profile's login keeps GitHub's spelling, capital letters included (`github/app.ts:260`, `identity-directory.ts:49`).

**Dashboard**
- With an Organization session, join, Events, persons, agents and relay answer. Accounts is 404 and Tasks may be 503; both fall back to empty.
- `join` returns `{ person: { personId } }`, so `me` is `undefined` (`dashboard/src/data/http.ts:190`). `agent.person` is also `undefined`, so every agent is "mine".
- `GET /api/persons` returns every member as `{ personId }`, without a time zone. `withMe` (`http.ts:656`) compares undefined names and so keeps only the reader. The top bar shows a clock for each Person other than `me` (`nav.tsx:373-388`), and `clock` falls back to the reader's own time (`:358`).
- `cursor` is an encrypted text or `null`, and is sent as `after`. Admission answers 404, so the stream never opens.
- **The page reads agents and Tasks first and opens the stream afterwards** (`store.tsx`, `load`: `snapshot()`, then `subscribe`). On a linked Channel a change in between would leave no mark, because no socket is there yet. Events are safe: `after` brings them.
- `onclose` (`http.ts`, `subscribe`) only tries again, for ever. Nothing asks whether the reader still has access.
- On `reload` the store closes the stream, then calls `snapshot()`. A refusal is retried for ever and the page stays (`store.tsx`, `reload`, `load`).
- `useScopedHistory`, `useEventsById` and `useEventDetail` (`dashboard/src/data/history.ts`) keep rows of their own, outside the store. The first reads again only when `loads` changes, and then starts over with one page and sets `loading` (`:47-53`).
- "Take over" sends `{ kind: "person", person: me }` in two places: the dialog (`takeover.tsx:40`) and the command palette (`palette.tsx:197`), which takes a Task over only for the reader. With `me` undefined, both get the 400 above. A claim or a release does not send `me`.
- A failed first load ends on the error page (`store.tsx:141`), titled "Could not reach the Channel" (`App.tsx:76`).
- The Workspace page prints the Channel's name as plain text (`dashboard/src/org/workspace.tsx:90`).

**Where documents disagree with the code**
- The B4a-2 notes say the Dashboard "shows live". It does not.
- `STATUS.md`, open decision 14, still lists three questions as unasked. They are answered (OD-29, OD-30, OD-32).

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
| "the roster is sent on each connection"; Dashboard refetches it after a reconnect | Not sent. The Dashboard reads the lists of agents and Tasks again within about 10 s of every connection, and the rest of the page at most every 15 s | OD-27 (a). The rest of the page must be read too, because rows go when OD-11 or OD-20 hides them, and names when OD-18 no longer gives them |
| Recipient denials audited "one per minute as today" | One row for each connection and refused kind | OD-27 (b) |
| Over the output budget: "one `reload`" | Only Events cause it. Agents and Tasks have a budget of their own and wait, changed agents first | OD-27 (c) for agents, OD-29 for Tasks, OD-33 for the one rule |
| Presence arrives live | One presence row, written while an agent registers, does not | OD-27 (d) |

**Additions that the approved Part 3 does not name**

| Addition | Reason |
|---|---|
| The Workspace page's Channel name becomes a link | OD-37: "The Channel's name on the Workspace page becomes a link to that Channel … only for people who may read the Channel; everyone else sees the plain name, as today. It changes no access." |
| A local demo script | Pranay asked for exact steps to see live updates on their Mac. The Dashboard has no screen to link a repo or accept an invitation |
| A removed viewer's page is emptied | Approved, answer 5: "A removed viewer is cut off". It only takes away |
| A 404 during a load is tried again | The rights are asked afresh each time. Pranay's OD-23 asks for the history page's failures to be fixed; this is the part that 3A leaves to the Dashboard |
| "Take over" for oneself is not offered while the reader's name is not loaded | The server would answer 400. It changes no access (5.1) |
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

The two registered queries `stream.event` and `stream.backlog` stay **preparation only**. The pump does not use them, and no recipient gets their answer.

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
- **Every admitted run has an entry in `runs`, with its cut range, even when `from` is later than the cut `until`.** That means "none of these Events is inside yet", not "refused". The wait rule of 4.3, step 6, needs this `until`. **It depends on 3A:** `#admittedRuns` must keep returning such an entry (3A, section 3.2, steps 3 and 4). It does at `f942415`. Build 1 checks it (F8). If 3A ends up different, stop and report.

**Refactoring, with one copy of each rule and no change in behaviour**
1. The part of `channelDecision` that builds the reader's context and deadline becomes `#readerContext`. Both callers use it, then call `decide()`.
2. The synchronous tail of `#verifyCredentialReference` becomes `#credentialExecution`.
3. 3A's `#admittedRuns` also returns each run's grant deadline and identity. `authorizeChannelRead` still takes the earliest deadline and still returns only what 3A says.

**Audit:** one denied row for each recipient and kind that is asked for and refused, with reason and action. The pump asks once per connection (4.3), which gives OD-27 (b). As today, `audit()` merges equal refusals of the same subject within one clock minute into one row whose count says how many. No row for a hidden author or run: nobody asked for that author.

### 4.3 Channel: the pump (new `worker/src/managed-pump.ts`)

The pump decides nothing about access. It gets callbacks for reading rows, asking the Organization, the time, and `#sendManaged`.

**Hold it in an ordinary field and call it with `?.`**, as `frameQueues?.` is. `managed-broadcast.test.ts` builds a Channel without its constructor, and a `#` field would throw there. `managed-pump.ts` never calls `ws.send`.

**Marks.** On a linked Channel `broadcast()` calls `managedPump?.mark(message)` and returns.

| Message | Mark |
|---|---|
| `event`, stored | "Events wait" |
| `event`, local | Nothing |
| `agent` | That agent: **changed** or **slow**, see below |
| `task` | That Task number (build 2b; nothing before) |
| Anything else | Nothing |

Also mark an agent:
- after a managed heartbeat commits: **changed** if its presence differs from the stored one before the heartbeat, otherwise **slow**;
- at 3988, when a registration sets `active=1`: **changed**. The earlier broadcast came while the run was not active yet.

**Changed and slow**
- An `agent` broadcast is **changed** only if presence, `startedAt` or the run differ from what the pump last saw for that agent, or if it has seen nothing yet. The pump keeps this small map up to date also while nobody watches. Otherwise a new name, model or approval prompt, which no linked reader can see, would use up the room for real changes.
- A slow mark is sent at most every 15 s for each agent.
- A slow mark never replaces a changed one that still waits. Sending an agent clears both.

**First and later changes.** For each socket and window (see "Output budget"), the pump remembers which agents it has already sent **as a changed agent**.
- **First change:** a changed mark of an agent that is not on that list. It goes first.
- **Later change:** a changed mark of an agent that is on the list. It counts under the slow marks' limit, but goes before them and does not wait 15 s.
- A frame for a slow mark does not put an agent on the list. Otherwise a mere heartbeat would make the agent's next real change wait.
- When the window ends, the list is empty again. A later change that still waits is then a first change.

Marks for agents and Tasks go into a small set for each socket. With no linked socket open, no such mark is kept. **A mark that is repeated keeps its place,** and what is sent is always the latest state. Otherwise an agent or a Task that changes often would never get its turn.

**So an agent's last state always arrives,** as long as the reader may see that agent. A mark is cleared by a successful send, and a change after that send makes a new one. Each agent has at most one waiting change, and new ones go behind it, so nobody can be overtaken for ever.

**Marks that can never be sent are dropped.** Otherwise they would stay for ever and keep the pump asking.

| Mark | Dropped |
|---|---|
| Of a kind this socket was refused | With the answer that refuses it. From then on `mark()` keeps no mark of that kind for this socket |
| Of an agent whose run was asked about and is not in the answer | With that answer, for each socket that may see agents. If the run is admitted later, its next heartbeat or change makes a new mark, and a change of rights reconnects everybody |
| Of an agent without an active association, or a gone one | As soon as the Channel's own table says so: before asking (step 3) or at the send (step 6) |
| Of a Task that is no longer stored | As soon as reading it finds nothing, before asking or at the send. The card stays on an open page until its Tasks are read again, as on an unlinked Channel |

Only an answer that counts for the socket (step 5) drops anything. A mark that only has to **wait** stays and sets the timer instead: a slow mark inside its 15 s, and any mark that finds no room (step 3).

**A mark never sends in the same step.** The flush starts from a timer, at most every 250 ms. Otherwise it would read an Update before its stamp is written, treat it as unstamped, hide it, and move past it.

**On the attachment:** one new field, `managedStream: { after, refused? }`.
- `after` is the cursor: this socket has passed every stored Event up to this `seq`, sent or hidden. It is written at admission in the same step as the accept. It need not be the `seq` of a stored Event.
- `refused` lists the kinds this connection was refused (below).
- `#reclaimManaged` clears the field together with the lease.

| `?after=` | Cursor |
|---|---|
| Missing | Newest stored `seq`, or 0 if there is no Event |
| Beyond the newest | The same |
| Otherwise | That number, and the pump is woken |

A socket without the field is set to the newest.

**Reading the Events after a cursor.** The reader's SQL returns no row that stored facts hide from everybody, so the last row returned does not say how far the read has looked. The pump relies on this contract of the reader (half C's plan, 3.1 to 3.4):
- It takes `page`. One reader walks at most 10,000 rows in `seq` order (the "near walk") before it searches the indexes, or the table if an index is too large (the "far search").
- `nextInternal` is the last row **walked** in the near walk, which may be a hidden one. In the far search it is the last row returned; hidden rows after it are walked again by the next reader.
- `exhausted` is true only if nothing is left. Then `nextInternal` may be missing or stand still.
- While an index is still to be built, it is plain SQL as today: hidden rows are returned, and `exhausted` is true only for an empty window.

For each group, in one synchronous turn:
1. Read `newest`, the highest stored `seq` (once for the whole flush), **before** any window. New Events get a higher `seq` (`peekSeq`), so whatever is stored later lies beyond `newest`.
2. Make a reader with `forward`, `start` = the cursor, no filter, **`page: 1000`, and empty lists for the refused authors and agents.** Sockets share a window, and who was refused for one socket must not hide a row from another.
3. Read a window. **While it has no row and is not exhausted, read the next one from its `nextInternal`, with the same reader.** With half C's reader that is at most one more: the first passes up to 10,000 hidden rows, the second is the far search. Otherwise a new reader in every flush would walk 10,000 rows again and never reach the search. If the window is not exhausted and `nextInternal` is missing or does not grow, the flush ends like a failed call.

**The window is at its end** if it is `exhausted`, or if its `nextInternal` is `newest`. The second matters while an index is still to be built: there a window with a row is never `exhausted`, and a socket on a busy Channel would never count as caught up. It also covers a near walk whose 10,000 rows end exactly with the table.

If half C's code differs from this contract, stop and report.

**One flush** (one at a time)
1. Take the sockets that are open and whose lease is current. A socket that a push has just closed still holds a current lease (5.3), so "open" must be tested. For an agent's socket, `#socketExecution(ws)` must hold; keep its result as "the sender asked about". **A socket that rests stays in:** a rest holds back Events only. A socket that is in a delay of its own (4.4) is left out until that is over. Whether a window of the second share has ended is looked at here and nowhere else, so a window never changes in the middle of a flush.
2. Read `newest`. Group the sockets by cursor: at most 8 groups a flush, newest first, at most 1,000 rows in all. **A socket whose cursor is `newest`, that was refused Events, or that rests, is in no group,** and nothing is read for it. Its agents and Tasks go on. If Events wait for a resting socket, the pump sets its timer to the end of the rest. Read each group's window as above.
   - The 1,000 counts rows that the reader **returns**. Hidden rows that it only walks do not count.
   - A group is read only while room for at least 500 rows is left, so that no window is tiny. A group that was left out, by the 8 or by the rows, waits for the next flush, and the pump flushes again after 250 ms without a new mark.
3. **Hide before asking,** as 3A's `runningAuthors` does: an unstamped row whose `at` is not a date, one whose agent has no active association, one that `managedStoredEvent` refuses, a stamp of another Workspace, and a stamp that names no valid author, for example because its kind does not fit the Event's actor. A mark of an agent without an active association is dropped. Otherwise one bad row would make the whole call `invalid_flush`, retried for ever for everybody. The reader's SQL already leaves out some of these rows, but not all, and none while an index is still to be built. So the pump checks them itself.

   **If a group has no row left now, all its sockets move their cursor at once,** by the table in step 7. Nothing in the window can be shown to anybody, so no answer is needed, and `events` is not asked for them. This is the usual case behind hidden Events.

   Then build **one list for all groups**:
   - each author of a stamped Update once;
   - **each agent once**, from unstamped rows and agent marks together. `from` is the earliest and `until` the latest time any of them needs. A mark needs only "now", and looks only at whether the run was admitted. 3A's validator refuses an agent named twice;
   - agents of rows first, then first changes, then later changes, then slow marks. Marks that would pass 1,000 runs wait for the next flush;
   - **what no socket can send now is not asked about:** a slow mark inside its 15 s, and marks of a kind for which the rule of the second share says that not one more message fits. It is asked with 640 bytes for an agent and with the size of the first waiting Task. The pump sets its timer to the earliest moment at which that changes, the end of the 15 s or of the window, instead of asking every 250 ms for nothing. If nothing is left to ask about, there is no call.
4. Note `askedAt`. Ask once for all recipients, through `authorityRequest`. More than 250 recipients are split, each call with its own `askedAt`.
5. When the answer arrives, drop it whole if its revision is below the floor: it then counts for no socket. Otherwise `observeRevision`, as frames do. **It then counts for a socket only if that socket's lease has the same policy revision:**
   - **Lease newer than the answer:** it was renewed meanwhile under a newer policy, which outdates the answer, also when the push has not arrived. `#commitFrame` has the same rule. The socket is skipped: nothing is sent, refused, moved or dropped for it.
   - **Lease older than the answer:** nothing is sent, and the socket ends as it does today.

   **An answer that does not count starts another flush after 250 ms, without a new mark.** Otherwise what waits for that socket would lie there until something else happens. It uses the socket's own delay (4.4), and only for a socket that is open and whose lease is current **at that moment**. This cannot run for ever:
   - *Lease newer:* the lease came from the Organization, whose revision only grows. So the next answer is never older than that lease. It can fail to count again only if the policy has changed once more.
   - *Lease older:* `observeRevision` has just raised the floor above that lease, so it is no longer current. The socket gets no delay and no timer, step 1 leaves it out, and the renewal run reclaims it.
   - Whatever else might keep the two apart, the delay doubles up to 5 s.
6. For each socket, Events first and in `seq` order, then first changes, then Tasks, then later changes, then slow marks. Build **this recipient's** value and call `#sendManaged`.
   - Each unstamped row is compared with the returned range by its own time.
   - **A row a little ahead of the Organization's clock is not hidden, it waits.** The Organization cuts `until` at its own clock. If the run was admitted and the row's time is later than the returned `until` by at most 5,000 ms, stop at this row for this socket, and flush again after 250 ms. This holds also when the row is the only one, so that `from` is later than `until` (4.2). The Organization's clock moves on, so the wait ends by itself: normally after milliseconds, and always within about 5 s. A row further ahead is hidden, as the read hides it, and the cursor passes it.
   - `until` is the earliest of `askedAt + ANSWER_MS`, the recipient's deadline and, for unstamped rows and agents, the run's deadline.
   - `recipient()` for a Person: socket open, same subject as asked, same binding operation, Workspace and generation.
   - `recipient()` for an agent: socket open, and `#socketExecution(ws)` is not null and `sameSender` as the one asked about. This is the same rule as `#answerFrame`. It sees a run that `queueManagedEnd` ended before any revision rose.
   - For unstamped rows and `agent` frames it also checks the **author's** association (4.1).
   - It does not check the lease, so a missing lease check in `#sendManaged` still shows in a test.
   - Agents and Tasks are read from storage at this moment.
7. **Move the cursor, for each socket on its own,** only after a successful send, or silently past a row that is hidden from this recipient:

| What happened in this window, for this socket | Cursor | Then |
|---|---|---|
| **A row waits** for the clock, or the send of an **Event** was refused | Directly in front of that row: its `seq` less 1 | It is read again: after 250 ms, or after the socket's own delay (4.4) |
| **Everything was sent or is hidden** from this recipient, and the window is not at its end | `nextInternal` | Flush again after 250 ms, **without waiting for a new mark** |
| The same, and the window is **at its end** | The `newest` of step 2 | The socket is caught up |

   - **A refused `agent` or `task` frame changes nothing here.** Events go first, so by then this window's Events are done, and the cursor moves by the row of the table that fits them. Otherwise they would be sent a second time.
   - `seq` less 1 is safe: everything before that row was sent or is hidden, and no Event can be stored there later. So hidden rows in front of a waiting row are not read again at every try.
   - `newest` is always the value of step 2, never one read after the answer. An Event stored while the check was pending has a higher `seq` and would be lost.
   - **All sockets that are caught up have the same cursor,** hidden Events or not, and so form one group from the next Event on.
   - An answer that failed or does not count for a socket moves nothing.

**Output budget: two shares that never mix.** The approved total of 200 messages or 512 KB per 10 s stays, with the one exception of OD-29 below. A window opens with a share's first message and lasts 10 s. One that ends while a check is pending ends for the next flush (step 1), so it can last up to 2 s longer, never shorter.

| Share, per socket and 10 s | Limit | When it is used up |
|---|---|---|
| Events | 100 messages or 384 KB | One `reload`, cursor to the newest, Events rest for 30 s |
| Agents and Tasks | 100 messages or 128 KB | They stay in their set and wait. Never a `reload` |

So whether a page is told to reload depends on Events alone, however many agents there are (OD-27 (c)).

**Inside the second share: one rule, checked at every send (OD-33)**

It is one function without state, in a file of its own, `worker/src/managed-stream-budget.ts`. "Other" means a later change or a slow mark. KB is 1,024 bytes, and a size is that of the frame as sent, in UTF-8.

```ts
export function fits(sent: Sent, kind: "first" | "other" | "task", bytes: number): boolean {
  // What this window would hold with this message in it.
  const { first, other, tasks, firstBytes, otherBytes, taskBytes } = plus(sent, kind, bytes);
  const shared = otherBytes + taskBytes;
  return (
    first + other + Math.max(0, tasks - 10) <= 90 &&                 // C1
    other <= 40 &&                                                   // C2
    tasks + other <= 50 &&                                           // C3
    ((kind === "task" && tasks === 1) ||                             // the first Task of a window: any size
      ((kind === "first" || shared <= 96 * KB) &&                    // B1
        firstBytes + Math.min(shared, 96 * KB) <= 128 * KB))         // B2
  );
}
```

**The pump has one method that sends an `agent` or a `task`.** For each single message it measures the frame, asks `fits`, calls `#sendManaged`, and only after a successful send replaces the counts by `plus(...)`. Step 3 asks the same function. The pump gets the function as one of its callbacks, so a test can watch and replace it (L22).

**Why it holds in every order.** The rule looks only at sums, and a sum does not depend on the order. Every accepted message left C1, C2 and C3 true, so they are true at every moment. An `agent` frame has at most 640 bytes (L16b checks it).

- **A first change has room while fewer than 50 different agents have had one.**
  - *Messages:* "other" plus the Tasks beyond the tenth are never more than 40. With up to ten Tasks that is C2; with more it is C3 less ten. So 50 + 40 = 90 fits C1.
  - *Bytes:* 50 × 640 = 32,000, and the rest counts as at most 98,304. Together 130,304, below 131,072.
- **Each of the first ten Tasks of a window has room.**
  - *Messages:* C1 does not change, because the tenth is not passed. 10 + 40 = 50 fits C3.
  - *Bytes:* the first Task goes whatever its size. **Together the first ten have at least 71 KB:** "other" takes at most 40 × 640 = 25,600 of the 98,304, which leaves 72,704. First changes and "other" together are at most 90 messages, 57,600 bytes, which leaves 73,472 of the 131,072.
- **No total is passed.**
  - *Messages:* C1 gives at most 90 plus the first ten Tasks: 100.
  - *Bytes:* once a second Task has gone, B1 and B2 held for everything, so the window has at most 128 KB. The same is true without a Task. With exactly one Task, everything beside it is at most 57,600 bytes. **So only one Task frame of more than 71 KB can pass the 128 KB, by less than its own size.**

**What the check of the proposed rule showed.** The three conditions on messages are right as proposed. For the bytes, the fifth version had a gap of the same kind: 90 first changes (57,600 bytes at the longest) and then 96 KB of Tasks made about 152 KB, because Tasks did not look at what first changes had used. B2 now holds for both.

| In this order | May use, in each window | So always has |
|---|---|---|
| 1. First changes, one for each agent | 90 messages, less "other" and less each Task beyond the tenth | Room for 50 agents, whatever went before |
| 2. Tasks (build 2b) | 50 messages less "other", and 100 less first changes and "other". 96 KB less "other" | Ten messages and 71 KB, whatever went before. The first of a window at any size |
| 3. Later changes of the same agent | Together with slow marks 40 messages, and only what 1 and 2 leave of the 90, the 50 and the 96 KB | Nothing in this window. In the next one it is a first change |
| 4. Slow marks | What is left of that | Nothing. They only move the "last seen" time |

- **An agent that changes all the time cannot use up the room of the others.** It has one first change in each window; the rest counts under the 40. With a flat limit of 90 for all changes, three agents that change at every flush would use it up in about 8 s, because heartbeats have no rate limit.
- **Why Tasks go before later changes:** otherwise such agents would push the Tasks down to ten in each window, and the times of OD-29 would no longer hold.
- **Tasks go in the order of their marks.** One larger than what is left waits for the next window and goes first there; those behind it wait with it. The first **Task** of a window is always sent, whatever its size. So nothing waits for ever.
- **A very large Task** leaves first changes their room, because it counts against them only up to the 96 KB. Events have their own share. **In that one window the 512 KB can be passed once, by less than the size of this one frame;** no second one goes out in it. OD-29 allows it: "one very large Task may briefly exceed the limit of 512 KB per 10 seconds, so that it cannot wait forever".

**How long something can wait**

| What | Per 10 s | The last one shows after |
|---|---|---|
| First change of an agent, while at most 50 different agents have one in that window (always so in a Channel with up to 50 agents) | All | No wait |
| Later change of the same agent in the same window | 40, together with slow marks and after Tasks; fewer once more than 50 first changes have gone | No wait while there is room, otherwise when the window ends, so at most 10 s. With more than 90 agents waiting then, in its turn |
| More agents at the same moment, when no others changed just before | 90; in a window that Tasks, later changes or slow marks already used, at least 50 | At most 10 s for each further 90 beyond the first 50: about 10 s for 100 agents, 20 s for 200, 30 s for 300, 50 s for 500 |
| One Task | Sent in the next flush, whatever agents do | No wait while at most ten Tasks change in the same 10 s and their texts together stay below about 71 KB; otherwise at most 10 s, or its turn |
| 200 Tasks, frames up to 1.9 KB | 50, by messages | 30 to 40 s |
| 200 Tasks, frames of 3 KB | 32, by bytes | 60 to 70 s |
| 200 Tasks, frames of 10 KB | 9, by bytes | About 4 minutes |
| 200 Tasks, frames above 48 KB | 1 | About 33 minutes |
| The five rows above hold while at most 50 agents have a first change in each window. With more: | 40 Tasks beside 60 agents, 10 beside 90 | If 90 or more agents change in every window: a little over 3 minutes for 200 short or 3 KB Tasks, about 5 minutes at 10 KB (seven or eight in each window) |
| 300 agents and 200 short Tasks at the same moment, once | First 90 agents and 10 Tasks | Agents about 30 s, Tasks about 60 s |
| Slow marks | 40, so about 120 agents each 30 s | Later still while Tasks, later changes or more than 50 first changes use the room |

**`reload` for a backlog:** if more than 100 Events (`MAX_STREAM_REPLAY`) visible to this recipient are in the window, or have been sent since it was last caught up (step 7), send one `reload` and move the cursor to the `newest` of step 2. Hidden rows never count, neither those the reader leaves out nor those refused in step 3 or by the answer. The count is in memory; after an eviction it starts at 0, so that at most 100 more Events go out before a `reload`.

**Refusals remembered:** a kind that is refused goes into `managedStream.refused`, and the pump does not ask for it again on that connection. A `null` counts as all kinds. It is on the attachment because an idle Channel hibernates; kept only in memory, the same connection would leave a row again and again. Any change of rights closes the socket, so this cannot hide a new right. No allowed answer is kept after its flush. **The cursor of a socket that was refused Events is never read again,** neither by a flush nor by a renewal run, because it could only wake the pump for nothing.

### 4.4 When something goes wrong

| What happens | Result |
|---|---|
| Organization slow, unreachable or refusing the whole call | Nothing sent, no cursor moves, marks stay. **The pump** tries again after 250 ms, doubling to 5 s. Only a failed call delays the whole pump |
| Answer older than 2 s, or a single send refused although the socket is open | Nothing more is sent to that socket in this flush, and its marks stay. **If the refused frame was an Event,** the cursor stands directly in front of it. **If it was an `agent` or a `task`,** the cursor moves as step 7 says, because the Events before it are done. The socket gets its own delay |
| A lease is renewed under a newer policy while an older question is pending, or the answer is below the floor | The answer does not count for that socket. The socket gets its own delay, and is asked about again without a new mark |
| **A socket's own delay** | It belongs to that socket alone; the pump goes on for the others. 250 ms, doubling to 5 s. It ends with a successful send, or with a flush whose answer counted and in which no send to this socket was refused. It is set only for a socket that is open and holds a current lease |
| Revocation while a check is pending, or between two sends | The floor rises and the next `#sendManaged` refuses |
| Revocation push lost | The next flush asks afresh and is refused. An idle socket ends at its renewal, within 5 s, having received nothing |
| Push lands just after a socket was accepted at that same revision | The socket is closed. The client connects again with the same `after`, so nothing is lost (5.3) |
| One recipient refused | Nothing for that socket. The others are not affected |
| Unlink or relink during a check | The binding differs, so nothing is sent. `prepareBinding` closes the sockets and clears the pump |
| An author's run ends while the check is pending | Its unstamped rows and agent frame are held back. Its stamped Updates still go out (OD-3) |
| The recipient's own run ends while the check is pending | That socket gets nothing more |
| A run ends while one of its rows waits for the clock | The next window no longer returns the row, and the cursor passes it |
| Rolled-back write | A harmless mark: the flush finds no row |
| Hibernation | Cursors and refusals are on the attachments. A timer or call in flight keeps the object awake, also the timer of a flush that follows without a mark |
| Eviction | Marks are lost. Each renewal run compares the newest `seq` with the cursors, **except those of sockets that were refused Events**, and wakes the pump. A socket that is caught up stands at the newest, also behind hidden Events, so it does not wake the pump. An agent comes back with its next heartbeat, a Task with its next change or load |
| Slow client | The output budget bounds what is queued. I know of no backpressure signal for these sockets |
| Everybody reconnects | Each client waits a random 250 to 1,250 ms. One admission call each; backlogs with the same cursor share a window and one question |

**Known difference (OD-27 (d)):** the presence Event that a registration writes is stored before its run is active, so it is not sent live. The `agent` frame at 3988 shows the agent. The Event appears with the refresh after the next reconnect, or when the page is loaded again.

### 4.5 Cost

| Situation | Organization calls | Rows |
|---|---|---|
| Nobody watching, or nothing happening | 0, beside today's lease renewals | One `MAX(seq)` per renewal run |
| 20 Events within 250 ms, 50 sockets | 1 | Channel: the new rows and their stamps, and what each window reads (below). Organization: the state once, about 5 rows for each agent recipient, 2 for each author, one scan of the runs |
| 50 agents heartbeating every 30 s | At most 4 a second | One scan of the runs each. No Event is read: every cursor is at the newest |
| 200 long Tasks waiting | One flush at the start of each window, and those that Events and agents cause | The Tasks that go out, and the first waiting one in each flush |
| A page opened, or loaded again after a `reload` | The admission | One more read of the agents and the Tasks, 2 to 7 s later |
| One policy change, 50 Dashboards | 50 admissions, plus one refresh each, spread over 2 to 7 s | Each reads agents and Tasks. With history and names, if those were last read at least 15 s ago, it is a normal page load without a join |
| A policy change every second, 50 Dashboards | 50 admissions a second. Each Dashboard reads the agents and the Tasks about every 5 s, so together about 10 reads of each a second; history and names at most every 15 s, about 3 reads a second | Two checks per agent and read. `history.runs` (3A) can make that cheaper later. The Task list comes from the Channel's own storage, but carries every text |

**Rows read for the Events of one group.** All numbers are calculated from the code and from the measurements and estimates in half C's plan.

| Behind the cursor | Rows read | How often |
|---|---|---|
| Nothing | 1, for `newest`, for the whole flush | Each flush |
| *n* new Events | *n*, a lookup of the stamp for each Update, the list of tables, **and one row for each agent that ever registered in this Channel** | Once. The last part comes back with every window until B4a-6 prunes `m1_agent_executions` |
| Up to 10,000 hidden Events | The same with their number. No Organization call if nothing is left to ask about | Once for each connection. A second flush does not read them again |
| More hidden Events, indexes built | 10,000, then what the far search needs: next to nothing for wakes of ended agents, up to about 65,000 in all behind many calls of agents that still run | The same, in one flush |
| More hidden Events, index too large | Every row behind the cursor: 100,000, 300,000 or 1,000,000, in about 35, 55 or 130 ms on a developer's Mac (half C's estimate), during which the Channel answers nothing else | The same, in one flush |
| Hidden Events, index still to be built | Every row, 1,000 in each flush, so 4,000 Events a second | The same. 10,000 take about 2.5 s; with more, the page itself does not load (3A) |
| A thousand or more Updates by an author whom only the Organization refuses | They are returned: 1,000 in each flush, with one question each | The same |
| A row that waits for the clock | That row and what came after it, all written within about 5 s | At most about 20 times |
| A failed Organization call | The whole window again | At most every 5 s |

- **Each new connection starts at the newest Event that its page has received.** Telling it more would show that hidden Events exist. So after every policy change these reads are repeated: once for each flush in which such a connection arrives, about 4 or 5 for 50 Dashboards, not 50. On a Channel with 1,000,000 hidden Events and an index that is too large, that is about 5 million rows for one policy change, a whole day of the free plan. It belongs to the point that STATUS (open decision 2) already lists before any deployment.
- **The worst flush** has 8 groups that are all more than 10,000 rows behind, each with its own walk and search. After a reconnect most pages name the same Event, so they are one group.

**The builder measures**
- one `authorizeStreamFlush` with 250 recipients, 100 authors and 100 runs, with 1,024 stored runs. Over 500 ms: lower the 250 until it fits;
- the rows and the time of one flush with one new Event and 1,024 agents in the Channel's table; behind 50,000 hidden Events with indexes built; and behind 100,000 with an index that is too large.

All numbers go into the notes.

---

## 5. Dashboard design

**How it knows a Channel is linked:** `join` answers with `personId` and no `name`. Everything below exists only then; the unlinked path does not change.

**New `dashboard/src/data/linked.ts`**, used by `HttpChannelSource`. The constructor gets an optional fourth argument, because a frozen test calls it with three.

### 5.1 Names (OD-18)

- **Source:** the Workspace page's own answer, `GET /api/m1/workspaces/:id/roster` (`worker/src/workspace-api.ts:251-277`). The rule is therefore the same by construction, and the server does not change.
- **Finding the Workspace:**
  1. When the Workspace page shows the link (build 4), it stores the ID in `sessionStorage`, under the repo's name. A reader who follows the link in the same tab causes no search. Otherwise the first load in a tab searches. A reload of the tab never does.
  2. The roster's `workspace.channel` must equal this repo. If not, or if the roster answers 404, forget the ID and search once.
  3. The search asks `GET /organizations`, then each one's `/workspaces`, following pages, until `channel` equals this repo. The result is stored. It runs at most once per page load.
- **Label:** `personFromLogin(login)` if a profile exists, otherwise `Person ` and the first 8 characters of the ID. If somebody else's label equals `me`, use the short ID.
- **`me`** is the reader's own label. An agent's `person` is the label of its `ownerPersonId`, so "mine" is right for agents even without names. For the reader's own Claims it is not (section 1, last limit).
- **Every** Event, agent and Person goes through one adapter: snapshot, older pages, scoped pages, `ids`, wakes, summary and live frames. An Event by `{ personId }` becomes `{ kind: "person", person: <label>, personId }`, which ends both "undefined" places.
- **When the names change, everything loaded is labelled again** from its `personId`, by one function that the store and the hooks in `history.ts` use. Otherwise an old login would stay on a row whose own read had failed. A chosen Person filter that is no longer offered is cleared, for the same reason.
- **Live:** an unknown ID causes one refetch, at most every 30 s, and shows the short ID meanwhile. A refetch **replaces** the map.

**"Take over", for the reader themselves.** The server takes only the caller's own login as a Person, in lower case (section 2).
- The state gets an optional field `myLogin`. When the reader's profile is loaded, it is `personFromLogin(profile.login)`: the profile keeps GitHub's spelling, so `Alice-Dev` sent as it is would get the 400. It is `null` when the profile is not loaded, or when `personFromLogin` gives `null`. An unlinked source does not have the field, and then `me` is used as today.
- **With `myLogin`,** the dialog (`takeover.tsx`) and the palette (`palette.tsx`) send it.
- **With `null`, taking over for oneself is not offered, and the page says why.** The dialog leaves out "Me" and says "Your name has not loaded, so you cannot take this Task yourself. Load the page again." The reader's own agents stay, because they are sent by Agent ID. If there are none, its "Take over" button is disabled. The palette lists the Stale Tasks disabled, under the same sentence.
- The dialog remembers the chosen **holder**, not its place in the list. Otherwise names that load while it is open would put "Me" in front and change the choice.
- This changes no access: the server decides as before, and would have answered 400.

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

A removed viewer's page is empty about 6 s after the 4403, or after the first refused read. If the binding is being changed at that moment, a reader with access could be shown this page; "Try again" brings the Channel back once it is linked again.

**After an unlink "Try again" cannot help.** The page holds an Organization session, and an unlinked Channel does not accept one (`worker/src/auth.ts`, `readCredential`; `managedRequest` answers 404 unless linked). A reader with access to the repo opens the Channel's page again and signs in the ordinary way. No code is added for this case (sections 1 and 10).

**A connection that is closed as soon as it opened.** This happens to readers with full access. The Organization pushes a policy change after its commit has answered. A socket can be admitted under the new revision before the push lands, and `invalidateManagedPolicy` then closes it with 4403, because it closes every socket. An unacknowledged push is sent again by the alarm, first after about a second, so it can happen twice. The design handles it:
- The connection **opened**, so it does not count as a failure and never starts the probe. The next one comes after 250 to 1,250 ms.
- It received nothing, so `after` is unchanged and the next connection gets everything.
- If instead the next connection is refused before it opens, because the push raised the floor above its lease, the probe answers 200 and nothing is emptied. A probe that meets the same change is one refusal, and three are needed, 2 s apart.

### 5.4 Refresh after a reconnect, and after a page is opened

New optional method `resync()` on `ChannelSource`, for two groups of parts.

**The lists of agents and of Tasks: at most about 10 s old after any connection (OD-27 (a) for agents).**
- When the stream is live, a timer of a random 2 to 7 s starts, then `GET /api/agents` and `GET /api/tasks` are read. A managed read ends within 2 s, or is refused. A refused one is asked again after 1 s.
- **It starts after every connection:** the first one, one after a `reload`, and every reconnect.
  - *After a reconnect:* agents and Tasks that changed while no socket was there left no mark. Under the 15 s limit below, a Task could be about 17 s old.
  - *After the first one and after a `reload`:* the page had read agents and Tasks before that stream opened (section 2). Without the timer it would show the old state until the next change. History needs no second read, because `after` brings the Events.
- **Reconnects that follow each other:** a later reconnect never postpones a timer that is running. One that comes after the read has begun starts a new timer. The 15 s limit below does not apply to these two lists.
- If the stream drops while the timer runs, the timer goes on and still reads both.
- **What cannot be promised:** if a read itself keeps failing (server down, or a policy change during each read), that list stays older until one succeeds. Agents are tried again after 1 s, doubling to 10 s. Tasks follow the slower rhythm at the end of this section, because before the first sync each such read asks GitHub.

**Everything else: history and names. At most every 15 s.** It runs with the same timer if the last full refresh began at least 15 s ago, otherwise when 15 s have passed. The load of the page counts as a full refresh.
- **Activity:** it reads as many history pages as are loaded, at most 5 (1,000 Events each), and drops older ones.
- This removes rows of an agent revoked for good, Task numbers the reader lost, and old names, and it brings the late Activity line of 4.4. The scroll position and `loads` stay.
- A new counter, `refreshed`, makes the three hooks in `history.ts` read their own rows again. It never changes on an unlinked Channel.
- **An Agent's or a Task's own history** (`useScopedHistory`): it reads as many pages as that view has loaded, at most 5 (200 Events each), newest first, and replaces them in **one** change. Until then the old rows stay. **`loading` is not set**, so nothing flashes and "Show older" keeps its place. `olderBefore` comes from the last page read, so "Show older" goes on from there. Today's effect on `loads`, which starts over with one page, stays as it is for a real `reload`.
- `useEventsById` and `useEventDetail` also keep what they show until the new answer is there.
- If the reader loads an older page while a refresh is reading, the refresh drops its result and reads again with the new number of pages, still at most 5.

**Both groups:** what arrived live since the read began wins over the read. A `reload` cancels a waiting refresh; the stream it opens afterwards starts the timer anew.

**What a failed part does**

| Part | 403 or 404 | 503, another error, or no answer |
|---|---|---|
| Names, agents, Tasks | Counted only if the stream stayed live during the read; otherwise a policy change caused it, and the next reconnect reads again. Asked once more after 1 s. If refused twice, **that part is cleared**: names become short IDs everywhere, agents and Tasks are empty | Keeps what it has |
| History, scoped history included | Tried again, as in 5.2. If it still fails, keeps what it has. A 404 can be a passing fault there, and the probe, not this read, says whether access is gone | Keeps what it has |

While history, Tasks or names have failed, they are read again after 5 s, doubling to 60 s.

### 5.5 Workspace page and dialog (build 4)

- **The link (OD-37).** `org/workspace.tsx:90`: the Channel's name becomes a link to `/<owner>/<repo>` only if `roster.you.actions` contains `channel.history.read` and `channelKey` accepts the name. Everyone else sees the plain name. Its ID is stored as in 5.1. An Organization admin outside the Workspace has no such action; the link would lead them to a 404 and a sign-in page that replaces their session.
- **The dialog.** `org/views.tsx:484`, added after today's text: "All its Updates then disappear for everyone, in every Workspace. A GitHub comment that already quotes one keeps the quote until that comment is next edited." It does not say "for good", because after an unlink everyone with access to the repo sees every stored Update (OD-17).

---

## 6. Denied cases

| Who or what | Exact answer |
|---|---|
| Nonmember, other Organization or Workspace, revoked or expired credential, no `channel.subscribe`, malformed `after`, wrong Origin | 404 `{"ok":false,"reason":"resource_denied"}` before the upgrade, as today |
| Recipient without history, Update or agent rights | No `event` and no `reload`. The socket stays open |
| Recipient without `agent.view` | Also no `agent` |
| Recipient without `task.read` | No `task` frame. Events carry no `task` key |
| Agent recipient whose own run has ended | Nothing at all |
| Update of an agent revoked for good, an Update stamped in another Workspace, a stamp of the wrong kind or otherwise wrong | No frame, cursor moves on |
| Unstamped row by a Person, an addressed one, one by an ended run, one from before the run, one with an unreadable time | No frame |
| Gone agent, or an agent whose run is not admitted | No `agent` frame |
| Rights lost while connected | Close 4403. Reconnecting gives the 404 above, and so do the reads and the probe |
| Malformed `authorizeStreamFlush` (internal only) | 403 `invalid_flush`, no facts |

A recipient cannot tell that a hidden row exists: no frame, no count, no `reload` and no cursor is ever shown. The time a flush takes can still depend on hidden rows, as for reads.

---

## 7. Tests and mutations

### 7.1 Tests

**Two rules for the Channel's tests**
- **"Index pending"** means that `events_said` is still to be built, as `without(f, { pending: ["events_said"] })` makes it in `managed-history-busy.test.ts:752`. Each test file that needs it gets its own copy of that helper; the busy file does not change. The reader then returns every row, so the pump's own checks are what hides them.
- **"Without a new mark"** (L8, K3e) means that the test also holds off the lease alarm, as `managed-stream-admission.test.ts:228-230` does. Otherwise the renewal run wakes the pump after about 2.5 s, and the Event arrives although the protection is gone.

**`worker/test/managed-stream-budget.test.ts`** (build 2a; the function `fits` alone, no Channel)

The test starts with an empty window and adds one first change, one "other" message or one Task wherever `fits` allows it, until no new state appears. So it visits **every state that any order of events can reach**. The counts alone have 84,501 states, calculated by hand. The promises are written with the test's own numbers, not with the constants of the product. Each run ends in one assertion on the list of broken promises.

| | Test |
|---|---|
| U1 | keeps every promise about messages, in every reachable state, with frames of one byte: a first change fits while fewer than 50 have gone; a Task fits while fewer than ten have gone; never more than 100 messages. Also, so that the times of OD-27 and OD-29 stay: with no Task and no "other", a first change fits up to the 90th; with no "other" and at most 50 first changes, a Task fits up to the 50th |
| U2 | keeps every promise about bytes, in every reachable state, with `agent` frames of 640 bytes and about 20 pairs of sizes for the first and the further Tasks: 1 byte, 1.9 KB, 3 KB, 7,270 bytes, 9,830 bytes, 10 KB, 48 KB and one byte more, 72,704, 73,472 and one byte more, 96 KB and one byte more, 300 KB. A first change fits while fewer than 50 have gone; the first Task always fits; the first ten fit while together they have at most 72,704 bytes; more than 128 KB only with exactly one Task, and then at most 57,600 bytes beside it |
| U3 | gives the figures of 4.3. Alone: 90 first changes, 40 "other", 50 Tasks. After 50 first changes of 640 bytes: 50 Tasks of 1.9 KB, 32 of 3 KB, 9 of 10 KB, 1 above 48 KB. After 60 first changes: 30 "other", or 40 Tasks. After 90: ten Tasks and no "other" |

**`worker/test/managed-stream-flush.test.ts`** (real Organization)

| | Test |
|---|---|
| F1 | answers each recipient by its own rights: manager, viewer, agent with all rights, without `task.read`, without reading rights, removed member, **and an agent with the reading rights but without `channel.subscribe`: `null`** |
| F2 | gives the same authors and runs as `history.authors` and `history.runs`, for every case of those two suites |
| F3 | refuses an execution with a rotated credential, a revoked run, an expired grant, or a run on another Channel |
| F4 | refuses a Person whose session has expired |
| F5 | refuses malformed input, a wrong generation and another Channel, without facts |
| F6 | returns no author or run when no recipient has a right |
| F7 | writes one denied row for each refused kind, and none for a hidden author |
| F8 | returns an admitted run with its cut `until` although all its Events are later than that, so that `from` is after `until`; and returns nothing for a refused one |

**Added to `worker/test/managed-update-visibility.test.ts`** (build 1; the file is not frozen and no existing case changes)
- V1: "`prepareManagedQuery` hides an author who is gone for good and a stamp from another Workspace". It asks `connector.channel`, `stream.event` and `stream.backlog` with the credential of an agent that has all reading rights and `task.read`. The Task list is replaced as in `managed-query-policy.test.ts:66-80`.
  - **Present:** a Person's stamped Update, with its `personId`, and one by a running agent.
  - **Absent:** an Update of an agent revoked for good, and one stamped in another Workspace.
  - **The agent named on the wrongly stamped row must have an active run,** and **the whole test runs a second time with the index pending.** Otherwise the rule for unstamped rows, or the reader's SQL, hides that row, and the test proves nothing about the comparison of Workspaces.

**`worker/test/managed-stream-live.test.ts`**

| | Test |
|---|---|
| L1 | sends an Update by a Person and by an agent to every reader, author included, once and in order |
| L2 | sends an addressed Update to all readers, and one by an ended run |
| L3 | sends nothing of an agent revoked for good, of an Update stamped in another Workspace, or of one whose stamp has the wrong kind. Cases below |
| L4 | gives the Task number only to the recipient who may read Tasks, with both on one flush |
| L5a | sends `agent` only with `agent.view` |
| L5b | sends `task` only with `task.read` (build 2b) |
| L6 | makes one Organization call for 50 sockets and 20 Events |
| L7 | sends nothing once the answer is 2 s old, counted from before the question |
| L8 | stops when the policy changes during the check, and between two sends (the test's stand-in for `send` raises the floor). **Also sends nothing from an old answer to a socket whose lease was renewed under the new revision before that answer arrived,** in two cases: the Channel's floor was raised meanwhile without closing the socket, as a frame's permit does; and the floor is unchanged, because the push has not landed. In both, **without a new mark,** the next flush asks again and sends what the new policy allows. **And it does not go on for ever,** counted over 60 s of the pump's clock without a new mark. With an Organization stand-in whose answers always carry the older revision: at most 20 questions. With an answer newer than the lease: one question, then none |
| L9 | stops content within 2 s when the push is lost |
| L10 | sends nothing after an unlink, or for another operation, during the check |
| L11a | holds back an unstamped row and an agent whose run ends while the check is pending |
| L11b | sends nothing to an agent whose **own** run ends while the check is pending. The test sets `active=0` in the Channel's table only, so no revision rises, and checks that the socket is still open and that a Person's socket gets the Event |
| L12 | keeps the cursor and tries again after a failed check, and loses no Event written meanwhile. **Also when the check succeeds and the send is then refused because `until` has passed:** the Event arrives exactly once, in a later flush, also with hidden rows stored behind it. **The refused socket waits alone:** after three refused sends in a row, an Event stored then reaches another socket in the next flush, 250 ms later, while the first is still waiting. After a failed call, both wait |
| L13 | shows a heartbeat's presence at once, and an unchanged one at most every 15 s and after a real change |
| L14 | shows an agent when its registration completes, and never a gone agent |
| L15 | sends no person, account, verdict, Local Event or Directive |
| L16 | sends one `reload` past the Events' share, then rests. **While it rests, an agent that changes still arrives in the next flush, and a new Event does not.** 400 changed agents cause no `reload` and at most 90 frames in the first 10 s; **one Event after them, in the same 10 s, arrives without a `reload`**; the rest follow, 90 in each further window |
| L16b | keeps room for changed agents. 100 slow marks give 40 frames; then an agent, **one of those forty**, whose presence changes arrives in the next flush, in the same window. The same after 100 `agent` broadcasts that change only a name, model or approval prompt. **In a window of its own: three agents change their presence at every flush for 8 s (32 flushes); then a fourth, which changes once, arrives in the next flush. The three have had 43 frames by then: their first changes and 40 later ones. Their latest state arrives with the first flush of the next window.** Also checks that the longest possible `agent` frame is below 640 bytes |
| L16c | (build 2b) with 200 Tasks of 3 KB waiting and the Tasks' part used up, a changed agent arrives in the next flush. With 60 changed agents and 200 short Tasks waiting at the start of a window, all 60 agents go before the first Task, in that window, and then 40 Tasks |
| L17 | asks once, not again, for a kind that was refused, **also after hibernation**; a new connection asks again. **A socket that was refused Events does not wake the pump at renewals, although newer Events are stored** |
| L18 | does not let the end of one agent's grant shorten another author's Events. **The other author's row is stored first. That agent's grant ends while the check is pending, and the answer is still less than 2 s old. In that same flush the other author's row arrives,** and the agent's own row and its `agent` frame are not sent. In the other order the refused send would end the flush for this socket before the other row's turn |
| L19 | holds a presence Event 400 ms ahead of the Organization's clock, then delivers it once and in order; passes one that is a minute ahead and delivers the Event behind it |
| L20 | (build 2b) sends a Task of 300 KB that came after others: not in the running window, but first in the next one. In that same window a changed agent and an Event still arrive, and the next Task goes in the window after |
| L21 | (build 2b) starves no Task. One goes out in every window although 100 agents change in each. One goes in the next flush after 100 slow marks. **One also goes in the next flush after three agents have used the 40 later changes and 60 other agents have then changed at once. And the other way round: 60 agents change, three of them then change at every flush until nothing more goes out (60 first changes and 30 later ones), then one Task changes and arrives in the next flush.** One that changes again and again while 200 others wait keeps its place and is sent once, with its latest text |
| L22 | asks the rule at every send. The pump gets a stand-in that writes down each question and answers as `fits` does. **Before every `agent` and `task` frame that the socket receives, the last question was about that kind and that frame's exact length, with counts equal to all that this socket had received in the window, and the answer was yes.** Then a stand-in that says no from the fourth send of a flush on: three frames go out, Events go on, and the rest follow once it says yes. **Then one `agent` send is refused, with the socket still open:** the test stands between the pump and `#sendManaged` and hands on that one frame with an `until` that has passed. The counts in the next question equal what the socket has received, without the refused frame. **A Person's Update that went out before it in that flush arrives exactly once, also after the agent's frame has followed.** (Build 2b) The same with a `task` send. A window with 90 first changes ends while a check for 60 waiting Tasks is pending: ten Tasks go in that flush, and 90 of the 200 waiting agents go first in the next one |
| L23 | **asks no more for what can never be sent.** After each case the pump's clock runs on for 60 s without a new mark, and the test counts the calls. An agent whose grant has run out, so that no revision rises: one call. An agent that changes after this socket was refused agents: none. An unchanged heartbeat one second after a frame of that agent: none before the 15 s are over, then one. (Build 2b) A Task that waits for the next window and is deleted meanwhile: none, and no frame |

**The cases of L3.** After each, an Event stored behind it arrives, and the cursor stands at the newest.

| | Row | Index | What must hide it |
|---|---|---|---|
| L3a | An Update of an agent revoked for good | Built | The answer about the author |
| L3b | **An Update stamped in another Workspace, by a Person who is a member here** | Built, **and again pending** | Built: the reader's SQL. Pending: the pump's comparison of the Workspace |
| L3c | **An Update stamped in another Workspace, by an agent with an active run here** | Built, **and again pending** | Built: the reader's SQL. Pending: the pump, which must not treat it as unstamped |
| L3d | **An Update by an agent with an active run here, from during that run, whose stamp names this Workspace but has the kind `person` and the ID of a member** | Built | The pump: the kind does not fit the Event's actor. The SQL returns this row |

In L3b and L3c the author's own check, or the rule for unstamped rows, would hide the row too if the author were not a member or not running.

Tests that need several windows move the pump's clock; they do not wait.

**`worker/test/managed-stream-backlog.test.ts`**

| | Test |
|---|---|
| K1 | starts at the newest without `after`, and with one beyond the newest |
| K2 | sends 100 visible Events, and `reload` alone for 101. **With an index still to be built, 101 visible Events, one before each flush, all arrive, without a `reload`** |
| K3 | passes hidden rows once and loses nothing behind them. Cases below |
| K4 | resumes after hibernation and after eviction without a gap |
| K5 | delivers Events written while the backlog check is pending, once each. The first window is at its end, so the cursor moves to the `newest` read before the question |
| K6 | serves sockets with different cursors in one flush, with unstamped rows by **one** agent at different times in both groups, and a mark for that agent |
| K7 | goes on past a stored row with an unreadable time **by an agent that is running**, and past rows by an agent that is not running, and asks about neither. **It runs with the index built and again pending:** built, the SQL already leaves out the second kind |
| K8 | loses nothing when a push closes a socket admitted at that same revision: the next one, with the same `after`, gets the Event. The test forces the order itself and does not use `open()`, which waits for the pushes |
| K9 | leaves nothing of the stream on a reclaimed socket |

**The cases of K3.** No case sends a `reload`. "Reads" are the rows read by statements on `events`, counted as `metered` does in `managed-history-busy.test.ts`. The test gets its own copy of that helper; the file does not change. **"Hidden ones" in K3a, K3b, K3c and K3f are wakes of an ended agent, with the indexes built:** the reader's SQL leaves them out, and that is the point of these cases.

| | Stored after the cursor | Must happen |
|---|---|---|
| K3a | One visible Event, then 5,000 hidden ones | It arrives. **Then another visible Event is stored: it arrives, and that second flush reads fewer than 100 rows.** A renewal run after that starts no flush |
| K3b | 5,000 hidden ones and nothing else | No frame and no Organization call. After one more hidden Event, the next flush reads fewer than 100 rows |
| K3c | 5,000 hidden ones, then a visible one | It arrives |
| K3d | 20,500 wakes of an ended agent, then a visible Event | It arrives in the **first** flush |
| K3e | 1,500 Updates of an agent revoked for good, then a visible Event. Also, with an index still to be built: 2,500 old Updates by Persons, then a visible Event | It arrives **without a new mark, with the lease alarm held off**, and each window starts where the one before stopped |
| K3f | 5,000 hidden ones, a presence Event 400 ms ahead of the Organization's clock, then three hidden ones | **The waiting Event arrives, once,** and each flush after the first reads fewer than 100 rows |

**`worker/test/managed-stream-parity.test.ts`**
- P1: for a manager, a viewer, an agent with all rights and one without `task.read`, every `event`, `agent` and (build 2b) `task` value equals the HTTP read of the same reader, a claimer's login included. It covers stamped, addressed, old, wake, presence and Task-numbered rows.
- P2: what each reader does **not** receive is exactly what HTTP leaves out.
  - **The old rows include one without a stamp by an agent that is running now, from before that run's `startedAt`.** Nobody gets it. The reader returns it, because the agent is running; only the range hides it.
  - **An agent with `channel.subscribe` but without `channel.update.read`, and another without `channel.history.read`,** get nothing for a Person's Update, nothing for their own, and no `reload` for 101 Events. In the same flush another socket gets the Updates, and the `reload`.

**`dashboard/test/linked-channel.test.tsx`**

| | Test |
|---|---|
| D1 | names people by the Workspace page's rule, for a manager and a viewer, in a load and in a live Event; no "undefined" in Activity, Now or a Task |
| D2 | marks only my own agents as mine, also without names |
| D3 | sends the newest `seq`, or `0`, and never the encrypted cursor |
| D4 | comes back quickly after 4403, and only then |
| D5 | retries a load that fails with 404 after joining, and joins once |
| D6 | drops hidden rows, lost Task numbers and ended agents at the refresh, in Activity and in an Agent's History, and keeps older pages and what arrived live. **With three pages loaded in an Agent's History, all three are there afterwards, the old rows stay until the new ones replace them, and `loading` is never true. With seven, five remain and "Show older" brings the next** |
| D7 | empties the page when access is gone, with a stream that **never opens again**: after a 4403; after a connection that just dropped; **and after a `reload` whose snapshot is refused, where no connection fails**. "Try again" stays on the page |
| D8 | replaces names instead of merging them, also on rows whose own read failed, and clears a chosen Person filter that is no longer offered |
| D9 | uses a stored Workspace without searching (the test stores the ID itself); searches once if none is stored, or if the stored one has another Channel |
| D10 | renders the views with managed agents, without a "Proxy mode" row, and opens "Start an Agent" beside a Host whose folders are unknown |
| D11 | keeps the page when the server is down, when only the history read answers 404, and after a single refused probe |
| D12 | clears names, agents or Tasks that are refused twice on a live stream; keeps them on a 503, and when the stream dropped during the read |
| D13 | with five members, lists nobody in the top bar and shows no time or place beside another Person in Now and Agents; Activity's filter offers only the reader and the author of an Update on the page |
| D14 | **shows, within 10 s of the first reconnect, an agent and a Task that changed while no stream was open.** Eight reconnects follow each other a second apart, the random delay is fixed at its longest, 7 s, and a full refresh began 1 to 2 s before the first reconnect. A change just before the last reconnect shows within 10 s of that one. **Also shows, within 10 s, an agent and a Task that changed after the page had read them and before its stream opened: at the first connection, and after a `reload`. No frame is sent for any of them** |
| D15 | connects again, asks no probe and keeps the page when a connection opens and is closed at once with 4403, twice |
| D16 | "Take over": with names loaded, "Me" sends the reader's login, from the dialog and from the palette. **The profile spells it `Alice-Dev`, and `alice-dev` is sent.** Without names, neither offers it and both give the reason; the dialog still offers the reader's own agent and sends its Agent ID, and without an agent its button is disabled. Nothing sends `Person 1a2b3c4d`. If names load while the dialog is open with an agent chosen, that agent stays chosen |

**Added to `org.test.tsx`** (build 4)
- O1: the link to the Channel for a reader with `channel.history.read`, and plain text for an Organization admin outside the Workspace (OD-37).
- O2: the dialog's two sentences.

Add `managed-pump.ts` to the files that `managed-source-inventory.test.ts` scans.

### 7.2 Mutations

Each alone, in a scratch copy, beside an unmutated control. U1 and U2 are in build 2a, so every condition of the rule has a failing test there, before `task` frames exist.

| # | Break | Must fail |
|---|---|---|
| 1 | Send an Event without the recipient's `events` answer | P2 |
| 2 | Use the first recipient's answer for all | L4 |
| 3 | Skip the author answer | L3a |
| 4 | Do not compare the stamp's Workspace | **L3b, index pending** |
| 5 | Let a stamped Update of another Workspace fall back to the unstamped rule | **L3c, index pending** |
| 6 | Show the Task number to everyone | L4 |
| 7 | Send `task` without `task.read` (build 2b) | L5b |
| 8 | Send `agent` without `agent.view` | L5a |
| 9 | Ignore the run's range | P2 |
| 10 | Do not look at the author's association again at send | L11a |
| 11 | Ignore the answer's age | L7 |
| 12 | Count the age from the answer | L7 |
| 13 | Ignore the run's own deadline | L18 |
| 14 | Use the earliest run deadline for all rows | L18 (the other author's row, in the same flush) |
| 15 | Accept an answer of an older policy: compare it neither with the floor nor with the socket's lease | L8 |
| 16 | Do not compare the binding operation at send | L10 |
| 17 | Move the cursor before sending | L12 (the refused send) |
| 18 | Move the cursor after a failed check | L12 |
| 19 | Count hidden rows toward `reload` | K3 (K3e) |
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
| 58 | Ask about a row with an unreadable time | K7 (the running agent's row) |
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
| 70 | No room kept for changed agents: Tasks and slow marks may use the whole second share (no C2, no C3) | U1, L16b |
| 71 | Tasks before agents (build 2b) | L16c |
| 72 | Count an `agent` broadcast that changes nothing visible as a change | L16b |
| 73 | Never send a Task larger than the Tasks' part | U2; L20 (build 2b) |
| 74 | Charge a very large Task to the changed agents' room too (no `Math.min` in B2) | U2; L20 (build 2b) |
| 75 | Let changed agents use the whole second share | U1; L21 (build 2b) |
| 76 | Let slow marks use the whole Tasks' part (no C2) | U1; L21 (build 2b) |
| 77 | Move a waiting mark to the end when it is repeated (build 2b) | L21 |
| 78 | Compare the cursor of a socket that was refused Events in the renewal run | L17 |
| 79 | Leave out an admitted run whose Events are all later than the cut `until` | F8 |
| 80 | Drop `shared` where the `connector.channel` query wraps its parts | V1 (the rows that must be present) |
| 81 | At a refresh, read only the first page of an Agent's own History | D6 |
| 82 | Set `loading` in an Agent's own History at a refresh | D6 |
| 83 | Let a rest hold back agents too | L16 |
| 84 | Count an agent's later changes in a window like its first one | L16b |
| 85 | Let a slow mark's frame count as the agent's first change | L16b |
| 86 | Drop a later change that finds no room, instead of keeping it for the next window | L16b |
| 87 | Give first changes a flat limit of 90, whatever later changes and slow marks have used (C1 not asked for a first change) | U1; L21 (build 2b) |
| 88 | Do not start the timer after the first connection | D14 |
| 89 | Do not start the timer after a `reload` | D14 |
| 90 | After these two, read only the agents and not the Tasks | D14 |
| 91 | Later changes and slow marks ignore what first changes have used (C1 not asked for "other") | U1; L21 (build 2b) |
| 92 | No common limit of 50 for Tasks, later changes and slow marks (no C3) | U1 |
| 93 | Do not count the Tasks beyond the tenth against the 90 | U1 |
| 94 | Count every Task against the 90, the first ten included | U1; L21 (build 2b) |
| 95 | Tasks ignore the bytes that first changes have used (B2 not asked for a Task) | U2 |
| 96 | No limit of 96 KB for Tasks, later changes and slow marks (no B1) | U2 |
| 97 | Let every Task pass the byte limits, not only the first Task of a window | U2; L20 (build 2b) |
| 98 | Ask the rule once for each flush instead of at every send | L22 |
| 99 | Start a new window in the middle of a flush (build 2b) | L22 |
| 100 | Keep the mark of an agent whose run was not admitted | L23 |
| 101 | Keep marks of a kind that this socket was refused | L23 |
| 102 | Ask about a slow mark inside its 15 s | L23 |
| 103 | Keep the mark of a deleted Task (build 2b) | L23 |
| 104 | After a reconnect, read only the agents with the timer, and the Tasks at most every 15 s | D14 |
| 105 | Compare an answer only with the floor, not with the socket's lease | L8 (the case with an unchanged floor) |
| 106 | Window at its end: move the cursor to the last row **returned**, as the sixth version did | K3a |
| 107 | A row waits: move the cursor to `nextInternal` or `newest` all the same | K3f |
| 108 | A row waits: leave the cursor where it was, not directly in front of the row | K3f (rows read) |
| 109 | Window not at its end: move the cursor to `newest` | K3e |
| 110 | Window not at its end: leave the cursor where it was | K3e |
| 111 | Window not at its end: wait for a new mark before the next flush | K3e (lease alarm held off) |
| 112 | Use the `max(seq)` read after the window and its answer, when the cursor moves | K5 |
| 113 | Move the cursor only after an answer, so not when nothing is asked | K3b |
| 114 | Read only one window for each group and flush, even if it has no row | K3d |
| 115 | Take only `exhausted` as the end, not `nextInternal` equal to `newest` | K2 (index still to be built) |
| 116 | Count an `agent` or `task` before the send | L22 (the refused send) |
| 117 | Let a refused send delay the whole pump | L12 |
| 118 | Offer "Me" in the Takeover dialog without the login | D16 |
| 119 | Offer a Takeover in the palette without the login | D16 |
| 120 | Remember the chosen holder by its place in the list | D16 |
| 121 | Treat an Update whose stamp has the wrong kind as one without a stamp | L3d |
| 122 | Take the author from the stamp alone, without comparing its kind with the Event's actor | L3d |
| 123 | Ask about a row whose agent has no active association | K7, index pending |
| 124 | Send the login as the profile spells it | D16 |
| 125 | After an answer that does not count, wait for a new mark before the next flush | L8 (lease alarm held off) |
| 126 | After such an answer, try again every 250 ms without a longer delay | L8 (number of questions) |
| 127 | After a refused `agent` or `task` send, leave the cursor where it was | L22 (the Update arrives twice) |
| 128 | `managedUpdateReads` does not compare the stamp's Workspace | V1, index pending |

**What the reader's SQL hides before the pump sees it.** Halves B and C make some protections invisible in a test with built indexes. I went through all mutations for this:

| Mutations | What the test needs |
|---|---|
| 4, 5, 123, 128 | The index pending. With built indexes they survive. **They must not be recorded as equivalent:** while an index is still to be built, the pump's own check is the only one. For 4 and 5 it is what keeps the promise of OD-17: "Another Workspace never sees Updates from before a relink" |
| 3, 9, 19, 58, 109 to 111, 121, 122 | A row that the SQL returns also with built indexes: stamped by an agent revoked for good, by a running agent from before its run or with an unreadable time, or with a stamp of the wrong kind. The tests name such rows |
| 106, 108, 113, 114 | The opposite: rows that the SQL leaves out, so the indexes built. K3 names them |
| All others | Do not depend on hidden rows |

**Not mutations of their own,** because no test can see them:
- Leaving out only the comparison with the floor (step 5). A socket whose lease is below the floor is refused by `#sendManaged`, and one whose lease is newer than the answer is skipped. The comparison saves work and stays as a second guard.
- Reading `max(seq)` after the window but still in the same synchronous turn. Nothing can be stored in between. The order is kept so that a later `await` between the two cannot lose an Event. The version that does harm, after the answer, is mutation 112.

---

## 8. Existing expectations that change

None is in a file frozen by D5. All change in build 2a. OD-7 approved the plan that each quoted sentence comes from (`m1/p3/B4A4A_PLAN.md`).

| Where | Now | After | Sentence that allows it |
|---|---|---|---|
| `worker/test/managed-stream-admission.test.ts:129`, `:159`, `:805-809` | attachment keys equal `["managedChannel","managedLease","managedSubject"]` | the same with `"managedStream"` after `"managedLease"` | Part 3, Files: "cursors live on the attachment and survive hibernation" |
| `worker/test/managed-stream-frames.test.ts:105-110` | keys equal `["heard","managedChannel","managedLease","managedSubject"]` | the same with `"managedStream"` after `"managedLease"` | The same sentence |
| `managed-stream-admission.test.ts:165`, with `?after=0` | `expect(stream.messages).toEqual([])` | waits, then exactly the fixture's presence Event, equal to `GET /api/events` | Part 3, Files: "`#admitManagedStream` uses `after`"; answer 2: "The pump reads committed rows after it in `seq` order, checks, sends, then moves the cursor" |
| `managed-stream-admission.test.ts:784-785`, in the test at `:770` | `agent.messages` and `person.messages` equal `[]` | both get the Update, the agent also the presence Event before it. Still nothing for the Directive | Answer 5: "A linked Channel updates live: Updates, presence, agents, tasks"; Part 3: "Still closed: … all Relay, Directive, interrupt … traffic" |
| `managed-stream-admission.test.ts:770`, the name of that test | "sends no frame for a posted Update or a Directive" | "sends a posted Update to every reader, and nothing for a Directive" | The two sentences of the row above: the old name is false afterwards. Only the name; the test stays where it is |
| `managed-stream-admission.test.ts:769`, the name of its group | "nothing flows yet" | "what flows on an admitted stream, and what stays closed" | The same two sentences. The other tests of the group keep their names and assertions, apart from the attachment keys above |

Every other "no messages" assertion must hold unchanged: `managed-stream-acks.test.ts:142`, `:371`, `:390`, `:410`, `:472-473`, `:536`; `managed-stream-admission.test.ts:142`, `:811`; `managed-stream-frames.test.ts:102`, `:320`, `:338`, `:594`; `managed-stream-proxy.test.ts:226`. From reading they do: hook and proxy Events are local and give no mark, and no roster is sent. If one fails, **stop and report**; do not edit it.

The shared helper `managed-stream-cases.ts` is not changed by this step.

**Screenshots.** No picture among the 253 changes.
- `org-workspace` and `org-workspace-bob` draw "Operations", which has no repo in the demo data (`dashboard/src/org/mock.ts:178-186`), so they have no link either.
- `org-agents` does not open the dialog.
- The Channel pages are drawn from the simulated Channel, which is not linked.

So the link, the dialog text, the "no longer have access" page and the Takeover dialog without a name have no picture. The builder looks at them at 1440 and 390 pixels in the demo of section 11. If a picture does change, stop and report.

---

## 9. Pranay's rulings on this plan

**No question is open.**

- **OD-26:** the live `task` frame carries the same login as the read. A later slice of its own (5c in `OVERSEER.md`) applies OD-18's rule to Tasks.
- **OD-27:** all four differences are accepted, in the quoted words. How the design keeps them:

| Words | Where |
|---|---|
| (a) "After a reconnect the Dashboard re-reads the list of agents instead of being sent it, so it can be up to about 10 seconds old. Every policy change reconnects everybody." | 5.4, D14. Tasks are read again at the same moment |
| (b) "A stream refused a kind of update leaves one audit row per connection and kind, not one a minute. The log shows when it began, not how long it lasted." | 4.3 "Refusals remembered", L17. Connections of the same subject within one clock minute share a row with a count, as equal denials do today |
| (c) "When too much is waiting, only Events make a page reload. With several hundred agents, an agent's state may lag some seconds." | 4.3 "Output budget", U1 to U3, L16, L16b, L16c. **By messages:** the first change of an agent within 10 s never waits while at most 50 different agents have one, whatever Tasks, heartbeats, approval prompts or constantly changing agents do. So in a Channel with up to 50 agents it never waits. A **further** change of the same agent within the same 10 s can wait until they are over, if Tasks, heartbeats or other changes have used the room. Beyond 50 agents, each further 90 can take 10 s more: about 10 s for 100 agents that change at the same moment, 20 s for 200, 30 s for 300, 50 s for 500. **By bytes:** never the limit for the first 50, because they need at most 32,000 bytes and the rest can never take more than 96 of the 128 KB from them |
| (d) "When an agent registers, its card appears at once, but its line in Activity comes at the next load or refresh." | 4.4 "Known difference" |

- **OD-29,** how long a Task may lag: "**A live Task may lag after a mass change** ("Accept the lag"), described to them as: one changed Task arrives at once; about 200 that change together take 30 to 40 seconds for short ones, about a minute at 3 KB each and about 4 minutes at 10 KB each; reloading the page shows everything; nothing is lost, only late; one very large Task may briefly exceed the limit of 512 KB per 10 seconds, so that it cannot wait forever. They were told with it that if 300 agents changed at the same moment, the last would show after about 30 seconds." How the design keeps it:

| Words | Where |
|---|---|
| "one changed Task arrives at once" | Ten messages and 71 KB of every window are kept for Tasks, whatever agents did before and in whatever order (4.3; U1, U2, L21) |
| "about 200 that change together take …" | The table of waits in 4.3 (U3). Tasks go before later changes, so agents that change all the time do not make these times longer **while at most 50 different agents change in each 10 s.** With more, Tasks get less room, down to ten in each 10 s beside 90 agents, and take longer: section 1 has the times. Both sets of figures cannot hold at once, because 90 agents and 50 Tasks are more than the 100 messages |
| "nothing is lost, only late" | A mark stays until it is sent, or until its Task is deleted (4.3). After an eviction, a Task comes with its next change or load (4.4) |
| "one very large Task may briefly exceed the limit" | 4.3, "A very large Task"; U2, L20 |

- **OD-33:** "one single rule is checked at every send, and a test tries every order of events instead of a few examples. All delays accepted earlier (OD-27, OD-29) stay as they are." The rule is `fits` in 4.3, the check at every send is L22, and the test of every order is U1 and U2. The figures told to Pranay for agents and for Tasks are unchanged (U3).
- **OD-37:** "**The Channel's name on the Workspace page becomes a link to that Channel** ("Yes, add the link"), only for people who may read the Channel; everyone else sees the plain name, as today. It changes no access." The link is in 5.5, its test is O1, its mutation is 67.

OD-38 and OD-39 are about later slices. Nothing here depends on them.

---

## 10. Files, builds and commits

Each build is one commit, with its own mutations, gate and review.

| Build | Files | Opens |
|---|---|---|
| 1. Organization | `organization.ts`; `managed-stream-flush.test.ts`; V1 in `managed-update-visibility.test.ts`; inventory row O23 (the inventory test demands it) | Nothing |
| 2a. Pump | new `managed-pump.ts` and `managed-stream-budget.ts`; `channel.ts`; `managed-update-sources.ts` (export the stamp lookup and `authorOf`, so there is one copy of each); the budget, live, backlog and parity tests; section 8; inventory | `event`, `agent`, `reload` |
| 2b. Tasks | `managed-pump.ts`, `channel.ts`; L5b, L16c, L20, L21, P1, and the Task parts of L22 and L23; inventory | `task` |
| 3. Dashboard data | new `linked.ts`; `http.ts`, `store.tsx`, `source.ts`, `history.ts`; `App.tsx` (the "no longer have access" page), `nav.tsx`; `ActivityView.tsx`, `TasksView.tsx`, `AgentDetail.tsx`, `start-agent.tsx`, `takeover.tsx`, `palette.tsx`; `linked-channel.test.tsx` | Names and live views |
| 4. Link, dialog and local demo | `org/workspace.tsx`, `org/views.tsx`; new `scripts/linked-demo.ts`; `worker/package.json`; O1 and O2 in `org.test.tsx` | Link, dialog, demo |

- **Builds 4a and 4b of the seventh version are joined into build 4.** They were apart only because the link waited for an answer. Together, the demo's steps are written once, with the link.
- **Build 1 depends on 3A in one point:** an admitted run must come back with a range even when `from` is later than the cut `until` (4.2, F8).
- **Build 2a depends on half C:** `page`, `nextInternal` as the last row walked, `exhausted` only when nothing is left (4.3). It starts when half C is committed.
- **Build 2a** contains the whole rule of the second share, its Task conditions included, with U1 to U3. Until 2b, later changes and slow marks are the only users of the Tasks' part. Build 2b does not touch `managed-stream-budget.ts`.
- **OD-30 (the Claims of a normally ended agent, the slice after this one):** nothing here depends on it. Until then such a Claim is not Stale, so a live `task` frame shows the Task as held, exactly as the read does; afterwards the write that makes it Stale broadcasts the Task, and the pump sends it without a change.
- **Not touched:** `main.tsx`, `components/domain/join.tsx`, `lib/session.ts`, `org/source.ts`, `managed-history.ts`.
- **Order:** 3A with half C, then 1, 2a, 2b, 3, 4. The dialog's second sentence in build 4 is true since M1-P3-105.

**Records**
- **Inventory:** W10, W11, C20, H06, O09, O21, new O23. W10 and W11 say that `stream.event` and `stream.backlog` stay preparation only and that the pump does not use them. The closed frames keep their classes.
- **Notes:** a new section with
  - the 2 s and 5 s bounds, the reconnect on every policy change, and the table in section 3;
  - the reader's contract, the three cursor cases, the cost in rows (4.5) and the measured numbers;
  - **which checks of the pump the reader's SQL repeats, and that they are needed while an index is still to be built** (mutations 4, 5, 123, 128);
  - the output budget with the rule, its three promises and the table of waits in 4.3; OD-26, OD-27, OD-29 and OD-33 with the numbers of section 9; **that one very large Task may pass the 512 KB of a window once, as OD-29 allows**; that Tasks get less room beside more than 50 changing agents;
  - which marks are dropped, and a socket's own delay after a refused send or an answer that does not count;
  - the second read of agents and Tasks after every connection, the five-page limit, the page after an unlink ("Try again" cannot help, sign in the ordinary way), the audit rows in 5.1, and the reader's own Claim and Takeover without names;
  - the link and OD-37;
  - a correction of the B4a-2 sentence. The first observation of "Update visibility review" is closed by V1. In "The same fault elsewhere", the row about the stream backlog says that "the live step must deal with it": the pump does not use those queries.
- **For later slices, in the notes**
  - Part 4: the CLI must read the list of agents over HTTP.
  - B4a-5: the Hosts page fails on a linked Channel that has a Host.
  - B4a-6: until `m1_agent_executions` is pruned, every window reads one row for each agent that ever registered.
  - On a linked Channel the menu entry "Share raw turns" cannot be switched back, because the Dashboard does not learn the mode. That is so today.
- **STATUS and OVERSEER:** this slice, and the limits in section 1. STATUS, open decision 14, is closed by OD-29, OD-30 and OD-32. STATUS, open decision 2, gets the reads behind hidden Events at every reconnect (4.5).
- **DECISIONS:** nothing to add. OD-29, OD-33 and OD-37 are recorded.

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
2. Window A: open `http://localhost:8799/#/org`, press "Sign in with GitHub", choose **alice**. Open the Organization, then the Workspace, and follow the link `demo/linked`.
3. Window B, a private window or another browser: the same as **bob**.
4. In A, open Activity and post an Update. It appears in both without a reload. A shows `alice`. B shows `Person …`, because a viewer may not see member names. Neither top bar lists the other person.
5. In A, open `http://localhost:8799/#/org` again, go to the Workspace page and remove Bob. Follow the link `demo/linked` again and post another Update.
6. B gets nothing more, and within about ten seconds its page is empty and says that access is gone.
7. Ctrl-C in the terminal. Nothing is left.

Typing `http://localhost:8799/demo/linked` in the same tab works as well as the link.

No agent appears in this walkthrough: agents come with `switchboard run` in part 4. Tests cover agent and presence frames.

---

## 12. Not verified

- Everything here comes from reading. In particular: the flush's real time, the size of the attachment with `managedStream`, and whether every Dashboard view renders a managed agent.
- **The reader's contract in 4.3 is that of half C's approved plan.** Its code is not committed. I saw the builder's unfinished version in the working tree, and it fits the contract, but it may still change.
- **The rows in 4.5 are calculated,** from the code, half B's measurements and half C's estimates. How often a real linked Channel has thousands of hidden Events after the newest visible one, I do not know.
- **The mutations were followed through their tests by reading;** none was run. That includes the new ones, 121 to 128.
- **The rule of 4.3 is proven by hand, and U1 to U3 were not run.** The number of states, 84,501, is calculated by hand too. How long the tests take over all states and sizes is unknown; if they come near the test's time limit, use fewer pairs of sizes, not a longer limit.
- **The figures in 4.3 are calculated, not measured.** The size of an `agent` frame comes from the ID formats in the code (L16b checks it). How long real Issue texts are, and how often many change at once, I do not know. That GitHub limits an Issue's text to 65,536 characters is general knowledge; with its Steps such a Task can be a few hundred KB. I did not check the platform's own limit for one sent message. If it refuses one, that Task is tried again at most every 5 s until the connection closes, and the Tasks behind it wait.
- That managed heartbeats have no rate limit: I found none in the Worker's code. I did not look at the platform's settings in front of it.
- That no other existing assertion changes. The full worker run in build 2a decides. Many stream tests compare the whole attachment before and after a frame; a cursor that moves in between would show there.
- That the clocks of a Channel and its Organization differ only by milliseconds in production. The 5 s bound of 4.3 is a safe guess.
- That 3A, once finished, still returns an admitted run whose range is empty. It does at `f942415`; its security review is not done yet. F8 checks it.
- That a grant which runs out raises no revision, on which one case of L23 rests. I found no code that raises one, but did not search for every path.
- That `stream.event` and `stream.backlog` answer in V1 with only the Task list replaced, as they do in `managed-query-policy.test.ts`.
- That `GET /api/agents` always ends within about 2 s. Its deadline says so; the last checks before release may add a little.
- How large the Task list is in practice. It is now read after every reconnect and carries every text.
- **That the login in the reader's session equals the one in their profile,** apart from capital letters. The session keeps the login of its sign-in; the profile has that of the latest one. After a rename on GitHub and a new sign-in elsewhere they can differ, and "Take over" for oneself is then refused with 400 until the reader signs in again.
- That `wrangler dev` starts with exactly these options and that small environment, and that the seeding calls succeed in this order. The wrangler lines were read for the second version and not again.
- That a refused upgrade reaches the browser as a close without an open, and a push during admission as an open followed by a close. That is how browsers behave as far as I know; D7 and D15 use a stand-in for the socket, and step 6 of the walkthrough shows the first case for real.
- Cookie behaviour of Chrome, Firefox and Safari on `http://localhost`: general knowledge.
- Whether production delivers queued bytes after a 4403 close.
- Lease renewal cost and a per-user stream limit stay open (STATUS, decision 2), to be settled before any deployment.
- **For this version I read, at `f942415`:** `managed-history.ts`, `managed-update-sources.ts`, `managed-running-authors.ts` and `managed-projection.ts` in full; the lease and revision-floor code; the renewal, admission, frame, send, Takeover and history parts of `channel.ts`; the helpers and B20 to B23 in `managed-history-busy.test.ts`; how `managed-stream-admission.test.ts` holds off the alarm; and where a login is lowercased. `git diff` shows that only documents changed between `a79f89b` and `f942415`, so the other line numbers stand from the seventh version; I did not read those places again. No secret file was read.

---

## 13. Answers to findings

### This round (after the seventh critic: nothing blocking, and question 11 answered)

- **1. OD-37:** quoted in sections 3 and 9, the question is gone everywhere, and builds 4a and 4b are joined into build 4, so the demo's steps are written once, with the link.
- **2. Mutations 4 and 5: accepted.** L3b and L3c run again with the index pending and are named for them, 7.2 says that they are not equivalent, and L3d with mutations 121 and 122 covers the stamp of the wrong kind.
- **2, others that survived for the same reason:** the row of an agent that is not running in K7 (mutation 123) and V1's foreign stamp (mutation 128) now also run with the index pending; K7's unreadable row must be by a running agent (58), and K3 says which hidden rows it needs (106, 108, 113, 114).
- **3. `myLogin`: accepted.** It is `personFromLogin(profile.login)`, or `null`; D16 has `Alice-Dev`, with mutation 124.
- **4. K3e and mutation 111: accepted.** The test holds off the lease alarm; the same rule applies to L8.
- **5. An answer that does not count: accepted.** It starts a flush after 250 ms without a new mark, by the socket's own delay; 4.3, step 5, says why it ends, and L8 checks both, with mutations 125 and 126.
- **6. A refused `agent` or `task` send: accepted.** The cursor moves as step 7 says (4.3, 4.4); L22 checks that the Event before it arrives once, with mutation 127.
- **7. L18 and mutation 14: accepted.** The other author's row comes first and must arrive in the same flush.
- **8. Half C: compared with its approved second version.** The contract holds; made exact: in the far search `nextInternal` is the last row returned, and it may be missing or stand still only when the window is exhausted. Two rows of 4.5 now use half C's numbers.

### Earlier rounds

- **Sixth critic:** the cursor's three cases against half C's reader with two faults found while checking (K3d, K2), its test notes, 200 very large Tasks, "Take over" for oneself without a name, the link apart until question 11 was answered (4.3, 5.1, 7).
- **Fifth critic, and OD-33:** one rule `fits` at every send with a proof for every order, dropped marks, Tasks read after every reconnect, sharper L3, L8 and L12, a socket whose lease is newer than the answer, windows that never change in the middle of a flush (4.3, 4.5, 5.4).
- **Fourth critic:** later changes of an agent under the slow marks' limit, a rest that holds back Events only, the timer after the first connection and after a `reload`, the figures of section 9 (c), line numbers and two test names, OD-29 and OD-30 (4.3, 5.4, 8, 9).
- **Third critic:** room kept for changed agents, Tasks' lag put to Pranay, five pages of an Agent's own history, refused sockets left out of renewals, V1, the page after an unlink, the dependency on 3A (4.2, 4.3, 5.3, 5.4).
- **Second critic:** only the reader in `persons`, a budget of its own for Events, the probe after a refused read, the link only with the right to read, the wait for a row ahead of the clock, bad rows hidden before asking, the reclaimed socket, the unknown proxy mode (4.3, 5.1, 5.3, 5.5).
- **First critic:** the probe independent of the stream, an agent recipient's own run checked at every send, no sign-in button, one entry for each agent in the question, refused parts cleared, a demo that never reads `.dev.vars`, every changed expectation listed (4.3, 5.3, 5.4, 8, 11).
