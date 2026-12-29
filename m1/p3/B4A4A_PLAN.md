# B4a-4a: server output and CLI streaming for linked Channels

Base: `bot/m1-p3-b4a` at `6222af6`, clean. The first docs commit saves this plan as `m1/p3/B4A4A_PLAN.md`. Next commit number: M1-P3-87.

## Owner decisions and changes (2026-12-23)

Pranay approved this plan with the decisions below. Where they differ from the text that follows, they win.

- **A:** 14 days for routine audit rows, 90 days for everything else.
- **B:** 40% of the Channel budget per owner (burst 40, 240 a minute).
- **C:** the CLI sends a batch every 30 s.
- **D:** four parts.
- **E:** yes, the Dashboard changes in part 3.
- **F:** Switchboard's MCP tools stay off in managed runs for now.

1. **What is routine.** A routine row must never hide or delete a decision, denial, grant, membership or
   revocation record early (tested). So a row is routine only when it is an *allowed* `channel.update.write` on
   `frame.hook`, `frame.proxy` or `agent.heartbeat`. A denial on one of those operations is kept 90 days and is
   listed with the decisions.
2. **Part 3 is on hold** until Pranay approves a design for two gaps in managed reads. *(Decided 2026-12-29, OD-2
   and OD-3 in `m1/DECISIONS.md`: both kinds of Update must be readable. They are designed and built as a
   slice of their own before part 3, and part 3 is then revised.)* Both were confirmed at
   `6222af6`, in the code and by running them on a linked Channel. Part 1 does not fix them.
   1. **A Person's Updates are saved but never read back.** `POST /api/updates` answers 201 and stores the Event
      with a Person as its actor. `GET /api/events` then leaves it out for everyone, its author included:
      `managedStoredEvent` (`worker/src/managed-history.ts:41`) returns null unless the actor is an agent, and
      the history projection (`worker/src/channel.ts:1575`) and `managed-local-history.ts:342` ask for an agent
      again. The stored actor is only a GitHub login, with no Person ID to authorize, so removing those checks
      is not a fix. As planned, part 3 would leave the same Updates out of the live stream.
   2. **An agent's Updates disappear when its execution ends.** They stay stored, but the projection
      drops any Event whose agent has no active association (`worker/src/channel.ts:1578`, and `:1589` after the
      check). It happens as soon as the Organization revokes the execution, before the Channel records the end.
      A new execution does not bring them back: `history.author` refuses an Event from before the
      execution's `startedAt` (`worker/src/organization.ts:1992`, `historical_enrollment_required`). Presence
      Events disappear the same way.
3. **Decision F needs its own slice before Package 5: B4a-4d, Switchboard's MCP tools in managed runs.** Managed
   agents need them to claim Tasks and post Updates (acceptance step 4). The slice must hand the tools
   their authority without writing the agent's credential to disk.

## Context

After B4a-3, a linked Channel admits sockets and accepts one inbound frame (`hook`), but sends nothing back. The Dashboard cannot show live data, the CLI gets no acks, and managed runs are switched off. B4a-4a opens the smallest safe output: live Events, backlog, acks, inbound proxy digests and a CLI that can use them. The audit log and budgets come first, because this traffic would otherwise swamp them.

### What the code shows that the brief does not

1. **Managed runs are blocked in `runCli` too** (`cli/src/run.ts:212`), not only in `follow()`. CLI streaming therefore has to open a minimal managed run.
2. **A frozen (D5) test requires `follow()` to throw "closed until P3"** for managed clients (`cli/test/managed-executions.test.ts:79`, `:148`). Managed streaming needs a new method, `followManaged()`.
3. **Heartbeats fill the audit log too.** A managed heartbeat runs every 30 s and, from reading `#managedWrite`, writes at least 3 rows (two permits and one outcome). Batching frames does not reduce that.
4. **A managed heartbeat updates SQL directly.** It creates no Event and no broadcast, so live presence needs its own signal.
5. **The Dashboard cannot stream from a linked Channel.** It sends the managed read's opaque cursor (or `null`) as `after`, which admission refuses with 404. It also expects `agent.person` and `me`, which managed reads leave out.
6. **Audit paging can fail.** If the 100th record is a Channel outcome, its ID is not a UUID and the next page returns 400 `invalid_cursor`.
7. **Audit cleanup scans the whole table** and removes 100 rows per run. Its alarm normally runs once a day.
8. **Every policy change closes every socket of the Channel** (4403), including each agent start and end. This stays; it makes reliable resume essential.

## Decisions

**Made by Pranay**

| # | Decision |
|---|---|
| 1 | `bulletin` stays separate from `main` until publishable after rigorous testing. Nothing of ours goes to `main`; `main` is pulled in only when Pranay asks. Goes in `CLAUDE.md` and `m1/STATUS.md` in the first docs commit. |
| 2 | Touched files: at most 5,000 per agent on linked Channels, oldest dropped, in SQL and memory. Legacy unchanged. |
| 3 | The Channel frame budget gains a per-owner share. |

**Needed from Pranay** (approving the plan accepts the recommendations)

| # | Question | Options | Recommended |
|---|---|---|---|
| A | How long to keep routine audit rows (`frame.hook`, `frame.proxy`, `agent.heartbeat`)? Everything else stays 90 days. | 90 / 30 / 14 days | **14 days** |
| B | Per-owner share | 25% / 40% / 50% of the Channel budget | **40%: burst 40, 240 a minute** (Channel 100 / 600, sender 20 / 60) |
| C | CLI batch interval | 10 / 30 / 60 s | **30 s**, and at once at session end or when a batch is full |
| D | Number of parts | 3 or 4 | **4**: "server output" splits into acks + proxy, then live events, so each gets a reviewable diff |
| E | Dashboard changes in part 3? | Yes / later | **Yes**, small and in the data layer; otherwise nothing live is visible |
| F | Switchboard's MCP tools in managed runs? | On / off for now | **Off for now.** The wrapper hands tools the agent token through a file, and managed credentials are never written to disk today |

## Answers to the five questions

### 1. Checking permission without a call per event per socket

- `broadcast()` on a linked Channel sends nothing. It marks work, and one sender loop per Channel (the **pump**) wakes at most every 250 ms and not at all when idle.
- Each flush makes **one** Organization call covering all recipients and all distinct items (authors, tasks). The Organization loads its state once and runs `decide()` for every recipient and item. Above 2,000 pairs, it splits into more calls.
- The answer lasts at most 2,000 ms, counted from before the call was made on the Channel's own clock.
- Immediately before every `ws.send`, with no `await` between, the Channel checks: lease current, revision floor, binding, same recipient, answer still valid, this exact item allowed, author's execution still active.

**Longest time a revoked permission can matter:** 2 s for content, even if the revocation push is lost; when the push arrives, sending stops at once. An idle connection can stay open up to 5 s but receives nothing. Bytes already handed to the network cannot be recalled.

### 2. Joining backlog and live events; slow clients

- Backlog and live are **one path**. Each socket holds a cursor (`seq`). The pump reads committed rows after it in `seq` order, checks, sends, then moves the cursor. `seq` only increases, so there is no join to get wrong, and rolled-back Events never appear.
- While a check is pending the cursor does not move. If the check fails, the same rows are tried again.
- Hidden rows move the cursor silently, up to 1,000 rows per pass.
- `reload` is sent when more than 100 Events **the recipient may see** are waiting. Counting hidden rows would leak activity and could loop forever.
- Agents and tasks are state, not history: only the latest version is sent, and the roster is sent on each connection.
- **Slow client:** each socket may be sent 200 messages or 512 KB per 10 s. Beyond that it gets one `reload`, its cursor jumps to the newest row, and it rests for 30 s. I found no documented backpressure signal for Durable Object sockets, so the plan does not rely on one.

### 3. Audit growth and cleanup

I measured about 1,650 bytes per row, including the new indexes, with synthetic rows in a local in-memory SQLite. Part 1 re-measures it in the Worker. Figures are for one agent active 8 hours a day.

| Source | Rows a day | MB a day |
|---|---|---|
| Frames at today's limit, unbatched | 57,600 | 95 |
| Frames batched (at most 4 a minute) | 3,840 | 6.3 |
| Heartbeats (2 a minute, 3 rows each) | 2,880 | 4.8 |
| **Total after batching** | **6,720** | **11** |

That is about 1 GB per agent over 90 days, or 155 MB over 14 days. Against a 10 GB object limit (confirm before deployment): about 10 agents at 90 days, about 64 at 14 days.

**Cleanup:** every permit removes up to 100 expired rows through an index while adding at most 3, so it outpaces growth. The alarm clears up to 1,000 more and repeats every 60 s while expired rows remain.

### 4. Testing the real CLI locally

A new `cli/test/e2e-managed.test.ts` follows the pattern in the frozen `e2e.test.ts`: real `wrangler dev`, a temporary `--persist-to` folder, test secrets passed as `--var`, a fake GitHub and the fake Claude. It signs in through the native device flow, creates an Organization, Workspace and principal, links the test repo, and runs the built `switchboard`. The GitHub stand-in returns no numeric user ID, which native sign-in needs, so a new fixture wraps it. No production data; `.dev.vars` is never read.

### 5. What you can see in the Dashboard

| After part | Visible |
|---|---|
| 1 | Audit page opens on admin decisions, newest first; routine records in their own tab; "Load older" works |
| 2 | Nothing new on Channel pages; proxy records appear in the routine audit tab |
| 3 | A linked Channel updates live: Updates, presence, agents, tasks. A removed viewer is cut off |
| 4 | A real `switchboard run claude` appears live on a linked Channel, with presence and touched files |

---

## Part 1: groundwork

**Files**
- `CLAUDE.md`, `m1/STATUS.md`: decision 1 (first docs commit, with this plan).
- `worker/src/organization.ts`
  - One constant for the routine operations, used by both indexes and queries.
  - Indexes: `(timestamp,id)`, plus partial ones for decisions and for routine rows. In local SQLite the planner used them only with `INDEXED BY` and a row-value comparison `(timestamp,id) < (?,?)`; confirm in Miniflare.
  - `cleanup()` uses the two retention periods; `issueStreamPermit` and `issueMutationPermit` each run one bounded audit cleanup; `alarm()` repeats while expired rows remain.
  - `auditRecords(actor, {view, before})`: newest first; `view` is `all` (default), `decisions` or `routine`.
- `worker/src/workspace-api.ts` (~223): opaque cursor that accepts any audit ID; `view` parameter.
- `worker/src/hook-capture.ts` (`touch`, 285): optional cap. Drops the least recently edited path from memory and SQL in the frame's transaction. Trims once if an agent is already over.
- `worker/src/managed-frames.ts`, `channel.ts`: `takeChannel(owner)` spends the owner and Channel buckets together or not at all. The key is the immutable `ownerPersonId`, returned with the lease and kept on the socket attachment, so changing a GitHub login does not give a second share.
- `dashboard/src/org/views.tsx` (`AuditPage`), `source.ts`, `mock.ts`: tabs Decisions / Routine / All, "Load older", no "oldest N" notice.

**Denied cases:** non-admin reads any audit view → 404; malformed or old-format cursor → 400; unknown view → 400; owner over their share → frame dropped with no permit or audit row, while another owner's frame still passes.

**Tests:** new `worker/test/managed-audit.test.ts`; additions to `managed-stream-frames.test.ts` and `dashboard/test/org.test.tsx`. Cover paging across a page that ends on an outcome ID, equal timestamps, both retentions, more than 100 expired rows, 5,001 files, rollback at the cap, and the legacy path uncapped.

**Mutation checks**
1. Restore the UUID-only cursor.
2. Use one retention period for all rows.
3. Remove cleanup from permits.
4. Stop the alarm repeating.
5. Drop the file from memory only, then from SQL only.
6. Apply the cap to legacy.
7. Remove the owner bucket.
8. Spend the Channel bucket when the owner is refused.

**Records:** inventory rows for `auditRecords` and W01; notes section; STATUS decision 10 closed.

## Part 2: send fence, acks and inbound proxy

**Files**
- `worker/src/channel.ts`
  - `#sendManaged`: the only way to send on a linked socket. It runs the checks from answer 1, then sends, with no `await`. Legacy `send()` keeps refusing linked sockets.
  - `#managedFrame` / `#commitFrame`: accept `proxy`; ack only after commit.
- `worker/src/managed-frames.ts`: open `proxy`. Accept the current one-event shape and a managed batch `events: [...]` (at most 50). One bad event refuses the frame.
- `worker/src/proxy-capture.ts`: reuse `parseEvent` and `receive`; snapshot and restore any memory they change, as B4a-3 does for hooks.
- `worker/src/organization.ts`: `issueStreamPermit` also allows `frame.proxy`.

**Ack rules**
- `hook.ack` lists the frame's IDs and returns Events only when the sender's own agent and execution made them. A repeated frame is acked again without being recorded twice.
- `proxy.ack` keeps its current shape, one per event.
- `hook.refused` / `proxy.refused` are sent only for a definite Organization refusal, always as `resource_denied`.
- Rate limits, outages and malformed frames get no answer; the CLI retries.

**Denied cases:** `proxy.raw` in any mode; another agent's ID in the frame; a Person socket sending frames; an ID already used by another agent (no Event returned); lease expired, floor raised, relinked or execution ended between commit and ack (recorded, no ack); every other frame type still closed.

**Tests:** new `worker/test/managed-stream-acks.test.ts` and `managed-stream-proxy.test.ts`; update the closed-frame lists in the non-frozen stream tests.

**Mutation checks**
1. Remove the lease check in `#sendManaged`.
2. Remove the floor check.
3. Put an `await` before the send.
4. Ack before commit.
5. Return Events for any known ID.
6. Allow `proxy.raw`.
7. Drop `frame.proxy` from the allowlist.
8. Skip the proxy memory restore.
9. Send the real refusal reason.

**Records:** inventory W01, W18, C20 and the permit row; notes; STATUS.

## Part 3: live events, backlog and the Dashboard

**Files**
- New `worker/src/managed-pump.ts`: work marks, single-flight flush, cursors, output budget. No authority of its own.
- `worker/src/channel.ts`: `broadcast()` marks work on linked Channels; managed heartbeat and end mark the agent; `#admitManagedStream` uses `after` (missing → start at newest; beyond newest → treated as newest); cursors live on the attachment and survive hibernation.
- `worker/src/organization.ts`: new RPC `authorizeStreamFlush`. Split `channelDecision` into loading and a pure decision, so both callers share the same rules. Audit recipient-level denials only, one per minute as today.
- `dashboard/src/data/http.ts`, for linked Channels only: send `after` as the newest visible `seq`, or `0` when there is none; refetch the roster after each reconnect; retry quickly after 4403; fill `person` from the agent ID, which reads already expose; decide "mine" by `ownerPersonId`.

**What is sent**

| Frame | Content | Same as |
|---|---|---|
| `event` | `managedStoredEvent` | `GET /api/events` |
| `agent` | `safeAgent`, never a gone agent | `GET /api/agents` |
| `task` | the Task | `GET /api/tasks/:n` |
| `reload` | nothing | n/a |

Still closed: `person`, `account`, `verdict`, `session.end`, Local Events, and all Relay, Directive, interrupt, private-read, terminal and Host traffic.

**Denied cases:** recipient without `channel.subscribe`, history, update or agent view; Events with a `to`; an author whose execution ended or predates the Event; revocation during the check, between two sends and during backlog; answer older than 2 s; answer for another recipient or generation; unlink during a flush.

**Tests:** new `managed-stream-live.test.ts`, `managed-stream-backlog.test.ts` and `managed-stream-parity.test.ts`. Parity compares every streamed value with the HTTP read for the same actor. Also: 50 sockets and 20 Events make one Organization call; the push is lost and content stops within 2 s; 100 against 101 visible; 5,000 hidden rows cause no `reload`; writes during a pending check; hibernation; slow client. Dashboard: `http` adapter tests and existing views rendered with managed agents.

**Mutation checks**
1. Send without the item decision.
2. Ignore the answer's deadline.
3. Start the deadline when the answer arrives.
4. Skip the author check.
5. Move the cursor before sending.
6. Count hidden rows toward `reload`.
7. Send straight from `broadcast()`.
8. Send the raw Agent.
9. Remove the output budget.
10. Don't mark heartbeats.
11. Reuse one recipient's answer for another.

**Records:** inventory W10, W11, C20 and a new Organization row; notes, including the 2 s / 5 s bound and the reconnect on every policy change; STATUS.

## Part 4: CLI streaming

**Files**
- `cli/src/channel-client.ts`: `followManaged()`, sharing the reconnect code with `follow()`, which keeps throwing for managed clients. It sends `after`, and retries after 4403 with a short random delay.
- `cli/src/channel-socket.ts`: optional headers for `openSocket`; redirects stay off. The token goes only in `Authorization`.
- `cli/src/run.ts`: `--principal` with `--workspace` starts a managed run; `--execution` stays refused. Native device sign-in, credentials in memory only, no `join()`, agent ID taken from the server's answer. Off in managed runs: Relay delivery, interrupts, wake, terminal, transcripts, Host, librarian, `--from`, raw proxy, MCP tools.
- New `cli/src/capture-batch.ts`, used by `hooks/capture.ts` and `proxy/capture.ts` in managed runs only: flush every 30 s, at 50 events, near 120,000 characters, and at session end.
- **Retry:** unacked batches resend after 5 s, doubling to 60 s, with the same IDs, and again on reconnect. If a connection has never acked anything after 3 tries, stop until the next connection. The existing pending limits stay.
- `cli/src/main.ts`: help text and the "closed until P3" message.

**Compatibility:** legacy runs keep the same URL, frames and timing. Against a server without these changes, a managed run continues locally, keeps a bounded queue and says once that streaming is unavailable.

**Denied cases:** a managed credential in a URL, argument, log, environment variable or file; a redirect on upgrade; falling back to a legacy token; `--principal` without `--workspace`; `--proxy raw` with a managed run.

**Tests:** new `cli/test/managed-stream.test.ts`, `capture-batch.test.ts`, `e2e-managed.test.ts` and the GitHub fixture wrapper. The e2e covers a live run, touched files, a dropped ack that is retried without duplicates, revocation mid-run, and a search of URLs, logs and the config folder for the credential.

**Mutation checks**
1. Put the token in the query.
2. Let managed use `follow()`.
3. Remove batching.
4. Remove timed retry.
5. Use new IDs on retry.
6. Remove the 3-try stop.
7. Skip the flush at session end.
8. Batch legacy runs.
9. Allow raw proxy.

**Records:** notes (managed run limits, MCP tools follow-up), inventory W01/W18 client side, STATUS next slice, CLI help.

---

## Order and rules

- Parts 1 → 2 → 3 → 4 on `bot/m1-p3-b4a`. Each part has its own commits, full gate, fresh `security-reviewer` and mutation checks before the next starts. Part 3 may not start until part 2's fence is reviewed.
- Commits are `M1-P3-<k>: <title>` with no trailers. No push to `main`, no merge into `bulletin`, no deploy. Only Pranay starts `/finish-slice`.
- Frozen test files stay byte-identical. If one conflicts with this plan, stop and ask.

## Verification

1. Per part: all gates in `CLAUDE.md` for `worker`, `cli` and `dashboard` (253 screenshots; explain any that change), plus both hook tests. Logs in `~/code/m1-logs/b4a-4a-<part>/`.
2. Compare frozen tests with `bulletin`.
3. Run each mutation check, confirm the named test fails, then restore the code.
4. After part 3: local Worker with two browser sessions on a linked Channel. Post an Update and see it appear; remove one viewer and see it stop.
5. After part 4: run `e2e-managed.test.ts`, then a real local `switchboard run claude --principal … --workspace …` while watching the Dashboard.
6. Compare measured audit rows per minute and bytes per row with answer 3, and update the notes.

## Not verified yet

- This plan comes from reading code. No tests or builds were run.
- To confirm while building: rows per heartbeat, index use in Miniflare, and whether any Dashboard view fails on managed agents.
- Renewal cost and a per-user stream limit stay open (STATUS decision 2) and must be settled before deployment.
