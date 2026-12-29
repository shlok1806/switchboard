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
