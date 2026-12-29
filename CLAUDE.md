@AGENTS.md

# Working on Switchboard Milestone 1 (M1)

Read `m1/STATUS.md` first: current state, next slice and open decisions. Pranay's decisions are in
`m1/DECISIONS.md`; only Pranay makes them. Read only the
sections of `m1/p3/P3_IMPLEMENTATION_NOTES.md` it points to, not the whole file.

## Branches (never break these)
- Never commit to, push to or merge into `main`. `bulletin` is the integration branch; work happens
  on feature branches. A hook in `.claude/settings.json` blocks pushes to `main` and `bulletin`,
  force pushes, deleting a remote branch, pull request merges and deploys. Only Pranay does those.
- `bulletin` stays separate from `main` until it is publishable after rigorous testing. Nothing of
  ours goes to `main`, and `main` is pulled into `bulletin` only when Pranay asks.
- Push only `bot/m1-*` feature branches. No force pushes, no PRs, no deploys, no production data. Pushes use the gh account `pranaykarpuram`.
- P3_NO_MERGE: never merge Package 3 (`bot/m1-p3-*`) into `bulletin` without Pranay's approval.
- Never read `.dev.vars` and never print secrets or tokens.

## Commits
- The message is `M1-P<n>-<k>: <title>` (for example `M1-P3-77: B4a-2 ...`), with **no
  trailers**. This rule overrides any default co-author line.
- Author and committer are `Pranay Karpuram <71708903+pranaykarpuram@users.noreply.github.com>`.
- Commit a merge, its review fixes and unrelated setup separately.

## Tests (D5)
- Test files present at `0bfb31f` stay byte-identical to `bulletin`. The only exception
  is `worker/test/managed-registration.test.ts` (ruling R16).
- Never loosen an assertion, delete or skip a case, raise a timeout, or change tool config
  to pass. Fix the code, or a fixture that misdescribes the real state, and say which.
- Every new protection gets a test that fails when the protection is removed. Check it.

## Commands
| Package | Gate |
|---|---|
| `worker` | `npm run lint`, `npm run typecheck`, `npx vitest run` (one file: `npx vitest run test/<file>`) |
| `cli` | `npm run lint`, `npm run typecheck`, `npm test` (builds first) |
| `dashboard` | `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run shots` (253 headless screenshots) |
| hooks | `python3 -I .claude/hooks/test_block_main_push.py`, `python3 -I .claude/hooks/test_readonly_bash.py`, `python3 -I .claude/hooks/test_agent_guard.py` |

`python3 -I .claude/tools/run-gate.py <slice>` runs all of it on a commit, with the D5 check, and
records the result. Run the Dashboard's tests and screenshots alone: beside another suite the tests
fail on load time, and the CLI's tests rebuild the files that the screenshots are served from.

Write gate logs to `~/code/m1-logs/<slice>/`. A package is not complete until its full gate
passes and an independent review passes.

## Security model (P3)
- The Organization Durable Object is the only policy authority. Every linked Channel surface
  reaches `decide()` (`worker/src/policy.ts`). Nonmembers get a uniform 404 `resource_denied`.
- Tokens, secrets and digests never reach a Channel. Stream leases are at most 5,000 ms and
  fenced by the revision floor, and are checked at every send.
- TypeScript `private` is still callable over Durable Object RPC. Use `#` methods for
  internal-only code.
- Every public Organization and IdentityDirectory method, route and frame must be classified
  in `m1/p3/P3_ROUTE_INVENTORY.md`. Inventory tests enforce it.

## Workflow
- Review each slice with a fresh read-only `security-reviewer` subagent before pushing or
  merging. Verify a finding before fixing it.
- `/finish-slice <slice> [commit id]` runs the whole close-out; only Pranay starts it.
- `claude --agent overseer` runs the rest of Package 3 from `m1/OVERSEER.md`: plan, critique, build,
  gate, review, record, push. Pranay has authorised it to close slices by following the steps in
  `.claude/skills/finish-slice/SKILL.md`, on `bot/m1-*` branches only. It stops and asks as
  `.claude/agents/overseer.md` says. `.claude/hooks/agent-guard.py` holds each agent to its role.
- Another Claude session may share a worktree. Coordinate before editing shared files, and
  never use bare `git stash`.
