// @vitest-environment happy-dom
// A linked Channel in the Dashboard: whom the page names (only whom the Workspace page names to
// the same reader), how it connects again, how it notices that access is gone and forgets
// everything, and how it reads again what the stream says nothing about. The Channel here
// answers as the Worker does: a Person by ID, an encrypted cursor, `resource_denied` for a
// refusal. Time is fake and the random delays are fixed, so nothing here waits.

import type { Agent, AgentId, ChannelEvent, Task } from "@shared/index";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { CommandPalette } from "@/components/domain/palette";
import { openStartAgent, StartAgentSheet } from "@/components/domain/start-agent";
import { TakeoverAction } from "@/components/domain/takeover";
import { TopBar } from "@/components/shell/nav";
import { useEventDetail, useEventsById, useScopedHistory } from "@/data/history";
import { HttpChannelSource } from "@/data/http";
import { ChannelProvider, ChannelStore } from "@/data/store";
import { href } from "@/lib/router";
import { ActivityView } from "@/views/ActivityView";
import { AgentDetail } from "@/views/AgentDetail";
import { AgentsView } from "@/views/AgentsView";
import { NowView } from "@/views/NowView";
import { TaskDetail } from "@/views/TaskDetail";
import { TasksView } from "@/views/TasksView";

const REPO = "acme/app";
const BASE = "http://channel.test/r/acme/app";
const KEY = `switchboard.workspace:${REPO}`;
const AT = "2026-10-15T10:00:00.000Z";

// The reader is Alice.
const ALICE = "1a2b3c4d-0000-4000-8000-000000000001";
const BOB = "5e6f7a8b-0000-4000-8000-000000000002";
const CAROL = "9c0d1e2f-0000-4000-8000-000000000003";
const DAVE = "aabbccdd-0000-4000-8000-000000000004";
const ERIN = "eeff0011-0000-4000-8000-000000000005";
const MINE = "alice-dev/claude/aaaa" as AgentId;
const BOBS = "bob/codex/bbbb" as AgentId;

const everyone = () => ({
  [ALICE]: { githubId: "1", login: "Alice-Dev" },
  [BOB]: { githubId: "2", login: "bob" },
  [CAROL]: { githubId: "3", login: "carol" },
});
/** What the Workspace page gives a viewer: nobody but themselves. */
const onlyMe = () => ({ [ALICE]: { githubId: "1", login: "Alice-Dev" } });

const agentOf = (id: AgentId, ownerPersonId: string, presence = "live") => ({
  id,
  principalId: `principal-${id}`,
  executionId: `execution-${id}`,
  ownerPersonId,
  cli: id.includes("codex") ? "codex" : "claude-code",
  presence,
  startedAt: AT,
  lastSeenAt: AT,
});
type Row = { id: string; seq: number; at: string; type: "update"; actor: object; payload: { text: string }; task?: number };
const update = (seq: number, by: string, extra: Partial<Row> = {}): Row => ({
  id: `e${seq}`,
  seq,
  at: AT,
  type: "update",
  actor: by.includes("/") ? { kind: "agent", agentId: by } : { kind: "person", personId: by },
  payload: { text: `text ${seq}` },
  ...extra,
});
const taskOf = (number: number, extra: Partial<Task> = {}) =>
  ({
    number,
    title: `Task ${number}`,
    description: "",
    labels: [],
    blockedBy: [],
    subtasks: [],
    subtasksDone: 0,
    steps: [],
    stepsDone: 0,
    url: `https://github.com/acme/app/issues/${number}`,
    status: "open",
    updatedAt: AT,
    ...extra,
  }) as Task;
const heldBy = (number: number, holder: object, stale = false) =>
  taskOf(number, { status: "claimed", claim: { task: number, holder, claimedAt: AT, stale } as Task["claim"] });

/** The browser's WebSocket, as the stream uses it. */
class Socket {
  static all: Socket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  readonly url: URL;
  constructor(url: string | URL) {
    this.url = new URL(String(url));
    Socket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.();
  }
  /** Ends from the Channel's side; before it opened, the browser says 1006. */
  end(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}
const socket = () => Socket.all.at(-1) as Socket;

interface Reply {
  status: number;
  body: unknown;
}
const denied: Reply = { status: 404, body: { ok: false, reason: "resource_denied" } };

/** The Worker, as far as one Channel's page asks it. */
class Channel {
  requests: { method: string; path: string; body?: unknown }[] = [];
  person: object = { personId: ALICE };
  profiles: Record<string, { githubId: string; login: string }> = everyone();
  agents: object[] = [agentOf(MINE, ALICE), agentOf(BOBS, BOB)];
  /** Agents that are in no list any more, and still have a page. */
  past: object[] = [];
  tasks: Task[] = [];
  events: Row[] = [];
  hosts: object[] = [];
  organizations = ["org-1"];
  workspaces: Record<string, { id: string; channel?: string }[]> = {
    "org-1": [
      { id: "ws-other", channel: "acme/other" },
      { id: "ws-1", channel: "Acme/App" },
    ],
  };
  /** What some requests answer instead: a status, or 0 for no answer at all. */
  instead: { match: RegExp; status: number; times: number }[] = [];
  private held: { match: RegExp; release: (() => void)[] }[] = [];

  fail(match: RegExp, status: number, times = Number.POSITIVE_INFINITY) {
    this.instead.unshift({ match, status, times });
  }
  recover() {
    this.instead = [];
  }
  /** Holds back the answers to these requests, as they were when asked, until `release`. After `enough`, no further ones. */
  hold(match: RegExp) {
    const held = { match, release: [] as (() => void)[] };
    this.held.push(held);
    const enough = () => {
      this.held = this.held.filter((h) => h !== held);
    };
    const release = () => {
      enough();
      return act(async () => {
        for (const answer of held.release) answer();
        await vi.advanceTimersByTimeAsync(0);
      });
    };
    return Object.assign(release, { enough });
  }
  asked(match: RegExp): string[] {
    return this.requests.map((r) => `${r.method} ${r.path}`).filter((r) => match.test(r));
  }

  fetch = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://channel.test");
    const path = url.pathname.replace("/r/acme/app", "") + url.search;
    const method = init?.method ?? "GET";
    this.requests.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const other = this.instead.find((i) => i.times > 0 && i.match.test(path));
    if (other) other.times -= 1;
    const reply: Reply = !other
      ? this.answer(url, path, method)
      : other.status === 404
        ? denied
        : { status: other.status, body: { ok: false, reason: "other" } };
    const text = JSON.stringify(reply.body);
    const held = this.held.find((h) => h.match.test(path));
    if (held) await new Promise<void>((resolve) => held.release.push(resolve));
    if (reply.status === 0) throw new TypeError("Failed to fetch");
    return { status: reply.status, ok: reply.status < 400, json: async () => JSON.parse(text) } as Response;
  };

  private answer(url: URL, path: string, method: string): Reply {
    const q = url.searchParams;
    if (path === "/api/join") return { status: 200, body: { ok: true, person: this.person } };
    if (path === "/api/agents") return { status: 200, body: { agents: this.agents } };
    // Every member, to a manager and to a viewer alike: the page must not ask for them.
    if (path === "/api/persons")
      return {
        status: 200,
        body: { persons: ["alice-dev", "bob", "carol", "dave", "erin"].map((name) => ({ name, timeZone: "Asia/Kolkata", joinedAt: AT })) },
      };
    if (path === "/api/tasks") return { status: 200, body: { tasks: this.tasks } };
    if (path === "/api/relay") return { status: 200, body: { relay: { interruptThreshold: 0.6 } } };
    if (path === "/api/hosts") return { status: 200, body: { hosts: this.hosts, cap: 0, running: 0 } };
    if (path.startsWith("/api/events")) return { status: 200, body: this.history(q) };
    if (path.endsWith("/summary")) {
      const agent = [...this.agents, ...this.past].find((a) => path.includes(encodeURIComponent((a as Agent).id)));
      return agent ? { status: 200, body: { agent } } : denied;
    }
    if (method === "POST") return { status: 200, body: { ok: true } };
    if (path.startsWith("/api/m1/organizations")) {
      const [, id] = /^\/api\/m1\/organizations\/([^/]+)\/workspaces/.exec(url.pathname) ?? [];
      const all: { id: string }[] = id === undefined ? this.organizations.map((o) => ({ id: o })) : (this.workspaces[id] ?? []);
      // One item a page, so every list is followed.
      const at = Number(q.get("cursor") ?? 0);
      return { status: 200, body: { items: all.slice(at, at + 1), cursor: at + 1 < all.length ? String(at + 1) : null } };
    }
    const [, workspace] = /^\/api\/m1\/workspaces\/([^/]+)\/roster$/.exec(url.pathname) ?? [];
    const found = Object.values(this.workspaces)
      .flat()
      .find((w) => w.id === workspace);
    if (!found) return denied;
    return {
      status: 200,
      body: { value: { workspace: found, you: { personId: ALICE, actions: [] }, people: null, agents: null }, profiles: this.profiles, policyRevision: 1 },
    };
  }

  private history(q: URLSearchParams) {
    if (q.has("ids")) return { events: this.events.filter((e) => q.get("ids")?.split(",").includes(e.id)), cursor: 1 };
    if (q.get("type") === "wake") return { events: [], cursor: 1 };
    const before = Number(q.get("before") ?? Number.POSITIVE_INFINITY);
    const agent = q.get("agent");
    const task = q.get("task");
    const rows = this.events.filter(
      (e) => e.seq < before && (agent === null || (e.actor as { agentId?: string }).agentId === agent) && (task === null || String(e.task) === task),
    );
    return { events: rows.slice(-Number(q.get("tail"))), cursor: "sealed.AbC-123", unavailable: [{ reason: "managed_local_history_unavailable" }] };
  }
}

let channel: Channel;
let stops: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-10-15T12:00:00.000Z") });
  // Halfway: 750 ms after 4403, 4.5 s until the lists are read again.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  Socket.all = [];
  stops = [];
  channel = new Channel();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", channel.fetch);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  sessionStorage.clear();
  localStorage.clear();
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  for (const stop of stops) stop();
  sessionStorage.clear();
  localStorage.clear();
  window.location.hash = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const live = (message: unknown) => act(async () => socket().receive(message));

async function joined(): Promise<HttpChannelSource> {
  const result = await HttpChannelSource.join(BASE, REPO);
  if (!result.ok) throw new Error(result.reason);
  return result.source;
}

/** The store of a page that was opened, with its stream open unless `connect` is false. */
async function open(connect = true): Promise<ChannelStore> {
  const store = new ChannelStore(await joined());
  stops.push(store.start());
  // It runs already, so a page that is rendered with it only reads it.
  store.start = () => () => {};
  await pass(0);
  if (connect) await act(async () => socket().open());
  return store;
}

const around =
  (store: ChannelStore) =>
  ({ children }: { children: ReactNode }) => <ChannelProvider store={store}>{children}</ChannelProvider>;
const page = (store: ChannelStore, view: ReactNode) => render(view, { wrapper: around(store) });

const authors = (store: ChannelStore) => store.get().events.map((e) => (e.actor as { person: string }).person);
const ids = (events: ChannelEvent[]) => events.map((e) => e.id);
const owners = (store: ChannelStore) => Object.fromEntries(store.get().agents.map((a) => [a.id, a.person]));
const text = () => document.body.textContent ?? "";
/** The stream drops, and connects again at once after a policy change. */
async function reconnect() {
  await act(async () => socket().end(4403));
  await pass(750);
  await act(async () => socket().open());
}
/** A connection, and the time by which everything has been read again after it. */
async function refreshAll() {
  await reconnect();
  await pass(15_000);
}

describe("names on a linked Channel", () => {
  const seed = () => {
    channel.events = [update(1, ALICE, { task: 14 }), update(2, BOB, { task: 14 }), update(3, DAVE), update(4, BOBS)];
    channel.tasks = [heldBy(14, { kind: "person", person: "bob" })];
  };

  it.each([
    ["a manager", everyone(), "bob", "carol"],
    ["a viewer", onlyMe(), "Person 5e6f7a8b", "Person 9c0d1e2f"],
  ])("names for %s whom the Workspace page names, in a load and live", async (_who, profiles, bob, carol) => {
    channel.profiles = profiles as typeof channel.profiles;
    seed();
    const store = await open();
    expect(authors(store).slice(0, 3)).toEqual(["alice-dev", bob, "Person aabbccdd"]);
    expect(owners(store)).toEqual({ [MINE]: "alice-dev", [BOBS]: bob });
    await live({ type: "event", event: update(5, CAROL) });
    await live({ type: "agent", agent: agentOf("carol/claude/cccc" as AgentId, CAROL) });
    expect(authors(store).at(-1)).toBe(carol);
    expect(owners(store)["carol/claude/cccc" as AgentId]).toBe(carol);

    for (const view of [<ActivityView key="a" />, <NowView key="n" />, <TaskDetail key="t" number={14} />]) {
      const { unmount } = page(store, view);
      await pass(0);
      expect(text()).not.toContain("undefined");
      unmount();
    }
    page(store, <ActivityView />);
    expect(within(screen.getByRole("region", { name: "Events" })).getAllByText(bob).length).toBeGreaterThan(0);
  });

  it("shows a Claim's login as the Channel gave it, and names nobody else by it", async () => {
    channel.profiles = onlyMe();
    seed();
    const store = await open();
    expect(store.get().tasks[0]?.claim?.holder).toEqual({ kind: "person", person: "bob" });
    expect(authors(store)[1]).toBe("Person 5e6f7a8b");
    expect(owners(store)[BOBS]).toBe("Person 5e6f7a8b");
  });

  it("lets nobody else look like the reader", async () => {
    channel.profiles = { ...everyone(), [BOB]: { githubId: "2", login: "alice-dev" } };
    seed();
    const store = await open();
    expect(authors(store).slice(0, 2)).toEqual(["alice-dev", "Person 5e6f7a8b"]);
    expect(owners(store)[BOBS]).toBe("Person 5e6f7a8b");
  });

  it.each([
    ["with names", 200, "alice-dev"],
    ["without names", 404, "Person 1a2b3c4d"],
  ])("marks only my own agents as mine, %s", async (_when, status, me) => {
    if (status !== 200) channel.fail(/\/api\/m1\//, status);
    const store = await open();
    page(store, <AgentsView />);
    await pass(0);
    expect(owners(store)[MINE]).toBe(me);
    expect(screen.getByRole("button", { name: /^Mine/ }).textContent).toBe("Mine1");
    fireEvent.click(screen.getByRole("button", { name: /^Mine/ }));
    expect(text()).toContain("aaaa");
    expect(text()).not.toContain("bbbb");
  });

  it("lists nobody but the reader, with no time or place for another Person", async () => {
    channel.profiles = { ...everyone(), [DAVE]: { githubId: "4", login: "dave" }, [ERIN]: { githubId: "5", login: "erin" } };
    channel.events = [update(1, BOB), update(2, BOBS)];
    const store = await open();
    expect(store.get().snapshot?.persons.map((p) => p.name)).toEqual(["alice-dev"]);
    expect(channel.asked(/persons/)).toEqual([]);

    const bar = page(store, <TopBar route={{ view: "now" }} repo={REPO} onSearch={() => {}} />);
    expect(screen.queryByRole("list", { name: "People and their local time" })).toBeNull();
    bar.unmount();
    for (const view of [<NowView key="n" />, <AgentsView key="a" />]) {
      const { unmount } = page(store, view);
      await pass(0);
      const line = screen.getAllByText("bob").map((el) => el.parentElement?.textContent ?? "");
      expect(line).toContain("bob1 Agent");
      unmount();
    }
    page(store, <ActivityView />);
    const filter = screen.getByRole("combobox", { name: "Filter by Person" });
    expect(
      within(filter)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Any Person", "alice-dev", "bob"]);
  });

  it("replaces the names it had, also on rows whose own read failed, and ends a filter by a name that is gone", async () => {
    channel.events = [update(1, BOB, { task: 14 }), update(2, CAROL, { task: 14 }), update(3, ALICE)];
    channel.tasks = [heldBy(14, { kind: "agent", agentId: BOBS })];
    const store = await open();
    const all = () => true;
    const own = renderHook(() => useScopedHistory({ task: 14 }, all), { wrapper: around(store) });
    const one = renderHook(() => useEventDetail("e1"), { wrapper: around(store) });
    page(store, <ActivityView />);
    page(store, <TasksView />);
    await pass(0);
    const [activity, board] = screen.getAllByRole("combobox", { name: "Filter by Person" }) as HTMLSelectElement[];
    fireEvent.change(activity!, { target: { value: "bob" } });
    fireEvent.change(board!, { target: { value: "bob" } });
    expect(activity!.value).toBe("bob");
    expect(within(screen.getByRole("region", { name: "Events" })).queryByText("text 2")).toBeNull();

    // Carol has a new login, and the reader no longer sees who Bob is.
    channel.profiles = { [ALICE]: everyone()[ALICE]!, [CAROL]: { githubId: "3", login: "carol-new" } };
    channel.fail(/api\/events/, 503);
    await refreshAll();
    expect(authors(store)).toEqual(["Person 5e6f7a8b", "carol-new", "alice-dev"]);
    expect(owners(store)[BOBS]).toBe("Person 5e6f7a8b");
    expect(own.result.current.events.map((e) => (e.actor as { person: string }).person)).toContain("carol-new");
    expect(own.result.current.events.map((e) => (e.actor as { person: string }).person)).not.toContain("bob");
    expect(one.result.current.event?.actor).toHaveProperty("person", "Person 5e6f7a8b");
    expect([activity!.value, board!.value]).toEqual(["", ""]);
    expect([/No Event matches/, /No Task matches/].map((said) => screen.queryByText(said))).toEqual([null, null]);
    expect(within(screen.getByRole("region", { name: "Events" })).queryByText("text 2")).not.toBeNull();
    expect(text()).not.toContain("carol ");
  });

  it("names rows only a view holds, read by ID or as an older page, by the newest names", async () => {
    channel.events = Array.from({ length: 1002 }, (_, i) => update(i + 1, BOB, i === 0 ? { task: 14 } : {}));
    const store = await open();
    const every = () => true;
    const own = renderHook(() => useScopedHistory({ task: 14 }, every), { wrapper: around(store) });
    const byId = renderHook(() => useEventsById(OLD), { wrapper: around(store) });
    const detail = renderHook(() => useEventDetail("e2"), { wrapper: around(store) });
    await pass(0);
    const seen = () =>
      [byId.result.current.get("e1"), detail.result.current.event, own.result.current.events[0]].map(
        (e) => (e?.actor as { person?: string } | undefined)?.person,
      );
    expect(own.result.current.events[0]?.id).toBe("e1");
    expect(seen()).toEqual(["bob", "bob", "bob"]);
    channel.profiles = onlyMe();
    channel.fail(/api\/events/, 503);
    await refreshAll();
    expect(seen()).toEqual(["Person 5e6f7a8b", "Person 5e6f7a8b", "Person 5e6f7a8b"]);
    channel.recover();
    await act(() => store.loadOlder());
    expect(new Set(authors(store))).toEqual(new Set(["Person 5e6f7a8b"]));
    expect(store.get().events).toHaveLength(1002);
  });

  it("names the owner of an Agent that left the list, on its own page, by the newest names", async () => {
    channel.past = [agentOf("bob/codex/9999" as AgentId, BOB, "gone")];
    const store = await open();
    page(store, <AgentDetail id="bob/codex/9999" />);
    await pass(0);
    expect(text()).toContain("bob's Codex");
    channel.profiles = onlyMe();
    await refreshAll();
    expect(text()).toContain("Person 5e6f7a8b's Codex");
    expect(text()).not.toContain("bob's Codex");
  });

  it("ends in short IDs when a reload is refused the names, and keeps them when it gets no answer", async () => {
    channel.events = [update(1, BOB)];
    const store = await open();
    channel.fail(/roster/, 503);
    await live({ type: "reload" });
    await pass(0);
    expect(store.get().loads).toBe(2);
    expect(authors(store)).toEqual(["bob"]);
    channel.recover();
    channel.fail(/roster/, 404);
    await act(async () => socket().open());
    await live({ type: "reload" });
    await pass(0);
    expect(store.get().loads).toBe(3);
    expect(authors(store)).toEqual(["Person 5e6f7a8b"]);
    expect(store.get().myLogin).toBeNull();
  });

  it("asks once for a Person it does not know, and at most every 30 s", async () => {
    channel.profiles = onlyMe();
    channel.events = [update(1, BOB)];
    const store = await open();
    const reads = () => channel.asked(/roster/).length;
    expect(reads()).toBe(1);
    // Bob had no name in the answer just read: his next Event asks nothing.
    await live({ type: "event", event: update(2, BOB) });
    await pass(0);
    expect(reads()).toBe(1);

    channel.profiles = everyone();
    await live({ type: "event", event: update(3, CAROL) });
    expect(authors(store).at(-1)).toBe("Person 9c0d1e2f");
    await pass(0);
    expect(reads()).toBe(2);
    expect(authors(store)).toEqual(["bob", "bob", "carol"]);

    await live({ type: "event", event: update(4, DAVE) });
    await live({ type: "agent", agent: agentOf("erin/claude/eeee" as AgentId, ERIN) });
    await live({ type: "event", event: update(5, DAVE) });
    await pass(29_900);
    // The full refresh of the first connection read them once meanwhile.
    expect(reads()).toBe(3);
    await pass(200);
    expect(reads()).toBe(4);
    await pass(60_000);
    expect(reads()).toBe(4);
  });

  it("draws the page without names that are slow, and puts them in when they come", async () => {
    channel.events = [update(1, BOB)];
    const release = channel.hold(/roster/);
    const store = await open(false);
    expect(store.get().status).toBe("loading");
    await pass(1500);
    expect(store.get().status).toBe("ready");
    expect(authors(store)).toEqual(["Person 5e6f7a8b"]);
    await release();
    await pass(1000);
    expect(authors(store)).toEqual(["bob"]);
    expect(store.get().myLogin).toBe("alice-dev");
  });
});

const OLD = ["e1"];

describe("the Channel's Workspace", () => {
  it("draws the page without names when the answer is no roster", async () => {
    channel.events = [update(1, BOB)];
    channel.fail(/roster/, 200);
    const store = await open(false);
    expect(store.get().status).toBe("ready");
    await act(async () => socket().open());
    expect(authors(store)).toEqual(["Person 5e6f7a8b"]);
    channel.recover();
    await pass(1000);
    expect(authors(store)).toEqual(["bob"]);
  });

  const search = /\/api\/m1\/organizations/;

  it("uses the stored one without a search, and stores only its ID", async () => {
    sessionStorage.setItem(KEY, "ws-1");
    const store = await open();
    expect(store.get().myLogin).toBe("alice-dev");
    expect(channel.asked(search)).toEqual([]);
    expect(channel.asked(/roster/)).toEqual(["GET /api/m1/workspaces/ws-1/roster"]);
    expect({ ...sessionStorage }).toEqual({ [KEY]: "ws-1" });
  });

  it("searches once when none is stored, following every page, and stores what it found", async () => {
    channel.organizations = ["org-0", "org-1"];
    channel.workspaces["org-0"] = [{ id: "ws-0", channel: "acme/zero" }];
    await open();
    expect(channel.asked(search)).toEqual([
      "GET /api/m1/organizations",
      "GET /api/m1/organizations?cursor=1",
      "GET /api/m1/organizations/org-0/workspaces",
      "GET /api/m1/organizations/org-1/workspaces",
      "GET /api/m1/organizations/org-1/workspaces?cursor=1",
    ]);
    expect({ ...sessionStorage }).toEqual({ [KEY]: "ws-1" });
    await refreshAll();
    expect(channel.asked(search)).toHaveLength(5);
  });

  it.each([
    ["has another Channel", "ws-other"],
    ["is refused", "ws-gone"],
  ])("searches once when the stored one %s", async (_why, id) => {
    sessionStorage.setItem(KEY, id);
    // Named by the other Channel's Workspace, nobody here is.
    const store = await open();
    expect(channel.asked(/roster/)).toEqual([`GET /api/m1/workspaces/${id}/roster`, "GET /api/m1/workspaces/ws-1/roster"]);
    expect(channel.asked(search)).toHaveLength(3);
    expect(sessionStorage.getItem(KEY)).toBe("ws-1");
    expect(store.get().myLogin).toBe("alice-dev");
  });

  it("does not search again in the same page when the search found nothing", async () => {
    channel.workspaces = {};
    const store = await open();
    expect(store.get().myLogin).toBeNull();
    await refreshAll();
    await pass(300_000);
    expect(channel.asked(search)).toHaveLength(2);
    expect({ ...sessionStorage }).toEqual({});
  });

  it("goes on with a search where an outage stopped it", async () => {
    channel.fail(/workspaces\?cursor=1/, 503, 1);
    const store = await open();
    expect(store.get().myLogin).toBeNull();
    await pass(1000);
    expect(store.get().myLogin).toBe("alice-dev");
    expect(channel.asked(search)).toEqual([
      "GET /api/m1/organizations",
      "GET /api/m1/organizations/org-1/workspaces",
      "GET /api/m1/organizations/org-1/workspaces?cursor=1",
      "GET /api/m1/organizations/org-1/workspaces?cursor=1",
    ]);
  });
});

describe("loading and following a linked Channel", () => {
  it("sends the newest seq, or 0, never the Channel's own cursor and nothing secret", async () => {
    channel.events = [update(41, BOB), update(42, ALICE)];
    await open();
    expect(socket().url.search).toBe("?after=42");
    await live({ type: "event", event: update(57, BOB) });
    await reconnect();
    expect(socket().url.search).toBe("?after=57");
    await live({ type: "reload" });
    await pass(0);
    expect(Socket.all).toHaveLength(3);
    expect(socket().url.search).toBe("?after=42");
    expect(channel.requests.some((r) => /sealed|token|session|credential/i.test(r.path))).toBe(false);

    channel.events = [];
    await open();
    expect(socket().url.search).toBe("?after=0");
  });

  it("comes back quickly after 4403, and only then", async () => {
    await open();
    await act(async () => socket().end(4403));
    await pass(749);
    expect(Socket.all).toHaveLength(1);
    await pass(1);
    expect(Socket.all).toHaveLength(2);
    await act(async () => socket().open());
    await act(async () => socket().end(1006));
    await pass(999);
    expect(Socket.all).toHaveLength(2);
    await pass(1);
    expect(Socket.all).toHaveLength(3);
  });

  it.each([
    [0, 250],
    [1, 1250],
  ])("waits a random time after 4403: at %d it is %d ms", async (random, wait) => {
    vi.mocked(Math.random).mockReturnValue(random);
    await open();
    await act(async () => socket().end(4403));
    await pass(wait - 1);
    expect(Socket.all).toHaveLength(1);
    await pass(1);
    expect(Socket.all).toHaveLength(2);
  });

  it.each([/api\/events/, /api\/relay/, /api\/agents/, /api\/tasks/])("retries a load whose %s answers 404 after joining, and joins once", async (read) => {
    channel.tasks = [taskOf(14)];
    channel.fail(read, 404, 3);
    const store = await open(false);
    expect(store.get().status).toBe("loading");
    await pass(300 + 1000 + 1999);
    expect(store.get().status).toBe("loading");
    await pass(1);
    expect(store.get().status).toBe("ready");
    expect(store.get().agents).toHaveLength(2);
    expect(store.get().tasks).toHaveLength(1);
    await act(async () => socket().open());
    await live({ type: "reload" });
    await pass(0);
    expect(store.get().loads).toBe(2);
    expect(channel.asked(/join/)).toHaveLength(1);
  });

  it("says why when the Channel keeps refusing the first load", async () => {
    channel.fail(/api\/events/, 404);
    const store = await open(false);
    await pass(3300);
    expect(store.get()).toMatchObject({ status: "error", error: "/api/events?tail=1000: resource_denied" });
    expect(channel.asked(/api\/events/)).toHaveLength(4);
  });

  it("takes from the stream only what a linked Channel sends", async () => {
    const store = await open();
    const before = store.get();
    await live({ type: "person", person: { name: "bob", timeZone: "Asia/Kolkata", joinedAt: AT } });
    await live({ type: "account", account: { email: "bob@example.com" } });
    expect(store.get()).toBe(before);
  });

  it("says that Local history is not there, in words", async () => {
    channel.events = [update(1, BOB)];
    const store = await open();
    expect(store.get().snapshot?.unavailable).toEqual([{ agents: [], reason: "Local history is not available on a linked Channel." }]);
    page(store, <ActivityView />);
    expect(screen.getByRole("list", { name: "History not shown" }).textContent).toBe("Local history is not available on a linked Channel.");
  });

  it("renders managed agents without a Proxy mode, and Start an Agent beside a Host whose folders are unknown", async () => {
    channel.hosts = [{ id: "alice-dev/mac", person: "alice-dev", name: "mac", live: true }];
    channel.events = [update(1, MINE)];
    const store = await open();
    for (const view of [<AgentsView key="a" selected={MINE} />, <NowView key="n" />]) {
      const { unmount } = page(store, view);
      await pass(0);
      unmount();
    }
    page(store, <AgentDetail id={MINE} />);
    await pass(0);
    expect(screen.getByRole("heading", { name: "Relay" })).toBeTruthy();
    expect(screen.queryByText("Proxy mode")).toBeNull();
    expect(text()).not.toMatch(/Digest|Secret masking|undefined/);
    cleanup();

    const sheet = async () => {
      page(store, <StartAgentSheet />);
      await act(async () => openStartAgent());
      await pass(0);
      return screen.queryByRole("dialog") !== null;
    };
    expect(await sheet().catch((e: Error) => e.message)).toBe(true);
    expect(screen.queryByText("mac")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toMatch(/None of your Hosts|no Host|switchboard host install/i);
  });
});

/** The whole Dashboard on `store`. */
async function app(store: ChannelStore, hash: string) {
  window.location.hash = hash;
  page(store, <App />);
  await vi.dynamicImportSettled();
  await pass(0);
}
const GONE = "You no longer have access to this Channel, or your sign-in has ended";
const isGone = () => screen.queryByRole("heading", { name: GONE }) !== null;
/** The Channel refuses this Person everything, and lets no stream open. */
const shutOut = () => channel.fail(/./, 404);
/** The page noticed, after a policy change and three refusals. */
async function loseAccess() {
  shutOut();
  await act(async () => socket().end(4403));
  await pass(750);
  await act(async () => socket().end());
  await pass(4000);
}

describe("access that is gone", () => {
  const seed = () => {
    channel.events = [update(1, BOB, { task: 14 }), update(2, MINE)];
    channel.tasks = [heldBy(14, { kind: "agent", agentId: BOBS }, true)];
  };
  const isEmpty = (store: ChannelStore) => {
    const s = store.get();
    expect(s).toMatchObject({ status: "gone", events: [], agents: [], historicalAgents: [], tasks: [], accounts: [], loadingOlder: false });
    expect([s.snapshot, s.names, s.myLogin, s.olderBefore, s.fresh.size, s.verdictsByEvent.size]).toEqual([undefined, undefined, undefined, undefined, 0, 0]);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  };

  it("empties the page after a policy change, stops asking for good, and stays after Try again", async () => {
    seed();
    const store = await open();
    await app(store, href({ view: "feed", event: "e1" }));
    expect(screen.getByRole("complementary", { name: /in the inspector/ }).textContent).toContain("text 1");
    shutOut();
    await act(async () => socket().end(4403));
    await pass(750);
    await act(async () => socket().end());
    await pass(3999);
    expect(isGone()).toBe(false);
    await pass(1);
    expect(isGone()).toBe(true);
    isEmpty(store);
    expect(text()).not.toMatch(/bob|text 1|Task 14|alice-dev|Reconnecting|Could not reach/);
    expect(screen.getByRole("link", { name: "Your Organizations" }).getAttribute("href")).toBe("/#/org");

    const asked = channel.requests.length;
    const sockets = Socket.all.length;
    await pass(3_600_000);
    expect(channel.requests).toHaveLength(asked);
    expect(Socket.all).toHaveLength(sockets);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(3300);
    expect(isGone()).toBe(true);
    isEmpty(store);
    // The three tries of one load, no join, and again nothing by itself.
    expect(channel.requests.slice(asked).map((r) => r.path)).toEqual(Array(4).fill("/api/events?tail=1000"));
    await pass(3_600_000);
    expect(channel.requests).toHaveLength(asked + 4);
    expect(Socket.all).toHaveLength(sockets);
    expect(await store.source.hosts().catch((e: Error) => e.message)).toBe(GONE);
    expect(channel.requests).toHaveLength(asked + 4);

    // Back in: the same button shows the Channel, named again, and follows it.
    channel.recover();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(0);
    await vi.dynamicImportSettled();
    await pass(0);
    expect(isGone()).toBe(false);
    expect(store.get().names?.me).toBe("alice-dev");
    expect(authors(store)[0]).toBe("bob");
    expect(Socket.all).toHaveLength(sockets + 1);
    expect(channel.asked(/join/)).toHaveLength(1);
  });

  it("notices it also when the page was started twice, as React does in development", async () => {
    seed();
    const store = new ChannelStore(await joined());
    store.start()();
    stops.push(store.start());
    await pass(0);
    expect(Socket.all).toHaveLength(1);
    await act(async () => socket().open());
    await loseAccess();
    isEmpty(store);
  });

  it("empties the page after a stream that just dropped and never opens again", async () => {
    seed();
    const store = await open();
    shutOut();
    await act(async () => socket().end());
    await pass(1000);
    await act(async () => socket().end());
    expect(channel.asked(/relay/)).toHaveLength(1);
    await pass(2000);
    await act(async () => socket().end());
    expect(channel.asked(/relay/)).toHaveLength(2);
    await pass(3999);
    expect(store.get().status).toBe("ready");
    await pass(1);
    isEmpty(store);
    const sockets = Socket.all.length;
    await pass(600_000);
    expect(Socket.all).toHaveLength(sockets);
  });

  it.each([401, 403, 404])("empties the page after a reload whose snapshot answers %d, where no connection fails", async (status) => {
    seed();
    const store = await open();
    channel.fail(/./, status);
    await live({ type: "reload" });
    await pass(3999);
    expect(store.get()).toMatchObject({ status: "ready", connection: "reconnecting" });
    expect(store.get().events).toHaveLength(2);
    await pass(1);
    isEmpty(store);
    expect(Socket.all).toHaveLength(1);
    const asked = channel.requests.length;
    await pass(3_600_000);
    expect(channel.requests).toHaveLength(asked);
  });

  it("closes what lay over the page, and does not bring it back with the Channel", async () => {
    seed();
    channel.hosts = [
      { id: "alice-dev/mac", person: "alice-dev", name: "mac", live: true, roots: ["/work"], maxPermissionMode: "default", allow: [], allowChannel: false },
    ];
    const store = await open();
    await app(store, "#/feed");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    toast.success("Took over #14", { description: "Now held by bob" });
    await act(async () => openStartAgent({ from: BOBS, fromName: "bobs-agent", brief: "Carry on secret work" }));
    await pass(0);
    const palette = () => screen.queryByPlaceholderText("Search commands, Agents, Tasks and views");
    const sheet = () => screen.queryByDisplayValue("Carry on secret work");
    expect([palette() === null, sheet() === null, text().includes("Now held by bob")]).toEqual([false, false, true]);
    expect(document.querySelectorAll("[role=dialog]").length).toBe(2);
    await loseAccess();
    expect(isGone()).toBe(true);
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
    expect(text()).not.toMatch(/bob|Task 14/);
    channel.recover();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(0);
    await vi.dynamicImportSettled();
    await pass(0);
    expect(isGone()).toBe(false);
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });

  it("closes an open Take over dialog", async () => {
    seed();
    const store = await open();
    await app(store, "#/tasks");
    fireEvent.click(screen.getAllByRole("button", { name: "Take over" })[0]!);
    expect(screen.getByRole("dialog").textContent).toContain("alice-dev");
    await loseAccess();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(isGone()).toBe(true);
    expect(text()).not.toMatch(/alice-dev|bob/);
  });

  it("clears what the history hooks hold", async () => {
    channel.events = [update(1, MINE), ...Array.from({ length: 1001 }, (_, i) => update(i + 2, BOB))];
    const store = await open();
    const all = () => true;
    const own = renderHook(() => useScopedHistory({ agent: MINE }, all), { wrapper: around(store) });
    const byId = renderHook(() => useEventsById(OLD), { wrapper: around(store) });
    const detail = renderHook(() => useEventDetail("e1"), { wrapper: around(store) });
    await pass(0);
    expect([ids(own.result.current.events).includes("e1"), byId.result.current.size, detail.result.current.event?.id]).toEqual([true, 1, "e1"]);
    await loseAccess();
    expect(own.result.current).toMatchObject({ events: [], more: false, unavailable: [], loading: false });
    expect(byId.result.current.size).toBe(0);
    expect(detail.result.current.event).toBeUndefined();
    const asked = channel.requests.length;
    await pass(600_000);
    expect(channel.requests).toHaveLength(asked);
  });

  it.each([
    ["an older page", /before=/, (s: ChannelStore) => void s.loadOlder()],
    ["an Agent's own History", /agent=/, () => {}],
    ["the lists and names of a refresh", /api\/(agents|tasks)$|roster/, () => {}],
  ])("takes in no late answer: %s", async (_what, match, start) => {
    channel.events = Array.from({ length: 1100 }, (_, i) => update(i + 1, MINE));
    channel.tasks = [taskOf(14)];
    const store = await open();
    await reconnect();
    const release = channel.hold(match);
    const own = renderHook(() => useScopedHistory({ agent: MINE }, () => true), { wrapper: around(store) });
    await act(async () => start(store));
    await pass(15_000);
    expect(channel.asked(match).length).toBeGreaterThan(0);
    await loseAccess();
    isEmpty(store);
    channel.recover();
    await release();
    await pass(60_000);
    isEmpty(store);
    expect(own.result.current.events).toEqual([]);
  });

  it("takes in no Claim's answer that comes after access ended", async () => {
    seed();
    const store = await open();
    await loseAccess();
    await act(async () => store.applyTask(taskOf(15)));
    isEmpty(store);
  });

  it.each(["succeeds", "is refused as well"])("takes in no load of before after a Try again that %s", async (how) => {
    seed();
    const store = await open();
    const release = channel.hold(/api\/tasks/);
    await live({ type: "reload" });
    await pass(0);
    // Access ends while that load hangs, with its other reads answered.
    shutOut();
    void store.source.snapshot().catch(() => {});
    await pass(4000);
    isEmpty(store);
    channel.recover();
    channel.events = [update(9, BOB)];
    channel.tasks = [];
    const slow = channel.hold(/api\/events/);
    const again = store.tryAgain();
    await release();
    await pass(0);
    isEmpty(store);
    if (how === "succeeds") {
      await slow();
      await again;
      expect(ids(store.get().events)).toEqual(["e9"]);
      expect(store.get().tasks).toEqual([]);
    } else {
      // The old answers prove nothing about access: after this refusal nothing more is asked.
      shutOut();
      await slow();
      await pass(3300);
      await again;
      isEmpty(store);
      expect(await store.source.hosts().catch((e: Error) => e.message)).toBe(GONE);
    }
  });

  it("takes in only the latest load, also from a source that lets a late one through", async () => {
    channel.events = [update(1, BOB)];
    const source = await joined();
    const loaded = await source.snapshot();
    const answers: ((s: typeof loaded) => void)[] = [];
    let lose = () => {};
    const store = new ChannelStore(
      Object.assign(source, {
        snapshot: () => new Promise<typeof loaded>((resolve) => answers.push(resolve)),
        watchAccess: (gone: () => void) => {
          lose = gone;
          return () => {};
        },
      }),
    );
    stops.push(store.start());
    lose();
    void store.tryAgain();
    answers[0]!(loaded);
    await pass(0);
    expect(store.get()).toMatchObject({ status: "gone", events: [], agents: [], tasks: [] });
    answers[1]!(loaded);
    await pass(0);
    expect(ids(store.get().events)).toEqual(["e1"]);
  });

  it("keeps the page while the server is down", async () => {
    seed();
    const store = await open();
    channel.fail(/./, 0);
    await act(async () => socket().end(4403));
    for (let i = 0; i < 6; i++) {
      await pass(10_000);
      await act(async () => socket().end());
    }
    channel.recover();
    channel.fail(/./, 503);
    for (let i = 0; i < 6; i++) {
      await pass(10_000);
      await act(async () => socket().end());
    }
    expect(channel.asked(/relay/).length).toBeGreaterThan(6);
    expect(store.get().status).toBe("ready");
    expect(authors(store)[0]).toBe("bob");
    expect(store.get().tasks).toHaveLength(1);
  });

  it("keeps the page when only the history answers 404", async () => {
    seed();
    const store = await open();
    channel.fail(/api\/events/, 404);
    await refreshAll();
    await pass(300_000);
    expect(store.get().status).toBe("ready");
    expect(ids(store.get().events)).toEqual(["e1", "e2"]);
    // A reload is refused as well: the probe answers, so the page stays while the load is tried again.
    await live({ type: "reload" });
    await pass(60_000);
    expect(store.get()).toMatchObject({ status: "ready", connection: "reconnecting" });
    expect(ids(store.get().events)).toEqual(["e1", "e2"]);
  });

  it("keeps the page after one or two refused probes", async () => {
    seed();
    const store = await open();
    channel.fail(/relay/, 404, 2);
    await act(async () => socket().end(4403));
    await pass(750);
    await act(async () => socket().end());
    await pass(60_000);
    expect(store.get().status).toBe("ready");
    expect(store.get().events).toHaveLength(2);
    // Refusals count only in a row: two more later are not four.
    channel.fail(/relay/, 404, 2);
    await act(async () => socket().end());
    await pass(60_000);
    expect(store.get().status).toBe("ready");
  });

  it("drops a probe that is under way when the stream opens", async () => {
    seed();
    const store = await open();
    channel.fail(/relay/, 404);
    await act(async () => socket().end(4403));
    await pass(750);
    await act(async () => socket().end());
    await pass(2000);
    const release = channel.hold(/relay/);
    await pass(2000);
    await act(async () => socket().open());
    await release();
    await pass(60_000);
    expect(store.get().status).toBe("ready");
  });

  it("asks no probe when a connection opens and is closed at once, twice", async () => {
    seed();
    const store = await open();
    await act(async () => socket().end(4403));
    const probes = channel.asked(/relay/).length;
    for (let i = 0; i < 2; i++) {
      await pass(750);
      await act(async () => socket().open());
      await act(async () => socket().end(4403));
    }
    await pass(750);
    expect(socket().url.search).toBe("?after=2");
    await act(async () => socket().open());
    await pass(1000);
    expect(channel.asked(/relay/)).toHaveLength(probes);
    expect(store.get().status).toBe("ready");
    expect(store.get().events).toHaveLength(2);
  });
});

describe("the refresh", () => {
  const NEW = "alice-dev/claude/dddd" as AgentId;
  const listsAre = (store: ChannelStore, agents: AgentId[], tasks: number[]) => {
    expect(store.get().agents.map((a) => a.id)).toEqual(agents);
    expect(store.get().tasks.map((t) => t.number)).toEqual(tasks);
  };

  it("drops hidden rows, lost Task numbers and ended agents, and keeps older pages and what arrived live", async () => {
    channel.events = Array.from({ length: 2500 }, (_, i) => update(i + 1, i % 2 ? BOBS : BOB, { task: 14 }));
    channel.tasks = [taskOf(14), taskOf(15)];
    const store = await open();
    await act(() => store.loadOlder());
    expect(store.get().events).toHaveLength(2000);
    const loads = store.get().loads;
    await reconnect();

    // Bob's agent is revoked for good, and the reader may no longer read Tasks. No frame says so.
    channel.events = channel.events.filter((e) => e.seq % 2 === 1).map(({ task: _task, ...e }) => e);
    channel.agents = [agentOf(MINE, ALICE)];
    channel.tasks = [taskOf(15)];
    const release = channel.hold(/tail=1000$/);
    await pass(15_000);
    await live({ type: "event", event: update(2501, BOB) });
    await release();
    listsAre(store, [MINE], [15]);
    const { events, olderBefore, fresh } = store.get();
    expect(events.every((e) => e.task === undefined && e.seq % 2 === 1)).toBe(true);
    expect(events.at(-1)?.id).toBe("e2501");
    expect(fresh.has("e2501")).toBe(true);
    expect(events).toHaveLength(1251);
    expect(olderBefore).toBeUndefined();
    expect(store.get().loads).toBe(loads);
  });

  it("keeps five pages of the Channel's history, and goes on from there", async () => {
    channel.events = Array.from({ length: 7500 }, (_, i) => update(i + 1, BOB));
    const store = await open();
    for (let i = 0; i < 6; i++) await act(() => store.loadOlder());
    expect(store.get().events).toHaveLength(7000);
    await refreshAll();
    expect(store.get().events).toHaveLength(5000);
    await act(() => store.loadOlder());
    expect(store.get().events).toHaveLength(6000);
    expect(store.get().events[0]?.seq).toBe(1501);
    expect(new Set(authors(store))).toEqual(new Set(["bob"]));
  });

  it("reads again when the reader loads an older page meanwhile", async () => {
    channel.events = Array.from({ length: 3000 }, (_, i) => update(i + 1, BOB));
    const store = await open();
    await reconnect();
    const release = channel.hold(/tail=1000$/);
    await pass(15_000);
    channel.events = channel.events.filter((e) => e.seq !== 1500);
    await act(() => store.loadOlder());
    expect(store.get().events).toHaveLength(2000);
    await release();
    expect(store.get().events).toHaveLength(2000);
    expect(store.get().events[0]?.seq).toBe(1000);
    expect(store.get().olderBefore).toBe(1000);
  });

  /** An Agent's own History with `pages` pages loaded, and every `loading` it gave. */
  async function own(store: ChannelStore, pages: number) {
    const loading: boolean[] = [];
    const all = (e: ChannelEvent) => e.actor.kind === "agent" && e.actor.agentId === MINE;
    const hook = renderHook(
      () => {
        const h = useScopedHistory({ agent: MINE }, all);
        loading.push(h.loading);
        return h;
      },
      { wrapper: around(store) },
    );
    await pass(0);
    for (let i = 1; i < pages; i++) {
      await act(async () => hook.result.current.loadOlder());
      await pass(0);
    }
    loading.length = 0;
    return { current: () => hook.result.current, loading };
  }
  /** The Agent's rows, all older than the thousand the Channel's page loads. */
  const history = (n: number) => [
    ...Array.from({ length: n }, (_, i) => update(i + 1, MINE)),
    ...Array.from({ length: 1000 }, (_, i) => update(5000 + i, BOB)),
  ];

  it("reads three pages of an Agent's own History again, in one change and without a flash", async () => {
    channel.events = history(900);
    const store = await open();
    const { current, loading } = await own(store, 3);
    expect(current().events).toHaveLength(600);
    await reconnect();
    channel.events = channel.events.filter((e) => e.seq !== 850 && e.seq !== 450);
    const release = channel.hold(/agent=.*before=/);
    await pass(15_000);
    expect(current().events).toHaveLength(600);
    expect(ids(current().events)).toContain("e850");
    await release();
    expect(current().events).toHaveLength(600);
    expect(ids(current().events)).not.toContain("e850");
    expect(ids(current().events)).not.toContain("e450");
    expect(current().events[0]?.seq).toBe(299);
    expect(current().more).toBe(true);
    expect(new Set(loading)).toEqual(new Set([false]));
  });

  it("keeps five of seven pages of an Agent's own History, and Show older brings the next", async () => {
    channel.events = history(1500);
    const store = await open();
    const { current, loading } = await own(store, 7);
    expect(current().events).toHaveLength(1400);
    await refreshAll();
    expect(current().events).toHaveLength(1000);
    expect(new Set(loading)).toEqual(new Set([false]));
    await act(async () => current().loadOlder());
    await pass(0);
    expect(current().events).toHaveLength(1200);
    expect(current().events[0]?.seq).toBe(301);
  });

  it("reads an Agent's own History again when the reader loads an older page of it meanwhile", async () => {
    channel.events = history(900);
    const store = await open();
    const { current } = await own(store, 1);
    await reconnect();
    const release = channel.hold(/agent=[^&]*$/);
    await pass(15_000);
    await act(async () => current().loadOlder());
    await pass(0);
    expect(current().events).toHaveLength(400);
    channel.events = channel.events.filter((e) => e.seq !== 600);
    await release();
    expect(current().events).toHaveLength(400);
    expect(ids(current().events)).not.toContain("e600");
  });

  it("tries an Agent's own History again when its read fails, and keeps the rows until then", async () => {
    channel.events = history(100);
    const store = await open();
    const { current, loading } = await own(store, 1);
    channel.fail(/agent=/, 503, 2);
    channel.events = channel.events.filter((e) => e.seq !== 50);
    await refreshAll();
    expect(current().events).toHaveLength(100);
    await pass(5000);
    expect(current().events).toHaveLength(100);
    await pass(10_000);
    expect(current().events).toHaveLength(99);
    expect(new Set(loading)).toEqual(new Set([false]));
  });

  it("reads an open Event and linked Events again, and keeps them until the answer", async () => {
    channel.events = history(10);
    const store = await open();
    const byId = renderHook(() => useEventsById(OLD), { wrapper: around(store) });
    const detail = renderHook(() => useEventDetail("e1"), { wrapper: around(store) });
    await reconnect();
    channel.events = channel.events.filter((e) => e.seq !== 1);
    const release = channel.hold(/ids=/);
    await pass(15_000);
    expect(byId.result.current.has("e1")).toBe(true);
    expect(detail.result.current.status).toBe("ready");
    await release();
    expect(byId.result.current.has("e1")).toBe(false);
    expect(detail.result.current.status).toBe("missing");
  });

  it.each([
    ["names", /roster/, 15_000],
    ["agents", /api\/agents$/, 4000],
    ["Tasks", /api\/tasks$/, 4000],
  ])("clears %s that are refused twice on a live stream", async (part, match, wait) => {
    channel.events = [update(1, BOB)];
    channel.tasks = [taskOf(14)];
    const store = await open();
    await reconnect();
    channel.fail(match, 404);
    // After the first refusal, and before the second.
    await pass(wait);
    const kept = () => [authors(store)[0] === "bob", store.get().agents.length === 2, store.get().tasks.length === 1];
    expect(kept()).toEqual([true, true, true]);
    await pass(1000);
    expect(kept()).toEqual([part !== "names", part !== "agents", part !== "Tasks"]);
    if (part === "names") {
      expect(owners(store)).toEqual({ [MINE]: "Person 1a2b3c4d", [BOBS]: "Person 5e6f7a8b" });
      expect(store.get().myLogin).toBeNull();
      expect(store.get().snapshot?.persons.map((p) => p.name)).toEqual(["Person 1a2b3c4d"]);
    }
    expect(store.get().status).toBe("ready");
    // Read again later, they come back.
    channel.recover();
    await pass(5000);
    expect(kept()).toEqual([true, true, true]);
  });

  it.each([
    ["names", /roster/],
    ["agents", /api\/agents$/],
    ["Tasks", /api\/tasks$/],
  ])("keeps %s on a 503, and when the stream dropped during the read", async (_part, match) => {
    channel.events = [update(1, BOB)];
    channel.tasks = [taskOf(14)];
    const store = await open();
    const kept = () => [authors(store)[0] === "bob", store.get().agents.length === 2, store.get().tasks.length === 1];
    channel.fail(match, 503);
    await refreshAll();
    await pass(30_000);
    expect(kept()).toEqual([true, true, true]);
    channel.recover();
    await pass(60_000);

    // Refused while the stream closes, and for a while after the next one opened.
    for (let i = 0; i < 2; i++) {
      await reconnect();
      channel.fail(match, 404);
      const asked = channel.asked(match).length;
      const release = channel.hold(match);
      await pass(16_000);
      expect(channel.asked(match).length).toBeGreaterThan(asked);
      await act(async () => socket().end(4403));
      await release();
      await pass(750);
      await act(async () => socket().open());
      await pass(3000);
      channel.recover();
      expect(kept()).toEqual([true, true, true]);
      await pass(20_000);
    }
    expect(kept()).toEqual([true, true, true]);
  });

  it("shows agents and Tasks that changed with no stream within 10 s of the first and of the last of nine reconnects", async () => {
    vi.mocked(Math.random).mockReturnValue(1);
    channel.tasks = [taskOf(14)];
    const store = await open();
    // The first connection's reads, and a full refresh 15 s after the load began.
    await pass(15_000);
    expect(channel.asked(/roster/)).toHaveLength(2);
    await pass(500);
    await act(async () => socket().end(4403));
    channel.agents = [agentOf(MINE, ALICE), agentOf(NEW, ALICE)];
    channel.tasks = [taskOf(14), taskOf(15)];
    await pass(1250);
    await act(async () => socket().open());
    // Seven more connections, 1.1 s apart, up to 7.7 s after the first.
    const next = async (whileClosed = () => {}) => {
      await pass(100);
      vi.mocked(Math.random).mockReturnValue(0.75);
      await act(async () => socket().end(4403));
      vi.mocked(Math.random).mockReturnValue(1);
      whileClosed();
      await pass(1000);
      await act(async () => socket().open());
    };
    for (let i = 0; i < 6; i++) await next();
    listsAre(store, [MINE, BOBS], [14]);
    await next();
    listsAre(store, [MINE, NEW], [14, 15]);
    // One more, with a change that the read before it cannot have seen.
    await next(() => {
      channel.agents = [agentOf(MINE, ALICE)];
      channel.tasks = [taskOf(15)];
    });
    await pass(1000);
    listsAre(store, [MINE, NEW], [14, 15]);
    await pass(9000);
    listsAre(store, [MINE], [15]);
  });

  it("shows what changed between the page's read and its stream, at the first connection and after a reload", async () => {
    vi.mocked(Math.random).mockReturnValue(1);
    channel.tasks = [taskOf(14)];
    const store = await open(false);
    channel.agents = [agentOf(NEW, ALICE)];
    channel.tasks = [taskOf(15)];
    await act(async () => socket().open());
    listsAre(store, [MINE, BOBS], [14]);
    await pass(10_000);
    listsAre(store, [NEW], [15]);

    await live({ type: "reload" });
    await pass(0);
    channel.agents = [agentOf(MINE, ALICE)];
    channel.tasks = [taskOf(16)];
    await act(async () => socket().open());
    listsAre(store, [NEW], [15]);
    await pass(10_000);
    listsAre(store, [MINE], [16]);
  });

  it("reads history and names at most every 15 s, and nothing by itself on a quiet stream", async () => {
    await open();
    const count = () => [channel.asked(/roster/).length, channel.asked(/tail=1000/).length];
    await pass(14_999);
    expect(count()).toEqual([1, 1]);
    await pass(1);
    expect(count()).toEqual([2, 2]);
    for (let i = 0; i < 10; i++) {
      await reconnect();
      await pass(1000);
    }
    expect(count()).toEqual([3, 3]);
    await pass(60_000);
    const asked = channel.requests.length;
    await pass(3_600_000);
    expect(channel.requests).toHaveLength(asked);
  });

  it("does not let an older read replace a live frame or a newer read", async () => {
    channel.tasks = [taskOf(14)];
    const store = await open();
    const release = channel.hold(/api\/(agents|tasks)$/);
    await pass(15_000);
    // Both reads are on their way with the old state when the stream says what is new.
    await live({ type: "agent", agent: agentOf(BOBS, BOB, "idle") });
    await live({ type: "agent", agent: agentOf(NEW, ALICE) });
    await live({ type: "task", task: taskOf(14, { title: "Renamed" }) });
    await act(async () => store.applyTask(taskOf(17)));
    await release();
    expect(store.get().agents.map((a) => [a.id, a.presence])).toEqual([
      [MINE, "live"],
      [BOBS, "idle"],
      [NEW, "live"],
    ]);
    expect(store.get().tasks.map((t) => t.title)).toEqual(["Renamed", "Task 17"]);

    // A read of before the last connection answers after the one that followed it.
    channel.agents = [agentOf(MINE, ALICE), agentOf(BOBS, BOB, "idle"), agentOf(NEW, ALICE)];
    channel.tasks = [];
    await reconnect();
    const old = channel.hold(/api\/(agents|tasks)$/);
    await pass(5000);
    old.enough();
    channel.agents = [agentOf(MINE, ALICE)];
    channel.tasks = [taskOf(20)];
    await reconnect();
    await pass(5000);
    listsAre(store, [MINE], [20]);
    await old();
    listsAre(store, [MINE], [20]);
  });

  it("does not let names read earlier replace those read later", async () => {
    channel.events = [update(1, BOB)];
    const store = await open();
    const release = channel.hold(/roster/);
    // The full refresh asks, and its answer, with Bob in it, hangs.
    await pass(15_000);
    channel.profiles = onlyMe();
    const second = channel.asked(/roster/).length;
    release.enough();
    await live({ type: "event", event: update(2, DAVE) });
    await pass(0);
    expect(channel.asked(/roster/)).toHaveLength(second + 1);
    expect(authors(store)).toEqual(["Person 5e6f7a8b", "Person aabbccdd"]);
    await release();
    expect(authors(store)).toEqual(["Person 5e6f7a8b", "Person aabbccdd"]);
  });

  it("takes in nothing it asked before a reload", async () => {
    channel.events = [update(1, BOB)];
    channel.tasks = [taskOf(14)];
    const store = await open();
    await reconnect();
    const release = channel.hold(/roster|api\/(agents|tasks)$|tail=1000$/);
    await pass(15_000);
    release.enough();
    channel.agents = [agentOf(NEW, ALICE)];
    channel.tasks = [taskOf(15)];
    channel.events = [update(2, CAROL)];
    channel.profiles = onlyMe();
    await live({ type: "reload" });
    await pass(0);
    const shown = () => [ids(store.get().events), authors(store), store.get().agents.map((a) => a.id), store.get().tasks.map((t) => t.number)];
    const expected = [["e2"], ["Person 9c0d1e2f"], [NEW], [15]];
    expect(shown()).toEqual(expected);
    await release();
    expect(shown()).toEqual(expected);
  });

  it("drops an older page that was asked for before a reload", async () => {
    channel.events = Array.from({ length: 1500 }, (_, i) => update(i + 1, BOB));
    const store = await open();
    const release = channel.hold(/before=/);
    await act(async () => void store.loadOlder());
    channel.events = [update(2000, BOB)];
    await live({ type: "reload" });
    await pass(0);
    await release();
    expect(ids(store.get().events)).toEqual(["e2000"]);
  });

  it("drops an older page of an Agent's own History that was asked for before a reload", async () => {
    channel.events = history(500);
    const store = await open();
    const { current } = await own(store, 1);
    const release = channel.hold(/agent=.*before=/);
    await act(async () => current().loadOlder());
    // The reader may no longer see the oldest rows.
    channel.events = channel.events.filter((e) => e.seq > 350);
    await live({ type: "reload" });
    await pass(0);
    expect(current().events).toHaveLength(150);
    await release();
    expect(current().events).toHaveLength(150);
    expect(current().more).toBe(false);
  });

  it("stops asking when the page is left", async () => {
    await open();
    await act(async () => socket().end());
    stops[0]!();
    const asked = channel.requests.length;
    await pass(600_000);
    expect(channel.requests).toHaveLength(asked);
    expect(Socket.all).toHaveLength(1);
  });
});

describe("Take over on a linked Channel", () => {
  const REASON = "Your name has not loaded, so you cannot take this Task yourself. Load the page again.";
  const stale = () => heldBy(14, { kind: "agent", agentId: BOBS }, true);
  const sent = () => channel.requests.filter((r) => r.path.endsWith("/takeover")).map((r) => r.body);
  const dialog = () => screen.getByRole("dialog");
  const confirm = () => within(dialog()).getByRole("button", { name: "Take over" }) as HTMLButtonElement;
  async function openDialog(store: ChannelStore) {
    page(store, <TakeoverAction task={store.get().tasks[0]!} />);
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await pass(0);
  }
  async function openPalette(store: ChannelStore) {
    page(store, <CommandPalette open onOpenChange={() => {}} route={{ view: "tasks" }} />);
    await pass(0);
    fireEvent.click(screen.getByRole("option", { name: "Take over" }));
  }
  beforeEach(() => {
    channel.tasks = [stale()];
  });

  it("sends the reader's login as the Channel takes it, from the dialog and from the palette", async () => {
    const store = await open();
    await openDialog(store);
    expect(within(dialog()).getAllByRole("radio")[0]).toHaveProperty("checked", true);
    expect(dialog().textContent).toContain("Me (alice-dev)");
    expect(dialog().textContent).not.toContain(REASON);
    fireEvent.click(confirm());
    await pass(0);
    cleanup();
    await openPalette(store);
    expect(text()).not.toContain(REASON);
    fireEvent.click(screen.getByRole("option", { name: /Task 14/ }));
    await pass(0);
    expect(sent()).toEqual([{ to: { kind: "person", person: "alice-dev" } }, { to: { kind: "person", person: "alice-dev" } }]);
  });

  it("without names offers in the dialog only the reader's own agents, and says why", async () => {
    channel.fail(/\/api\/m1\//, 404);
    const store = await open();
    await openDialog(store);
    expect(dialog().textContent).toContain(REASON);
    expect(within(dialog()).getAllByRole("radio")).toHaveLength(1);
    expect(dialog().textContent).not.toContain("Me (");
    fireEvent.click(confirm());
    await pass(0);
    expect(sent()).toEqual([{ to: { kind: "agent", agentId: MINE } }]);
  });

  it("without names and without an agent sends nothing, from the dialog or the palette", async () => {
    channel.fail(/\/api\/m1\//, 404);
    channel.agents = [agentOf(BOBS, BOB)];
    const store = await open();
    await openDialog(store);
    expect(dialog().textContent).toContain(REASON);
    expect(within(dialog()).queryAllByRole("radio")).toHaveLength(0);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    cleanup();
    await openPalette(store);
    expect(text()).toContain(REASON);
    const row = screen.getByRole("option", { name: /Task 14/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row);
    await pass(0);
    expect(sent()).toEqual([]);
    expect(JSON.stringify(channel.requests)).not.toContain("Person ");
  });

  it("keeps the chosen agent when names load while the dialog is open", async () => {
    channel.fail(/\/api\/m1\//, 503, 1);
    const store = await open();
    await openDialog(store);
    expect(within(dialog()).getAllByRole("radio")).toHaveLength(1);
    await pass(1000);
    expect(store.get().myLogin).toBe("alice-dev");
    expect(within(dialog()).getByRole("radio", { name: "Me (alice-dev)" })).toHaveProperty("checked", false);
    expect(within(dialog()).getByRole("radio", { name: MINE })).toHaveProperty("checked", true);
    fireEvent.click(confirm());
    await pass(0);
    expect(sent()).toEqual([{ to: { kind: "agent", agentId: MINE } }]);
  });

  it("does not send the login when the names were cleared while the dialog was open", async () => {
    const store = await open();
    await openDialog(store);
    channel.profiles = {};
    await refreshAll();
    expect(
      within(dialog())
        .getAllByRole("radio")
        .filter((r) => (r as HTMLInputElement).checked),
    ).toHaveLength(0);
    expect(confirm().disabled).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("names an agent picked in the palette as its Person is called now", async () => {
    const store = await open();
    page(store, <CommandPalette open onOpenChange={() => {}} route={{ view: "tasks" }} />);
    await pass(0);
    fireEvent.click(screen.getByRole("option", { name: "Directive to" }));
    fireEvent.click(screen.getByRole("option", { name: new RegExp(BOBS) }));
    expect(screen.getByRole("list", { name: "Steps" }).textContent).toContain("bob/");
    channel.profiles = onlyMe();
    await refreshAll();
    expect(screen.getByRole("list", { name: "Steps" }).textContent).toContain("Person 5e6f7a8b/");
  });
});

/** What the "More actions" menu offers on the reader's own agent's page. */
async function menuOf(store: ChannelStore, id: AgentId) {
  page(store, <AgentDetail id={id} />);
  await pass(0);
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
  await pass(0);
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}
const proxyModes = () => channel.asked(/proxy-mode/);

describe("raw turns", () => {
  it("are not offered on the reader's own agent of a linked Channel, with names and before they load", async () => {
    const named = await open();
    expect(named.get().myLogin).toBe("alice-dev");
    expect(await menuOf(named, MINE)).toEqual(["Make it a lead", "Rename"]);
    cleanup();

    const release = channel.hold(/roster/);
    const nameless = new ChannelStore(await joined());
    stops.push(nameless.start());
    nameless.start = () => () => {};
    await pass(1500);
    expect(nameless.get()).toMatchObject({ status: "ready", myLogin: null });
    expect(await menuOf(nameless, MINE)).toEqual(["Make it a lead", "Rename"]);
    await release();
  });

  // This passes without the change of OD-41 too: no page ever asked for them by itself. It only
  // guards against a later mistake. The case above and the one below show OD-41.
  it("are never asked for by the page of a linked Channel itself", async () => {
    const store = await open();
    await menuOf(store, MINE);
    await refreshAll();
    await pass(60_000);
    expect(proxyModes()).toEqual([]);
  });

  it("are offered as before on a Channel that is not linked, and send the same request", async () => {
    channel.person = { name: "alice-dev", timeZone: "Europe/Lisbon", joinedAt: AT };
    for (const [mode, label, wanted] of [
      ["digest", "Share raw turns", "raw"],
      ["raw", "Share digests only", "digest"],
    ]) {
      channel.agents = [{ ...agentOf(MINE, ALICE), person: "alice-dev", proxyMode: mode }];
      channel.requests = [];
      const store = await open();
      expect(await menuOf(store, MINE)).toEqual(["Make it a lead", label, "Rename"]);
      await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: label })));
      await pass(0);
      expect(channel.requests.filter((r) => /proxy-mode/.test(r.path))).toEqual([
        { method: "POST", path: `/api/agents/${encodeURIComponent(MINE)}/proxy-mode`, body: { mode: wanted } },
      ]);
      cleanup();
    }
  });
});

describe("a Channel that is not linked", () => {
  it("asks, follows and shows exactly what it did before", async () => {
    const bob = { name: "bob", timeZone: "Asia/Kolkata", joinedAt: AT };
    channel.person = { name: "alice", timeZone: "Europe/Lisbon", joinedAt: AT };
    channel.agents = [{ ...agentOf(BOBS, BOB), person: "bob" }];
    channel.events = [{ ...update(3, BOB), actor: { kind: "person", person: "bob" } }];
    const answer = channel.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const reply = await answer(input, init);
      const body = await reply.json();
      if (input.endsWith("/api/persons")) return { status: 200, ok: true, json: async () => ({ persons: [bob] }) };
      if (input.endsWith("/api/accounts")) return { status: 200, ok: true, json: async () => ({ accounts: [] }) };
      return { status: reply.status, ok: reply.ok, json: async () => (input.includes("/api/events") ? { events: body.events, cursor: 9 } : body) };
    });
    const store = await open();
    const load = [
      "POST /api/join",
      "GET /api/events?tail=1000",
      "GET /api/persons",
      "GET /api/tasks",
      "GET /api/agents",
      "GET /api/relay",
      "GET /api/accounts",
    ];
    const asked = () => channel.requests.map((r) => `${r.method} ${r.path}`);
    expect(asked()).toEqual(["POST /api/join", ...load]);
    expect(Socket.all.map((s) => s.url.href)).toEqual(["ws://channel.test/r/acme/app/api/stream?after=9"]);
    expect([store.source.watchAccess, store.source.resync, store.get().names, store.get().myLogin]).toEqual([undefined, undefined, undefined, undefined]);
    expect(store.get().snapshot?.persons.map((p) => p.name)).toEqual(["bob", "alice"]);
    expect([authors(store), owners(store)]).toEqual([["bob"], { [BOBS]: "bob" }]);

    // The frames a linked Channel never sends still count, and none is changed.
    await live({ type: "person", person: { name: "carol", timeZone: "Asia/Tokyo", joinedAt: AT } });
    expect(store.get().snapshot?.persons.map((p) => p.name)).toEqual(["bob", "alice", "carol"]);
    const event = { ...update(10, BOB), actor: { kind: "person", person: "bob" } };
    await live({ type: "event", event });
    expect(store.get().events.at(-1)).toEqual(event);

    // It waits as ever after any close, asks nothing about access and reads nothing again by itself.
    await act(async () => socket().end(4403));
    await pass(999);
    expect(Socket.all).toHaveLength(1);
    await pass(1);
    await act(async () => socket().end());
    await pass(2000);
    await act(async () => socket().end());
    await pass(4000);
    expect(Socket.all.map((s) => s.url.search)).toEqual(["?after=9", "?after=10", "?after=10", "?after=10"]);
    await act(async () => socket().open());
    await pass(600_000);
    expect(asked()).toEqual(["POST /api/join", ...load]);
    expect(store.get()).toMatchObject({ status: "ready", refreshed: 0, loads: 1 });
    expect({ ...sessionStorage }).toEqual({});

    // A reload loads as it did, the join included.
    await live({ type: "reload" });
    await pass(0);
    expect(asked()).toEqual(["POST /api/join", ...load, ...load]);
    page(store, <ActivityView />);
    const filter = screen.getByRole("combobox", { name: "Filter by Person" });
    expect(
      within(filter)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Any Person", "bob", "alice"]);
    expect(socket().sent).toEqual([]);
  });
});
