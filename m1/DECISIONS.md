# Pranay's decisions

The rulings that say who can see or do what, and what is in scope. Only Pranay makes them. The
overseer may only add to this file, after an answer from Pranay that the hooks recorded: their words,
the date, and the question. Nothing here is ever reworded or removed; a later decision replaces an
earlier one by naming it. Rulings from before 2026-12-29 are in `m1/STATUS.md`, the plans in `m1/p3/`
and the notes (R10 to R23).

## 2026-12-29, given with the overseer setup

- **OD-1. The R22 defaults are confirmed.** A delivery that comes too late, after the sender's own
  session or credential has expired, is dropped. Its evidence is kept for at most 24 hours.
- **OD-2. On linked Channels, Updates written by a Person are readable by anyone allowed to read Updates
  there.** They are attributed by verified native identity, never by login alone.
- **OD-3. An agent's Updates stay readable after its execution ends.**
- **OD-4. P2R-2: contributors cannot start agent runs in M1.**
- **OD-5. H23, `GET /api/accounts`, stays permanently denied on linked Channels in M1.**
- **OD-6. New slice B4a-4d, before Package 5:** Switchboard's MCP tools for managed agents, without writing
  their credential to disk.
- **OD-7. The B4a-4a plan:** routine audit rows are kept 14 days and the rest 90; 40% of the frame budget per
  owner; 30 s batches; four parts; the Dashboard changes in part 3; MCP tools off until B4a-4d. At most
  5,000 touched files on linked Channels, oldest dropped.

## 2026-12-29, on the B4a-4a part 2 plan

- **OD-8. Proxy text on linked Channels has a memory limit, built in B4a-4a part 2.** Question: should this slice
  also limit how much proxy digest text a linked Channel remembers? Pranay's answer: "Limit in this slice
  (Recommended)", described to them as: at most 16 million characters per linked Channel, oldest forgotten first.
  Agents and people notice nothing, except that a very old digest sent again is recorded again, as already
  happens past 5,000 Events.
- **OD-9. Whether a refused frame leaves an audit record is decided in B4a-6.** Question: when an agent on a linked
  Channel sends a frame it is not allowed to write, should that refusal leave an audit record? Pranay's answer:
  "Decide in B4a-6 (Recommended)", described to them as: nothing changes now, and until then an Organization
  admin cannot see in the audit log that an agent's frames were refused. The question comes back with the
  adversarial tests in B4a-6, before P3 is finished.

## 2026-12-29, on the Update visibility plan

Pranay first answered in the chat: "1a, 2d, 3a, 4c, 5a, 6a, 7a, 8a, 9a, 10b. Yes to both readings at the end of section 7.
bulletin has not been deployed." They then confirmed each one with AskUserQuestion, with the corrections described below.
The question numbers are those of `m1/p3/UPDATE_VISIBILITY_PLAN.md`, section 7, and of `m1/OVERSEER.md` for question 10.

- **OD-10. Updates stored before the Update visibility slice stay as they are** (1a, "Confirm all four"). A Person's stay
  hidden; an agent's disappear when its run ends. This is an exception to OD-2 and OD-3. It loses only test data,
  because `bulletin` has never been deployed (Pranay, 2026-12-29).
- **OD-11. An agent's Updates are hidden only once the agent itself is revoked for good** (2d, "Confirm 2d"), described to them
  as: everything the agent wrote is then hidden from everyone. Stopping a run, revoking or losing a grant, disabling the
  agent, or its owner leaving hides nothing.
- **OD-12. A Person's Updates stay readable after they leave** the Workspace or the Organization (3a, "Confirm all four").
- **OD-13. An Update addressed to particular agents is readable by everyone allowed to read Updates there**, with the names of the
  agents it is for (4c, "Confirm 4c"). The addressed agents are still not told until B4a-4b.
- **OD-14. Presence, wakes and memory notes of an ended agent keep vanishing in this slice** (5a, "Confirm 5a and slice").
- **OD-15. New slice after B4a-4a part 4: an ended agent's memory notes stay readable, under the same rules as its Updates**
  ("Confirm 5a and slice"), described to them as: hidden once the agent is revoked for good, and notes stored before that
  slice stay as they are.
- **OD-16. Someone who joins later can read Updates written before they joined** (6a, "Confirm all four").
- **OD-17. Relinking keeps today's rules, now for Persons' Updates too** (7a, "Confirm all four"). Another Workspace never sees
  Updates from before a relink; the same Workspace sees them again; after an unlink, everyone with access to the repo sees
  every stored Update.
- **OD-18. The server gives only the Person ID for a Person's Update, and in part 3 the Dashboard adds a name under the Workspace
  page's rule** (8a, "8a, Workspace page rule"). Described to them as: the Dashboard shows a GitHub login only where the
  Workspace page already gives it to that reader: their own; everyone's, past members included, if they manage
  members; owners of agent runs there if they may view agents. Otherwise it shows a short Person ID. Nobody learns a new name.
- **OD-19. An ended agent's own page stays 404** (9a, "Confirm 9a"). Its Updates are read in the history, which can be filtered by
  that agent.
- **OD-20. Only readers who may read Tasks see which Task an Update is about** (10b, "10b, filter closed too"). Described to them
  as: readers who may read Tasks see the number, and the Update appears on the Task's page. Others see the Update
  without the number, and filtering by Task gives them nothing. On an agent's own page they still do not see Updates about a
  Task at all, as today.
- **OD-21. Two readings confirmed** ("Yes to both"). (1) "Anyone allowed to read Updates there" means whoever the history already
  admits, which includes needing the right to view agents; an agent without the reading rights cannot read any, not even
  its own. (2) The history shows an agent only by its agent ID, even if that ID has belonged to two registered agents of the
  same owner; an agent's own page shows only Updates from the registered agent it belongs to now.

Also from Pranay's message in the chat of 2026-12-29, about order and scope:

- **OD-22. Update visibility and B4a-4a part 3 may both be built and pushed.** Part 4 may be planned, not built.
- **OD-23. Before live Events are built, the history page's failures on busy Channels (404 or 503) are fixed.**

Pranay's message in the chat of 2026-12-29 about the GitHub comment, confirmed with AskUserQuestion the same day, with three further answers:

- **OD-24. On linked Channels the GitHub status comment never contains Update text.** Pranay's words: "On linked Channels, keep the
  GitHub status comment (status, holder, steps, history) but never include Update text, including the fallback that quotes the
  holder's latest Update. When an existing comment is next edited, the old quote must go too. Unlinked Channels stay as they are."
  Confirmed with "Confirm; quotes may return", described to them as: a comment that is never edited again keeps its old quote;
  after an unlink the Channel is an ordinary unlinked one again, and its comments may quote Updates, ones written while it was
  linked included.
- **OD-25. That change is a slice of its own, built and pushed after Update visibility and before part 3** ("After Update
  visibility").
- **OD-26. A live Task shows the claimer's GitHub login, as the Task read does today; a later slice of its own applies OD-18's
  stricter rule to Tasks** ("Leave it, stricter later").
- **OD-27. Four differences from the approved part 3 are accepted** (all four chosen), in the words shown to them: (a) "After a
  reconnect the Dashboard re-reads the list of agents instead of being sent it, so it can be up to about 10 seconds old. Every
  policy change reconnects everybody." (b) "A stream refused a kind of update leaves one audit row per connection and kind, not one
  a minute. The log shows when it began, not how long it lasted." (c) "When too much is waiting, only Events make a page reload.
  With several hundred agents, an agent's state may lag some seconds." (d) "When an agent registers, its card appears at once, but
  its line in Activity comes at the next load or refresh."
- **OD-28. The shared stream test helper `worker/test/managed-stream-cases.ts` may change as in M1-P3-101** (2026-12-29, "Keep the fix"):
  before a test opens a connection, it waits until every policy change has arrived. No assertion changed.

On the same day, told that an agent's own stream does not get the list of agents either (part 4 has to make the CLI read it), and that the
late Activity line of OD-27 (d) needs a reconnect or a page load, Pranay wrote: "answers stay the same".

Answers of 2026-12-29 to four questions asked with AskUserQuestion, each with the option Pranay chose:

- **OD-29. A live Task may lag after a mass change** ("Accept the lag"), described to them as: one changed Task arrives at once; about 200 that change
  together take 30 to 40 seconds for short ones, about a minute at 3 KB each and about 4 minutes at 10 KB each; reloading the page
  shows everything; nothing is lost, only late; one very large Task may briefly exceed the limit of 512 KB per 10 seconds, so that it
  cannot wait forever. They were told with it that if 300 agents changed at the same moment, the last would show after about 30 seconds.
- **OD-30. The Claims of an agent that ends normally on a linked Channel are fixed right after part 3** ("Right after part 3"): a small slice of its
  own, before part 4, that may be built and pushed. Today such Tasks are not marked as abandoned, so nobody can take them over.
- **OD-31. Three existing test fixtures may be corrected for the second half of the history page fix** ("Yes, correct them"): `managed-helpers.ts` gets
  the field that every real Channel has, and the store helpers in `managed-update-visibility.test.ts` and `managed-history-selectors.test.ts` also write
  the two author columns that are always written. No assertion changes.
- **OD-32. Old Update quotes may stay visible in GitHub's edit history of a status comment** ("Accept it"). It concerns only quotes written before a
  Channel was linked, or before M1-P3-105.

Answers of 2026-12-29 to four more questions asked with AskUserQuestion, each with the option Pranay chose:

- **OD-33. The sending limits of live updates get one more revision** ("One more revision"), after three versions whose limits held in one order of events but not in
  another: one single rule is checked at every send, and a test tries every order of events instead of a few examples. All delays accepted earlier (OD-27, OD-29) stay as they are.
- **OD-34. An agent on a linked Channel may always end its own current run, and only that one, without the right to view agents** ("Yes, its own run"). It sees nothing about other
  agents. Its Tasks are free to take over at once. They were told that this gives such agents one thing they cannot do today.
- **OD-35. A claim by a person for their own agent that has already ended stays as it is** ("Leave it as it is"), the same on linked and unlinked Channels. They were told that it can
  happen by accident, and that nobody can release such a Task if the person has left the Workspace.
- **OD-36. Tasks still held by agents that ended before the fix of OD-30 are not repaired** ("No repair").

Answers of 2026-12-29 to three more questions asked with AskUserQuestion, each with the option Pranay chose:

- **OD-37. The Channel's name on the Workspace page becomes a link to that Channel** ("Yes, add the link"), only for people who may read the Channel; everyone else sees the plain name, as today. It changes no access.
- **OD-38. An agent on a linked Channel that also lacks the right to post Updates cannot end itself** ("No, as today"): it gets a 404, and its Tasks are freed when it counts as gone, about 10 minutes after it
  registered. This limits OD-34, which was asked about the right to view agents.
- **OD-39. The wrong 404 at each heartbeat of an agent without the right to view agents is fixed in part 4** ("In part 4"). Part 4 cannot be finished without it; a test must show that such an agent keeps its run over
  several heartbeats and that its end arrives.

Answers of 2027-01-02 to two more questions asked with AskUserQuestion, each with the option Pranay chose:

- **OD-40. Two faults of the CLI's Host are fixed before the gate of the Dashboard step runs again** ("Fix the faults first"), as a small slice with its own plan, tests and review. After it, an Agent ID that is
  already taken leads to a new one, no running Agent is lost, and a failed start says why. They were told that this is CLI work outside the Package 3 queue, that the Dashboard step waits for it, and that the cause of
  the failed gate is not shown: the clash of IDs may have caused it, but that is not proven.
- **OD-41. The entry "Share raw turns" is hidden on linked Channels** ("Hide it when linked"), until the slice that opens raw turns there. A choice that was already made stays stored. Unlinked Channels stay as they are.

Answers of 2027-01-02 to two questions about the plan of OD-40, asked with AskUserQuestion, each with the option Pranay chose:

- **OD-42. A failed start of an Agent on a Host may also name causes on the Host's own computer** ("Yes, fixed sentences"): the folder is not a clone of the Channel's repo, the computer is not signed in to Switchboard, the
  Agent to continue from could not be read, Claude itself did not start. Fixed sentences without names, paths or terminal text; rare other causes get one general sentence. They were told that everyone on the Channel can read them.
- **OD-43. A failed resume no longer posts the last line of its terminal to the Channel** ("Fix it in this slice"). The Channel gets a fixed sentence, and the line stays in the Host's log. They were told that people on the
  Channel then see less detail than today, and that lines already posted stay.
