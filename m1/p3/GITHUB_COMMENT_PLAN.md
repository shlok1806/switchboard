# Plan: the GitHub status comment without Update text on linked Channels (slice 3b, OD-24)

Written against `7413e81`. I only read code: I ran no test, build or mutation.

**In short.** The comment's text is built in one function, `render()`. It gets one yes/no answer from the Channel: "is this Channel certainly unlinked right now?" Only then may it quote an Update. In every other state the whole "Last Update" part is left out. Nothing changes about when comments are written. By estimate: about 15 source lines and one new test file. No new route, frame, RPC method, table or permission.

**Rulings used:** OD-24 (what), OD-25 (when). Section 7 has one question. Nothing in this plan waits for its answer.

---

## 1. What people see

**On a linked Channel**

| Who | Before | After |
|---|---|---|
| Anyone who can read the Issue on GitHub | Status, holder, Steps, history, **and the latest Update with its author and time** | Status, holder, Steps and history |
| The same reader, on a comment written before this slice or before the link | The old quote | The old quote until Switchboard next edits that comment, then none. A comment that is never edited again keeps it (OD-24) |
| Someone who writes an Update about a claimed Task | Their text appears on GitHub | It does not. It is read in Switchboard only |

**On an unlinked Channel** nothing changes: the comment is the same, byte for byte. After an unlink the Channel is an ordinary unlinked one again, and its comments may quote any stored Update, ones from the linked time included (OD-24).

**The line "Last Update, from ... at ...:" goes as a whole**, with author and time. The ruling lists what stays: "keep the GitHub status comment (status, holder, steps, history) but never include Update text". That line is not on the list, and it exists only to introduce the quote.

**To tell Pranay in the slice report**
- An Update still causes an edit (3.3). A reader of the Issue may therefore see from the "edited" time that something happened on the Task, but not what or by whom. That is so today.
- GitHub's own edit history may still show an old quote (section 7).

---

## 2. What the code does today

- `worker/src/status-comment.ts:145` `render()` builds the whole text. The quote comes from `latestUpdate` (`:177`, anyone's Update on the Task) or else `holderUpdate` (`:191`, the holder's latest since the Claim). Both are used at `:165-170` only.
- `sync()` (`:130`) renders, then edits the stored comment, or posts a new one if there is none or it was deleted. It always writes the whole text, so any edit removes an old quote.
- `StatusHost` (`:36`) knows nothing about the binding. The Channel makes the object at `channel.ts:767`.
- `sync()` runs from `statusCall` (`claims.ts:365`) after a claim, release, completed Step, finish, pull request linked by webhook, Takeover, and an Update about a claimed Task that is not done (`claims.ts:370`, called at `channel.ts:4811`).
- `Claims.mirror` (`claims.ts:385`) queues the calls behind other GitHub work. Just before each call, a linked Channel gets a permit from the Organization (`:395`, `channel.ts:1080`).
- The Channel holds its binding in memory and changes it in the same step as the stored one (`channel.ts:3366`, `:3434`). `managedClosed()` (`:1339`) is false only for a complete, known, unlinked binding. It is true for linked, pending, pending unlink, `recovery_required`, an unknown version, or any leftover workspace or operation.

### Every path from the Channel to GitHub

I searched the worker for every GitHub write.

| Write | Where | Can it carry Update text? |
|---|---|---|
| Status comment, quote | `status-comment.ts:165-170` | **Yes. The only place** |
| Status comment, history lines | Five `note` calls: `claims.ts:157`, `:196`; `branches.ts:169`, `:328`; `stale-claims.ts:184` | No. Fixed sentences with holder, Person and pull request number |
| Pull request title and body | `branches.ts:136`, `pullRequestBody` | No. Task title, holder, and the `summary` the agent sends with `finish_task`. The tool describes it as "for the pull request" (`cli/src/mcp-server.ts:1131`). It is not stored as an Update, and nothing fills it from one |
| Issue body | `claims.ts:264` | No. GitHub's own body with one box ticked |
| New Issue | `tasks.ts:204`, `:230` | No. What the Person typed for the Task |
| Labels, assignees | `claims.ts`, `branches.ts`, `stale-claims.ts` | No. Fixed labels, logins |
| Errors | `mirror.failed` (`claims.ts:404-412`) | No. An Event inside Switchboard, redacted on linked Channels |
| Connector's `github` tool | `mcp/github.ts:35-46` | Reads only: GET, and queries with mutations refused |

A Takeover also stores the last Update in its Event (`stale-claims.ts:165`). That stays inside Switchboard and does not change.

**Where documents and code disagree**
- `CONTEXT.md:241` and `docs/adr/0007` (line 11) say the comment always holds the last Update. Both need a correction.
- `m1/STATUS.md` still calls the Update visibility plan "not approved". It is built (M1-P3-100). That is the overseer's to correct.

---

## 3. The design

### 3.1 The change

**`worker/src/status-comment.ts`**
1. `StatusHost` gains a **required** member, so forgetting it is a type error:
   ```ts
   /** Whether the comment may quote Updates: only while the Channel is certainly unlinked (OD-24). Ask at every render; never keep the answer. */
   quotesUpdates(): boolean;
   ```
2. In `render()`, the block at `:165-170` runs only if `this.host.quotesUpdates()` is also true. One condition covers `latestUpdate`, the `holderUpdate` fallback and the introducing line. On a linked Channel the Updates are then not even read.
3. In `sync()`, ask once before rendering. If `updateComment` answers false (the comment was deleted) and the answer has gone from yes to no meanwhile, render again before `createComment`. In every other case the text already built is used, so an unlinked Channel sends exactly what it sends today.
4. Correct the header comment.

**`worker/src/channel.ts:767`**: pass `quotesUpdates: () => !this.managedClosed()`. Do not compare with `"linked"`: every unclear state must give no quote.

Also correct the comments at `channel.ts:4810` and `claims.ts:369`. `lastUpdate()` does not change: the Takeover and a frozen test use it.

**Constraint for the builder:** there must be no `await` between the permit in `mirror()` and the first `render()` in `sync()`. That is so today, and it is why the text always matches the binding under which the call was admitted.

### 3.2 When the binding changes

| Situation | Result |
|---|---|
| Linked | No Update text |
| Link or unlink under way | Nothing is sent at all: the permit is refused (`channel.ts:1080-1093`), as today. If a text were built, it would hold no Update text |
| Binding missing, unknown version, recovery required | The same |
| Binding cannot be read from storage | The Channel object does not start, as today. Nothing is sent |
| Edit queued before a link, run while the link is pending | Nothing is sent, as today |
| Edit queued before a link, run after it | Built when it runs, so no Update text |
| Edit queued while linked, run after an unlink | May quote (OD-24) |
| Relink to another Workspace | Linked again: no Update text |
| Comment found deleted while a link happens | The new comment is rendered again, without the quote (3.1, point 3) |
| **Link happens after the text was built and handed to the GitHub client, before GitHub has it** | **The quote can still arrive** |

**The last row is accepted, not closed.** The time is that of one GitHub request, plus fetching an App token if none is cached (`github/rest.ts:281-301`). The text was built while the Channel was an ordinary unlinked one. So it can hold no Update written after the link, and it is an old quote like any other: it goes at the next edit. Closing the gap would need a new kind of write to GitHub or a link that waits for GitHub. An older edit cannot overwrite a newer one, because one Channel's GitHub writes run one at a time.

### 3.3 An Update that changes nothing visible

**The edit is still sent,** for three reasons:
- When comments are written may not change in this slice.
- It removes an old quote at the first Update after a link, without waiting for a claim or a Step.
- Skipping it safely would need a stored copy or digest of the last text sent.

**Cost, as today:** for each Update about a claimed Task, one permit from the Organization with its local records, and one GitHub request. The existing Update budget limits it (30 a minute for each agent run, 300 for the Channel). One or two local reads are saved.

**What "edited" tells a reader:** at most that something happened on the Task at that time. I could not check whether GitHub moves that time when the text is identical.

### 3.4 Which decision authorizes what

Nothing new is authorized.
- The Update: the existing permit for `channel.update.write`.
- Each GitHub call on a linked Channel: the existing `issueIntegrationPermit` → `decide()`, action `task.update`, operation `github.coordination`.
- `quotesUpdates()` is not an authorization. It can only remove text.

### 3.5 Failure behaviour

| Event | Result |
|---|---|
| Organization unreachable or permit refused | Nothing is sent; the Update stays stored. As today |
| GitHub refuses or is down | `mirror.failed` with `github_mirror_failed`. The old comment, and an old quote in it, stay until the next edit. No new retry |
| Writer revoked after the Update is stored | The edit still goes out under the Channel's own GitHub identity, now without their text |
| Same Update posted twice | Two Updates and two edits with the same text, as today |
| Agent revoked for good (OD-11) | New edits never quote it |

---

## 4. Denied cases

No route changes, so no answer changes.

| Case | Exact answer |
|---|---|
| Nonmember, or a member of another Workspace, posts an Update about a claimed Task | `404 {"ok":false,"reason":"resource_denied"}`; no GitHub call |
| Someone outside the Workspace reads the Issue on GitHub | Status, holder, Steps, history |
| Update posted while a link or unlink is under way | Refused as today; no GitHub call |

---

## 5. Tests and mutation checks

**New file `worker/test/managed-status-comment.test.ts`.** Real Organization and Channel, with `FakeGitHub` put in as `managed-integration-actors.test.ts:13-20` does, unless marked "stub". Every Update text holds a unique marker word.

Notes for the builder:
- Linked claims: see the rights set in `managed-integration-actors.test.ts:174-188`. Real link steps: `managed-update-visibility.test.ts:527-538`.
- `FakeGitHub.calls` records only the branches of a pull request. Read its body with `pullRequest(n)`.
- In S5, make and release the gate inside one `runInDurableObject` callback.

| Test | Name |
|---|---|
| **S1** | "holds exactly the status, holder, Steps and history on a linked Channel". Compares the whole text after a claim, a Step and three Updates on the Task: by the holder, by another Person, and an addressed one |
| **S2** | "does not fall back to the holder's latest Update on a linked Channel". The holder's Update names no Task, then a Step causes the edit |
| **S3** | "quotes an Update only when the binding is certainly unlinked". `render()` for linked, pending, pending unlink, recovery required, unknown version, and unlinked with a leftover workspace or operation: none quotes. Control: unlinked quotes |
| **S4** | "removes an old quote at the next edit after a link". Quote while unlinked, link, then once through an Update and once through a Step. The same comment ID is edited; old marker and "Last Update" are gone |
| **S5** | "builds a queued edit with the binding of the moment it runs". An Update waits in the GitHub queue while the Channel is linked: no quote. If the link is still pending when it runs: no call |
| **S6** (stub) | "builds the text again when the comment was deleted and the Channel was linked meanwhile". `updateComment` flips the answer and returns false; `createComment` gets no quote |
| **S7** | "quotes again after an unlink, an Update from the linked time included" |
| **S8** | "writes the same comment as before on an unlinked Channel". Whole text against a literal, with only the times filled in: an agent holder and a Person holder; a two-line Update on the Task; the fallback; a 600-character Update cut at 500 with "..." |
| **S9** | "still edits the comment once for each Update on a linked Channel" |
| **S10** | "sends no Update text in any GitHub write of a linked Channel". Claim, Update, Step, finish, release, Takeover; searches every recorded call and the pull request body for the markers |
| **S11** | "makes no GitHub call for a refused writer", with the exact 404 |

**Mutation checks**

| # | Break this | Must fail |
|---|---|---|
| 1 | Remove the condition in `render()` | S10 |
| 2 | Apply it to `latestUpdate` only, not to the fallback | S2 |
| 3 | Leave out the quote but keep the line "Last Update, from ..." | S1 |
| 4 | Ask `binding.state === "linked"` instead of `managedClosed()` | S3 |
| 5 | Ask once when the object is made and keep the answer | S4 |
| 6 | Build the text when the edit is queued, not when it runs | S5 |
| 7 | Do not render again after a deleted comment | S6 |
| 8 | Never quote anywhere | S8 |
| 9 | Never quote again once a Channel has been linked | S7 |
| 10 | Skip the edit for an Update on a linked Channel | S9 |

S11 guards behaviour that exists already, so it has no mutation.

---

## 6. Existing tests that would have to change

**None.** The frozen tests of the comment (`identity.test.ts:468-498`, `claims.test.ts:267-307`, `branches.test.ts:305`, `:334`, `stale-claims.test.ts:287-338`) use unlinked Channels. `rows-read.test.ts:429` calls `lastUpdate()`, which does not change. I found no test of the comment on a linked Channel. If any expectation turns out to need changing, the builder stops and reports.

---

## 7. Question for Pranay

**Old quotes may stay visible in GitHub's edit history. Is that acceptable?**

As far as I know, GitHub keeps the earlier versions of an edited comment. Anyone who can read the Issue can open them from the "edited" mark. So after our edit the old quote is gone from the comment, but may still be found there. I know this from GitHub's documented behaviour and did not check it here. It concerns only quotes written before the link, or before this slice: from now on a linked Channel sends none.

- (a) **Accept it.** The old text was already open to the same readers. Anyone with write access can delete an old version by hand on GitHub.
- (b) At the first edit after a link, delete the old comment and post a new one. The history goes with it. The cost is a new kind of GitHub write, a new comment lower in the Issue, and probably a notification for everyone who follows it.

**Recommended: (a).** `bulletin` has never been deployed, so no real linked Channel has such comments yet. **Nothing in this plan depends on the answer.** Option (b) would be a later slice of its own.

---

## 8. Files, records, and what I did not verify

**Files:** `worker/src/status-comment.ts`, `worker/src/channel.ts` (one line and one comment), `worker/src/claims.ts` (one comment), and the new test file.

**Records, by the builder**
- `CONTEXT.md:241`: the last Update appears on unlinked Channels only.
- `docs/adr/0007-github-identity-one-channel-per-repo.md`, line 11: the same, in one added sentence that names OD-24.
- `m1/p3/P3_ROUTE_INVENTORY.md`: H05, H12 to H14, H16, H17 and G04 cause the edit; add that the comment holds no Update text on a linked Channel. Add a short section for this slice: no surface opens and no class changes.
- `m1/p3/P3_IMPLEMENTATION_NOTES.md`: a section with the table of GitHub writes, the accepted gap in 3.2, and why the edit is still sent.

**Records, by the overseer:** `STATUS.md`, `OVERSEER.md`, the log, and the question above. The dialog sentence planned in `B4A4A_3B_PLAN.md:336` ("Copies already in a GitHub Issue comment may stay there") stays true.

**Not verified**
- Anything at run time, including that a linked Channel's comment is written end to end. S1 is the first test that shows it.
- What GitHub does with an edit whose text is identical, and its edit history.
- What agents write on GitHub themselves, with their own tools or in commits. That is outside Switchboard's writes and outside OD-24.
