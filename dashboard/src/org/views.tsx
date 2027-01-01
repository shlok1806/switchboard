/*
 * The Organization-level pages: your Organizations, one Organization's Workspaces, its People
 * and invitations, its agents and its audit log. Each page shows what the Worker lets you see
 * and offers the changes your role allows; the Worker still decides every change.
 */
import type { AdminAuditRecord, AgentPrincipal, AuditView, NativeOrganization, OrganizationRole, WorkspaceRole } from "@shared/m1";
import { type FormEvent, type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/atoms/Button";
import { Segmented } from "@/components/atoms/Segmented";
import { PageHead } from "@/components/shell/page-head";
import { Section } from "@/components/shell/section";
import { EmptyState } from "@/components/shell/states";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { orgHref } from "@/org/router";
import { type Page as Listing, OrgError, type Profiles } from "@/org/source";
import {
  Cell,
  Confirm,
  Denied,
  FIELD,
  Field,
  LoadError,
  type Loaded,
  Loading,
  personName,
  Row,
  Table,
  Tag,
  useChange,
  useLoad,
  useOrgSource,
  when,
} from "@/org/ui";

function Page({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className={`flex w-full flex-col gap-8 px-[var(--gutter)] pt-[var(--page-top)] pb-12 ${narrow ? "max-w-[44rem]" : "max-w-[72rem]"}`}>{children}</div>
    </div>
  );
}

const isDenied = (e: unknown) => e instanceof OrgError && e.denied;

/**
 * The revision a page was drawn from, for a change's If-Match: if anything changed since, the
 * Worker refuses the change as stale and the page reloads, rather than applying it to unseen state.
 */
function useSeenRevision(loaded: Loaded<{ policyRevision: number } | null>) {
  return useCallback(async () => {
    if (loaded.state !== "ready" || !loaded.value) throw new OrgError(409, "stale_revision");
    return loaded.value.policyRevision;
  }, [loaded]);
}

function useOrganization(org: string) {
  const source = useOrgSource();
  return useLoad(() => source.organization(org), [source, org]);
}

function OrgHead({ org, title, facts = [], actions }: { org: Loaded<NativeOrganization>; title: string; facts?: ReactNode[]; actions?: ReactNode }) {
  const name = org.state === "ready" ? org.value.name : "";
  return <PageHead title={title} facts={[name, ...facts]} actions={actions} />;
}

/* ── Your Organizations ─────────────────────────────────────────── */

export function OrgsPage({ orgs, reload }: { orgs: Loaded<Listing<NativeOrganization>>; reload: () => void }) {
  const source = useOrgSource();
  const [name, setName] = useState("");
  const { busy, run } = useChange(reload);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && (await run(`Created ${name.trim()}`, () => source.createOrganization(name.trim())))) setName("");
  };
  return (
    <Page narrow>
      <PageHead title="Your Organizations" facts={["An Organization owns private Workspaces, with or without a GitHub repo"]} />
      {orgs.state === "loading" && <Loading what="your Organizations" />}
      {orgs.state === "error" && <LoadError error={orgs.error} retry={reload} />}
      {orgs.state === "ready" &&
        (orgs.value.items.length === 0 ? (
          <EmptyState title="You aren't in any Organization yet">
            Create one below, or ask an admin of an existing one to invite your GitHub account.
          </EmptyState>
        ) : (
          <ul className="flex flex-col divide-y divide-rule border-y border-rule">
            {orgs.value.items.map((o) => (
              <li key={o.id}>
                <a href={orgHref({ view: "org", org: o.id })} className="flex items-baseline justify-between gap-4 py-3 hover:bg-paper-2">
                  <span className="font-display text-title font-medium text-ink">{o.name}</span>
                  <span className="text-small text-ink-3">since {new Date(o.createdAt).toLocaleDateString()}</span>
                </a>
              </li>
            ))}
          </ul>
        ))}
      <Section title="New Organization">
        <form onSubmit={create} className="flex flex-wrap items-end gap-2">
          <div className="min-w-[14rem] flex-1">
            <Field label="Name">{(id) => <input id={id} className={FIELD} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}</Field>
          </div>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            Create
          </Button>
        </form>
      </Section>
    </Page>
  );
}

/* ── One Organization: its Workspaces ───────────────────────────── */

export function OrgPage({ org }: { org: string }) {
  const source = useOrgSource();
  const [meta] = useOrganization(org);
  const [workspaces, reload] = useLoad(() => source.workspaces(org), [source, org]);
  const [open, setOpen] = useState(false);
  if (meta.state === "error")
    return (
      <Page>
        <LoadError error={meta.error} retry={() => window.location.reload()} />
      </Page>
    );
  return (
    <Page>
      <OrgHead
        org={meta}
        title="Workspaces"
        facts={[meta.state === "ready" && `policy revision ${meta.value.policyRevision}`]}
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            New Workspace
          </Button>
        }
      />
      {workspaces.state === "loading" && <Loading what="Workspaces" />}
      {workspaces.state === "error" &&
        (isDenied(workspaces.error) ? <Denied what="this Organization's Workspaces" /> : <LoadError error={workspaces.error} retry={reload} />)}
      {workspaces.state === "ready" &&
        (workspaces.value.items.length === 0 ? (
          <EmptyState title="No Workspaces you can see">
            A Workspace is private: you see the ones you are a member of. Create one, or ask its manager to add you.
          </EmptyState>
        ) : (
          <Table label="Workspaces" head={["Workspace", "GitHub Channel", "Status", "Created"]}>
            {workspaces.value.items.map((w) => (
              <Row key={w.id} muted={w.status !== "active"}>
                <Cell>
                  <a className="font-medium text-ink underline-offset-2 hover:underline" href={orgHref({ view: "workspace", org, workspace: w.id })}>
                    {w.name}
                  </a>
                  {w.description && <p className="text-small text-ink-3">{w.description}</p>}
                </Cell>
                <Cell>{w.channel ? <code className="text-small">{w.channel}</code> : <span className="text-small text-ink-3">No repo</span>}</Cell>
                <Cell>
                  <Tag>{w.status}</Tag>
                </Cell>
                <Cell className="text-small text-ink-3">{when(w.createdAt)}</Cell>
              </Row>
            ))}
          </Table>
        ))}
      <NewWorkspace org={org} open={open} onOpenChange={setOpen} done={reload} />
    </Page>
  );
}

function NewWorkspace({ org, open, onOpenChange, done }: { org: string; open: boolean; onOpenChange: (o: boolean) => void; done: () => void }) {
  const source = useOrgSource();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { busy, run } = useChange(done);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(`Created ${name.trim()}`, () => source.createWorkspace(org, name.trim(), description.trim()))) {
      setName("");
      setDescription("");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New Workspace</DialogTitle>
            <DialogDescription>Private by default: nobody else sees it until you add them. You become its manager.</DialogDescription>
          </DialogHeader>
          <Field label="Name">{(id) => <input id={id} className={FIELD} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Description" hint="Optional.">
            {(id) => <input id={id} className={FIELD} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── People and invitations ─────────────────────────────────────── */

const ORG_ROLES: OrganizationRole[] = ["owner", "admin", "member"];
const WORKSPACE_ROLES: WorkspaceRole[] = ["manager", "contributor", "viewer"];

export function PeoplePage({ org }: { org: string }) {
  const source = useOrgSource();
  const [meta] = useOrganization(org);
  const [members, reloadMembers] = useLoad(() => source.members(org), [source, org]);
  const [invitations, reloadInvitations] = useLoad(() => source.invitations(org), [source, org]);
  const [workspaces] = useLoad(() => source.workspaces(org), [source, org]);
  const reload = useCallback(() => {
    reloadMembers();
    reloadInvitations();
  }, [reloadMembers, reloadInvitations]);
  const revision = useSeenRevision(members);
  const { busy, run } = useChange(reload);
  const [revoking, setRevoking] = useState<string | null>(null);
  const profiles: Profiles | undefined = members.state === "ready" ? members.value.profiles : undefined;

  return (
    <Page>
      <OrgHead org={meta} title="People" facts={["Membership alone opens no Workspace: each is joined separately"]} />
      <Section title="Members" meta={members.state === "ready" ? `${members.value.items.filter((m) => m.status === "active").length} active` : undefined}>
        {members.state === "loading" && <Loading what="members" />}
        {members.state === "error" &&
          (isDenied(members.error) ? (
            <Denied what="this Organization's members">Only its owners and admins manage who belongs to it.</Denied>
          ) : (
            <LoadError error={members.error} retry={reloadMembers} />
          ))}
        {members.state === "ready" && (
          <Table label="Members" head={["Person", "Role", "Since", ""]}>
            {members.value.items.map((m) => (
              <Row key={m.personId} muted={m.status !== "active"}>
                <Cell className="font-medium">{personName(profiles, m.personId)}</Cell>
                <Cell>
                  {m.status === "active" ? (
                    <select
                      aria-label={`Role of ${personName(profiles, m.personId)}`}
                      className="h-7 rounded-[var(--r)] border border-rule-2 bg-paper px-1.5 text-small"
                      value={m.role}
                      disabled={busy}
                      onChange={(e) => {
                        const role = e.target.value as OrganizationRole;
                        void run(`${personName(profiles, m.personId)} is now ${role}`, async () =>
                          source.setOrganizationRole(org, m.personId, role, await revision()),
                        );
                      }}
                    >
                      {ORG_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Tag tone="quiet">revoked</Tag>
                  )}
                </Cell>
                <Cell className="text-small text-ink-3">{when(m.grantedAt)}</Cell>
                <Cell className="text-right">
                  {m.status === "active" && (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(m.personId)}>
                      Remove
                    </Button>
                  )}
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Section>

      <Section title="Invitations" meta="pending, by exact GitHub account">
        {invitations.state === "loading" && <Loading what="invitations" />}
        {invitations.state === "error" &&
          (isDenied(invitations.error) ? <Denied what="invitations" /> : <LoadError error={invitations.error} retry={reloadInvitations} />)}
        {invitations.state === "ready" && (
          <div className="flex flex-col gap-4">
            {invitations.value.length === 0 ? (
              <p className="text-small text-ink-3">No pending invitations.</p>
            ) : (
              <Table label="Pending invitations" head={["GitHub account ID", "Organization role", "Workspace", "Expires"]}>
                {invitations.value.map((i) => (
                  <Row key={i.id}>
                    <Cell>
                      <code className="text-small">{i.githubId}</code>
                    </Cell>
                    <Cell>{i.organizationRole}</Cell>
                    <Cell className="text-small">
                      {i.workspaceId
                        ? `${(workspaces.state === "ready" && workspaces.value.items.find((w) => w.id === i.workspaceId)?.name) || "A Workspace"} as ${i.workspaceRole}`
                        : "None"}
                    </Cell>
                    <Cell className="text-small text-ink-3">{when(i.expiresAt)}</Cell>
                  </Row>
                ))}
              </Table>
            )}
            <InviteForm org={org} workspaces={workspaces.state === "ready" ? workspaces.value.items : []} done={reload} />
          </div>
        )}
      </Section>
      <Confirm
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Remove from the Organization?"
        verb="Remove"
        busy={busy}
        onConfirm={async () => {
          const person = revoking;
          if (!person) return;
          if (await run(`Removed ${personName(profiles, person)}`, async () => source.revokeOrganizationMember(org, person, await revision())))
            setRevoking(null);
        }}
      >
        {revoking && personName(profiles, revoking)} loses access to every Workspace of this Organization at once. Agents they sponsor stop being able to act
        for them.
      </Confirm>
    </Page>
  );
}

function InviteForm({ org, workspaces, done }: { org: string; workspaces: { id: string; name: string }[]; done: () => void }) {
  const source = useOrgSource();
  const [githubId, setGithubId] = useState("");
  const [role, setRole] = useState<OrganizationRole>("member");
  const [workspace, setWorkspace] = useState("");
  const [workspaceRole, setWorkspaceRole] = useState<WorkspaceRole>("contributor");
  const { busy, run } = useChange(done);
  const valid = /^[1-9]\d{0,19}$/.test(githubId);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (
      await run(`Invited GitHub account ${githubId}`, () => source.invite(org, githubId, role, workspace ? { id: workspace, role: workspaceRole } : undefined))
    )
      setGithubId("");
  };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-[var(--r)] border border-rule p-3 sm:grid-cols-[1fr_auto_1fr_auto_auto] sm:items-end">
      <Field label="GitHub account ID" hint="The numeric ID, not the login: a renamed account cannot take the invitation.">
        {(id) => (
          <input
            id={id}
            inputMode="numeric"
            className={FIELD}
            value={githubId}
            onChange={(e) => setGithubId(e.target.value.trim())}
            placeholder="e.g. 583231"
          />
        )}
      </Field>
      <Field label="Role">
        {(id) => (
          <select id={id} className={FIELD} value={role} onChange={(e) => setRole(e.target.value as OrganizationRole)}>
            {ORG_ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Also join a Workspace">
        {(id) => (
          <select id={id} className={FIELD} value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
            <option value="">No Workspace</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="As">
        {(id) => (
          <select id={id} className={FIELD} value={workspaceRole} disabled={!workspace} onChange={(e) => setWorkspaceRole(e.target.value as WorkspaceRole)}>
            {WORKSPACE_ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
      </Field>
      <Button type="submit" variant="primary" busy={busy} disabled={!valid}>
        Invite
      </Button>
    </form>
  );
}

/* ── Agents ─────────────────────────────────────────────────────── */

export function AgentsPage({ org }: { org: string }) {
  const source = useOrgSource();
  const [meta] = useOrganization(org);
  // The list and the revision it was read at come from one read, for the changes' If-Match.
  const [listed, reload] = useLoad(() => source.agents(org), [source, org]);
  const agents: Loaded<AgentPrincipal[]> = listed.state === "ready" ? { state: "ready", value: listed.value.items } : listed;
  const [members] = useLoad(() => source.members(org).catch(() => null), [source, org]);
  const profiles = members.state === "ready" ? members.value?.profiles : undefined;
  const revision = useSeenRevision(listed);
  const { busy, run } = useChange(reload);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ principal: AgentPrincipal; status: AgentPrincipal["status"] } | null>(null);
  const sponsor = (p: AgentPrincipal) => (p.sponsor.kind === "organization" ? "The Organization" : personName(profiles, p.sponsor.id));

  return (
    <Page>
      <OrgHead
        org={meta}
        title="Agents"
        facts={["Stable identities, separate from each run", "capabilities describe an agent; only grants give it access"]}
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            Sponsor an agent
          </Button>
        }
      />
      {agents.state === "loading" && <Loading what="agents" />}
      {agents.state === "error" && (isDenied(agents.error) ? <Denied what="this Organization's agents" /> : <LoadError error={agents.error} retry={reload} />)}
      {agents.state === "ready" &&
        (agents.value.length === 0 ? (
          <EmptyState title="No agents you can see">You see the agents you sponsor and those granted into a Workspace where you may view agents.</EmptyState>
        ) : (
          <Table label="Agents" head={["Agent", "Sponsor", "Status", "Capabilities", "Since", ""]}>
            {agents.value.map((p) => (
              <Row key={p.id} muted={p.status !== "active"}>
                <Cell className="font-medium">{p.displayName}</Cell>
                <Cell>{sponsor(p)}</Cell>
                <Cell>
                  <Tag tone={p.status === "active" ? "plain" : "quiet"}>{p.status}</Tag>
                </Cell>
                <Cell className="text-small text-ink-3">{p.capabilities.length ? p.capabilities.join(", ") : "None declared"}</Cell>
                <Cell className="text-small text-ink-3">{when(p.createdAt)}</Cell>
                <Cell className="text-right whitespace-nowrap">
                  {p.status === "active" && (
                    <Button size="sm" variant="ghost" onClick={() => setConfirm({ principal: p, status: "disabled" })}>
                      Disable
                    </Button>
                  )}
                  {p.status === "disabled" && (
                    <Button size="sm" variant="ghost" onClick={() => setConfirm({ principal: p, status: "active" })}>
                      Enable
                    </Button>
                  )}
                  {p.status !== "revoked" && (
                    <Button size="sm" variant="ghost" onClick={() => setConfirm({ principal: p, status: "revoked" })}>
                      Revoke
                    </Button>
                  )}
                </Cell>
              </Row>
            ))}
          </Table>
        ))}
      <SponsorDialog org={org} open={open} onOpenChange={setOpen} done={reload} />
      <Confirm
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={
          confirm?.status === "revoked"
            ? `Revoke ${confirm.principal.displayName}?`
            : confirm?.status === "disabled"
              ? `Disable ${confirm?.principal.displayName}?`
              : `Enable ${confirm?.principal.displayName}?`
        }
        verb={confirm?.status === "revoked" ? "Revoke for good" : confirm?.status === "disabled" ? "Disable" : "Enable"}
        busy={busy}
        onConfirm={async () => {
          const c = confirm;
          if (!c) return;
          if (await run(`${c.principal.displayName} is ${c.status}`, async () => source.setAgentStatus(org, c.principal, c.status, await revision())))
            setConfirm(null);
        }}
      >
        {confirm?.status === "revoked"
          ? "Its grants stop working everywhere and it can never be enabled again. Running executions are refused at their next request. All its Updates then disappear for everyone, in every Workspace. A GitHub comment that already quotes one keeps the quote until that comment is next edited."
          : confirm?.status === "disabled"
            ? "Its grants stop working until it is enabled again. Running executions are refused at their next request."
            : "Its grants work again, within today's ceilings."}
      </Confirm>
    </Page>
  );
}

function SponsorDialog({ org, open, onOpenChange, done }: { org: string; open: boolean; onOpenChange: (o: boolean) => void; done: () => void }) {
  const source = useOrgSource();
  const [name, setName] = useState("");
  const [by, setBy] = useState<"me" | "organization">("me");
  const { busy, run } = useChange(done);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const sponsor = by === "organization" ? { kind: "organization" as const, id: org } : { kind: "person" as const, id: await myPersonId(source, org) };
    if (await run(`Sponsored ${name.trim()}`, () => source.sponsorAgent(org, name.trim(), sponsor))) {
      setName("");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Sponsor an agent</DialogTitle>
            <DialogDescription>
              It starts with no access. Grant it actions in a Workspace from that Workspace's page; it can never do more than its sponsor.
            </DialogDescription>
          </DialogHeader>
          <Field label="Name">
            {(id) => <input id={id} className={FIELD} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="ops-helper" />}
          </Field>
          <Segmented
            label="Sponsored by"
            value={by}
            onChange={setBy}
            options={[
              { value: "me", label: "Me" },
              { value: "organization", label: "The Organization" },
            ]}
          />
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
              Sponsor
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Your Person ID, which the Organization list names. */
async function myPersonId(source: ReturnType<typeof useOrgSource>, _org: string): Promise<string> {
  const you = (await source.organizations()).you;
  if (!you) throw new OrgError(400, "unknown_person");
  return you.personId;
}

/* ── Audit log ──────────────────────────────────────────────────── */

const AUDIT_VIEWS: { value: AuditView; label: string }[] = [
  { value: "decisions", label: "Decisions" },
  { value: "routine", label: "Routine" },
  { value: "all", label: "All" },
];
type DecisionFilter = "all" | "allow" | "deny";

export function AuditPage({ org }: { org: string }) {
  const [meta] = useOrganization(org);
  // Decisions first: the records of agents at work outnumber them by far.
  const [view, setView] = useState<AuditView>("decisions");
  const [filter, setFilter] = useState<DecisionFilter>("all");
  return (
    <Page>
      <OrgHead
        org={meta}
        title="Audit log"
        facts={[
          view === "routine"
            ? "Frames and heartbeats of agents at work, kept for 14 days"
            : "Every material decision, allowed or denied, with the policy revision it was made under",
        ]}
        actions={
          <>
            <Segmented label="Records" value={view} onChange={setView} options={AUDIT_VIEWS} />
            {/* Routine records are all allowed: a denial is a decision. */}
            {view !== "routine" && (
              <Segmented
                label="Decision"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "Any" },
                  { value: "allow", label: "Allowed" },
                  { value: "deny", label: "Denied" },
                ]}
              />
            )}
          </>
        }
      />
      {/* A new view starts over, and an answer for the view before it goes nowhere. */}
      <AuditRecords key={`${org} ${view}`} org={org} view={view} filter={view === "routine" ? "all" : filter} />
    </Page>
  );
}

/** One view of the audit log, newest first, and the older pages asked for so far. */
function AuditRecords({ org, view, filter }: { org: string; view: AuditView; filter: DecisionFilter }) {
  const source = useOrgSource();
  const [workspaces] = useLoad(() => source.workspaces(org).catch(() => null), [source, org]);
  const [newest, reload] = useLoad(() => source.audit(org, view), [source, org, view]);
  const [older, setOlder] = useState<Listing<AdminAuditRecord>[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Error | null>(null);
  if (newest.state === "loading") return <Loading what="the audit log" />;
  if (newest.state === "error")
    return isDenied(newest.error) ? (
      <Denied whole what="the audit log">
        Only the Organization's owners and admins read its audit log.
      </Denied>
    ) : (
      <LoadError error={newest.error} retry={reload} />
    );

  const pages = [newest.value, ...older];
  const cursor = pages.at(-1)?.cursor;
  const loadOlder = async () => {
    if (!cursor) return;
    setBusy(true);
    setFailed(null);
    try {
      const next = await source.audit(org, view, cursor);
      setOlder((held) => [...held, next]);
    } catch (error) {
      setFailed(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setBusy(false);
    }
  };
  // A place in the log is good for ten minutes, so after a failure it starts again at the newest.
  const restart = () => {
    setOlder([]);
    setFailed(null);
    reload();
  };
  const names = new Map(workspaces.state === "ready" && workspaces.value ? workspaces.value.items.map((w) => [w.id, w.name]) : []);
  const profiles: Profiles = Object.assign({}, ...pages.map((p) => p.profiles ?? {}));
  const records = pages.flatMap((p) => p.items).filter((r) => filter === "all" || r.decision === filter);
  const who = (r: AdminAuditRecord) =>
    r.actor.kind === "person"
      ? personName(profiles, r.actor.personId)
      : r.actor.kind === "execution"
        ? `Agent run …${r.actor.executionId.slice(-8)}`
        : "Unknown";
  const on = (r: AdminAuditRecord) => {
    const target = r.target ? (r.target.kind === "person" ? personName(profiles, r.target.id) : `${r.target.kind} …${r.target.id.slice(-8)}`) : null;
    const place = r.resource.kind === "workspace" ? `Workspace ${names.get(r.resource.id) ?? `…${r.resource.id.slice(-8)}`}` : "Organization";
    return target ? `${target} · ${place}` : place;
  };

  return (
    <>
      <Table label="Audit records" head={["When", "Who", "Action", "On", "Decision", "Why", "Rev."]}>
        {records.map((r) => (
          <Row key={r.id}>
            <Cell className="text-small whitespace-nowrap text-ink-3">
              <time dateTime={new Date(r.timestamp).toISOString()} title={new Date(r.timestamp).toLocaleString()}>
                {when(r.timestamp)}
              </time>
            </Cell>
            <Cell>{who(r)}</Cell>
            <Cell>
              <code className="text-small">{r.action}</code>
              {r.resource.operation && <span className="text-small text-ink-3"> {r.resource.operation}</span>}
            </Cell>
            <Cell className="text-small text-ink-2">
              {on(r)}
              {r.count && r.count > 1 ? ` ×${r.count}` : ""}
            </Cell>
            <Cell>
              <Tag tone={r.decision === "deny" ? "ink" : "plain"}>{r.decision === "deny" ? "Denied" : "Allowed"}</Tag>
            </Cell>
            <Cell className="text-small text-ink-3">{r.reason.replaceAll("_", " ")}</Cell>
            <Cell className="text-small text-ink-3 tabular-nums">{r.policyRevision}</Cell>
          </Row>
        ))}
      </Table>
      {records.length === 0 && <p className="text-small text-ink-3">{cursor ? "No records match among those loaded." : "No records match."}</p>}
      {failed && <LoadError error={failed} retry={restart} />}
      {cursor && (
        <Button className="self-start" busy={busy} onClick={loadOlder}>
          Load older
        </Button>
      )}
    </>
  );
}
