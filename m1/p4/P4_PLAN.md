# Package 4 — minimal management UI and auditability

Owner direction (Dec 21, 2026): Claude implements P4 on `bot/m1-p4-management-ui` off `bulletin` (dea88ed). The SPEC scope is an Organization/Workspace selector, membership management, an agent sponsorship and grant editor, revocation controls, a permissions-visible roster and audit logging (`m1/SPEC.md` P4).

## Principles
- **Server decides, UI displays.** Every permission the UI shows comes from the Worker, computed with the same functions `decide()`/`mutateIdentity` use. The UI never infers authority, and a hidden button is never the only guard: every mutation still goes through the existing authorized `/api/m1` route.
- **Outside any Channel.** A Workspace can exist without GitHub, so the area lives at `/#/org` on the same static Dashboard. It needs no Worker page route, and the one-Channel redirect at `/` is skipped for it. Native sign-in uses the existing `/auth/github/start?destination=native`.
- **Default deny is visible.** Denials show as plain "you can't see this" states, never as empty lists.
- **Design system:** the existing "Desk" tokens and components (ADR 0049). No new colours or type sizes.
- **Mock mode** (`?mock=1`) seeds the SPEC acceptance cast (Org A with Operations and Finance; Alice, Bob, Carol; Dave in Org B; the agent ops-helper), so every screen can be seen and screenshotted.

## Slices
- **S1 Worker read routes:** `GET /workspaces/:id/roster` (people with server-computed actions; agents with grant, effective actions, the caller's exact `grantable` set and executions), `GET /organizations/:id/invitations`, and GitHub login names on member lists through `IdentityDirectory.profiles` (called only after the Organization has authorized the listing). Read-only; no command or policy change.
- **S2 Org shell:** boot at `/#/org`, an `OrgSource` interface (HTTP plus mock), routes, an Organization/Workspace selector, and create Organization/Workspace.
- **S3 Membership:** Organization and Workspace members by name and role; invite by GitHub ID; change role; revoke (with `If-Match` revision).
- **S4 Agents:** sponsor an agent principal; a grant editor offering only `grantable`, with expiry; revoke a grant; disable a principal; list and revoke executions.
- **S5 Roster and audit:** a permissions-visible roster per Workspace; an audit log with filters; an entry from the Channel menu; screenshot states.
- **S6:** full gate, independent review, log.

## Out of scope
- No P3 consent UI: those routes are not on bulletin.
- No generic Tasks, no billing, SSO or SCIM.
- No change to any authorization rule.

## Log
- **Dec 21, 2026, M1-P4-1..4:** S1–S5 built. Gate: Worker 580 passed / 2 skipped, Dashboard 257, CLI 717; lint, typecheck, build and 253 screenshots passed. D5 holds (only new test files).
- **Independent review** (fresh context, read-only), fixed in M1-P4-5:
  1. `grantable` was gated on Workspace actions, not `decide()`, so it understated what an Organization admin may grant. It now uses the same `decide()` gate and `effectiveActions` as `grant.put`, and a test covers an admin who only contributes.
  2. The UI decided "Revoke run" itself, and wrongly. The roster now carries `may.revokeGrant` and `may.revokeExecutions`, decided as `grant.revoke` and `execution.revoke` decide them.
  3. The grant editor dropped a grant's constraints, which widened it. Edits now keep the constraint, narrowed to the picked actions, and say so.
  4. The roster's execution read was an Organization-wide `LIMIT 2000` by ID. It now filters by Workspace in SQL and returns newest first. The principal read is no longer capped at 500.
  5. Roster runs no longer carry `sessionReference`, `legacyAgentId` or `legacyChannel`.
  - Nits fixed:
    - The Agents page sends the catalog's own revision.
    - The Organization list names the caller (`you.personId`), so sponsoring no longer probes rosters, which had written denial audit records.
    - The post-sign-in return to `#/org` applies only at `/`.
- **M1-P4-6:** Visible refusal reasons. Gate: Worker 585 passed / 2 skipped, Dashboard 259; lint, typecheck and build passed. A mutation check confirmed that the uniform-refusal test fails if every refusal is treated as visible.
- **Gate after the fixes:** Worker 583 passed / 2 skipped, Dashboard 259; lint, typecheck and build passed; 74 screenshots (Organization pages plus Now and Settings). CLI unchanged since its 717/717 run.

## Owner decisions (Dec 21, 2026)
- **Q1, roster detail:** Keep it. Holders of `agent.view` see an agent's grant (actions, constraints, expiry, grantor) and the GitHub logins of the people who started its runs.
- **Q2, refusal reasons:** Name them to callers who can already see the resource (M1-P4-6).
  - `Organization.refusalVisible` applies the read routes' rules and writes no audit record. The rules are: an active Organization member; `workspace.read` on the Workspace; for a member's standing, the member listing permission; and for an agent, managing it or `agent.view` where it holds a grant.
  - A visible refusal returns 403 with its own reason and the policy revision. Every other refusal stays the uniform `resource_denied`, so a reason never confirms that something exists.
  - Invitation acceptance and code redemption always stay uniform.
- **Review of M1-P4-6** (fresh context): one low-severity leak, fixed in M1-P4-7. A run's reason was named to someone who views its agent in *another* Workspace. A run is now seen only as the roster shows it, in its own Workspace, with a test checked by mutation. The review also confirmed that no specific reason can come out before the Organization's existence and authorization gate.
  - Pre-existing and not added here: a Workspace manager can tell whether a Person is an active Organization member from whether adding them succeeds. That was already visible as 200 versus 403 before this change; the reason now names it (`organization_membership_required`).
- **Merge:** Approved into `bulletin` once all P4 testing passes.

## Still not covered
- No live sign-in check against a deployed Worker (no deploys). The area has only run against the demo data and the Worker test pool.
