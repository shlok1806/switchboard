---
name: finish-slice
description: Gate, review, record, commit and push one finished M1 slice on its feature branch, then stop and show the evidence.
disable-model-invocation: true
argument-hint: "<slice id, e.g. B4a-2> [commit id, e.g. M1-P3-77]"
---

Finish slice **$0** (commit ID `$1`; if it is missing, use the next unused `M1-P<n>-<k>` in
`git log`). Follow `CLAUDE.md`. Stop and tell Pranay if any step fails; never paper over it.

1. **Preflight.** Run `git status` and `git branch --show-current`. The branch must be a
   feature branch: not `main` and not `bulletin`. Check that the slice's work is in the tree
   and nothing unrelated is staged.
2. **Full gate.** Write logs to `~/code/m1-logs/<slice>/`. Run each command and record its
   exit code:
   - `worker`: `npm run lint`, `npm run typecheck`, `npx vitest run`
   - `cli`: `npm run lint`, `npm run typecheck`, `npm test`
   - `dashboard`: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and
     `npm run shots` if the Dashboard changed

   Every command must exit 0. A flaky test is a failure until its cause is understood.
3. **D5.** Every test file present at `0bfb31f` must match `origin/bulletin` exactly, except
   `worker/test/managed-registration.test.ts`:
   `git ls-tree -r --name-only 0bfb31f worker/test cli dashboard | grep -E '\.test\.|/test/' | while read f; do git diff --quiet origin/bulletin -- "$f" || echo "DIFFERS $f"; done`
4. **Mutation check.** For each new protection, break it, show that its test fails, and
   restore it. Record what you broke and which test caught it.
5. **Review.** Commit locally first. Then launch the `security-reviewer` agent on the
   slice's commits with what the slice claims, not your conclusions. Verify each finding in
   the code before fixing it. Fix confirmed findings in their own commit, re-run the gate,
   and record findings you rejected and why.
6. **Record.**
   - Add the slice section to `m1/p3/P3_IMPLEMENTATION_NOTES.md`: design decisions, review
     outcome, gate numbers, D5 result.
   - Add a line to `m1/p3/P3_LOG.md`.
   - Add any new route or RPC method to `m1/p3/P3_ROUTE_INVENTORY.md`
     (`native-rpc-inventory.test.ts` and `managed-source-inventory.test.ts` enforce it).
   - Update `m1/STATUS.md`: current state, next slice, open decisions.
7. **Commit.** Use the message `M1-P<n>-<k>: <title>` with no trailers, authored and committed
   as Pranay Karpuram <71708903+pranaykarpuram@users.noreply.github.com>.
8. **Push** only this feature branch, with `git push origin <branch>`. Never push with force,
   never push to `main` (a hook blocks it), and never merge P3 into `bulletin`.
9. **Stop and report.** Give the pushed commit IDs; the gate counts and exit codes; the D5
   result; the mutation checks; the review findings with what was fixed or rejected; and the
   next slice with any decision Pranay needs to make. Do not start the next slice.
