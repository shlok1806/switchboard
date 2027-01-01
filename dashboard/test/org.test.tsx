// @vitest-environment happy-dom
// The Organization area (M1 Package 4), used as each of the acceptance cast would: what each
// sees comes from the source (the Worker live, the demo here), denials are said rather than
// shown as empty lists, the grant editor offers only what the source says may be granted, and
// the live source sends every change with its revision and an idempotency key.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockOrgSource } from "@/org/mock";
import { OrgApp } from "@/org/OrgApp";
import { orgHref, parseOrg } from "@/org/router";
import { HttpOrgSource, OrgError, type Roster } from "@/org/source";

const A = "11111111-1111-4111-8111-111111111111";
const OPS = `${A}:ops`;

function open(hash: string, source = new MockOrgSource()) {
  window.location.hash = hash;
  render(<OrgApp source={source} />);
  return source;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.location.hash = "";
});

describe("Organization routes", () => {
  it("round-trip every page, ids with a colon included", () => {
    for (const route of [
      { view: "orgs" },
      { view: "org", org: A },
      { view: "people", org: A },
      { view: "agents", org: A },
      { view: "audit", org: A },
      { view: "workspace", org: A, workspace: OPS },
    ] as const)
      expect(parseOrg(orgHref(route))).toEqual(route);
  });

  it("name anything else missing rather than guessing", () => {
    expect(parseOrg(`#/org/${A}/nope`).view).toBe("missing");
    expect(parseOrg(`#/org/${A}/people/extra`).view).toBe("missing");
    expect(parseOrg(`#/org/${A}/w`).view).toBe("missing");
    expect(parseOrg("#/org/%E0%A4%A").view).toBe("missing");
  });
});

describe("the Workspace page", () => {
  it("shows a manager the people, what each may do, and the agent's grant and effective actions", async () => {
    open(`#/org/${A}/w/${encodeURIComponent(OPS)}`);
    const people = await screen.findByRole("table", { name: "Workspace members" });
    expect(within(people).getByText("@bob")).toBeTruthy();
    const agent = screen.getByRole("listitem", { name: "ops-helper" });
    expect(within(agent).getByText("Can do now")).toBeTruthy();
    expect(within(agent).getByRole("button", { name: "Edit grant" })).toBeTruthy();
  });

  it("says a contributor may not see the members, and offers them no grant change", async () => {
    open(`#/org/${A}/w/${encodeURIComponent(OPS)}`, new MockOrgSource("bob"));
    expect(await screen.findByText("You can't see who is in this Workspace")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Workspace members" })).toBeNull();
    const agent = screen.getByRole("listitem", { name: "ops-helper" });
    expect(within(agent).queryByRole("button", { name: /grant/i })).toBeNull();
  });

  it("does not reveal a private Workspace to a nonmember", async () => {
    open(`#/org/${A}/w/${encodeURIComponent(`${A}:fin`)}`, new MockOrgSource("bob"));
    expect(await screen.findByText("No such Workspace")).toBeTruthy();
    expect(screen.queryByText("Finance")).toBeNull();
  });

  it("offers only the grantable actions, and saves exactly the ones picked", async () => {
    const source = open(`#/org/${A}/w/${encodeURIComponent(OPS)}`);
    const put = vi.spyOn(source, "putGrant");
    const agent = await screen.findByRole("listitem", { name: "ops-helper" });
    fireEvent.click(within(agent).getByRole("button", { name: "Edit grant" }));
    const dialog = await screen.findByRole("dialog");
    const offered = within(dialog)
      .getAllByRole("checkbox")
      .map((c) => c.closest("label")?.querySelector("code")?.textContent);
    const { roster } = await source.roster(OPS);
    expect(offered).toEqual(roster.agents?.find((a) => a.principal.displayName === "ops-helper")?.grantable);
    expect(offered).not.toContain("workspace.member.manage");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Update Tasks/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save grant" }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    const [workspace, , actions, expiresAt, revision] = put.mock.calls[0] ?? [];
    expect(workspace).toBe(OPS);
    expect([...(actions ?? [])].sort()).toEqual(["channel.update.write", "task.claim", "task.read", "task.update"]);
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(revision).toBe((await source.organization(A)).policyRevision - 1);
  });

  it("refuses a change made from a page that has gone stale, and redraws it", async () => {
    const source = open(`#/org/${A}/w/${encodeURIComponent(OPS)}`);
    const people = await screen.findByRole("table", { name: "Workspace members" });
    // Someone else changes the Organization after the page was drawn.
    await source.invite(A, "1009", "member");
    const roster = vi.spyOn(source, "roster");
    const bob = within(people).getByText("@bob").closest("tr") as HTMLElement;
    fireEvent.click(within(bob).getByRole("button", { name: "Remove" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(roster).toHaveBeenCalled());
    const { roster: now } = await source.roster(OPS);
    expect(now.people?.find((p) => p.personId === "p-bob")?.status).toBe("active");
  });
});

// O1 (B4a-4a part 3, build 4): the Channel's name is a link only for who may read the Channel (OD-37).
describe("the Channel's name on the Workspace page", () => {
  const WEB = `${A}:web`;

  /** Opens the Workspace bound to `org-a/website` as Alice, with `change` made to what the Worker answers. */
  async function openWebsite(change: (roster: Roster) => void = () => {}, source = new MockOrgSource()) {
    const roster = source.roster.bind(source);
    vi.spyOn(source, "roster").mockImplementation(async (id) => {
      const answer = structuredClone(await roster(id));
      change(answer.roster);
      return answer;
    });
    open(`#/org/${A}/w/${encodeURIComponent(WEB)}`, source);
    await screen.findByRole("heading", { name: "Website" });
    return source;
  }
  const facts = () => screen.getByRole("heading", { name: "Website" }).parentElement?.querySelector("p")?.textContent;

  it("is a link for a reader of the Channel, and keeps which Workspace it belongs to under the Channel's own key", async () => {
    await openWebsite((roster) => {
      roster.workspace.channel = "Org-A/Website";
    });
    expect(screen.getByRole("link", { name: "Org-A/Website" }).getAttribute("href")).toBe("/org-a/website");
    expect(facts()).toMatch(/^GitHub Channel Org-A\/Website · policy revision \d+$/);
    expect({ ...sessionStorage }).toEqual({ "switchboard.workspace:org-a/website": WEB });
  });

  const expectPlain = (name: string) => {
    expect(screen.queryByRole("link", { name })).toBeNull();
    expect(facts()).toMatch(/^GitHub Channel \S+ · policy revision \d+$/);
    expect(facts()).toContain(`GitHub Channel ${name} ·`);
    expect({ ...sessionStorage }).toEqual({});
  };

  it("is plain text for an Organization admin outside the Workspace", async () => {
    const source = new MockOrgSource();
    await source.revokeWorkspaceMember(WEB, "p-alice", (await source.organization(A)).policyRevision);
    await openWebsite(undefined, source);
    const { roster } = await source.roster(WEB);
    expect(roster.you).toMatchObject({ organizationRole: "admin", actions: [] });
    expectPlain("org-a/website");
  });

  it("is plain text without channel.history.read, whatever else the reader may do", async () => {
    await openWebsite((roster) => {
      roster.you.actions = roster.you.actions.filter((action) => action !== "channel.history.read");
      expect(roster.you.actions).toContain("workspace.manage");
    });
    expectPlain("org-a/website");
  });

  it("is plain text when it is not the name of a Channel", async () => {
    await openWebsite((roster) => {
      roster.workspace.channel = "org-a/..";
      expect(roster.you.actions).toContain("channel.history.read");
    });
    expectPlain("org-a/..");
  });
});

describe("revocation and constraints, as the Worker decides them", () => {
  it("offers a contributor no Revoke on runs of an agent they do not manage", async () => {
    open(`#/org/${A}/w/${encodeURIComponent(OPS)}`, new MockOrgSource("bob"));
    const agent = await screen.findByRole("listitem", { name: "ops-helper" });
    expect(within(agent).getByRole("table", { name: "Runs of ops-helper" })).toBeTruthy();
    expect(within(agent).queryByRole("button", { name: "Revoke" })).toBeNull();
  });

  it("keeps a grant's constraint when its grant is edited, so an edit never widens it", async () => {
    const source = open(`#/org/${A}/w/${encodeURIComponent(`${A}:fin`)}`);
    const put = vi.spyOn(source, "putGrant");
    const agent = await screen.findByRole("listitem", { name: "ledger-reviewer" });
    fireEvent.click(within(agent).getByRole("button", { name: "Edit grant" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/A constraint narrows this grant/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save grant" }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    expect(put.mock.calls[0]?.[5]).toEqual({ actions: ["task.read"] });
    const { roster } = await source.roster(`${A}:fin`);
    expect(roster.agents?.find((a) => a.principal.displayName === "ledger-reviewer")?.effective).toEqual(["task.read"]);
  });
});

// O2 (B4a-4a part 3, build 4): OD-11 hides what an agent wrote once it is revoked for good.
describe("the dialog before an agent is revoked for good", () => {
  const TODAY = "Its grants stop working everywhere and it can never be enabled again. Running executions are refused at their next request.";
  const UPDATES = "All its Updates then disappear for everyone, in every Workspace.";
  const QUOTE = "A GitHub comment that already quotes one keeps the quote until that comment is next edited.";

  async function ask(verb: string) {
    open(`#/org/${A}/agents`);
    const row = (await screen.findByText("ops-helper")).closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: verb }));
    return screen.findByRole("dialog");
  }

  it("says that its Updates disappear, and what becomes of a quote on GitHub", async () => {
    const dialog = await ask("Revoke");
    expect(within(dialog).getByRole("button", { name: "Revoke for good" })).toBeTruthy();
    expect(dialog.querySelector("[data-slot=dialog-description]")?.textContent).toBe(`${TODAY} ${UPDATES} ${QUOTE}`);
  });

  it("says neither when the agent is only disabled, which hides nothing", async () => {
    const dialog = await ask("Disable");
    expect(dialog.textContent).toContain("Its grants stop working until it is enabled again.");
    expect(dialog.textContent).not.toContain("Updates");
    expect(dialog.textContent).not.toContain("GitHub comment");
  });
});

describe("the Organization pages", () => {
  it("say an Organization you are not in does not exist, without its tabs", async () => {
    open(`#/org/${A}`, new MockOrgSource("dave"));
    expect(await screen.findByText("No such Organization")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Organization" })).toBeNull();
  });

  it("keep the audit log from a member, and show it to an admin with denials", async () => {
    open(`#/org/${A}/audit`, new MockOrgSource("bob"));
    expect(await screen.findByText("You can't see the audit log")).toBeTruthy();
    cleanup();
    open(`#/org/${A}/audit`);
    const table = await screen.findByRole("table", { name: "Audit records" });
    expect(within(table).getAllByText("Denied").length).toBeGreaterThan(0);
    expect(within(table).getByText(/@carol/)).toBeTruthy();
  });

  const auditTable = () => screen.findByRole("table", { name: "Audit records" });
  const auditRows = async () =>
    within(await auditTable())
      .getAllByRole("row")
      .slice(1);
  const choose = (group: string, name: string) => fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));

  it("open the audit log on decisions, newest first, with no routine record among them", async () => {
    const source = open(`#/org/${A}/audit`);
    const { items } = await source.audit(A, "decisions");
    const rows = await auditRows();
    expect(rows).toHaveLength(items.length);
    const times = rows.map((row) => Date.parse(row.querySelector("time")?.dateTime ?? ""));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(within(await auditTable()).queryByText("frame.hook")).toBeNull();
    // Far more routine records are newer than the oldest decision, and none push it out.
    expect((await source.audit(A, "all")).items.some((r) => r.action === "organization.create")).toBe(false);
    expect(within(await auditTable()).getByText("organization.create")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
    expect(screen.queryByText(/oldest/)).toBeNull();
  });

  it("show routine records in their own tab, and older ones when asked", async () => {
    open(`#/org/${A}/audit`);
    await auditTable();
    choose("Records", "Routine");
    await waitFor(async () => expect(await auditRows()).toHaveLength(100));
    expect(within(await auditTable()).queryByText("Denied")).toBeNull();
    expect(screen.queryByRole("group", { name: "Decision" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    await waitFor(async () => expect(await auditRows()).toHaveLength(130));
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();

    // Another view starts over.
    choose("Records", "All");
    await waitFor(async () => expect(await auditRows()).toHaveLength(100));
    choose("Records", "Decisions");
    await waitFor(async () => expect((await auditRows()).length).toBeLessThan(20));
    choose("Decision", "Denied");
    for (const row of await auditRows()) expect(within(row).getByText("Denied")).toBeTruthy();
  });

  it("keep what is shown when older records fail to load, and can start again", async () => {
    const source = open(`#/org/${A}/audit`);
    await auditTable();
    choose("Records", "Routine");
    await waitFor(async () => expect(await auditRows()).toHaveLength(100));
    const audit = vi.spyOn(source, "audit").mockRejectedValueOnce(new OrgError(400, "invalid_cursor"));
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    const alert = await screen.findByRole("alert");
    expect(await auditRows()).toHaveLength(100);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(audit.mock.calls.map((call) => call.slice(1))).toEqual([["routine", "100"], ["routine"]]);
    fireEvent.click(await screen.findByRole("button", { name: "Load older" }));
    await waitFor(async () => expect(await auditRows()).toHaveLength(130));
  });

  it("drop an older page that arrives after the view changed", async () => {
    const source = open(`#/org/${A}/audit`);
    await auditTable();
    choose("Records", "Routine");
    await waitFor(async () => expect(await auditRows()).toHaveLength(100));
    const late = await source.audit(A, "routine", "100");
    let answer = (_: typeof late) => {};
    vi.spyOn(source, "audit").mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    choose("Records", "Decisions");
    await waitFor(async () => expect((await auditRows()).length).toBeLessThan(20));
    answer(late);
    await new Promise((r) => setTimeout(r, 20));
    expect(within(await auditTable()).queryByText("frame.hook")).toBeNull();
  });

  it("ask to sign in when there is no native session", async () => {
    const source = new HttpOrgSource();
    vi.spyOn(source, "organizations").mockRejectedValue(new OrgError(401, "unauthenticated"));
    open("#/org", source as never);
    expect(await screen.findByRole("button", { name: "Sign in with GitHub" })).toBeTruthy();
  });
});

describe("the live source", () => {
  it("asks for one view of the audit log, and for older records by cursor", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ items: [], cursor: null, policyRevision: 1 })));
    const source = new HttpOrgSource();
    await source.audit(A, "decisions");
    await source.audit(A, "routine", "a+b/c=");
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `/api/m1/organizations/${A}/audit?view=decisions`,
      `/api/m1/organizations/${A}/audit?view=routine&cursor=a%2Bb%2Fc%3D`,
    ]);
  });

  it("sends a change with its revision and an idempotency key, and reads a refusal's reason", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: { reason: "delegation_denied" } }), { status: 403 }));
    const source = new HttpOrgSource();
    const refused = await source.putGrant(OPS, "p1", ["task.read"], 5, 12).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(OrgError);
    expect((refused as OrgError).message).toMatch(/can't grant an action you don't have/);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`/api/m1/workspaces/${encodeURIComponent(OPS)}/grants/p1`);
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers["If-Match"]).toBe("12");
    expect(headers["Idempotency-Key"]).toBeTruthy();
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ actions: ["task.read"], expiresAt: 5 });
  });
});
