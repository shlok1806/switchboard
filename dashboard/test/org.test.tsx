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
import { HttpOrgSource, OrgError } from "@/org/source";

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

  it("ask to sign in when there is no native session", async () => {
    const source = new HttpOrgSource();
    vi.spyOn(source, "organizations").mockRejectedValue(new OrgError(401, "unauthenticated"));
    open("#/org", source as never);
    expect(await screen.findByRole("button", { name: "Sign in with GitHub" })).toBeTruthy();
  });
});

describe("the live source", () => {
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
