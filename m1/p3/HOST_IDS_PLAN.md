# Slice 3c: the Host's Agent IDs, and the raw turns entry

Plan, version 3, against `438e52b` on `bot/m1-p3-b4a`. Two parts, one commit each. Rulings: OD-40, OD-42 and OD-43 (part 1, the Host) and OD-41 (part 2, the Dashboard). I read the code and ran nothing.

The cause of the failed gate is not shown, and this plan does not claim it. A clash of IDs is one candidate.

**Changed since version 2:** for a start, the Host passes its own repo to the wrapper, so a clone of another repo gets the folder's sentence. The claims about failed resumes are limited to resumes that fail before the Agent is registered. Section 1 now also names starts that hang and a Host without a connection. Section 11 answers each finding.

## 1. What a person sees

Every start sentence below follows "studio could not start the Agent: ". "Today's sentence" is "switchboard run exited (1) before the session started; see the Host's log".

| Situation | Now | After |
|---|---|---|
| Unlinked Channel. A new Agent's ID is taken | Today's sentence | The Agent starts under another ID. The Host's log says which ID was taken. One exception: the Channel cannot be reached while the Agent registers (section 3, "Cases and races") |
| The taken ID belongs to an Agent this Host runs or has paused | The same failure, and the Host loses that Agent: `stop` answers "this Host does not run it" while it runs on | That ID is never picked. The Agent stays under control |
| A start in a folder that is a clone of another repo | The wrapper usually asks the other repo's Channel, which refuses it. Today's sentence | The folder's sentence of section 3. The other Channel is not asked |
| A start fails for another cause the wrapper knows | Today's sentence | One of the sentences in section 3 |
| A start ends for any other cause | Today's sentence | "its session did not start; see the Host's log" |
| A start hangs: Claude waits on a screen of its own, or the Channel cannot be reached | After 90 s: "its session did not start within 90 s; see the Host's log" | Same. The person who asked has already been told after 45 s that the Host "is still starting it", so they read the sentence as an Event |
| An exception on the Host while it starts the process | After 45 s the command says the Host "is still starting it". After 2 minutes an Event says "did not start it within 2 minutes." | The general sentence, at once |
| A paused Agent cannot be resumed, and its wrapper ends **before the Agent is registered** | An Event that everyone reads: "its session did not resume (exit 1): " and the last line of its terminal | "its session did not resume; see the Host's log". The line stays in the log. Events already posted stay |
| A resume fails **after the Agent is registered**: the trust dialog, a missing session, Claude ends at once | No failure is posted. The Agent ends instead of staying paused | Same. Not fixed here, see section 8 |
| The Host has no connection to the Channel when a start or resume fails | The answer is lost. A start gets "did not start it within 2 minutes."; a resume gets nothing | Same |
| Linked Channel, a Host's start | Nothing starts: a Host cannot attach there | Same. B4a-5 opens it |
| Linked Channel, own agent's page, "···" menu | "Share raw turns" is offered | The entry is gone. The lead role and "Rename" stay |
| Unlinked Channel, same menu | "Share raw turns" or "Share digests only" | Same |

## 2. What the code does today

**The Host** (`cli/src/host/supervisor.ts`)
- `:441-450`: `spawn()` picks one `randomUUID()` and does not look at `known`.
- `:595-596`: `launch()` overwrites both maps and `agents.json` under that ID. `:638` and `:662` delete the entry when the refused wrapper exits. This is how the running Agent is lost.
- `:653-657`: every early exit gives the same sentence. The terminal's last line goes only to the log.
- `:646-651`: a failed resume puts that last line into the reason, but only if the Agent is not registered yet. `refuse()` (`:360`) sends it, and the Channel stores it as the Event `agent.control.failed` (`worker/src/hosts.ts`, `controlFailed`).
- The wrapper registers before Claude starts (`run.ts:1139-1142`), so most failures inside Claude come after that:
  - The trust dialog is only logged (`:630`), the wrapper is ended, and the Agent is forgotten (`:660-662`).
  - A Claude that exits with an error counts as a crash (`:665`). It is resumed up to three times and then forgotten (`:670-684`). One that exits with 0 is forgotten at once.
- `:143-157`: the wrapper's arguments do not name the Host's repo.
- `:350-352`: a frame is dropped without a word while the Host has no connection.
- `:597-610`: each launch has its own 90 s timer. The Channel gives a start 120 s (`worker/src/hosts.ts:71`), and the person who asked waits 45 s (`:75`).
- `:306-319`: an exception during a start is logged and never answered.

**The wrapper**
- `cli/src/claude-session.ts:78-80`: a given `--session-id` is not marked `picked`, so `cli/src/run.ts:1141` calls `register()` and not `registerPicked()`.
- `cli/src/channel-choice.ts:84-104`: without `--repo` and `$SWITCHBOARD_REPO`, the wrapper takes the repo of the folder's own `origin` if the Worker allows it. An empty list allows any (`worker/src/auth.ts:62-75`). `channelCheckout` (`run.ts:306`) then compares the clone with itself and passes.
- The other repo's Channel refuses the join, or answers the registration with 409 "You have no Host named ..." (`worker/src/channel.ts:4302-4303`).
- `run.ts:372-376`: with `--from`, an ID whose Agent already continues another Agent exits 2 before registering. This is also a clash.
- All other early exits are listed in section 3.

**The Channel**
- 409 for a taken ID (`worker/src/agents.ts:454-461`). In `#registerAgentInternal` of `channel.ts` also 409 for a paused Agent's ID and for an Agent that would continue itself.
- Also 409 for a second librarian (`agents.ts:475`) and for an unknown Host. **So 409 alone does not mean "taken".**
- `/api/agents?include=gone` returns every kept Agent without a limit (`agents.ts:298-305`).
- 401 means that the sign-in is missing, expired or not valid (`worker/src/auth.ts:107`, `:121`).

**The Dashboard**
- `dashboard/src/views/AgentDetail.tsx:398` shows the entry if `mine && can.proxyMode`. Nothing else reads that capability.
- `dashboard/src/data/http.ts:136` gives every Channel the same capabilities.

## 3. Design, part 1: the Host

No route, frame, Worker code or `decide()` call changes. The Host still checks each start with `checkSpawn` against its own file.

### New file `cli/src/host/spawn-exit.ts`
It holds the exit codes, their sentences and the general sentence. The wrapper returns these codes **only when `SWITCHBOARD_HOST` and `SWITCHBOARD_SPAWN` are both set**. A person's own `switchboard run`, and every resume by the Host (which sets only the first, `supervisor.ts:578-579`), keep their exit codes.

| Code | Sentence |
|---|---|
| 81 taken | None: another ID is tried. After five: "every Agent ID it picked was taken already (5 tries); ask again" |
| 82 refused | "the Channel refused it; see the Host's log" |
| 83 Channel fault | "the Channel answered with an error; see the Host's log" |
| 84 folder | "the folder could not be confirmed as a plain clone of this Channel's repo; see the Host's log" |
| 85 sign-in | "no valid sign-in to Switchboard was found on the Host's computer; see the Host's log" |
| 86 `--from` | "the Agent to continue from could not be read from the Channel; see the Host's log" |
| 87 Claude | "Claude Code ended before it reported that its session started; see the Host's log" |
| any other exit, a signal, or an exception | "its session did not start; see the Host's log" |

The words say only what is known:
- **84:** a failing `git` also ends there, so it does not say "is not a clone".
- **85:** it also covers a sign-in that is unreadable or has expired. People see it only while the Host is still connected. A Host that was restarted without a valid sign-in never attaches, so the Channel shows it as Offline and refuses the start itself.
- **87:** the wrapper knows only that no SessionStart hook came. A Claude that stays open on a screen of its own does not end, so it gets the 90 s sentence and not this one.
- **82:** it does not say whether the Person or the Agent was refused. Otherwise everyone could read that the Host's owner lost access.

### The Host names its repo for a start
`wrapperArgs` gets the Host's repo and adds `--repo <settings.repo>` for a start, never for a resume.

- **Effect:** the wrapper compares the folder with the Host's own repo. A clone of another repo ends with 84 before any join, and the check of the list after a 409 asks the right Channel.
- **Claude's arguments stay the same:** `takeRepo` removes the flag (`run.ts:236`). It stands before `--`, so a brief that contains "--repo" is not touched.
- **No start that works today stops working.** A start succeeds only if the wrapper's registration reaches the Channel that the Host is attached to, which is `settings.repo`. If the wrapper chose another repo, that Channel does not know the start, and the Host ended it after 90 s at the latest. If it chose the same repo, the flag gives the same repo, in lower case as before.
- **What `chooseChannel` does differently:** it no longer asks `/auth/config`, so its notes about that request disappear. `wrapper.log` and the Agent's log say "using the Channel for a/b (--repo)". Before, the reason was "this directory's git origin remote", or the Agent's log had no such line when the repo was the default one. Nothing reads this line.
- **Resumes and crash restarts do not get the flag.** After `switchboard host install` for another repo, `agents.json` still holds Agents of the earlier repo, and the new Host resumes them. Today each finds its own Channel through its folder. With the flag they would end and be forgotten.
- **Known limit:** a Host that someone starts by hand with `$SWITCHBOARD_REPO` set to another repo can now start an Agent, because the flag comes first. Its resumes still follow the variable and fail. Today such a Host cannot start anything. The LaunchAgent does not carry the variable (`host/commands.ts:210-216`).

### Which early exit gets which sentence (`run.ts`)

| Exit | Code |
|---|---|
| `:218` the sign-in file cannot be read as one (today an exception, exit 1); `:219` not signed in | 85 |
| `:308` `channelCheckout` fails, for any reason | 84 |
| `:328` join answered with an error; `:1145` registration answered with an error | 401: 85. 500 and above: 83. Other: 82. Registration with 409 and its own ID in the list: 81 |
| `:347`, `:353` `--from` names no Agent or several, or reading it fails (also when the Channel cannot be reached) | 86 |
| `:375` `--from` clash. A Host's start always has a new session ID, so this entry can only be another Agent's | 81 |
| `:1295` Claude ended and no SessionStart hook came, whatever its own code. This includes a missing `claude` | 87 |
| `:1295` Claude ended after SessionStart with a code from 81 to 87 | 1, so the codes stay unambiguous |
| `:215`, `:242`, `:246`, `:253`, `:259`, `:266` wrong options; `:277` no plan; `:287` no Channel chosen | unchanged, general |
| `:1123` the hooks cannot be installed, for example without a temporary folder | unchanged, general |
| `:1258` forced end after a signal; any uncaught exception (`main.ts`, last lines); a bundle that does not load | unchanged, general |

**Code 87 reads `sawSessionStart` only after the hooks are drained (`:1286`)**, so a SessionStart that is still on its way counts.

**The 409 check:** on 409 only, the wrapper reads `/api/agents?include=gone` once with the Person's session. If its ID is there, it exits 81. If not, or if the read fails, 82. The list is used and not the refusal's text, so rewording the Worker's sentence cannot break this.

### `cli/src/agent-link.ts`
`MAX_PICKS` (5) is exported. Nothing else changes.

### `cli/src/host/supervisor.ts`
- `SupervisorOptions` gets an optional `newSessionId`, for tests.
- `wrapperArgs` gets the Host's repo, as above.
- `spawn(frame, tries = { picks: 0, until: now + 90 s })` picks in a loop and skips an ID in `known`. One comment line says why that is enough: `launch()` puts every running Agent into `known`, and it leaves `known` only when no process runs under its ID.
- **Each pick counts, whether the Host or the Channel rejects it,** at most five in all.
- `onExit`, after the checks for shutdown, pause and resume, for an unanswered start:
  - The exit code and the last line go to the log.
  - If it was asked to stop, or ended by a signal: the general sentence.
  - On 81: forget the refused entry and call `spawn(frame, tries)` again in the same tick, so every local check runs again.
  - Otherwise: the sentence for the code.
- The timer of a start uses `tries.until`, so all tries share one 90 s.
- `spawn()` catches an exception from `launch()`, logs it and answers with the general sentence. Without this, an exception on a later try would be thrown inside `onExit` and end the supervisor.
- **Failed resume (`:648`):** the exit code and last line go to the log, and `refuse()` gets the fixed sentence. The condition at `:646` does not change, so this covers **only a resume that fails before the Agent is registered**: an early exit of the wrapper, or a Claude that started because the Channel could not be reached and then met the 90 s limit or the trust dialog. In these cases the Agent stays paused, as today.

### The seven causes that the diagnosis forced

| Forced cause | After this slice |
|---|---|
| ID taken | Starts under another ID |
| Join refused (404) | 82, "the Channel refused it" |
| Registration refused (404) | 82, the same sentence |
| Failing `git` | 84, the folder. This assumes that `git` itself fails; the log shows only the diagnosis's own text "diag: git failed" |
| Unreadable config | 85, the sign-in |
| Missing temporary folder | General |
| Truncated CLI bundle | General: none of our code runs |

So if the frozen test fails again, its message separates five groups. For a start that nobody stopped, the general sentence then means: not a taken ID, not a refusal or error that the Channel answered, not the folder, sign-in or `--from`, and not Claude ending before SessionStart. A Claude that ends after SessionStart, but before the Host hears of the started session, also gets the general sentence. The exit code is left out because OD-42 asks for fixed sentences, and it would not separate the last two rows: both exit 1.

### Cases and races

| Case | What happens |
|---|---|
| Stop during the tries | Stop wins: no further try, general sentence |
| Pause during the tries | Refused as today: "it is still starting; pause it once it is on the Channel" |
| Host shuts down | No further try (`this.closed` comes first). The entry stays in `agents.json`; at the next start its resume is refused and it is forgotten, as today |
| Host has no connection when it answers | The sentence is lost, as today; it stays in the Host's log. The Channel ends the start itself after 2 minutes |
| Time runs out | At 90 s: "its session did not start within 90 s; see the Host's log", as today. A later exit 81 starts nothing |
| Trust dialog during a start | "the folder is not trusted: run claude there once", as today. No retry |
| Cap on Agents | The old entry leaves and the new one enters in one tick, so no other start takes the place |
| Requester taken off the allow-list, or folder gone, between two tries | The next try is refused with today's sentence for it |
| `--from`, nickname, model, mode, librarian, brief | Passed again unchanged. The refused try set no nickname, recorded no hand-off and started no Claude |
| Channel unreachable while registering | As today: Claude starts anyway, and the Host ends it at 90 s if it never registers. **A clash found only then is not retried: an exception to OD-40, listed in the notes** |
| The Host's owner signs in to another Worker, or as another Person, while the Host runs | The wrapper reads the new sign-in, the Host keeps the old one. The start fails as today, and can read "the Channel refused it" although another Channel did. Restarting the Host helps. Listed in the notes |
| Resumes, crash restarts, and an ID this Host keeps | They keep their session ID and are never given another |
| Log file of the refused ID | The refused try is appended to `logs/<that ID>.log`, as today |
| Old wrapper with new Host, or the reverse | An old wrapper knows `--repo` (ADR 0008) and exits 1 or 2: general sentence. An old Host prints "exited (84)" |

### Other text from the Host that is not fixed
I followed every `send` in `supervisor.ts`. **After this slice no terminal text reaches the Channel from the Host process.** These stay, and none needs a ruling now:
- `fail()` and `refuse()` with the reasons of `check.ts`: they name the requester, the owner, or the folder. The Channel knows these already.
- `host.allow.result` (`:408`) can hold an error text, such as the path of `host.json`. It goes only to the Host's owner, as the answer to their own request, and becomes no Event.
- `history.page` (`:345`) can hold an error text. The Channel throws it away (`channel.ts`, `historyAnswered`).

## 4. Design, part 2: the Dashboard

`dashboard/src/data/http.ts`: on a linked Channel the constructor sets `capabilities` to the same set with `proxyMode: false`. `AgentDetail.tsx` already hides the entry then and does not change.

- **Signal:** the one build 3 uses. `join` answers with a `personId`, and only then is a `LinkedChannel` built. This happens before any agent page is drawn, so the entry never flashes up.
- **The stored choice:** nothing is sent or changed. It would count again after an unlink, as OD-41 accepts.
- **Known limit:** a page that is open while its Channel is linked keeps the entry until it is loaded again. It goes into the notes.
- This hides an entry only. The Channel still accepts the owner's request.
- The demo and the screenshots use the mock source and do not change.

## 5. Denied and failing cases

| Who or what | Exact answer |
|---|---|
| Person not on the Host's list | Unchanged: "bob is not allowed on this Host: e2e has to run `switchboard host install --allow bob` on this machine" |
| Nonmember of a linked Channel | Unchanged: 404 `resource_denied` |
| Folder outside the roots, mode too loose, cap reached | Unchanged |
| Folder is a clone of another repo | The sentence of code 84. Nothing is sent to either Channel by the wrapper |
| Five IDs taken, or a cause with a code | The sentence of section 3 |
| The start hangs for 90 s | Unchanged: "its session did not start within 90 s; see the Host's log" |
| Any other failed start | "its session did not start; see the Host's log" |
| Resume that fails before the Agent is registered | "its session did not resume; see the Host's log" |
| Resume that fails after it | Unchanged: no failure is posted |

## 6. Tests

**`cli/test/host-ids.test.ts`** (new; fake pty, socket and clock, no waiting)
1. starts again with a new ID under the same spawn, with the same nickname, model, mode, `--from` and brief, and with `--repo` and the Host's repo on both tries
2. gives up after five IDs and says so
3. never picks the ID of an Agent it runs, and can still stop that Agent
4. never picks the ID of an Agent it has paused, and can still resume it
5. counts its own IDs as tries, and starts nothing when all five are its own
6. gives all tries one 90 s, and starts nothing after it
7. starts nothing after a stop, after a shutdown, or after the trust dialog
8. asks its own limits again before each try: the requester is off the allow-list, the folder is gone
9. keeps its place under the cap while it tries again
10. gives each code from 82 to 87 its exact sentence, once. A marker in the terminal is in the Host's log and not in the frame
11. gives the general sentence for every other exit, for a signal, and for a stopped start even with code 82, and does not try again. The marker stays out here too
12. never gives a resume another ID, and passes no `--repo` to a resume: one that was asked for, one after a crash, and one after a restart of the Host
13. answers a start that throws with the general sentence, on the first try and on a later one, and keeps running
14. answers a resume **that never registered** with the fixed sentence: after an early exit, after 90 s and after the trust dialog. The marker is only in the log, and the Agent stays paused. The fake terminal never prints "is on the Channel for" here

**`cli/test/host-ids-wrapper.test.ts`** (new; the built CLI against a small stand-in Channel; waits for exits and frames, never for a fixed time)

15. exits 81 when its ID is another session's, a paused Agent's, its predecessor's, or an Agent's that continues another, and never starts Claude
16. exits 82 for a second librarian, an unknown Host, a refused join, a 409 when the list cannot be read, **and a registration refused with 403 and with 404 while the list holds the wrapper's ID**
17. exits 83 for a 500 and a 503 at join and at registration, also while the list holds the wrapper's ID
18. exits 84 outside a repo, in a clone of another repo, and when `git` fails. **The clone of another repo runs through the real supervisor and its own arguments. The stand-in's `/auth/config` allows the other repo.** The Host's frame has the sentence of 84, and the stand-in received no join and no registration for either repo
19. exits 85 without a sign-in, with an unreadable one, and on a 401 at join and at registration
20. exits 86 when `--from` names no Agent, names several, or its read is refused
21. exits 87 when the `claude` program is missing, and when Claude ends before SessionStart, also with its own code 0
22. turns Claude's own codes from 81 to 87 into 1 once its session has started
23. exits 1 when the temporary folder is missing
24. keeps today's exit codes in all these cases for a person's own run, **and with `SWITCHBOARD_HOST` set and `SWITCHBOARD_SPAWN` not set, which is a resume by the Host**
25. the real supervisor and wrapper together: first ID refused, second registered, `agents.json` right, Claude's arguments without `--repo`, and an Agent that ran before can still be stopped

The stand-in should use `WebSocketServer` from `ws`. If 21 shows that a missing program throws in `pty.spawn` and does not end early, the builder catches it there for a Host's start and returns 87.

**`dashboard/test/linked-channel.test.tsx`** (written after `0bfb31f`, so cases may be added)

26. does not offer raw turns on the reader's own agent, with names and before they load, and still offers the lead role and Rename
27. sends no proxy-mode request by itself
28. an unlinked Channel offers "Share raw turns", or "Share digests only" when raw, and sends the same request as before

### Mutations

| Break | Must fail |
|---|---|
| Do not check `known` | 3, 4 |
| Skip only paused entries | 3 |
| Check `running` instead of `known` | 4 |
| Own IDs do not count as tries | 5 |
| No limit on tries | 2 |
| No retry on 81 | 1, 25 |
| Retry on every early exit | 10, 11 |
| Do not forget the refused entry | 1 (`agents.json`) |
| A new 90 s for each try | 6 |
| Drop the stop check | 7, 11 |
| Move the retry before the shutdown check | 7 |
| Retry with `launch()` instead of `spawn()` | 8 (allow-list) |
| Do not pass the repo | 1, 18 |
| Pass the repo to resumes too | 12 |
| Put the last terminal line in a start's reason | 10, 11 |
| Put the last terminal line in a resume's reason | 14 |
| Do not log the last line of a failed resume | 14 |
| Drop the `try` around `launch()` | 13 |
| Swap two sentences | 10 |
| Treat every 409 as taken | 16 |
| Treat an unreadable list as taken | 16 |
| Drop the `status === 409` condition | 16 (403 and 404) |
| Treat 500 and above as a refusal | 17 |
| Treat 401 as a refusal | 19 |
| Do not catch the unreadable sign-in | 19 |
| `--from` clash exits 2 under a Host | 15 |
| Return 87 only when Claude's own code is not 0 | 21 |
| Return 87 also after SessionStart | 22 |
| Do not change Claude's own 81 | 22 |
| Use the codes when only `SWITCHBOARD_HOST` is set | 24 |
| Use the codes without a Host | 24 |
| `proxyMode: true` on a linked Channel | 26 |
| `proxyMode: false` everywhere | 28 |

The order "drain first, then read `sawSessionStart`" has no mutation of its own: a test for it would depend on timing. The reviewer checks it by reading.

The builder also repeats the forced clash of `3-cli-host-clash.txt` once against the real local Worker, in a scratch copy, and keeps the log in `~/code/m1-logs/host-ids/`.

## 7. Existing tests that change
**None.** A search of the CLI, Worker and Dashboard tests found no expectation of today's early-exit sentence or of the old resume text. `worker/test/cross-person.test.ts:322` sends its own reason, "session not found", and is not affected. The frozen `e2e.test.ts` reads the log lines "crashed (N)", "ended", "is on the Channel" and "not starting", and these keep their words.

The new `--repo` also changes none. No test reads the wrapper's own arguments or the line "using the Channel for". The Host tests in `e2e.test.ts` read Claude's arguments, which do not change, and install the Host for the repo that their folder is a clone of.

## 8. What stays as it is
The Worker, the wire protocol, `switchboard run` for a person, the success path of resumes, pause, the crash limit, log files, and the four characters of an Agent ID.

Seen, not fixed here:
- **A resume that meets the trust dialog after the Agent is registered,** which is the ordinary case: the Host only logs it, ends the wrapper and forgets the Agent. No failure is posted, and the Agent is not paused any more.
- **A resume whose Claude ends right after the Agent is registered,** for example because the saved session is missing: with an error code it counts as a crash, is resumed up to three times and is then forgotten. With code 0 it is forgotten at once. No failure is posted. ADR 0028 promises "a visible failure and a still-Paused Agent" for a missing session, so the code does not keep that promise today.
- `switchboard run claude --from X` by a person can also hit the clash of `run.ts:372` and exit 2. Running it again helps.
- An exception while restarting a crashed Agent (`crashed()` calls `launch()` inside `onExit`) can still end the supervisor.
- An exception while resuming a paused Agent is logged and not answered. The Agent stays paused on the Host.
- An answer of the Host is lost while it has no connection. It is not sent again later.

## 9. Questions for Pranay
None that this slice waits for. OD-42 and OD-43 answer both questions of version 1. To mention in the report to him:
- "Not signed in" also covers a sign-in that is unreadable or has expired.
- The sentence about the folder says "could not be confirmed", because a failing `git` looks the same.
- A Claude that stays open on a screen of its own gives the 90 s sentence, not "Claude Code ended".
- OD-43 covers resumes that fail before the Agent is registered. The two cases at the top of "Seen, not fixed here" post nothing today and still post nothing, and the Agent does not stay paused. Whether and when to fix them is his choice. I recommend a small slice of its own.

## 10. Records and what is not verified

**Records**
- `P3_IMPLEMENTATION_NOTES.md`: a new section "The Host's Agent IDs", with:
  - the codes, and why only starts get `--repo`;
  - the known limits: a clash after an unreachable registration, a new sign-in while the Host runs, `$SWITCHBOARD_REPO` on a Host started by hand, a page that is open during the link;
  - the six items of section 8, with the promise of ADR 0028 about a missing session.
  - In "Build 3", "Known limits", the "Share raw turns" item becomes closed by OD-41.
- `STATUS.md`: this slice, and decisions up to OD-43. It still says OD-39.
- `OVERSEER.md`: step, commits, log folder.
- The header comment of `supervisor.ts`, and the comment of `wrapperArgs`.
- Inventory: no row changes. ADR 0015 does not change. Its command line for a start already leaves out `--session-id` and `--from`, and now also `--repo`.

**Not verified**
- That an ID clash caused the failed gate.
- Any of the designed behaviour: no test was run.
- How a missing `claude` ends under `node-pty` on this Mac. Test 21 shows it.
- What the real Claude Code does on a resume when its session is missing, or at a start when it is not signed in itself. The plan describes only what our code does with each kind of end.
- The whole path against the real Worker in an automatic test. `e2e.test.ts` is frozen, so this rests on the stand-in and the one forced run.
- Hosts on linked Channels. B4a-5 must check how the wrapper reads the list there, and which statuses it gets.

**Size:** one new source file and small edits in four, two new test files and one extended. It fits one review.

**Main files:** `cli/src/host/supervisor.ts`, `cli/src/run.ts`, `cli/src/agent-link.ts`, `cli/src/host/spawn-exit.ts` (new), `dashboard/src/data/http.ts`.

## 11. The critic's findings on version 2

| Finding | What I did |
|---|---|
| B1 | Right, checked in `supervisor.ts:143-157`, `channel-choice.ts:84-104`, `auth.ts:62-75`, `run.ts:283-306` and `channel.ts:4302`. A start gets `--repo`; resumes do not, because a Host installed again for another repo still resumes its earlier Agents. Section 3 has the reasons and what is logged. Tests 1, 12, 18 and 25, and two mutations |
| B2 | Right, checked at `:626-634`, `:646`, `:660-665` and `run.ts:1139-1142`. The claim and the row are limited, test 14 says "never registered", and both cases are in sections 1, 8, 9 and 10. Behaviour unchanged |
| 1 | Right. Test 16 has 403 and 404 with the ID in the list, and the mutation points there |
| 2 | Right. It says "not Claude ending before SessionStart", and names the case in between |
| 3 | Right. One line under the table of exits. It has no mutation, and section 6 says so |
| 4 | Right. The lines are now `:215`, `:246` and `:253`; `:242`, `:259` and `:266` were correct |

**Found in my own search for the same kind of gap:**
- A start that hangs never ends, so it gets the 90 s sentence and none of the new ones. Version 2 said "any other cause" gets the general one. Now in sections 1, 3, 5 and 9.
- The Host's answer is lost while it has no connection, so "at once" and "an Event" do not hold then. Now in sections 1, 3 and 8.
- The sign-in sentence appears only while the Host is still connected. Now under code 85.
- After a new sign-in to another Worker or as another Person, "the Channel refused it" can mean another Channel. Known limit, in section 3 and the notes.
