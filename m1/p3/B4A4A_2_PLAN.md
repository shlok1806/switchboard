# B4a-4a part 2: send fence, acks and inbound `proxy`

Slice base: `bbff1dc` on `bot/m1-p3-b4a`. Line numbers are from that commit. It writes out "Part 2" of `m1/p3/B4A4A_PLAN.md`, which Pranay approved (OD-7), against today's code. "The approved plan" below means that file. No tests were run for this plan.

**What changed since the first version**
- **OD-8:** the memory limit on proxy text is in this slice (3.9, tests P17 to P19, mutations 27 to 31).
- **OD-9:** a refused frame leaves no audit row, as today. B4a-6 decides. Section 7 has no open question.
- **Refusals are narrower** (3.4). Some answers at the current policy revision are only passing conditions. The Organization now names the one refusal a client may act on for good, and only that one is relayed.
- **The critic's eight findings** were checked in the code. All eight are right and are fixed. Section 9 says where, and adds one correction to finding 7.

**In scope:** the one way to send on a linked socket, `hook.ack`, `hook.refused`, `proxy.ack`, `proxy.refused`, inbound `proxy` (digests only), and the limit on remembered proxy text (OD-8).

**Not in scope:**
- Live Events, backlog, the pump and `authorizeStreamFlush` (part 3), and the CLI (part 4).
- Relay, Directives, interrupts, private reads, terminal and Host frames.
- OD-2 and OD-3. Nothing here decides who may read an Update.
- An audit row for a refused frame (OD-9, B4a-6).

**Size:** about 240 source lines in six files (`channel.ts`, `managed-frames.ts`, `proxy-capture.ts`, `organization.ts` and `stream-lease.ts` in `worker/src`, and `shared/src/proxy.ts`), two new test files and edits to four existing test files. One review sitting, if the helper move (section 5) is a commit of its own.

---

## 1. What a real person or agent sees after this slice

**On a linked Channel**

| Who | Now | After |
|---|---|---|
| An agent's client on an admitted socket | Its `hook` is recorded, with no reply. Its `proxy` is ignored | Each committed frame is acked on that socket, with the agent's own Events as recorded. A proxy digest is accepted and acked. If the agent has no right to write, it is told `resource_denied` |
| A Person with a Dashboard open | Nothing live | Still nothing live (part 3) |
| An Organization admin | Routine audit tab shows hook and heartbeat rows | It also shows `frame.proxy` rows, two per accepted frame. Refused frames still do not appear (OD-9) |
| Anyone else | Nothing | Nothing. No digest, ack or refusal reaches another socket or an HTTP read |

No shipped client uses this yet: `ChannelClient.follow()` refuses managed clients (`cli/src/channel-client.ts:306`), and so does `runCli` (`cli/src/run.ts:214`). The slice is still needed first:
- The CLI may not stream before acks are open, or it would keep and resend everything on every reconnect.
- Part 3 may not start until this fence is reviewed ("Order and rules").

**On an unlinked Channel:** nothing changes. Legacy frames, replies, refusal texts and what the Channel remembers stay the same.

---

## 2. What the code does today

### Every way to send on a socket

| Path | Code (`worker/src/channel.ts`) | On a linked socket today | After |
|---|---|---|---|
| `Channel.send()`, used by `broadcast()`, Relay, Directive notices, Hosts, terminal, transcript and history requests, and legacy replies | `:6490`; `broadcast` `:6502` | Returns false unless the Channel is unlinked | **Unchanged** |
| Directive dispatch | `:6196`, `effect: () => send(ws, message)` | Calls the module function `send` directly, past `Channel.send()`. Unreachable: `managedRecipientLease` (`:6115`) needs `agent` on the attachment, and admission never writes it (`:5668`) | Goes through `#sendManaged`. Still unreachable |
| Backlog and roster on connect | `:5549-5556` | Never run: a linked Channel takes `#admitManagedStream` (`:5573`) | Unchanged |
| Keepalive `ping` / `pong` | `:676` | Sent by the runtime, no content | Unchanged |
| Closes (4403, 1008, 4001) | `:1246`, `:1283`, `:3351`, `:3459` | A code and a fixed text | Unchanged |
| The real `ws.send` | `:6704` | One place, in module function `send` (`:6677`), which returns false when the socket is closing | Unchanged. Its only callers are `Channel.send()` and `#sendManaged` |

### Inbound
- `webSocketMessage` (`:5735`): checks the lease, charges the sender, then calls `parseManagedFrame` (`managed-frames.ts:56`), which reads only `hook`. `INBOUND_FRAMES.proxy` is `"B4a-4a"` (`:13`).
- `#frameSender` (`:5953`) checks lease, binding, execution, Agent, tags and the frame's `agent`.
- `#managedFrame` (`:5988`) asks for a permit. If refused, it does nothing.
- `#commitFrame` (`:6019`) commits in one transaction, restores memory on failure, then counts the sign of life (`:6070`).
- `Organization.issueStreamPermit` (`organization.ts:3023`) allows only `frame.hook` (`:3037`).
- `ROUTINE_AUDIT` (`organization.ts:109`) already includes `frame.proxy`.

### What the Channel remembers
- `recentLocal` holds the newest 5,000 Local Events, by count only (`channel.ts:6431-6435`, `:6538`). Nothing counts their size.
- The Relay never considers a `proxy.digest` (`UNRELAYED_EVENT_TYPES`, `shared/src/relay.ts`; `relay.ts:295`).
- An unlink clears `recentLocal` (`:3338`). A link does not, so a newly linked Channel still holds what it remembered before.

### Where the approved text and the code disagree

1. **"Reuse `parseEvent` and `receive`."** `ProxyCapture.receive` cannot run on a linked Channel (`proxy-capture.ts:154`):
   - it calls `touchAgent` before anything is recorded, which breaks owner change 2 of B4a-3;
   - it replies with the real refusal reason;
   - its `recorded` lookup is `eventsById` (`channel.ts:756`), which throws there (`:5469`).

   So this slice splits it into a parser and `record()`, as B4a-3 did for hooks. `receive()` keeps its behaviour.
2. **"Snapshot and restore any memory they change."** `ProxyCapture` has no memory of its own. A digest is a Local Event, so it changes only `recentLocal` and `lastSeq`. `#commitFrame` already restores `recentLocal` (`:6031`, `:6062`), and `lastSeq` only has to grow. The restore is shared code. The new work is a proxy test for it.
3. **"A definite Organization refusal."** The code does not mark one. `ok: false` covers a real refusal, an outage and several passing conditions, some of them at the current policy revision. A client drops refused Events for good (`cli/src/hooks/capture.ts:282-288`). See 3.4.
4. **"Events only when the sender's own agent and execution made them."** An Event names its agent but not its execution, and nothing remembers it. This slice adds that memory (3.3).
5. **"A repeated frame is acked again without being recorded twice."** True only while the Channel remembers the Event. After an eviction, or once the Event was forgotten, it is recorded again with a new `seq`. A repeated `file.edit` also raises that file's edit count again (`hook-capture.ts:296-322`). No second `touched_files` row appears. This already happens today, follows from ADR 0037, and is not changed here.
6. **"Update the closed-frame lists in the non-frozen stream tests."** Four more expectations also say "no answer" and must change. Section 6 lists each with its approved line.
7. **Inventory W18** cites old lines, and W01 says "No reply". Both are updated.

---

## 3. Design

### 3.1 `#sendManaged`, the only way to send on a linked socket (`channel.ts`)

```ts
#sendManaged(ws, message, until: number, recipient: () => boolean): boolean {
  const { workspace } = this.binding;
  if (workspace === null) return false;
  const floor = new LocalMutationPermits(this.ctx.storage.sql).revisionFloor(workspace);
  if (!streamLeaseCurrent(notes(ws).managedLease, this.binding, floor)) return false;
  if (Date.now() >= until || !recipient()) return false;
  return send(ws, message);
}
```

Synchronous, with no `await`. How it covers the checks in answer 1:

| Check | Here |
|---|---|
| Lease current, revision floor, binding | `streamLeaseCurrent` covers all three, workspace and generation included |
| Same recipient | `recipient()`, supplied by the caller |
| Answer still valid | `until`: 2,000 ms, counted from **before** the Organization was asked, on the Channel's clock |
| This exact item allowed | An ack covers only the frame its permit was for. A refusal carries only IDs the sender sent |
| Author's execution still active | Author and recipient are the same execution, checked by `recipient()` |

- `recipient()` must **not** repeat the lease or floor check, or removing it from the fence would go unnoticed.
- So `#frameSender` is split: `#socketExecution(ws)` returns the identity part (execution subject, one active local Agent, tags, binding workspace/operation/generation), and `#frameSender` keeps the lease check, the frame's `agent` and the comparison with `before`. Its behaviour does not change.
- For acks and refusals, `recipient()` is "`#socketExecution(ws)` is the sender that asked": same agent, execution, workspace, operation and generation.
- A failed check sends nothing and does not close the socket. The renewal job or the next frame does that, as today.
- `#sendManaged` only serves executions in this slice. Part 3 adds Persons with its own recipient check.
- The constant `ANSWER_MS = 2000` goes in `stream-lease.ts`.

**Directive dispatch** (`:6196`): `effect` becomes `#sendManaged(ws, message, until, () => this.managedRecipientLease(ws, agent) !== undefined)`. `until` is set inside the `issue` callback, before the call. This opens nothing. `managed-effect-dispatch.test.ts` must pass unchanged; its fake socket has `managedLease` but no `managedSubject`, which is why the fence reads only the lease.

**One exception to the `recipient()` rule:** `managedRecipientLease` repeats the lease check (`:6127`). It is accepted only here, because the path is unreachable and has other callers. B4a-4b must not copy it: before it opens W12 it splits the identity part out, as `#socketExecution` does. A comment at the call says so.

### 3.2 Inbound `proxy`

**`shared/src/proxy.ts`**
- `MAX_PROXY_EVENTS_PER_MESSAGE = 50`, named like `MAX_HOOK_EVENTS_PER_MESSAGE`. (The first version called it `MAX_PROXY_EVENTS_PER_FRAME`; neither exists yet.)
- `ProxyBatchMessage { type: "proxy"; agent; events: ProxyEvent[] }`, digests only, for linked Channels. `ProxyCaptureMessage` (`:37`) keeps its single `event`. Part 4's CLI uses the new type.

**`proxy-capture.ts`**
- `parseProxyDigests(raw)`: an array of 1 to 50, each through the existing `parseEvent`. One bad Event refuses all. `proxy.raw` is refused here, without looking at the Agent's mode, so no mode can allow it.
- `record(agent, events, known = () => null)`: returns `{ id, event | null }` for each, in order. `receive()` calls it with its current lookup.
- The memory limit's constant and helper (3.9).

**`managed-frames.ts`**
- `INBOUND_FRAMES.proxy = "open"`.
- `ManagedFrame` becomes a union on `type`: `hook` or `proxy`.
- A `proxy` frame has exactly one of `event` (today's shape) or `events` (the batch). Both or neither is null.
- `takeHook` keeps its name, since existing tests call it. Its comment says it also pays for proxy frames.

**`organization.ts`**: `issueStreamPermit` accepts `frame.hook` and `frame.proxy`, and names a definite refusal (3.4). Everything else about it stays.

**`channel.ts`**: `#managedFrame` asks for `frame.${frame.type}`. `#commitFrame` records with the matching capture inside the same transaction.

**Who decides:** `decide()` for `channel.update.write`, through `issueStreamPermit` and `channelDecision`, with one permit per frame. No new action and no new RPC method.

### 3.3 Acks

- `#localMadeBy`: a `WeakMap` from a remembered Local Event to the execution that sent it. It is filled only **after** the commit, so a rollback leaves nothing in it. It is in memory only and empties itself with `recentLocal`.
- `known(id)` returns the Event in `recentLocal` only if its actor is the sender's agent **and** `#localMadeBy` names the sender's execution. Otherwise null.
- Order in `#commitFrame`: transaction commits, new Events are marked, old proxy text is forgotten (3.9), alarm armed, sign of life, then the ack. All in one synchronous turn.

| Frame | Answer |
|---|---|
| `hook` | One `{ type: "hook.ack", recorded: [every ID in the frame], events: [own Events] }` |
| `proxy` | One `{ type: "proxy.ack", id, event? }` per Event, in frame order. Each goes through `#sendManaged` on its own. The first failed send stops the rest |

**What is in an ack**
- Only what the sender itself sent, cut to size, plus `seq`, `at` and the number of the Task its own agent is working on.
- `session.start` and `session.end` are listed in `recorded` with no Event, as on a legacy Channel.

**What an ack reveals about an ID the sender does not own.** The ID is acked without an Event. The sender can infer that this ID was already used on the Channel, by another agent, by an earlier execution of its own, or for a stored Event. It learns nothing about whose or what it is. IDs are random UUIDs, so this helps only someone who already holds one. The approved plan rules this: "an ID already used by another agent (no Event returned)" and "lists the frame's IDs".

**Retries and duplicates**

| Case | Result |
|---|---|
| Same frame again, same execution, any of its sockets | Not recorded again. Acked again with the same Event |
| Same ID twice in one frame | Recorded once. The second is acked without an Event |
| Same agent, new execution | Not recorded again. Acked without the Event |
| Channel evicted, or the Event forgotten (5,000 newer ones, or the limit in 3.9 for a digest) | Recorded again with a new `seq`, and acked with it. For a `file.edit`, the file's edit count goes up again, with no second row (disagreement 5). The machine's store replaces by ID (`cli/src/local-store.ts:87`) |
| Ack lost or withheld | The client resends and gets an ack |

### 3.4 Refusals

`hook.refused { ids, reason }`, or one `proxy.refused { id, reason }` per Event. The reason is always `resource_denied`.

**Every `ok: false` that can come back**

| Answer | Revision | When | Kind | Client is told |
|---|---|---|---|---|
| `stream_permit_denied` (`organization.ts:3030`) | 0 | The credential cannot be verified: rotated, revoked, expired, its grant gone or expired, Workspace archived, **or the call back to the Channel failed** (`:981`). Also a malformed request | Cannot be told apart | nothing |
| `invalid_permit` (`:1964`) | current, or 0 with no state | Malformed request. A request the Channel builds does not cause it | Fault | nothing |
| `binding_mismatch` (`:1966`) | current | A link or unlink is pending, or the two sides disagree on the generation | Passing | nothing |
| `execution_scope_denied` (`:1986`) | current | A row is gone or the credential rotated between the check and the decision | Passing for this agent; the policy push ends the socket | nothing |
| `execution_scope_denied` from `decide()` (`policy.ts:220`), and the execution's verified actions lack `channel.update.write` | current | Grant, Workspace policy, Organization ceiling, sponsor's role or the execution's own constraints leave it out | **Definite** | `resource_denied` |
| The same reason, but the verified actions include it | current | Something changed or expired between the check and the decision | Passing | nothing |
| `scoped_execution` (`:2136`) | current | Allowed, but the credential or grant ends at this moment | Passing | nothing |
| `permit_expired` (`:3080`) | current | Allowed, but the deadline passed before the permit was written | Passing | nothing |
| `invalid_resource` (`:3092`) | current | The resource is too long. Known identifiers do not reach it | Fault | nothing |
| No answer in 2 s, or an exception | none | Outage | Passing | nothing |

`channelDecision`'s other reasons (Host, consent, target, history author, Person sessions) need an action, operation or actor this method does not accept.

So the revision alone, as in the first version, is **not** enough: it would have told a client to drop its Events for good because an unlink was pending or a permit expired.

**The narrower rule**
- **Organization:** when `channelDecision` refuses with `execution_scope_denied` and `verified.actions` does not include the action, `issueStreamPermit` returns the reason `stream_action_denied`. Every other refusal keeps its reason. `decide()` still makes the decision; this only names it. The constant goes in `stream-lease.ts`.
- **Channel:** a refusal is sent only when all of these hold:
  1. `ok` is false and the reason is `stream_action_denied`.
  2. Its `policyRevision` **equals** that of the lease the socket holds now. An older one predates current policy. A newer one means policy has just changed: the push is about to close the socket, or the next renewal catches up within seconds, and the retry is then judged under settled policy.
  3. `#sendManaged` passes.

In practice this is an agent that may subscribe but not write. A revoked or rotated credential gets no refusal; the policy push closes its socket with 4403. An unanswered client retries (approved plan, "the CLI retries").

The Channel does not record the refusal's revision. The push does that.

### 3.5 Who can receive each reply

| Reply | Recipient | Ruling (approved plan, part 2) |
|---|---|---|
| `hook.ack` | The socket that sent the frame, still held by the same active execution | "ack only after commit"; "returns Events only when the sender's own agent and execution made them" |
| `proxy.ack` | Same | "keeps its current shape, one per event" |
| `hook.refused`, `proxy.refused` | Same | "sent only for a definite Organization refusal, always as `resource_denied`" |
| No reply | Everyone else, always | "Rate limits, outages and malformed frames get no answer" |

### 3.6 What happens when things change

| Event | Result |
|---|---|
| Denied: no right to write | Nothing recorded, no sign of life, no audit row, `resource_denied` |
| Refused for a passing reason (3.4) | Nothing recorded, no answer. The client retries |
| Revoked, relinked or ended **while the Organization decides** | Nothing recorded and no answer (B4a-3 checks, unchanged) |
| Lease lapsed, floor raised, relinked, execution ended or answer over 2 s old **between commit and ack** | Recorded, no ack |
| The same, **after some of a batch's `proxy.ack`s** | All recorded. The rest are not acked |
| Organization unreachable, or no answer in 2 s | Nothing recorded, no answer, next frame runs |
| Local storage full or commit fails | Rolled back, memory restored, nothing forgotten, no answer |

**Time between commit and ack:** no `await`, so only the clock or code running in that same turn can change anything. The checks still run because part 3 reuses the fence. Durable Object output gates should also hold the ack until the write is durable (not verified here).

### 3.7 Budgets and audit rows

| | One frame, of 1 or 50 Events |
|---|---|
| Sender budget (20, then 60 a minute) | 1, shared by hooks and proxies |
| Owner share (40 / 240) and Channel budget (100 / 600) | 1 of each, together or neither, after the local checks |
| Permits | 1, used once |
| Organization audit rows | 2 routine rows, kept 14 days (decision A, point 1) |
| Replies | 1 for a hook, up to 50 for a proxy |

- A refused frame costs the same tokens, and gets no permit and no audit row, as today (OD-9).
- The frame limit stays 131,072 characters. A batch of large digests can exceed it and is then dropped without an answer. Part 4 must batch by size as well as by count.

### 3.8 Privacy of a digest
A digest holds the model's reply and tool arguments. It stays in the Channel's memory only: never in SQL, audit, outcomes or logs. `eventsById`, the only method that returns Events from `recentLocal`, throws on a linked Channel, and an unlink clears it (`:3338`).

### 3.9 The limit on remembered proxy text (OD-8)

**Why, with corrected figures.** By calculation, not measurement. A digest can hold about 23,000 characters (a 4,000-character reply and 64 tool calls). `truncate` ends a cut string with "…" (`shared/src/hooks.ts:63-65`), which is outside Latin-1, so such strings may take 2 bytes a character.

| | 1 byte a character | 2 bytes a character |
|---|---|---|
| 5,000 of the largest digests | about 117 MB | about 233 MB |
| 128 MB (the object's limit) reached by one agent at its full rate | not by text alone; 5,000 digests in about 17 minutes | about 9 minutes |
| By one owner's agents together | 5,000 digests in about 4 minutes | 2 to 3 minutes |
| With the limit | up to about 16 MB | up to about 32 MB |

**The rule**
- `MANAGED_PROXY_CHARACTERS = 16_000_000`, in `proxy-capture.ts`, as `MANAGED_TOUCHED_FILES` is in `hook-capture.ts`.
- **What is counted:** for each remembered proxy Event, the length of the recorded Event as JSON. That is never less than its text.
- **What is not counted, or forgotten:** hook Events. They are small, already limited to 5,000, and OD-8 is about proxy text. So a flood of digests never makes the Channel forget a hook.
- **What goes:** the oldest proxy Events, until the rest fit. The limit of 5,000 Events of all kinds stays beside it.
- One frame holds at most 131,072 characters, so its own digests always fit.

**How**
- `forgetOldProxyText(events: Map<string, ChannelEvent>)` walks `recentLocal` from the newest, adds up proxy Events, and deletes every proxy Event from the first that does not fit. Each length is computed once and kept in a `WeakMap` by Event. There is no running total that could drift or need restoring.
- It lives in `proxy-capture.ts`. The inventory test reads `type === "..."` in `channel.ts` and `managed-frames.ts` as a frame type.
- `#commitFrame` calls it after a **proxy** frame has committed, and nowhere else.

**Rollback:** it runs only after the commit, so a rolled-back frame forgets nothing. Its own digests go with the existing restore. Memory can pass the limit by one frame, and only within that synchronous turn.

**Unlinked Channels:** `#commitFrame` runs only for an admitted socket on a linked Channel. The legacy path (`receive`, `insert`) does not change, counts nothing and forgets nothing new.

**A Channel that was linked while it remembered legacy proxy Events:** they count too, raw ones included, and are cut at its first accepted proxy frame.

**What anyone notices:** only that a forgotten digest sent again is recorded again, as OD-8 describes.

---

## 4. Denied cases

| Case | Exact answer | Socket |
|---|---|---|
| `proxy.raw`, in digest or raw mode, alone or in a batch | none | open |
| `proxy` with 0 or over 50 Events, both `event` and `events`, neither, a bad ID, type or payload | none; whole frame refused | open |
| Frame naming another agent, or none | none | open |
| Any frame from a Person's socket | none | open |
| Over a sender, owner or Channel limit; queue full; frame too long | none | open |
| Execution may not write Updates | `resource_denied`, with only its own IDs | open |
| Organization unreachable, slow, or answering with revision 0 | none | open |
| Refused for a passing reason: binding pending, permit or credential ending now, credential just rotated | none | open, until the push or renewal ends it |
| A definite refusal older or newer than the socket's lease | none | open, as above |
| An ID used by another agent, another execution or a stored Event | acked, no Event | open |
| Between commit and ack: lease lapsed or floor raised | none; recorded | 4403 at the next renewal, frame or push |
| Between commit and ack: relinked | none; recorded | 1008, as today |
| Between commit and ack: execution ended | none; recorded | as today |
| Every other W02–W09 frame | none | open |
| `issueStreamPermit` for any operation but `frame.hook` and `frame.proxy` | 403 (internal) | n/a |
| Nonmember opening the stream | 404 `resource_denied`, unchanged | never opened |

---

## 5. Tests and mutation checks

**First, move shared helpers.** The new files need helpers that are private to `managed-stream-frames.test.ts` (`Frames`, `inside`, `edit`, `hook`, `socketsOf`, `socketOf`, `send`, `freshLimits`, `rows`, `world`, `signsOfLife`, `NO_SIGN`, `paths`, `permits` with its types, `held`, `secondAgent`, `storeBinding`, `setLease`, `failing`, `repaired`). They move to `managed-stream-cases.ts`, as B4a-3 did.
- **One name collides.** `managed-stream-cases.ts` already exports `inside` (`:95`), which the frames file imports as `insideChannel` (`:29`) beside its own wider `inside` (`:57`). The wider one is exported as **`insideFrames`**; the frames file imports it as `inside`, so its cases stay as they are. The existing `inside` keeps its name for `managed-stream-admission.test.ts`.
- Only names, imports and places change. No assertion moves or changes. I suggest a commit of its own.

To prove "no message", a test sends a good control frame last and checks that its ack is the only message.

### New `worker/test/managed-stream-acks.test.ts`
- **A1** acks a committed hook on the sending socket only, with its Events as recorded. *(Also open: a second socket of the same agent, another agent, a Person.)*
- **A2** lists session start and end without an Event
- **A3** acks a repeated frame again with the same Event, and records it once
- **A4** acks a frame repeated on the agent's next socket
- **A5** acks another agent's ID without its Event
- **A6** returns no Event of the same agent's earlier execution
- **A7** returns no Event once the execution has moved to another Agent.
  - The move is made on **both** sides: the row in `m1_agent_executions`, and `legacyAgentId` in the Organization's execution record. `#verifyCredentialReference` asks about that Agent (`organization.ts:972-980`), so a move on the Channel alone gets revision 0 and the test would pass for the wrong reason.
  - Then a **new** socket is opened, since the old one is tagged for the old Agent. The old ID is acked without its Event.
  - Control on that socket: a new Event is acked **with** its Event.
- **A8** returns no stored Event, the sender's own Update included
- **A9** acks again with an Event after eviction, under a new `seq`
- **A10** acks frames in the order they were sent
- **A11** records but does not ack when, between commit and ack: *the lease lapses / the floor is raised / the Channel is unlinked / the binding is replaced in place / the execution ends / another execution replaces it / the Agent goes Gone / the answer is over two seconds old.* The test wraps `agents.touch`, which runs between the two. Control: no change, acked.
  - **Floor:** raised with `LocalMutationPermits.observeRevision` alone. `invalidateManagedPolicy` also closes every socket (`channel.ts:1281-1283`), and `send` swallows the error (`:6703-6709`), so mutation 2 would survive.
  - **Every case but the unlink** asserts, in the same turn, that the server's socket is still open. Otherwise silence proves nothing.
  - **Answer over two seconds old:** the clock moves by just over 2 s with a lease that is still current, so only `until` can refuse.
- **A12** sends the ack in the same turn as its check. *(`touch` queues a microtask that lapses the lease; a spy on `WebSocket.prototype.send` records whether the lease was current at each send.)*
- **A13** counts the answer's two seconds from before the question
- **A14** sends no ack for a frame that is rolled back *(second Event / last step)*
- **A15** tells an agent that may not write only `resource_denied`, with its own IDs. *(Exact equality.)*
- **A16** answers nothing that is not a definite refusal of current policy: *throws / never answers / 403 with revision 0 / a definite refusal older than the lease / one newer than the lease / at the lease's own revision: `binding_mismatch`, `permit_expired`, `scoped_execution`, `execution_scope_denied`, `invalid_permit`.* Nothing is recorded, and the same frame sent again to a healthy Organization is acked.
- **A17** sends no refusal when, during the await, *the lease lapses / the execution ends*
- **A18** is silent over the sender's limit and over the Channel's

### New `worker/test/managed-stream-proxy.test.ts`
- **P1** records one digest in today's shape and acks it with the Event
- **P2** takes fifty digests with one permit, one token of each budget, two routine audit rows and fifty acks in order
- **P3** keeps reply text, tool arguments and model names out of every table, on both sides
- **P4** shows a digest to nobody else *(other sockets; `GET /api/events` as the owner)*
- **P5** has no effect and no answer when the frame is *raw in digest mode / raw in raw mode / a batch with one raw / empty / fifty-one / both shapes / neither / a bad ID / a bad count / a hook Event / another agent's / too long*. No permit is asked for. Control afterwards.
- **P6** ignores a Person's proxy frame and spends nothing of the Channel's budget
- **P7** counts a repeated digest once and acks it again
- **P8** acks another agent's ID without its Event
- **P9** leaves memory, and earlier digests, as they were when a batch is rolled back; sent again, it works
- **P10** refuses with one `proxy.refused` per Event, `resource_denied`
- **P11** does not commit on a permit issued for a hook
- **P12** runs hooks and proxies of one socket in order, on one sender budget
- **P13** counts as a sign of life only once committed
- **P14** is forgotten on unlink
- **P15** stops acking when the lease lapses after the first of three acks: exactly one arrives, and all three digests are recorded. *(The spy on `WebSocket.prototype.send` lapses the lease after the first send.)*
- **P16** sends nothing after an ack that could not be sent: the second of three sends fails, and only the first ack arrives
- **P17** remembers at most 16 million characters of proxy text, oldest forgotten first.
  - One digest is sent, then larger ones are placed in memory up to about 20 million characters, with a hook Event older than all of them. Then one more digest is sent.
  - Expected: what is left fits the limit, is the newest unbroken run, and would not fit with the next older one. The hook Event is still there, and the new digest is acked.
  - The first digest, sent again, is recorded again with a new `seq` and acked with it.
- **P18** forgets nothing when the frame that would pass the limit is rolled back *(memory just under the limit; fails at the last step)*
- **P19** has no such limit on a Channel that is not linked: over 16 million characters in memory, then a legacy digest through `receive()`, and all are still there

### Additions to existing files (new cases)
- `managed-stream-frames.test.ts`:
  - **O1** issues a permit for the subject's own `frame.proxy`.
  - **O2** answers a credential that cannot be verified with revision 0.
  - **O3** names only a missing right `stream_action_denied`, at the current revision: *the grant leaves out the action / the Workspace policy does*. Not for *another binding generation / a pending binding operation / a decision refused as `execution_scope_denied` although the verified actions include the action*. (The last replaces `channelDecision` for that one call.)
- `managed-source-inventory.test.ts`, **S1**: `ws.send(` appears once in `channel.ts`, and module function `send` is called only by `Channel.send` and `#sendManaged`.

Legacy: `hooks.test.ts`, `proxy.test.ts`, `relay.test.ts`, `directives.test.ts` and `terminal.test.ts` are frozen and must pass untouched.

### Mutation checks
1–9 are the approved plan's.

| # | Protection removed | Test that must fail |
|---|---|---|
| 1 | Lease check in `#sendManaged` (keep only the floor comparison) | A11, lease lapses |
| 2 | Floor check (pass 0) | A11, floor raised |
| 3 | An `await` between the checks and the send | A12 |
| 4 | Ack before commit (inside the transaction) | A14 |
| 5 | Return Events for any known ID | A5, P8 |
| 6 | Allow `proxy.raw`; second variant, allow it when the mode is raw | P5 |
| 7 | Drop `frame.proxy` from the allowlist | O1, P1 |
| 8 | Skip the memory restore for proxy frames | P9 |
| 9 | Send the real refusal reason | A15 |
| 10 | Execution check in `known` | A6 |
| 11 | Agent check in `known` | A7 |
| 12 | `until` check | A11, answer over two seconds old |
| 13 | Count `until` from the answer's arrival | A13 |
| 14 | `recipient()` always true | A11, execution ends |
| 15 | Binding operation left out of the recipient comparison | A11, binding replaced in place |
| 16 | Relay any refusal at the lease's revision, whatever its reason | A16, `binding_mismatch` and `permit_expired` |
| 17 | Relay a definite refusal of any revision; second variant, `>=` instead of equal | A16, older and newer; newer |
| 18 | Send the refusal past `#sendManaged` | A17 |
| 19 | Ack every socket of the agent | A1 |
| 20 | No limit of 50 Events | P5, fifty-one |
| 21 | Accept a frame with both shapes | P5, both shapes |
| 22 | Always ask for `frame.hook` | P2 (audit rows) |
| 23 | Allow any operation in `issueStreamPermit` | the existing refusal list, `frame.directive.ack` |
| 24 | One permit per Event | P2 |
| 25 | Sign of life before the commit, for proxy | P13 |
| 26 | Directive dispatch calls `send` directly again | S1 |
| 27 | No limit on proxy text | P17 |
| 28 | Forget the newest first | P17 |
| 29 | Count and forget hook Events too | P17, the hook Event |
| 30 | Apply the limit in `insert`, on every Channel | P19 |
| 31 | Forget before the transaction, outside what a rollback restores | P18 |
| 32 | Check the fence once for a whole batch, then send every ack | P15 |
| 33 | Go on after a failed send | P16 |
| 34 | Organization names every `execution_scope_denied` definite, without looking at the verified actions | O3 |
| 35 | Organization never names a definite refusal | A15, O3 |

If a mutation survives because another check covers it, the builder reports that and does not claim it as caught.

---

## 6. Existing tests that change

None is frozen: all the files below were added after `0bfb31f`. Every quote is from the approved plan, part 2 (OD-7).

| File:line | Test | Old | New | Approved line |
|---|---|---|---|---|
| `managed-stream-frames.test.ts:239`, `:271` | "records its file edit for the owner to read, with one permit, two audit records and no answer" | sender gets `[]` | sender gets exactly one `hook.ack` with its ID and Event; title says "one ack". The watcher's `[]` (`:272`) stays | "`hook.ack` lists the frame's IDs and returns Events…" |
| `:339` | "records nothing under the ID of a stored Event, and does not hand that Event out" | `[]` | one `hook.ack` with both IDs and only the new Event | "an ID already used by another agent (no Event returned)" |
| `:559` | "leaves a queued Directive queued on directive.ack…" | `[]` | only the ack of its own `after.ts` hook; no Directive | "ack only after commit" |
| `:587`, for `:592` | "an execution that may not write updates" | `[]` | one `hook.refused`, `resource_denied`. The helper takes the expected messages, default `[]`; every other case keeps `[]`. The unchanged audit count (`:607`) stays (OD-9) | "sent only for a definite Organization refusal, always as `resource_denied`" |
| `:407` | closed-frame fixture | has a `proxy` entry | entry removed; the list is computed from `INBOUND_FRAMES` | "update the closed-frame lists in the non-frozen stream tests" |
| `:1356`, `:1405` | "issues a two-second permit for the subject's own hook…" | `frame.proxy` refused as "a frame of a later slice" | that entry asks for `frame.directive.ack`; O1 covers proxy | "`issueStreamPermit` also allows `frame.proxy`" |
| `managed-source-inventory.test.ts:90` | "opens every inbound frame type on linked Channels, or names the slice that will" | open: `hook` | open: `hook`, `proxy` | "`managed-frames.ts`: open `proxy`" |

- `managed-source-inventory.ts` only gains keys: `frame:hook.ack`, `frame:hook.refused`, `frame:proxy.ack`, `frame:proxy.refused`, all W18.
- `managed-stream-cases.ts` only gains the moved helpers, with `insideFrames` as the one new name.
- The header comment of `managed-stream-frames.test.ts` (lines 1–4) is corrected.
- The approved plan names only the closed-frame lists explicitly. The others follow from its ack rules, as quoted.
- Any other existing expectation that turns out to need a change is a stop.

---

## 7. Questions for Pranay

**None open.** Both questions of the first version are answered in `m1/DECISIONS.md`:
- **OD-8:** the limit on remembered proxy text is built here: at most 16 million characters per linked Channel, oldest forgotten first. Design in 3.9.
- **OD-9:** whether a refused frame leaves an audit row is decided in B4a-6. Nothing changes here. Until then an admin cannot see in the audit log that an agent's frames were refused.

The narrower refusal rule (3.4) is not a new choice. It applies the approved "sent only for a definite Organization refusal" to what the code can return, and only makes the Channel say less.

---

## 8. Records, and what is not verified

**Builder**
- `P3_ROUTE_INVENTORY.md`:
  - W01: `hook` and `proxy.digest` open, `proxy.raw` refused in every mode, replies in W18, the limit on remembered proxy text.
  - W18: open for the sender's own socket, with `#sendManaged` and current lines.
  - C20 and H06: two inbound frames and their replies are open.
  - O22 (the permit row): `frame.proxy` added, and `stream_action_denied` named.
  - A short "B4a-4a part 2" section. W02–W17 keep their classes.
- `P3_IMPLEMENTATION_NOTES.md`, "B4a-4a part 2": the fence, the ack rules, the refusal table of 3.4, the memory limit, the seven disagreements in section 2 and the mutation results, plus:
  - **for part 4:**
    - batch by size as well as count;
    - never send raw, even if the owner switches the mode, because it gets no answer;
    - a refused Event is dropped for good, and no answer means retry;
    - an Event resent by a new execution is acked without its content, so the machine does not store it;
  - **for B4a-4b:** split `managedRecipientLease` before using it as a `recipient()` check;
  - **for B4a-6:** the audit question (OD-9).
- Comments that say acks or sends are still closed: `channel.ts:5569`, `:5985`, `:6487`; `organization.ts:3017`.

**Overseer:** `STATUS.md`, `P3_LOG.md`, `OVERSEER.md`. OD-8 and OD-9 are already in `DECISIONS.md`, not yet committed.

**Not verified**
- Nothing was run. Every claim about behaviour comes from reading code.
- That output gates hold the ack until the write is durable, locally or in production.
- That a spy on `WebSocket.prototype.send` sees the Channel's sends, and can make one fail (A12, P15, P16). Existing tests spy on `close` and `serializeAttachment` the same way.
- The memory figures in 3.9, the 2 bytes a character included. They leave out object overhead, which the limit of 5,000 Events bounds.
- A6 needs a second execution of the same agent. The Organization may require the first to be revoked before it starts one; the builder should set up whichever real state it allows.
- No test makes the real Organization return `permit_expired` or `scoped_execution`; A16 feeds those answers to the Channel.

---

## 9. The critic's findings

| # | Verdict | What changed |
|---|---|---|
| 1. Memory figures | Right: `truncate` adds "…" | 3.9 gives both 1 and 2 bytes a character |
| 2. A11 and the floor | Right: `invalidateManagedPolicy` closes every socket | A11 uses `observeRevision` alone and asserts an open socket in every case but the unlink |
| 3. A7 | Right: `#verifyCredentialReference` asks about the record's own `legacyAgentId` | A7 moves both sides, opens a new socket and has the control |
| 4. `inside` | Right | Exported as `insideFrames`; only names, imports and places change |
| 5. Constant and type | Right | Both in `shared/src/proxy.ts`; six source files and four existing test files |
| 6. Edit count | Right | In the retry table and as disagreement 5 |
| 7. First failed send | Right that it was untested. One correction: a lapsed lease alone cannot catch it, because every later ack then fails its own check too | P15 with mutation 32 (the fence runs for each ack), and P16 with mutation 33 (a failed send stops the rest) |
| 8. `managedRecipientLease` | Right (`channel.ts:6127`) | Named as the one exception in 3.1, with a note for B4a-4b |
| Refusals at a current revision (not from the critic) | The first version's rule was too wide | 3.4, A16, O3, mutations 16, 17, 34 and 35 |
