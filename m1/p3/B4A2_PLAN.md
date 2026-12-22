# B4a-2: authenticated managed WebSocket admission + B1R-1

Checked against `bot/m1-p3-b4a` at `2748542`, clean tree. Line numbers are from that commit.
A separate session implements this. Work in `~/code/switchboard-p3`.

## Context

A linked (managed) Channel refuses every WebSocket today. B4a-1 built the lease machinery
(`issueChannelLease`, `renewChannelLease`, the `stream-leases` alarm job), but nothing installs a lease.
This slice opens admission: a verified Person or agent connects, holds a renewing lease, and is closed
with 4403 when eligibility ends. No data flows yet: inbound frames are B4a-3, outbound is B4a-4.
It also closes B1R-1: `prepareManagedQuery` still accepts a caller-asserted Person.

## Owner decisions

1. Managed streams refuse credentials in the URL. Only an `Authorization` header or a same-origin session cookie works.
2. `prepareManagedQuery` accepts only `{ token }`, verified by the Organization, and refuses every Person.
   `credentialExpiresAt` leaves `ManagedPreparationRequest`.
3. **R23:** the native `connector.brief` case in `managed-query-policy.test.ts` may change from 200 to 404.
   That case only; the agent-credential 200 case stays.
4. No merge to `bulletin` until all of P3 is complete and Pranay approves. No deploy.

## Owner addition on approval: `alarm()` (2026-12-22)

- `stream-leases` runs first. If it throws, the other due jobs must still run, and lease renewal must be
  rescheduled, not lost. The error is not hidden. This is tested, as is the reverse case (a throwing
  `tasks` job does not stop renewal).
- One Durable Object runs one alarm at a time, so a job longer than about 5 seconds can still let leases
  lapse. That is acceptable for now because it fails closed: sockets close with 4403 and clients reconnect.
  It is a known limit to settle before any deployment. This slice does not redesign the alarm.

## Corrections to the supplied plan

| # | Supplied plan | What the code shows | This plan |
|---|---|---|---|
| 1 | "`recheckMembers` does nothing on a linked Channel" | Not true today. `alarm()` calls it unguarded (`channel.ts:925`, `:3419`). A leftover `members` alarm would check the login with GitHub, could close managed sockets with 4003, and would re-arm itself while any socket is open | New work: guard it |
| 2 | Not mentioned | `alarm()` deletes every due row first, then runs `stream-leases` **last** (`:928`). If an earlier job throws, the row is lost and sockets are never renewed or reclaimed. A slow GitHub job can also outlast the 2.5 s renewal window | Run `stream-leases` first |
| 3 | Find the Agent in `m1_agent_executions` | That table is created lazily, so the query throws on a Channel with no managed registration. `#managedCaller` (`:3198`) has this flaw, and `authorityRequest`/catch would turn it into 503 | Missing table means no match: 404 |
| 4 | Recheck "the agent association" | `registeredExecutionActive` (`:4123`) already checks execution, active row, Agent not Gone and linked binding, synchronously | Reuse it |
| 5 | On scheduling failure, drop the lease, close, 503 | `Alarms.write` stores the row **before** arming (`alarms.ts`), so a failed arm leaves a stale row | After dropping the lease, recompute the schedule once, best effort |
| 6 | "Authority down or over 2 seconds: 503" | A Person needs two authority calls (directory, then lease) | 2 s **per call**, so about 4 s worst case |
| 7 | Worker branch for `/api/stream` | `managed-source-inventory.test.ts` scans `index.ts` for quoted `/api/...` strings; a new `"/api/stream"` literal fails it | Test the existing `route` value, `"GET /api/stream"` |
| 8 | Renewal works after eviction | `queryExecutionFixture` sets `binding` in memory only; eviction loses it | The test must persist the `m1_binding` row |
| 9 | "Verify exactly one credential" | With both a header and a cookie, `readNativeActor` uses the header and ignores the cookie | Same rule here; a non-Bearer `Authorization` never falls back to the cookie |
| 10 | Merge rule | `m1/STATUS.md` says "not before B4a-4" in two places | Update it to decision 4 |

Confirmed as written: the managed RPC path cannot carry a socket; `readNativeActor` skips Origin on GET;
`managedRecipientLease` and `interruptTo` read `agent`/`executionId` from the attachment; the send fence
(`:6165`) refuses all linked sends; the R23 file is not a D5 baseline file; no Organization change is needed.

## Changes

### 1. `worker/src/session.ts`, `worker/src/auth.ts`
- `verifyNativeSessionClaims(...)` returns `{ actor, login, expiresAt }` from one verified payload:
  login lowercased, `expiresAt = exp * 1000`. `verifyNativeSession` wraps it and returns `actor`.
- `readNativeClaims(request, url, env)` holds the current `readNativeActor` body, including the directory
  `associated` check. `readNativeActor` wraps it. Behaviour is unchanged.

### 2. `worker/src/index.ts`
In the `"managed" in credential` branch, before `bindingState()`: if `route` is the stream route and
`Upgrade` is `websocket`, return `openManagedStream(request, url, channel, repo)`.
- It calls `channel.fetch` on `${url.origin}/r/${repo}/api/stream${url.search}`, using the canonical `repo`.
- It forwards only `Authorization`, the `sb_session` cookie (no other cookie), `Origin` and `Upgrade`.
- It returns the response untouched, so the socket survives. A throw gives 503 `authority_unavailable`.
- Do not wrap it in `authorityRequest`: a timeout after accept would orphan a socket.
- Without `Upgrade`, today's path and its 404 stay.

### 3. `worker/src/channel.ts`: admission
In `fetch`, after the policy-invalidation check and before `managedClosed()`, send an exact
`/r/<owner>/<repo>/api/stream` path to `#admitManagedStream(request, url, repo)`. The old
`/stream?person=` form still gets 403 on a linked Channel.

1. Require GET with `Upgrade: websocket`, a binding that is version 1 and `linked` with a workspace and
   operation, and `CHANNEL.idFromName(repo)` equal to this object. Snapshot the binding. Otherwise 404.
2. Query: only `after`, at most once, `/^\d+$/` and a safe integer. It is validated and unused until B4a-4.
   Anything else is 404.
3. Credential:
   - `Authorization` starting `Bearer m1.` gives the actor `{ token }`.
   - Any other `Authorization` goes to `readNativeClaims`.
   - With no `Authorization`, require `Origin === url.origin` first, then `readNativeClaims` on the cookie.
   - Wrap `readNativeClaims` in `authorityRequest`. Null is 404; a throw is 503.
4. Call `issueChannelLease` through `authorityRequest`: action `channel.subscribe`, target `stream`,
   operation `stream.subscribe`, the snapshot generation, and `credentialExpiresAt` for a Person.
   A denial is 404; a throw is 503. Keep the returned `subject` exactly as given.
5. For an agent, look up the active local Agent by `subject.executionId`. No table, no row, more than one
   row, or no Agent is 404. The Person tag comes from that Agent.
6. With no further `await`: recheck the binding against the snapshot (generation, workspace, operation),
   `streamLeaseCurrent` against the current revision floor, and `registeredExecutionActive` for an agent.
   Failure is 404. Construct `LocalMutationPermits` only here, because its constructor creates tables.
7. Accept with `socketTags([login, agentTag(id)?], generation)`. Call `serializeAttachment` with exactly
   `managedLease`, `managedSubject` and `managedChannel`.
8. `await #scheduleLeaseRenewal()`, then repeat the step 6 checks using the lease the socket holds **now**
   (the job may have renewed it).
   - Scheduling threw: `#reclaimManaged(ws)`, recompute the schedule best effort, return 503.
   - A check failed: the same cleanup, return 404. After an unlink the socket has already closed with 1008.
   - Otherwise return 101 with the client socket.

Must not open by accident:
- No `agent` or `executionId` on the attachment; that would start Directive delivery early.
- No backlog, roster, `#joinPerson`, `setRepo` or `watchMembers`.

### 4. `worker/src/channel.ts`: close path, frames and alarm
- Move the `reclaim` closure out of `#renewManagedLeases` into `#reclaimManaged(ws)`: drop the lease
  fields, then close with 4403. Renewal, admission and inbound frames all use it.
- `webSocketMessage`: on a linked Channel, first read `heldLease(ws)`.
  - Lease current: return without parsing the frame.
  - Lease lapsed: `#reclaimManaged(ws)`.
  - No lease: fall through to today's 1008. `heldLease` already tolerates the fake sockets in existing tests.
- `alarm()`: run `stream-leases` first. If it throws, reschedule it, run the other due jobs, then rethrow
  (see the owner addition above).
- `recheckMembers()`: return at once if `managedClosed()`. Legacy Channels are unchanged.

### 5. B1R-1: `worker/src/channel.ts`, `worker/src/managed-query-registry.ts`
- `ManagedPreparationRequest.actor` becomes `{ token: string }`; delete `credentialExpiresAt`.
- `prepareManagedQuery` requires an object whose only key is `token`, a string of at most 4,096 characters.
  Anything else is 404 before any read. Remove the `credentialExpiresAt` spread in `managedRequest`.

### 6. Records
- `P3_ROUTE_INVENTORY.md`: H06, C20, C22, O21. State that admission is open but frames W01–W18 stay closed.
- `P3_IMPLEMENTATION_NOTES.md`: a B4a-2 section and ruling R23. `P3_LOG.md`: one line.
- `m1/STATUS.md`: state, next slice B4a-3, and the merge rule (correction 10).

No Organization, CLI, Dashboard, schema or config change.

## Refused before accept
No socket, lease, alarm row or stored effect.

| Case | Status |
|---|---|
| No credential | 401 |
| Native session forged, expired or wrong issuer; Person not in the directory | 404 |
| Token `readCredential` itself rejects (for example a forged legacy session) | 401, as today |
| Sign-in secret not configured, non-`m1.` credential | 503, as today |
| Agent credential forged, expired, rotated or revoked; grant revoked | 404 |
| Agent with no active local Agent | 404 |
| Cookie with a missing or foreign Origin | 404 |
| `?token=` holding a managed credential, or any `?token=` beside a managed `Authorization` header | 404 |
| `?token=` beside a cookie: legacy token / unrecognised token | 403 / 401 |
| Any asserted identity, unknown or repeated key, bad `after`, or `?host=` | 404 |
| Not a Workspace member; foreign Organization or Workspace; no `channel.subscribe` | 404 |
| Binding pending, unlinked or unknown version, with a managed credential | 404 |
| Binding changed, or policy fence raised, while the lease is issued | 404 |
| An authority call fails or exceeds 2 s | 503 |
| Legacy session or `sba_` token on a linked Channel | 403, as today |
| Any Person passed to `prepareManagedQuery` | 404, no reads |

## Fails after accept
The socket closes, holds no lease, and leaves no stale `stream-leases` row.

| Case | Status | Close |
|---|---|---|
| Renewal cannot be scheduled | 503 | 4403 |
| Policy fence during scheduling | 404 | 4403 |
| Binding change during scheduling | 404 | 1008 |

## Tests

New `worker/test/managed-stream-admission.test.ts`, through the real Worker route with real Organization
and directory objects. Reuse `queryExecutionFixture`, `nativeFetch` and `nativeIdentity`, and the
`subscribed()` setup from `managed-lease-renewal.test.ts` (the base fixture does not grant
`channel.subscribe`). Close every socket before `reset`.

- **Admit:** Person by header, Person by same-origin cookie, agent. Tags and subject match the credential;
  the attachment has exactly three keys and no secret. Include a mixed-case login.
- **Renewal:** scheduled before expiry with the real alarm armed. A second socket never delays an earlier
  deadline. Renewal works after `evictDurableObject` (persist `m1_binding` first). An expiring session is
  reclaimed at its deadline. A throwing `tasks` job does not stop renewal. A throwing renewal does not stop
  the other due jobs, is rescheduled, and still surfaces its error.
- **Refusals:** every row of both tables, asserting no socket, lease, `stream-leases` row or Event remains.
  Cover the missing-table and inactive-row agent cases separately. Make scheduling fail **after** the row is written.
- **Races during lease issue:** binding change, revision fence, agent end.
- **Closing:** revoking the grant closes the client with 4403 within 2 s; a refused renewal closes with 4403.
- **Nothing flows:** a posted Update and a Directive send no frame. Inbound `hook`, `terminal.input` and
  `interrupt.attach` have no effect and do not close the socket. A lapsed lease closes with 4403 on the next frame.
- **Legacy:** legacy streams still work; a leftover `members` alarm on a linked Channel closes nothing,
  calls GitHub zero times and does not re-arm.
- **B1R-1:** Alice's credential plus Bob's identity in the query, headers or a frame never yields Bob.
  In `managed-query.test.ts`, add Person actors (including one with a valid future `credentialExpiresAt`)
  and `{ token, personId }`: 404, no calls, no reads. In `managed-query-policy.test.ts`, change the R23 case only.

**Mutation checks.** Each must fail a test, then be restored: remove the scheduling call; the Origin check;
the post-await fence; the query allowlist; the `recheckMembers` guard; put `stream-leases` last again;
set `agent` on the attachment.

## Verification

1. Worker: `npm run lint`, `npm run typecheck`, `npx vitest run`. CLI: lint, typecheck, `npm test`.
   Dashboard: lint, typecheck, `npm test`, `npm run build`. Logs go to `~/code/m1-logs/b4a2/`.
2. `native-rpc-inventory` and `managed-source-inventory` pass without new entries (new methods are `#`).
3. D5: only `managed-registration.test.ts` (R16) differs from `bulletin`.
4. A fresh `security-reviewer` pass, given the commit range and the slice's claims only.
5. Pranay starts `/finish-slice`. Nothing is pushed before that.

## Record for later, do not build

- CLI streams send `?token=`, so on a linked Channel they get 404. They need an `Authorization` header:
  agents in B4a-4, the Host supervisor in B4a-5.
- The Dashboard uses the cookie and `after`, so on a linked Channel it will connect and show "live" while
  receiving nothing until B4a-4. Another reason for decision 4.
- B4b needs a separate verified Person path for MCP connectors, never a caller-supplied Person ID.
- Renewal batching and a per-Person stream cap must be decided before any deployment.
- An alarm job longer than about 5 seconds can let leases lapse (owner addition above): also before any deployment.
