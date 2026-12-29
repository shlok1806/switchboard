# Plan: Claims of a normally ended agent, and an agent's own end (slice 4b, OD-30, OD-34)

Second version. Read from commit `28bebed`. Built after B4a-4a part 3 and before part 4, so line numbers will move. Nothing was run for this plan: every statement about behaviour comes from reading the code.

**In short.** On a linked Channel three things are wrong when an agent ends normally:
1. Its Claims are not marked Stale (OD-30).
2. An agent without `agent.view` cannot end itself (OD-34).
3. An agent that does end itself is told 404 although the end worked.

All three are fixed in one block of `worker/src/channel.ts`, about 25 lines. There is no new route, frame, method, table, action or permission, and no change in `worker/src/organization.ts` or `worker/src/policy.ts`.

**The rulings**
- **OD-30:** "fixed right after part 3".
- **OD-34:** "An agent on a linked Channel may always end its own current run, and only that one, without the right to view agents. It sees nothing about other agents. Its Tasks are free to take over at once."
- **OD-35:** "A claim by a person for their own agent that has already ended stays as it is", the same on linked and unlinked Channels.
- **OD-36:** "Tasks still held by agents that ended before the fix of OD-30 are not repaired."

**Where documents disagree with the code**
- `m1/OVERSEER.md`, question 2, says only the same agent, resumed, can release such a Task. The agent's own Person can too (`held`, `worker/src/claims.ts`). Nobody else can, and nobody can take it over.
- `m1/STATUS.md`, open decision 14, still lists this fault as unasked. OD-30 answered it.

## 1. What a person or agent sees

**Linked Channel**

| | Now | After |
|---|---|---|
| `ops-helper` (`task.read`, `task.claim`, `channel.update.write`) ends its own run | 404, nothing written. Its Tasks turn Stale only through silence, after about 10 minutes | 200 `{"ok":true}`. It is Gone and its Tasks are Stale at once |
| An agent with `agent.view` ends its own run | The end works, but the answer is 404 | 200 `{"ok":true}` |
| An agent ends while holding Task 7, claimed or in review | Task 7 looks actively held | `claim.stale` is `true` |
| Another contributor takes Task 7 over | 409, "... which is not Gone. Only a Stale Claim can be taken over." | It works, for themselves or their own running agent |
| The same agent resumes before a Takeover | Still holds the Task | Same; the Stale mark is removed |
| The same agent resumes after a Takeover | Could not happen | The new holder keeps the Task |

**Where the mark shows**
- `GET /api/tasks` and `/api/tasks/:n`, for readers with `task.read`.
- The Dashboard, after a load: the board's Stale column (`columnOf`, `dashboard/src/components/domain/task.tsx:22`), the Now queue and the Take over button. A Task **in review** moves too, from "In review" to "Stale", as on unlinked Channels.
- The GitHub status comment, at its next edit. The mark itself causes no edit; a Takeover does.

**Where it does not show**
- The Librarian's Task list, an agent's summary, and the prepared connector and stream reads leave out every Task whose holder has no running run (`managedTaskProjection`, `worker/src/managed-query-attribution.ts`). They already do so from the moment of the end, so nothing changes there.
- An open page is not told at once: a linked Channel sends no `task` frame today. If `m1/p3/B4A4A_3B_PLAN.md` is built, its pump should send this write without a change here.

**A limit on the Dashboard today.** On a linked Channel the page does not know the reader's login (`me` is `undefined`), so "Take over", "Me" is answered 400 `invalid_holder` (`channel.ts:3233`). The API itself works.
- 3B solves this in the usual case, but does not say so: its section 5.1 makes `me` the lowercase login, which is what the server compares.
- It does not solve it while names cannot be loaded, because `me` is then `Person 1a2b3c4d`.
- 3B should get one test for the Takeover button in both cases. That is a note for 3B, not work here.

**Unlinked Channel:** nothing changes. The changed code runs only for linked Channels.

## 2. What the code does today

All in `worker/src/channel.ts` unless named.

- **The end, `:2993-3027`:**
  1. The association must be active and the agent not Gone.
  2. The caller must be that very execution (`isOwnExecution`, `:2998`) or the Person who owns it.
  3. An `agent.view` check gives the identity for the answer (`:3003`). **This refuses the scenario's agent.**
  4. A `channel.update.write` permit from `decide()`.
  5. The commit writes `presence = 'gone'` with SQL and appends `session.end`. **It never calls `staleClaims.presenceChanged`.**
  6. The run is ended and delivered to the Organization (`:3024`).
  7. `releaseRoster` answers. It asks for a second permit with the caller's credential (`:2952-2957`). **For an agent that has just ended itself, that credential is dead, so the answer is 404.**
- **Nothing repairs the Claims later:** `expireSilent` (`worker/src/agents.ts`) skips agents that are Gone.
- **The normal way, `:740-753`:** every other change of presence calls `presenceChanged`, which marks the Claims.
- **The marking step, `worker/src/stale-claims.ts:76-91`:** synchronous. For each open Task the agent holds, in review included (`:80`), it writes `claim.stale` and appends one Event. No GitHub call.
- **A gap that only the owner's end has.** The run is checked before several waits and not again in the commit. An owner's late end could end a **new** run of the same agent, and an owner's second end could commit again. An agent's own late end cannot: the commit already requires that the caller's execution is active (`#managedCaller`, inside `prepare()`). `agent.approval.deny` (`:3137-3145`) has the recheck and is the pattern.
- **Takeover, `:3225-3233` and `stale-claims.ts`:** complete, unchanged.

**What the CLI wrapper does with the answer** (`cli/src/agent-link.ts`, `end()`)
- It never reads the body. On success it logs `ended <id>`.
- On a 404 it logs `could not end <id>: Managed request denied.` It does not retry, and the exit code does not change. So today's false 404 is a false log line, nothing worse.
- **A second obstacle for the scenario's agent, found for this version.** Before the end, the wrapper always sends one heartbeat. For an agent without `agent.view` the Channel accepts that heartbeat and then answers 404, because `releaseRoster` needs `agent.view`. The wrapper takes a 404 as "the Channel forgot me", drops its agent, and `end()` returns **without sending the end**.
- This cannot happen yet, because the wrapper starts no managed runs before part 4. See question 2.

**Every way a linked agent becomes Gone or its run ends**

| Case | Claims Stale today? | This slice |
|---|---|---|
| Normal end, by the agent or its owner | **No** | **Fixed** |
| Silence for 10 minutes | Yes | Unchanged |
| A new run replaces the old one | Does not apply: Claims belong to the agent. If it was Gone, they recover | Unchanged |
| Registration applied but never completed | Yes, through silence | Unchanged |
| Execution, grant or credential revoked or expired, principal disabled, owner leaves | Yes, through silence, about 10 minutes after the last sign of life | Unchanged |
| Host ended | Yes, through silence. Host control is closed on linked Channels until B4a-5 | Unchanged |
| `Channel.endSession` (internal method; its HTTP route serves unlinked Channels only) | Yes, it goes through the roster | Unchanged |
| An agent from before the link, without an association | Yes, through silence. Its `/end` and heartbeats are 404 | Unchanged |
| An end sent for a **Paused** agent | Not reachable today, because pausing is closed on linked Channels | **For B4a-5.** The unlinked path leaves a Paused agent Paused (`agents.ts:905`). The linked end would set it to Gone and now also mark its Claims |
| Unlink, relink | Nothing at that moment. Silence works in every binding state | Unchanged |
| A Person claims for their own agent that has already ended | No, on both kinds of Channel | Stays (OD-35) |
| Agents that ended before this slice | No | Not repaired (OD-36) |

## 3. The design

**File:** `worker/src/channel.ts`, only the `agent.end` block.

1. **`agent.view` is asked only when the owner ends the run.** It is skipped when `isOwnExecution` is true, for nobody else.
2. **First thing in the commit, recheck the run.** Read `managedAssociation(agentId)` again. If it is not active, or its `executionId` is not the one checked before the waits, throw `ManagedReadFailure(404)`. This applies to both callers; it is needed for the owner.
3. **After `session.end`, mark the Claims:** `this.staleClaims.presenceChanged(agentId, "gone")`. It is in the same `transactionSync` as the permit, the outcome row and the presence, so all of it is stored or none.
4. **The answer to an agent's own end** is a fixed 200 `{"ok":true}` with `no-store`, sent after the end was delivered. It does not go through `releaseRoster`. The owner's answer is unchanged.

**What still stands for an agent's own end**

| Check | Where |
|---|---|
| Valid credential, active run, principal and grant | `verifyExecution` in the Organization, which also asks the Channel whether this run is active |
| The run in the path is the caller's own, and is current | `isOwnExecution`, by execution ID, not by principal |
| `channel.update.write` in this Workspace | `decide()`, through `issueMutationPermit`, which verifies the credential again |
| Link generation, revision floor, permit unused and not expired, caller's run still active, run unchanged | In the commit |

**Skipped:** only the `agent.view` question about itself.

**Why `{"ok":true}` is the smallest safe answer**
- It needs no identity, so nothing has to replace the skipped check. A full answer would need `ownerPersonId`, which the verified execution does not carry.
- It holds no stored data. It tells a caller whose credential was verified in this request that its own commit happened. `telemetry.append` and `/api/updates` also answer after the commit without a second check.
- **No ended credential is accepted for anything.** The second permit request is left out, not loosened. `verifyExecution` does not change.
- It is the same with and without `agent.view`, so it does not show which rights the agent has.
- Nobody loses anything: an agent's own end has never been answered with 200 on a linked Channel.
- The CLI needs no change. Its declared return type (`AgentResponse`) promises an `agent` that this answer lacks; its one caller ignores it. The builder notes this at the type and changes nothing else there.

**Rejected:** calling `agents.endSession`. It is asynchronous, so a failure would not roll back, and it would add Events and a second delivery.

**Who may take over** needs no new ruling: a Person with `task.read` and a `task.update` permit, only a Stale Claim, never an agent (ADR 0002, inventory H17).

| Event | Result |
|---|---|
| Denial | 404, nothing written |
| Revocation or relink before the commit | 404, nothing written |
| Revocation or relink after the commit | Owner: 404, as today. Own end: 200, because the end did happen |
| Organization unreachable before the commit | 503, nothing written; a retry works |
| Failure halfway through the commit | 503, everything rolled back; a retry works |
| Commit done, delivery to the Organization fails | 503 for both, as today. The agent is Gone, its Claims are Stale, the alarm retries. Repeating the request gives 404 |

**Races**
- *End against the agent's own claim:* the claim commits first and is then marked, or the end commits first and the claim gets 404.
- *End against the agent's own finish:* if the end is first, the finish gets 404. The pull request may already exist, as today; the Task stays claimed and is Stale.
- *End against a Takeover:* before the end 409, after it success. A Takeover **to** an agent that has just ended gets the existing 409.

**What the new Events reach.** `claim.stale` and `claim.recovered` are stored.
- `/api/events` leaves both out for linked readers (`safeSharedEvent`, `worker/src/managed-projection.ts:47-60`), and nothing is broadcast.
- **`/api/librarian` does show one:** after an end and a resume, a reader sees `claim-recovered` with the Task's number and the agent's ID (`worker/src/managed-librarian.ts:63-72`, `:172-182`). That reader must already hold `channel.history.read`, `channel.update.read` and `task.read`, and be allowed to view the holder's current run. The same happens today after silence and a resume.
- After an unlink, ordinary readers see both, as with all stored Events.

**Audit:** no new kind of row. An agent's own end now writes one permit, where it asked for two.
**Cost:** one read per end, plus one Task write and one Event per held Task.

## 4. Denied cases

`resource_denied` is `{"ok":false,"reason":"resource_denied"}`.

| Who | Tries | Exact answer |
|---|---|---|
| Nonmember, or member of another Workspace only | End or Takeover | 404 `resource_denied` |
| Viewer | Takeover | 404 `resource_denied` |
| Contributor who does not own the agent | End it | 404 `resource_denied`; Claims not marked |
| **Agent** | **End another run: another owner's, or a second run of its own principal** | 404 `resource_denied`, the same bytes as for an unknown agent ID |
| **Agent, with the credential of an earlier run** | **End the current run** | 404 `resource_denied`; the new run is untouched |
| **Agent whose grant has no `channel.update.write`** | **End its own run** | 404 `resource_denied`, nothing written (question 1) |
| **Agent that has ended** | Anything with the old credential | 404 `resource_denied` |
| Agent with `task.read` | Takeover | 403 `{"ok":false,"reason":"takeover_denied"}` |
| Agent without `task.read` | Takeover | 404 `resource_denied` |
| Contributor | Takeover of a Claim that is not Stale | 409 `{"ok":false,"status":409,"reason":"Task #7 is held by <holder>, which is not Gone. Only a Stale Claim can be taken over.","heldBy":{...}}` |
| Owner | Second end, or an end meant for an older run | 404 `resource_denied` |
| Owner | End while the agent's grant is revoked or expired | 404 `resource_denied`, as today |

## 5. Tests and mutation checks

**New file `worker/test/managed-ended-claims.test.ts`**, with a real Organization, Channel and permits and GitHub replaced, as in `managed-status-comment.test.ts`. "Three rights" means exactly `task.read`, `task.claim`, `channel.update.write`.

*An agent's own end, always with three rights*
- **O1** It claims a Task and ends: 200, body exactly `{"ok":true}`, `no-store`. The agent is Gone, the association inactive, the execution ended in the Organization, the Claim Stale. Another contributor takes the Task over right away.
- **O2** It cannot end a second run of the same principal, nor another owner's run. Both answers have the same bytes as for an unknown ID. Agents, associations, Tasks and Events are unchanged.
- **O3** The same agent has a new run. (a) The old credential gets 404. (b) Only the stored association is swapped between permit and commit, so that the revision floor does not hide the result: 404. The new run stays live and its Claim is not Stale.
- **O4** After the end, the same credential gets 404 for end, heartbeat, Update, claim and `GET /api/tasks`. Repeat while the delivery to the Organization fails (the end answers 503): the read must still be 404.
- **O5** Without `channel.update.write`: 404, nothing written. With `agent.view` added to the three rights: the same `{"ok":true}`.
- **O6** The grant is revoked before the permit, or the link generation changes between permit and commit: 404, nothing written.

*Claims*
- **E1** The owner's end marks every open Task the agent holds, **one claimed and one in review**, with one `claim.stale` Event each, after `session.end`. Tasks of a Person or another agent, and done Tasks, stay the same. No GitHub call.
- **E2** Another member reads `claim.stale: true` from `/api/tasks`.
- **E3** After a Takeover the status comment records it and holds no Update text.
- **E4** An end by a contributor who does not own the agent: 404, not marked.
- **E5** The Takeover denials of section 4 with their exact bodies, the agent both with and without `task.read`. None has an effect.
- **E6** The owner's end while the agent's grant is revoked: 404, nothing written.
- **E7** Two ends, **both by the owner**. Both permits are held back until both are issued, and `endRegisteredExecution` is held until the second has answered, so that no new revision can refuse the second one instead. One takes effect, the other gets 404. One `session.end`, and one `claim.stale` per Task.
- **E8** The owner's end has passed its checks. The agent then registers a new run completely, and **only then is the owner's permit issued**: 404, the new run is live, its Claim is not Stale. (A permit issued before the registration would be refused for its old revision and would prove nothing.)
- **E9** A failure while `claim.stale` is appended for the second Task rolls back presence, both Tasks and all Events. A retry succeeds.
- **E10** Resume before a Takeover removes the mark; resume after it leaves the new holder.
- **E11** The end's delivery fails: 503, Claims Stale exactly once, also after the alarm's retry.
- **E12** The agent's own claim after the end gets 404. A Takeover to the ended agent gets 409. A Takeover before the end gets 409.
- **E13** Silence still marks Claims on a linked Channel.
- **E14** `/api/events` returns no `claim.stale` or `claim.recovered` to a linked reader.
- **E15** `/api/librarian`, with a stored cursor: no `claim-stale` after the end, and `claim-recovered` with Task and agent ID after the resume. A reader without `task.read` gets 404.

**`worker/test/managed-projections.test.ts`**
- **P1** New cases only: `safeSharedEvent` returns `null` for `claim.stale` and `claim.recovered`.

| No. | Break it like this | Must fail |
|---|---|---|
| 1 | Remove the `presenceChanged` call | O1, E1, E2, E3 |
| 2 | Move the call after the commit | E9 |
| 3 | Pass `"live"` instead of `"gone"` | E1 |
| 4 | Remove only the run comparison from the recheck | E8 |
| 5 | Remove only the `active` condition from the recheck | E7 |
| 6 | Mark only the first held Task, or leave out Tasks in review | E1 |
| 7 | Ask `agent.view` for the agent's own end again | O1 |
| 8 | `isOwnExecution` without the execution comparison | O2 |
| 9 | Answer the own end through `releaseRoster` again | O1 |
| 10 | Release `claim.stale` and `claim.recovered` in `safeSharedEvent` | P1 |
| 11 | Add the agent or its identity to the `{"ok":true}` answer | O1 |
| 12 | Ignore the result of the `agent.view` check for the owner too | E6 |
| 13 | Drop the owner check at `:3002` | E4 |
| 14 | Remove the run comparison **and** the caller check in `prepare()`'s commit | O3 (b). Each alone still refuses, so this is a pair on purpose |
| 15 | Skip `registeredExecutionActive` in `#verifyCredentialReference` (`organization.ts:1050`) | O4, the read while the delivery fails |
| 16 | Do not clear the mark when the agent returns | E10 |
| 17 | Let agents take over | E5 |
| 18 | Skip the Stale check in `takeover` | E12 |

13 to 18 break protections that exist already but that the slice relies on. After a delivered end, O4 rests on three independent checks (association, execution status, credential generation), so no single change breaks that half. If a mutation survives, fix the test before closing the slice. Unlinked behaviour is covered by `worker/test/stale-claims.test.ts`.

## 6. Existing tests that would have to change

**None found.**
- The linked end tests that expect 200 use the owner (`managed-agent-controls.test.ts:81-121`, `managed-xfix2.test.ts`, `managed-update-visibility.test.ts:179`) and hold no Tasks.
- `managed-agent-controls.test.ts`, "B2 review real-handler denial matrix", ends with the agent's own credential in eight denied situations. From reading, each still gets the same 404 without `agent.view`: from credential verification, the link check, or the permit.
- `managed-projections.test.ts` only gains cases.

The full gate must confirm this. No frozen file is touched.

## 7. Questions for Pranay

Nothing in sections 3 to 6 waits for these answers. The questions of the first version are closed by OD-35 and OD-36.

**Question 1. May a run end itself if its grant has no `channel.update.write` either?** OD-34 says "always", but it was asked about the right to view agents. The agent in your scenario has `channel.update.write`.
- (a) No, as today. **Recommended.** Such a run cannot send heartbeats either, because they need the same right. It turns Gone by itself after about 10 minutes, and its Tasks turn Stale then.
- (b) Yes. This needs a new rule in `decide()`, the one place that grants rights, and a slice of its own.

**Question 2. When should the heartbeat's false 404 be fixed?** For an agent without `agent.view` the Channel accepts each heartbeat but answers 404. The wrapper then registers again, and at the end of a session it never sends the end (section 2). So OD-34 works over the API after this slice, but not through `switchboard run` until this is fixed. The wrapper starts no managed runs before part 4, so nobody meets it today.
- (a) In part 4, as a condition for closing it, with a test that a three-rights run ends through the wrapper. **Recommended:** part 4 is the first code that sends these requests, and the fix touches both sides.
- (b) In this slice. It then also changes the heartbeat's answer and the CLI, with their tests.

## 8. Records to update, and what was not verified

**Records**
- `m1/p3/P3_IMPLEMENTATION_NOTES.md`: a new section; close "Found on the way, not changed" (line 3078).
- `m1/p3/P3_ROUTE_INVENTORY.md`: H21 (an end marks Claims; the run is rechecked in the commit; an agent's own end skips `agent.view` and gets a fixed answer), the new test file at H17 and H21, and a paragraph. That paragraph must say that no route opens, that an agent may now end its own run without `agent.view` (OD-34), and that `/api/librarian` shows `claim-recovered` as described above. No new row.
- `m1/STATUS.md`: slice 4b done; open decision 14 corrected.
- `m1/OVERSEER.md`: correct question 2. For part 4: the heartbeat (question 2). For 3B: a test of the Takeover button. For B4a-5: an end sent for a Paused agent.
- `P3_LOG.md`: gate, mutation and review results.

**Older gaps, recorded and not changed**
- **The legacy agent token after an unlink.** The linked end does not delete an agent's token from before the link; Gone through silence does (`channel.ts:750`). Such a token might work again after an unlink. This slice does not change it.
- `agent.model` and `agent.approval` have the same false 404 as the heartbeat for an agent without `agent.view`.
- An agent that returns after a Takeover is not told that it lost the Task. This slice makes the case more common. For B4a-4b.
- The linked end does not set `gone_at`, close an open approval prompt or record a `presence` Event.

**Not verified**
- No test, lint, type check, build or mutation was run.
- Today's 404 answers (own end, heartbeat) and the wrapper dropping its end were read, not reproduced.
- That storage writes with no wait between them are saved together is assumed from the platform.
- That `claim.recovered` is dated inside the new run, so that the Librarian shows it, was not run. E15 decides it.
- Whether a legacy token really works after an unlink was not followed to the end.
- 3B's plan was read in the working tree, where it is still being revised.

**Size:** one product block and one test file, plus a few cases in another. Reviewable in one sitting; no split.

## 9. Answers to the critic's findings

1. **`agent.end` needs `agent.view`:** correct, now designed after OD-34. Section 3 lists the checks that stand, the one that is skipped and for whom. The answer needs no identity. The missing `channel.update.write` is question 1. The false 404 is fixed here with a fixed `{"ok":true}`, and no ended credential is accepted. Tests O1 to O6, mutations 7, 8, 9, 11, 14 and 15. The owner keeps every check (E6, mutation 12).
2. **Mutation 5 could survive E7:** correct. Both ends come from the owner, both permits are out before either commits, and the delivery is held. Section 2 now says that the gap exists only for the owner's end. I found the same weakness in **E8**: as written, the old revision would have refused the request and mutation 4 would have survived. The order is now fixed.
3. **Mutation 10 survived E14:** correct. P1 tests `safeSharedEvent` directly, and E14 stays without a mutation.
4. **"Reach no linked reader" was false:** corrected in section 3 and in the inventory text; E15 asserts it.
5. **Section 1:** Tasks in review, and where the mark shows and does not, are added; E1 holds a Task in review. 3B solves the 400 in the usual case only and does not mention it, so it gets a note.
6. **Missing rows:** the Paused agent (for B4a-5), `Channel.endSession`, and agents without an association are added.
7. **E5:** exact bodies, with 403 or 404 depending on `task.read`.
8. **Old questions 1 and 2:** closed, quoted at the top, options removed.
9. **Legacy token after an unlink:** recorded as an older gap, unchanged.

**New in this version, not from the critic:** the heartbeat's false 404, which would stop the wrapper from sending the end at all (question 2).
