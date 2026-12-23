# B4a-3: inbound frames W01–W09 on managed sockets

Checked against `bot/m1-p3-b4a` at `a62c825`, clean tree. Line numbers are from that commit.
A separate session implements this in `~/code/switchboard-p3`. No tests were run for this plan.

## Context

B4a-2 admits sockets to a linked Channel but ignores every frame they send. B4a-3 was meant to open
W01–W09. The code shows that most of those frames answer an outbound request that is still closed, so
opening them now would add code that no real handler can reach. This slice therefore builds the
per-frame pipeline (identity, order, limits, permit, recheck) and opens the one frame that works
without any reply: `hook`. Every other frame gets a named slice.

## Owner decisions and changes (2026-12-23)

Pranay approved this plan with these decisions. The text below already includes the changes.

- **D1 (a):** only `hook` opens in this slice.
- **D2 (a):** B4a-4 splits into B4a-4a, B4a-4b and B4a-4c as proposed.
- **D3 (a):** keep the full audit. Audit volume must be settled **in B4a-4a, before the CLI streams to
  linked Channels**, not only before deployment.

1. **Rate limits.** Every frame, junk included, spends only its sender's own bucket: the execution ID for an
   agent, the Person ID for a Person. The shared Channel bucket is spent only after a hook passes every local
   check, just before the permit is requested. A Person or an agent flooding junk over several sockets must not
   be able to stop another agent's hooks (tested).
2. **Rollback.** `touchAgent` changes the roster's memory and the socket attachment, not only SQL. A frame that
   is refused or rolled back must leave no sign of life (tested).
3. **Requirement for B4a-4a.** Each hook frame adds two audit rows, `cleanup()` deletes at most 100 per run, and
   the Dashboard audit page reads the oldest 1,000 records. B4a-4a must make cleanup keep up, show the newest
   records first, and keep admin decisions easy to find among frame records.

## Decisions as proposed

| # | Question | Options | Recommendation |
|---|---|---|---|
| D1 | What opens in B4a-3? | (a) `hook` only. (b) `hook` and `proxy`. (c) Nothing: merge B4a-3 into B4a-4 | **(a)**. It reviews the pipeline on one real frame before any outbound data opens. `proxy` has no lasting effect without its ack |
| D2 | B4a-4 now carries most of W02–W09 as well as W10–W18 and R22. Split it? | (a) Three slices, below. (b) Keep one | **(a)**. One slice would be too big to review |
| D3 | Each accepted frame adds two Organization audit rows kept for 90 days. | (a) Keep full audit, batch in the CLI (B4a-4a), settle audit volume in B4a-4a before the CLI streams. (b) Shorten or aggregate frame audit now | **(a)**. (b) changes the audit contract and needs its own review |

Pranay chose (a) for all three.

**Proposed B4a-4 split**
- **B4a-4a:** the send fence, W10, W11, W18, inbound `proxy`, the audit volume requirement (owner change 3), and then the CLI stream (`Authorization` header, hook batching).
- **B4a-4b:** Relay, Directives and interrupts: W12, W13, R22, with inbound W02, W03, W04.
- **B4a-4c:** private reads and terminal: W14, W15 (wrapper), W17, with inbound W05, W06 (wrapper), W08, W09.
- **B4a-5** keeps the Host sockets: W16, W15 (Host), with inbound W06 (Host), W07.

## 1. Scope

| Row | Frame | Safe now? | Why | Slice |
|---|---|---|---|---|
| W01 | `hook` | **Yes** | Its own execution, no request needed. A `file.edit` is readable through the existing `GET /api/agents/:id/touched-files`, so it can be tested end to end | **B4a-3** |
| W01 | `proxy` (`proxy.digest`) | No | A Local Event kept in memory only. Its purpose is the ack that the machine stores | B4a-4a |
| W01 | `proxy` (`proxy.raw`) | No | The inventory excludes raw content | B4a-4a: refused there, with a test |
| W02 | `delivery.ack` | No | Needs W12. The Relay queues nothing on a linked Channel | B4a-4b |
| W02 | `directive.ack` | No, **harmful now** | Directives do queue on linked Channels. An ack before delivery would delete one the agent never saw | B4a-4b |
| W03 | `interrupt.attach` | No | It asks to receive interrupts, and nothing can be sent yet | B4a-4b |
| W03 | `interrupt.result`, `directive.result` | No | Need an outstanding W13 request | B4a-4b |
| W04 | `wake`, `wake.capped` | No | A wake names deliveries the agent received (W12). The managed heartbeat hands over none. A cap without wakes means nothing | B4a-4b |
| W05 | `transcript.page`, `terminal.text` | No | Need a W14 request; `interruptTo` sends none on a linked Channel | B4a-4c |
| W06 | `history.page`, wrapper / Host | No | Needs a W15 request / a Host socket | B4a-4c / B4a-5 |
| W07 | `host.spawn.failed`, `host.control.failed`, `host.paused`, `host.allow.result` | No | Need an admitted Host socket and a W16 command | B4a-5 |
| W08 | `terminal.watch` | No | Only effect is who receives W17 output. Needs a private-screen decision per watcher at each send | B4a-4c |
| W08 | `terminal.input` | No | Needs W17 to the wrapper, plus `terminal_control` | B4a-4c |
| W09 | `terminal.screen`, `terminal.refused` | No | Only forwarded to watchers (W17) | B4a-4c |
| W09 | `terminal.attached` | No | Reports the result of a W17 input, and names a person that must match it | B4a-4c |

Nothing moves to M2.

**Rules the later slices inherit**
- `interrupt.attach` may only set a separate "ready" flag. The target comes from the lease subject, never from `agent` in the frame.
- `terminal.watch` never grants input. Each `terminal.input` gets its own decision and permit: the owner, or the Host owner's `terminal_control` consent for that exact Host and execution (DD-1).
- An ack may return only the sender's own Events. Today a hook that reuses another Event's ID gets that Event back (`recorded(id)`, `hook-capture.ts`).
- `directive.ack` counts only for a Directive that was sent to that execution.

## 2. Size

With this scope, B4a-3 is **one slice**: about 350–450 source lines and 60–75 cases. No 3a/3b split.
Adding `proxy` would still fit. Adding W02–W09 would not, and most of it could not be tested.

## What the code requires (not in the brief)

1. **A socket has no way to get a permit.** `issueMutationPermit` needs a Person or a token (`organization.ts:2936`). A socket holds only a non-secret credential reference. A new Organization method is needed.
2. **Recording a hook throws on a linked Channel.** `insert()` checks duplicates with `eventsById()` (`channel.ts:6267`), which calls `requireLegacyAccess()`.
3. **A rollback leaves memory wrong.** `HookCapture` and `recentLocal` change memory inside the transaction. After a rollback, a file could look recorded without a row.
4. **Expired permits pile up.** `issueMutationPermit` never prunes them; the Organization's cleanup removes 100 per run and can run only daily.
5. **The managed CLI opens no stream at all.** `follow()` throws while `this.managed` is set (`channel-client.ts`). STATUS says only that it uses `?token=`.

## Changes

### `worker/src/organization.ts`
- Add `issueStreamPermit({ subject, action, resource, generation, requestId })`, public because the Channel calls it.
  - Accept only an execution subject that passes `leaseSubject()`, action `channel.update.write`, operation `frame.hook`, and a `targetId` equal to the subject's `executionId`. Refuse all else. Later slices extend this list.
  - Verify with `#verifyCredentialReference`, as `renewChannelLease` does, and compare the execution ID.
  - Call `channelDecision(..., 2000, credentialId)` and mint inside one `transactionSync`.
- Move the minting code (permit row and audit) out of `issueMutationPermit` into a `#mintPermit` both use. Behaviour stays the same.
- `issueStreamPermit` also deletes up to 100 expired `mutation_permits` in its transaction. Outcome export still works, because it matches on the audit row's `mutationId`.

### `worker/src/managed-frames.ts` (new)
- Limits, frame parsing, the per-socket queue and the token buckets. No policy decisions.
- `parseManagedFrame(text)` returns a `hook` or null. Unknown and deferred types are null.

### `worker/src/hook-capture.ts`
- Split `receive()` into an exported parser and a `record(agent, events)` step. `receive()` calls both, so legacy replies stay identical.

### `worker/src/channel.ts`
- `webSocketMessage`: the managed branch keeps its place, before all legacy code. With a current lease it passes the frame to the queue and returns the drain promise. Legacy stays synchronous.
- `#managedFrame(ws, frame)` runs one frame:
  1. **Check:** the socket is open; its lease is current; binding generation, workspace and operation match; the subject is an execution with one active local Agent (`#admittedAgent`, `registeredExecutionActive`); the socket's Agent tag is that Agent; the frame's `agent` equals it.
  2. **Ask:** `issueStreamPermit` through `authorityRequest` (2 s limit), with a new `requestId`.
  3. **Observe:** repeat check 1 against the lease held now, then record the permit's revision. If that makes the lease stale, reclaim the socket with 4403 and stop.
  4. **Commit** in one `transactionSync`: check again, install and consume the permit, append the `pending_commit` outcome, record the hook, append `committed`, and queue the outcome export. No `await` inside.
  5. Arm the alarm. Send nothing.
- If the commit throws, restore what this frame changed in memory: the Agent's touched files and `recentLocal`.
- The sign of life (`touchAgent`) must not outlive a refused or rolled back frame: no roster memory, no `heard` on
  any attachment, no `last_seen_at`.
- `insert()`: replace the `eventsById` duplicate check with a private lookup that has no legacy gate. `eventsById` keeps its gate.
- `#reclaimManaged`, `webSocketClose`, `invalidateManagedPolicy` and binding changes clear the affected queues.

**What a managed `hook` does:** it counts as a sign of life, and `file.edit` updates touched files. Tool arguments and command text stay in memory only: never in SQL, outcomes or logs. The Relay already ignores linked Channels.

**Must not open by accident:** no `agent`, `executionId`, `at`, `history` or `watch` on the attachment (a sign of life may add `heard`). `send()` keeps refusing linked sockets.

No CLI, Dashboard, `policy.ts` or config change.

## 3. Ordering

- Each socket has one in-memory first-in, first-out queue with **one frame in flight**. The next frame starts only after the previous one commits or is refused. Sockets do not wait for each other.
- Bounds: 8 waiting frames and 262,144 waiting characters per socket. When full, the **newest** frame is dropped silently, so accepted frames stay in order.
- Each frame checks the lease when it starts and after its await. A renewed lease with the same subject is fine.
- When the lease ends, the socket closes or the policy changes, waiting frames are discarded. A frame in flight fails its recheck and has no effect. Nothing is replayed on the next socket.
- Eviction loses the queue. Without acks the client still holds those events and resends them; event IDs and the one row per file make that harmless.
- An unavailable authority drops that frame after at most 2 s, and the queue moves on.

## 4. Cost and limits

| Per accepted frame | Count |
|---|---|
| Channel → Organization | 1 (`issueStreamPermit`) |
| Organization → Channel | 1 (existing `registeredExecutionActive` check) |
| Outcome export | 1 call per batch of up to 25 frames; up to 1 per frame when frames are sparse |
| Organization audit rows | 2, kept 90 days |
| Frame refused before the authority | 0 calls, 0 writes |

One permit covers one frame, and a frame may already carry 50 events. Batching in the CLI is how to cut cost without weakening the permit rule. The Channel never merges frames or reuses a permit.

| Limit | Value | Why |
|---|---|---|
| Frame size, checked before parsing | 131,072 characters, text only | A full 50-event frame at the current field limits is about 33,000 characters before escaping |
| Per sender (execution ID, or Person ID) | burst 20, then 60 a minute; spent by every frame on arrival | Reconnecting or opening more sockets does not reset it. Junk costs only its sender |
| Per Channel | burst 100, then 600 a minute; spent only by a hook that passed every local check, just before the permit request | Protects the shared 1,024-row outcome outbox. If that fills, **every** managed write on the Channel fails |

- Every text or binary frame spends one of its sender's tokens before it is parsed, so junk is limited too. It never touches the Channel bucket. Over the limit, a frame is dropped silently.
- Buckets live in memory and reuse `refillBucket` (`managed-budgets.ts`). Hibernation resets them; the queue and permits still hold.
- **In B4a-4a, before the CLI streams** (owner change 3): at the full 60 a minute, one agent adds about 57,600 audit rows in 8 hours. Cleanup must keep up, the newest records must show first, and admin decisions must stay easy to find.

## 5. Acknowledgements

**What the CLI does with no `hook.ack` or `proxy.ack`:**
- It keeps up to 1,000 hook messages and 50 proxy events, then drops the oldest.
- It resends all of them on every reconnect.
- It waits the full 3 s at exit.
- It never writes them to the machine's local history, because it stores only what an ack returns.

**`hook` need not wait.** No managed CLI can open a stream today, so nobody meets that behaviour. **`proxy` should wait**, because the ack is its only lasting result.

**Rule for B4a-4a:** the CLI must not start streaming to linked Channels before W18 acks are open. Both go in the same slice. That slice also decides how the CLI retries a dropped frame, since today it resends only on reconnect.

## Denied cases

None of these has an effect, sends a reply or logs frame content.

| Case | Socket |
|---|---|
| Binary, oversized, not JSON, not an object, no `type`, unknown `type` | stays open |
| Any deferred W01–W09 frame, including `proxy`, `interrupt.attach` and `terminal.input` | stays open |
| `hook` with a missing or another `agent`, 0 or over 50 events, a bad ID, type or payload (whole frame refused) | stays open |
| `hook` on a Person's socket | stays open |
| Over a rate limit, or queue full | stays open |
| Execution lacks `channel.update.write` | stays open |
| Authority throws or takes over 2 s | stays open |
| Outcome outbox or permit table full | stays open; nothing recorded |
| Permit reused, expired, or for another actor, action, target, request or generation | stays open |
| Lease lapsed on arrival or during the await; permit from a newer policy revision | 4403 |
| Grant, execution or credential revoked, or credential rotated | frame refused; 4403 from the policy push or the next renewal |
| Local execution ended or replaced during the await | frame refused; closes as today |
| Binding changed or unlinked | 1008, as today |
| Socket closing | already closing |

`issueStreamPermit` also refuses: a Person subject; extra or malformed subject fields; a wrong credential, generation or execution; any other action, operation or target; another Workspace, Channel or binding generation.

## Tests

New `worker/test/managed-stream-frames.test.ts`, using real admission, real sockets and a real Organization. Move the `subscribed()` and `open()` helpers from `managed-stream-admission.test.ts` into a shared helper file without changing any assertion.

- **Works:** an agent's `file.edit` appears in `GET /touched-files` for the owner; a frame of 50 events uses one permit; a resend, also after eviction, adds no second row; no message reaches any socket.
- **Sender:** Alice's socket naming Bob's agent changes nothing for either.
- **Denied:** every row above, comparing Events, touched files, permits, outcomes, queues and attachment before and after.
- **`directive.ack`:** a queued Directive survives it. **`interrupt.attach`:** the attachment gains no key, and a new Directive is not dispatched.
- **Races during the permit call:** lease lapse, policy fence, unlink, execution end, execution replacement, socket close, rotation, and a renewal (which must still succeed).
- **Order:** three frames with a slow first permit commit in order; one in flight; another socket is not blocked; the ninth waiting frame is dropped; close and reclaim empty the queue.
- **Limits:** at and one over each limit; two sockets of one sender share a bucket; refused frames make no Organization call and spend nothing from the Channel bucket. A Person and an agent, each flooding junk over several sockets, do not stop another agent's hooks.
- **Rollback:** a failure on the second event leaves no row, no memory entry, no sign of life (roster memory, attachments, `last_seen_at`) and an unused permit; resending then works. Every refused frame leaves no sign of life either.
- **Privacy:** marker text in a command and a tool argument is absent from every Channel and Organization table.
- **Organization:** every refusal above; expired permits are pruned and outcomes still export.
- **Legacy:** `hooks.test.ts`, `proxy.test.ts`, `relay.test.ts` and `terminal.test.ts` stay byte-identical and pass.

**Mutation checks.** Each must fail a test, in a scratch copy beside a passing control:
1. Skip the recheck after the await: lease, binding, execution and socket state, one at a time.
2. Take the Agent from the frame instead of the subject.
3. Do not consume the permit, or reuse one for two frames.
4. Drop the operation, target or subject-kind check in `issueStreamPermit`.
5. Skip the credential generation check.
6. Allow two frames in flight; remove the queue bound; keep the queue after reclaim.
7. Remove each rate limit; check size after parsing.
8. Send a `hook.ack`.
9. Let `interrupt.attach` write `agent`; let `directive.ack` through.
10. Remove the memory cleanup after a rollback.
11. Restore the `eventsById` check in `insert()`.
12. Spend the Channel bucket on arrival, for junk too (owner change 1).
13. Count the sign of life before the commit, or before the checks (owner change 2).

## Records

- **`P3_ROUTE_INVENTORY.md`:** W01 becomes PARTIAL (`hook` open, `proxy` closed). W02–W09 stay BLOCKED with their new slice names and current line numbers. H06 and C20 say one inbound frame is open. Add O22 for `issueStreamPermit`; `native-rpc-inventory.test.ts` requires it.
- **`managed-source-inventory.test.ts`:** add `managed-frames.ts` to the scanned files, and a check that every inbound type is either open or has a named slice.
- **`P3_IMPLEMENTATION_NOTES.md`:** a B4a-3 section with the decisions, limits, five findings, inherited rules and mutation results. **`P3_LOG.md`:** one line.
- **`m1/STATUS.md`:** B4a-3 state, the B4a-4 split, the B4a-4a audit requirement, and the corrected CLI statement.
- Save this plan as `m1/p3/B4A3_PLAN.md`.

## Verification

1. Worker: `npm run lint`, `npm run typecheck`, `npx vitest run`. CLI: lint, typecheck, `npm test`. Dashboard: lint, typecheck, `npm test`, `npm run build`, `npm run shots`. Logs go to `~/code/m1-logs/b4a3/`.
2. D5: only `managed-registration.test.ts` (R16) differs from `bulletin` among baseline tests.
3. A fresh `security-reviewer` pass, given only the commit range and the slice's claims.
4. Pranay starts `/finish-slice`. No push before that, no merge into `bulletin`, no deploy.
