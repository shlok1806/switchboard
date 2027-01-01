/*
 * One Workspace: who is in it and what each may do, its agents with what each is granted
 * and what it can actually do now, and their executions. Every action list here is the
 * Worker's own computation (`GET /workspaces/:id/roster`); the grant editor offers exactly
 * the set the Worker says you may grant, so it never offers a change it would refuse.
 */
import { channelKey } from "@shared/index";
import type { WorkspaceRole } from "@shared/m1";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/atoms/Button";
import { PageHead } from "@/components/shell/page-head";
import { Section } from "@/components/shell/section";
import { EmptyState, ErrorPage } from "@/components/shell/states";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { rememberWorkspace } from "@/data/linked";
import { orgHref } from "@/org/router";
import { OrgError, type Profiles, type Roster, type RosterAgent } from "@/org/source";
import {
  ActionList,
  actionLabel,
  Cell,
  Confirm,
  Denied,
  FIELD,
  Field,
  LoadError,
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

const WORKSPACE_ROLES: WorkspaceRole[] = ["manager", "contributor", "viewer"];
const DAY = 24 * 60 * 60 * 1000;

/**
 * The Channel's name: a link to it only for a reader who may read it (OD-37). Anyone else, such as
 * an Organization admin outside the Workspace, would land on a 404 and a sign-in screen that
 * replaces their session, so they see the plain name. The link changes no access.
 */
function ChannelName({ roster, channel }: { roster: Roster; channel: string }) {
  const repo = roster.you.actions.includes("channel.history.read") ? channelKey(channel) : null;
  const { id } = roster.workspace;
  // The Channel's page names Persons by this Workspace's roster; knowing which one saves it a search.
  useEffect(() => {
    if (repo !== null) rememberWorkspace(repo, id);
  }, [repo, id]);
  if (repo === null) return channel;
  return (
    <a className="text-ink underline" href={`/${repo}`}>
      {channel}
    </a>
  );
}

export function WorkspacePage({ org, workspace }: { org: string; workspace: string }) {
  const source = useOrgSource();
  const [loaded, reload] = useLoad(() => source.roster(workspace), [source, workspace]);
  // A change names the revision this page was drawn from: if anything changed since, the
  // Worker refuses it as stale and the page reloads, rather than applying it to unseen state.
  const revision = useCallback(async () => {
    if (loaded.state !== "ready") throw new OrgError(409, "stale_revision");
    return loaded.value.roster.policyRevision;
  }, [loaded]);
  const { busy, run } = useChange(reload);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [editing, setEditing] = useState<RosterAgent | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; verb: string; label: string; change: () => Promise<void> } | null>(null);

  if (loaded.state === "loading")
    return (
      <div className="px-[var(--gutter)] pt-[var(--page-top)]">
        <Loading what="the Workspace" />
      </div>
    );
  if (loaded.state === "error")
    return loaded.error instanceof OrgError && loaded.error.denied ? (
      <ErrorPage
        missing
        title="No such Workspace"
        actions={
          <a className="text-small text-ink underline" href={orgHref({ view: "org", org })}>
            Back to Workspaces
          </a>
        }
      >
        It doesn't exist, or you aren't a member. Workspaces are private: ask its manager to add you.
      </ErrorPage>
    ) : (
      <div className="px-[var(--gutter)] pt-[var(--page-top)]">
        <LoadError error={loaded.error} retry={reload} />
      </div>
    );

  const { roster, profiles } = loaded.value;
  const me = roster.you.personId;
  const mayManage =
    roster.you.actions.includes("workspace.member.manage") || roster.you.organizationRole === "owner" || roster.you.organizationRole === "admin";
  const ask = (c: NonNullable<typeof confirm>) => setConfirm(c);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex w-full max-w-[72rem] flex-col gap-8 px-[var(--gutter)] pt-[var(--page-top)] pb-12">
        <PageHead
          title={roster.workspace.name}
          facts={[
            roster.workspace.channel ? (
              <>
                GitHub Channel <ChannelName roster={roster} channel={roster.workspace.channel} />
              </>
            ) : (
              "No GitHub repo"
            ),
            roster.workspace.status !== "active" && roster.workspace.status,
            `policy revision ${roster.policyRevision}`,
          ]}
        />

        <Section title="What you can do here" meta={roster.you.organizationRole ? `Organization ${roster.you.organizationRole}` : undefined}>
          <ActionList actions={roster.you.actions} empty="Nothing in this Workspace itself" />
        </Section>

        <Section title="People" meta={roster.people ? `${roster.people.filter((p) => p.status === "active").length} active` : undefined}>
          {roster.people === null ? (
            <Denied what="who is in this Workspace">Only its managers and the Organization's admins see its members.</Denied>
          ) : (
            <div className="flex flex-col gap-4">
              <Table label="Workspace members" head={["Person", "Role", "May do", "Why they're here", ""]}>
                {roster.people.map((p) => {
                  const live = p.status === "active" && p.organizationStatus === "active";
                  return (
                    <Row key={p.personId} muted={!live}>
                      <Cell className="font-medium whitespace-nowrap">{personName(profiles, p.personId, me)}</Cell>
                      <Cell>
                        {p.status === "active" && mayManage ? (
                          <select
                            aria-label={`Role of ${personName(profiles, p.personId)}`}
                            className="h-7 rounded-[var(--r)] border border-rule-2 bg-paper px-1.5 text-small"
                            value={p.role}
                            disabled={busy}
                            onChange={(e) => {
                              const role = e.target.value as WorkspaceRole;
                              void run(`${personName(profiles, p.personId)} is now ${role}`, async () =>
                                source.setWorkspaceRole(workspace, p.personId, role, "Role changed from the Dashboard", await revision()),
                              );
                            }}
                          >
                            {WORKSPACE_ROLES.map((r) => (
                              <option key={r}>{r}</option>
                            ))}
                          </select>
                        ) : (
                          <Tag tone={p.status === "active" ? "plain" : "quiet"}>{p.status === "active" ? p.role : "revoked"}</Tag>
                        )}
                        {p.organizationStatus !== "active" && <p className="pt-1 text-label text-ink-3">Left the Organization</p>}
                      </Cell>
                      <Cell>
                        <ActionList actions={p.actions} empty="Nothing now" />
                      </Cell>
                      <Cell className="text-small text-ink-3">
                        {p.reason}
                        <br />
                        {when(p.grantedAt)}
                      </Cell>
                      <Cell className="text-right">
                        {p.status === "active" && mayManage && (
                          <Button size="sm" variant="ghost" onClick={() => setRevoking(p.personId)}>
                            Remove
                          </Button>
                        )}
                      </Cell>
                    </Row>
                  );
                })}
              </Table>
              {mayManage && (
                <AddMember
                  org={org}
                  workspace={workspace}
                  present={roster.people.filter((p) => p.status === "active").map((p) => p.personId)}
                  done={reload}
                  revision={revision}
                />
              )}
            </div>
          )}
        </Section>

        <Section title="Agents" meta="granted, effective now, and runs">
          {roster.agents === null ? (
            <Denied what="this Workspace's agents" />
          ) : roster.agents.length === 0 ? (
            <EmptyState title="No agent has access here">
              Sponsor one on the Organization's{" "}
              <a className="underline" href={orgHref({ view: "agents", org })}>
                Agents
              </a>{" "}
              page, then grant it actions here.
            </EmptyState>
          ) : (
            <ul className="flex flex-col gap-6">
              {roster.agents.map((a) => (
                <AgentCard
                  key={a.principal.id}
                  agent={a}
                  profiles={profiles}
                  me={me}
                  onEdit={() => setEditing(a)}
                  onRevokeGrant={() =>
                    ask({
                      title: `Revoke ${a.principal.displayName}'s grant here?`,
                      body: "It loses every action in this Workspace at once. Its grants in other Workspaces are untouched.",
                      verb: "Revoke grant",
                      label: `Revoked ${a.principal.displayName}'s grant`,
                      change: async () => source.revokeGrant(workspace, a.principal.id, await revision()),
                    })
                  }
                  onRevokeRun={(id) =>
                    ask({
                      title: "Revoke this run?",
                      body: "Its credential stops working at its next request. The agent itself and its grant stay.",
                      verb: "Revoke run",
                      label: "Run revoked",
                      change: async () => source.revokeExecution(id, await revision()),
                    })
                  }
                />
              ))}
            </ul>
          )}
        </Section>

        <Section title="Ceilings" meta="the most any member or agent may do here">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <dt className="text-small font-medium text-ink-2">Organization</dt>
              <dd>
                <ActionList actions={roster.ceilings.organization} empty="None set: agents can do nothing" />
              </dd>
            </div>
            <div className="flex flex-col gap-1.5">
              <dt className="text-small font-medium text-ink-2">This Workspace</dt>
              <dd>
                <ActionList actions={roster.ceilings.workspace} empty="None set: agents can do nothing" />
              </dd>
            </div>
          </dl>
        </Section>
      </div>

      {editing && <GrantEditor workspace={workspace} agent={editing} onClose={() => setEditing(null)} done={reload} revision={revision} />}
      <Confirm
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Remove from this Workspace?"
        verb="Remove"
        busy={busy}
        onConfirm={async () => {
          const person = revoking;
          if (!person) return;
          if (await run(`Removed ${personName(profiles, person)}`, async () => source.revokeWorkspaceMember(workspace, person, await revision())))
            setRevoking(null);
        }}
      >
        {revoking && personName(profiles, revoking)} loses access to this Workspace at once. Agents they sponsor lose what they could do here through them.
      </Confirm>
      <Confirm
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.title ?? ""}
        verb={confirm?.verb ?? ""}
        busy={busy}
        onConfirm={async () => {
          const c = confirm;
          if (c && (await run(c.label, c.change))) setConfirm(null);
        }}
      >
        {confirm?.body}
      </Confirm>
    </div>
  );
}

function AgentCard({
  agent: a,
  profiles,
  me,
  onEdit,
  onRevokeGrant,
  onRevokeRun,
}: {
  agent: RosterAgent;
  profiles: Profiles;
  me: string;
  onEdit: () => void;
  onRevokeGrant: () => void;
  onRevokeRun: (id: string) => void;
}) {
  const sponsor = a.principal.sponsor.kind === "organization" ? "the Organization" : personName(profiles, a.principal.sponsor.id, me);
  const expired = a.grant !== null && a.grant.expiresAt <= Date.now();
  const lost = (a.grant?.actions ?? []).filter((x) => !a.effective.includes(x));
  return (
    <li className="flex flex-col gap-3 border-t border-rule pt-4" aria-label={a.principal.displayName}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-title font-semibold text-ink">{a.principal.displayName}</h3>
          <span className="text-small text-ink-3">sponsored by {sponsor}</span>
          {a.principal.status !== "active" && <Tag tone="ink">{a.principal.status}</Tag>}
        </div>
        <div className="flex gap-2">
          {a.grantable && (
            <Button size="sm" onClick={onEdit}>
              {a.grant ? "Edit grant" : "Grant access"}
            </Button>
          )}
          {a.grant && a.may.revokeGrant && (
            <Button size="sm" variant="ghost" onClick={onRevokeGrant}>
              Revoke grant
            </Button>
          )}
        </div>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <dt className="text-small font-medium text-ink-2">
            Granted
            {a.grant && (
              <span className="font-normal text-ink-3">
                {" "}
                · {expired ? "expired" : "expires"} {when(a.grant.expiresAt)}
              </span>
            )}
          </dt>
          <dd>{a.grant ? <ActionList actions={a.grant.actions} strong={a.effective} /> : <span className="text-small text-ink-3">No grant here</span>}</dd>
        </div>
        <div className="flex flex-col gap-1.5">
          <dt className="text-small font-medium text-ink-2">Can do now</dt>
          <dd className="flex flex-col gap-1">
            <ActionList actions={a.effective} empty="Nothing" />
            {lost.length > 0 && (
              <p className="text-label text-ink-3">
                {expired
                  ? "The grant has expired."
                  : a.principal.status !== "active"
                    ? `The agent is ${a.principal.status}.`
                    : `${lost.map(actionLabel).join(", ")}: outside a ceiling or beyond what its sponsor may do here now.`}
              </p>
            )}
          </dd>
        </div>
      </dl>
      {a.executions.length > 0 && (
        <Table label={`Runs of ${a.principal.displayName}`} head={["Run", "Started by", "Started", "Last seen", "Status", ""]}>
          {a.executions.map((e) => (
            <Row key={e.id} muted={e.status !== "active"}>
              <Cell>
                <code className="text-small">{e.cli}</code> <span className="text-label text-ink-3">…{e.id.slice(-8)}</span>
              </Cell>
              <Cell className="text-small">{personName(profiles, e.ownerPersonId, me)}</Cell>
              <Cell className="text-small text-ink-3">{when(e.startedAt)}</Cell>
              <Cell className="text-small text-ink-3">{when(e.lastSeen)}</Cell>
              <Cell>
                <Tag tone={e.status === "active" ? "plain" : "quiet"}>{e.status}</Tag>
              </Cell>
              <Cell className="text-right">
                {e.status === "active" && a.may.revokeExecutions && (
                  <Button size="sm" variant="ghost" onClick={() => onRevokeRun(e.id)}>
                    Revoke
                  </Button>
                )}
              </Cell>
            </Row>
          ))}
        </Table>
      )}
    </li>
  );
}

function GrantEditor({
  workspace,
  agent,
  onClose,
  done,
  revision,
}: {
  workspace: string;
  agent: RosterAgent;
  onClose: () => void;
  done: () => void;
  revision: () => Promise<number>;
}) {
  const source = useOrgSource();
  const offered = agent.grantable ?? [];
  const [picked, setPicked] = useState<string[]>(() => (agent.grant?.actions ?? []).filter((a) => offered.includes(a)));
  const [days, setDays] = useState(7);
  const { busy, run } = useChange(done);
  const dropped = (agent.grant?.actions ?? []).filter((a) => !offered.includes(a));
  // A grant narrowed by a constraint stays at least as narrow: an edit never widens it unseen.
  const narrowed = agent.grant?.constraints.actions;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const label = `${agent.principal.displayName} granted ${picked.length} action${picked.length === 1 ? "" : "s"}`;
    const constraints = narrowed ? { actions: narrowed.filter((a) => picked.includes(a)) } : undefined;
    if (await run(label, async () => source.putGrant(workspace, agent.principal.id, picked, Date.now() + days * DAY, await revision(), constraints))) onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Grant {agent.principal.displayName} access</DialogTitle>
            <DialogDescription>
              Only actions you may grant are offered: each is inside both ceilings, something its sponsor may do here, and something you may do yourself.
            </DialogDescription>
          </DialogHeader>
          {offered.length === 0 ? (
            <p className="text-row text-ink-2">There is nothing you may grant it here now.</p>
          ) : (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="pb-1 text-small font-medium text-ink-2">Actions</legend>
              {offered.map((a) => (
                <label key={a} className="flex items-center gap-2 text-row text-ink">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--ink)]"
                    checked={picked.includes(a)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a] : p.filter((x) => x !== a)))}
                  />
                  {actionLabel(a)}
                  <code className="text-label text-ink-3">{a}</code>
                </label>
              ))}
            </fieldset>
          )}
          {narrowed && (
            <p className="text-small text-ink-3">
              A constraint narrows this grant to {narrowed.length ? narrowed.map(actionLabel).join(", ") : "nothing"}. It is kept: an action added here outside
              it stays inactive.
            </p>
          )}
          {dropped.length > 0 && (
            <p className="text-small text-ink-3">Saving drops {dropped.map(actionLabel).join(", ")}: no longer something you may grant here.</p>
          )}
          <Field label="Expires after" hint="A grant always expires; renew it before then.">
            {(id) => (
              <select id={id} className={FIELD} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[1, 7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} day{d === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={picked.length === 0}>
              Save grant
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddMember({
  org,
  workspace,
  present,
  done,
  revision,
}: {
  org: string;
  workspace: string;
  present: string[];
  done: () => void;
  revision: () => Promise<number>;
}) {
  const source = useOrgSource();
  const [members] = useLoad(() => source.members(org).catch(() => null), [source, org]);
  const [person, setPerson] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("contributor");
  const [reason, setReason] = useState("");
  const { busy, run } = useChange(done);
  if (members.state !== "ready" || members.value === null) return null;
  const candidates = members.value.items.filter((m) => m.status === "active" && !present.includes(m.personId));
  if (candidates.length === 0) return <p className="text-small text-ink-3">Every Organization member is already here. Invite more on the People page.</p>;
  const profiles = members.value.profiles;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (
      await run(`Added ${personName(profiles, person)} as ${role}`, async () =>
        source.setWorkspaceRole(workspace, person, role, reason.trim(), await revision()),
      )
    ) {
      setPerson("");
      setReason("");
    }
  };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-[var(--r)] border border-rule p-3 sm:grid-cols-[1fr_auto_1.5fr_auto] sm:items-end">
      <Field label="Add a member">
        {(id) => (
          <select id={id} className={FIELD} value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Choose a Person</option>
            {candidates.map((m) => (
              <option key={m.personId} value={m.personId}>
                {personName(profiles, m.personId)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="As">
        {(id) => (
          <select id={id} className={FIELD} value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
            {WORKSPACE_ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Why" hint="Kept in the audit log.">
        {(id) => (
          <input
            id={id}
            className={FIELD}
            value={reason}
            maxLength={200}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Joins the on-call rotation"
          />
        )}
      </Field>
      <Button type="submit" variant="primary" busy={busy} disabled={!person || !reason.trim()}>
        Add
      </Button>
    </form>
  );
}
