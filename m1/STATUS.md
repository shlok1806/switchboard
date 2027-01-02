# M1 status (read this first)

Last updated 2027-01-02. One page: where M1 stands, what comes next and what is undecided. Details
live in `m1/p3/P3_IMPLEMENTATION_NOTES.md`; read only the section named for your slice.

## Branches
| Branch | State |
|---|---|
| `main` | `03f0040`, upstream. Never touched. |
| `bulletin` | `b53cf75`: P1, P2, upstream main and **P4 (management UI), merged**. **Must not be deployed before P3 merges**: it still has the roster bypass fixed only on the P3 branch, in M1-P3-77. |
| `bot/m1-p3-b4a` | P3 (enforcement) through live updates (B4a-4a part 3), plus bulletin merged in (M1-P3-76/77). **Not merged into bulletin** (P3_NO_MERGE): no merge until all of P3 is complete and Pranay approves. |

**`bulletin` stays separate from `main`** until it is publishable after rigorous testing (owner decision).
Nothing of ours goes to `main`, and `main` is pulled in only when Pranay asks.

## Packages
- **P1, P2:** done, on bulletin.
- **P3 (enforcement): in progress.** B1–B3 done and reviewed (verdict GO, M1-P3-70). B4a is split into slices:
  - B4a-0 done (M1-P3-73): the Nov 29 WIP is on merged P3, and its 19 failures are fixed.
  - B4a-1 done (M1-P3-74/75): stream eligibility leases renew by non-secret reference. Lapsed or refused sockets are reclaimed. Revocation is measured reaching a live stream in under 2 s. Notes: "B4a-1".
  - B4a-2 done (M1-P3-80/81/82): linked Channels admit WebSockets for a verified Person or agent on a renewing lease. No frames flow yet. B1R-1 is closed. Notes: "B4a-2".
  - B4a-3 done (M1-P3-84/85): an agent's `hook` is the one inbound frame open, each with its own permit, in order, within per-sender limits. Notes: "B4a-3 — inbound `hook`".
  - B4a-4a part 1 done (M1-P3-88/89): audit retention and paging, the touched-file cap, the per-owner share. Notes: "B4a-4a part 1".
  - B4a-4a part 2 done (M1-P3-96/97): the send fence, acks and refusals to the sender only, inbound `proxy` digests and their memory limit. Notes: "B4a-4a part 2".
  - Update visibility done (M1-P3-100/101): Updates by Persons and by ended agents are readable on linked Channels, by verified writer. Notes: "Update visibility".
  - GitHub comment done (M1-P3-105): on linked Channels the Issue's status comment holds no Update text. Notes: "GitHub status comment without Update text".
  - B4a-4a part 3, step 3A done (M1-P3-108/110/113/116): the history page answers on busy linked Channels. Notes: "The history page on busy Channels".
  - B4a-4a part 3, step 3B, build 1 of 5 done (M1-P3-119): the Organization answers what a live stream may send. Nothing uses it yet. Notes: "The live step".
  - B4a-4a part 3, step 3B, build 2a of 5 done (M1-P3-123): a linked Channel sends new Updates, other Events and changes of agents live. Tasks and the Dashboard follow. Notes: "The live step", "Build 2a".
  - B4a-4a part 3, step 3B, build 2b of 5 done (M1-P3-126): changed Tasks are sent live too. Notes: "Build 2b".
  - B4a-4a part 3, step 3B, build 3 of 5 done (M1-P3-130): the Dashboard follows a linked Channel live and names Persons by the rule of the Workspace page. Notes: "Build 3". With it went slice 3c (M1-P3-133, M1-P3-134), which came from its failed first gate: a start on a Host finds a free Agent ID or says why it failed, a failed resume posts no terminal text, and the raw turns entry is hidden on linked Channels. Notes: "The Host's Agent IDs".
  - B4a-4a part 3, step 3B, build 4, the last of 5, done (M1-P3-140): on the Workspace page the Channel's name is a link for who may read the Channel, the dialog before an agent is revoked says what becomes of its Updates, and `npm run linked-demo` in `worker/` shows live updates on a Mac. **B4a-4a part 3 is complete.** Notes: "Build 4".
  - Slice 4b done (M1-P3-146): the Claims of an agent that ends normally turn Stale at once, and an agent may end its own run without the right to view agents. Notes: "Claims of an agent that ended, and an agent's own end".
  - B4a-4a part 4, to B4a-6: not started (below).
- **P4 (Dashboard management UI): done**, merged into bulletin. Merged into P3, where review found one bypass, fixed in M1-P3-77. Notes: "P4 merge and its review".
- **P5:** not started.

## Next slice: B4a-4a part 4, CLI streaming
- **It may be planned, not built, without a new word from Pranay** (OD-22). From "Part 4" of `m1/p3/B4A4A_PLAN.md`. OD-39 is a condition for closing it.
- Every W01–W09 frame but `hook` and `proxy` stays closed until its slice below. The sender is the socket's verified
  subject (`managedSubject`), never a name in the frame.
- Owner decisions from B4a-2 that still hold (`m1/p3/B4A2_PLAN.md`): no credentials in the URL, no caller-asserted Person, and no merge into bulletin or deploy until all of P3 is complete and Pranay approves.
- The slices after that (B4a-4 was split in three, owner decision D2; decision F adds B4a-4d):
  - **B4a-4a part 4** is the CLI stream, with hook batching. The managed CLI opens no stream today: `follow()`
    refuses. It must send an `Authorization` header, never `?token=`. It cannot be closed before the wrong 404 at each
    heartbeat of an agent without `agent.view` is fixed (OD-39).
  - **Ended agents' memory notes** stay readable, under the same rules as Updates (OD-15).
  - **Logins on Tasks:** the stricter rule for names applies to claimed Tasks too (OD-26).
  - **B4a-4b:** Relay, Directives and interrupts: W12, W13, the R22 Directive provenance, inbound W02, W03, W04.
  - **B4a-4c:** private reads and terminal: W14, W15 (wrapper), W17, inbound W05, W06 (wrapper), W08, W09.
  - **B4a-4d:** Switchboard's MCP tools in managed runs, **before Package 5**. Managed agents need them to claim
    Tasks and post Updates (acceptance step 4). They are off for now (decision F): the wrapper hands tools
    the agent's token through a file, and a managed credential must not be written to disk.
  - **B4a-5:** Host transport (R20): W16, W15 (Host), inbound W06 (Host) and W07, and the Host supervisor's header.
  - **B4a-6:** adversarial matrices, `m1_agent_executions` retention (D4), and whether a refused frame leaves an
    audit row (OD-9).
  - Then B4b and P3 completion.

## Open decisions (Pranay)
1. **P3 → bulletin merge** (P3_NO_MERGE). Not until all of P3 is complete and Pranay approves.
2. **Before any deployment:** renewal cost per open stream, a per-user stream limit, and the shared alarm. One alarm runs at a time, so a job longer than about 5 seconds can let leases lapse. That fails closed (4403, then reconnect). Also check how production retries an alarm that throws, and fix the older gap where an ordinary job that throws loses itself and the due jobs after it (notes: "B4a-2 review", finding 3).
   - **Also a limit on large history searches.** On a linked Channel with more than 80,000 Events by agents, their index is never built, so a load of the history that the nearest 10,000 Events cannot fill reads the whole table: 101,000 rows and 51 ms for 100,000 Events, 301,000 rows and 76 ms for 300,000, on a developer's busy Mac. With the index, such a load still reads about 50,000 to 65,000 rows when 50,000 calls by running agents are stored. Loads that the nearest Events fill read 1,300 to 19,400 rows in the same measurements. The free plan allows 5 million rows read a day.
   - **One member can cause this on purpose** by repeating such a request, or by opening live connections that start at old Events (review of step 3B, build 2a), and the Channel answers nothing else during each search (security review of step 3A, finding L1). To choose: a limit for each reader, or a cap on the rows of one search with an honest 503 (notes: "The history page on busy Channels: review, gate and close").
   - **Also a limit on very large Tasks.** One Issue of 65,528 characters full of the shortest Steps makes a live message of 392 KB for every open connection of a linked Channel, at most one in 10 seconds for each (98 MB for 250 connections). Whoever can write Issues in the repo can cause it, and Tasks behind such ones wait 10 seconds for each. Many connections that each wait for a different such Task also make every round of sending slow: 60 to 73 ms for 50 of them on this Mac, more not measured (security review of build 2b, L1). To choose: a limit on the number or the text of Steps. And remember the length of a waiting Task instead of reading it each time (notes: "Build 2b").
3. **Logged-out native sessions** keep a live stream until the session's own expiry. Sessions are stateless; membership and association are still re-checked at every renewal. This is accepted for now. Server-side session revocation would close it.
4. **Inventory PARTIAL rows** still have no `decide()`: Organization metadata and list (N01/N02, O12, D04), bootstrap and identity facts (O01, D01–D05), and `profiles` (D06). They need explicit exemptions or decisions in B4.
5. **Closed (OD-1): the two R22 defaults** (B4a-4b) are confirmed. A delivery that comes after the sender's own
   session or credential has expired is dropped, and its evidence is kept for at most 24 hours.
6. **Closed (OD-5): H23, `GET /api/accounts`,** stays permanently denied on linked Channels in M1.
7. **Closed (OD-4): P2R-2.** Contributors cannot start agent runs in M1. Only managers can.
8. **P1R-1 / P1R-2, invitation cleanup:** expired and used invitations, and their directory routing rows,
   are never pruned. This is storage only and gives no access.
9. **Shlok's agreement on M1 versus ADRs 0034–0036:** an Agent never acts as its Person, collaborators
   and proposals, and a lead's usage-paced queue. They came from upstream `main`.
10. **Closed: two limits for managed hooks** (built in B4a-4a part 1). At most 5,000 touched files per agent on
    linked Channels, oldest dropped. Each owner may spend at most 40% of the Channel's frame budget.
11. **Closed (OD-2, OD-3, OD-10 to OD-21): two gaps in managed reads,** built in Update visibility. Updates stored
    before it keep the old rules (OD-10).
12. **Closed (OD-8): proxy text on linked Channels** has a memory limit, 16 million characters, oldest forgotten first
    (built in B4a-4a part 2).
13. **To decide in B4a-6 (OD-9):** whether a frame that an agent may not write leaves an audit row. Today it leaves none.
14. **Closed (OD-29 to OD-39):** the lag of live Tasks, the Claims of agents that end normally, old quotes in GitHub's edit
    history, the sending limits of live updates, the link to a Channel on the Workspace page, and what part 4 must fix first.

OD-1 to OD-43 are the decisions of Pranay from 2026-12-29 to 2027-01-02, in full in DECISIONS.md. Questions 17 to 19 wait in OVERSEER.md.

## Rules and tools
- `claude --agent overseer` runs the remaining slices. `m1/OVERSEER.md` is its queue and restart point.
- `CLAUDE.md` holds the branch, commit and test rules (D5) and the gate commands.
- `.claude/agents/security-reviewer.md` is the read-only reviewer for each slice.
- `/finish-slice` closes a slice: gate, review, record, commit, push and stop. Only Pranay starts it; the
  overseer follows the same steps on `bot/m1-*` branches.
- `.claude/settings.json` blocks pushes to `main` and `bulletin`, force pushes, pull request merges and deploys.
