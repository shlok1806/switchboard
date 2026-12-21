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
