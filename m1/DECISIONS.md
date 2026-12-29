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
