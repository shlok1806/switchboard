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
