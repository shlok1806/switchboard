// How `switchboard run claude` ends when a Host started it and the start fails (OD-42): one
// exit code for each cause the wrapper knows, and today's codes for everybody else. The
// built CLI runs against a small stand-in Channel; two cases run the real supervisor too.
// Nothing waits for a fixed time: only for exits, frames and requests.

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { agentIdFor, LIVE_PING, LIVE_PONG } from "../../shared/src/index";
import { agentsPath, type HostedAgent } from "../src/host/files";
import { HostSupervisor } from "../src/host/supervisor";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "switchboard.js");
const REPO = "acme/app";
const OTHER = "acme/other";
/** The wrapper's session, and another of the same Person's that has the same Agent ID. */
const SESSION = "aaaa0000-0000-4000-8000-000000000001";
const ANOTHER = "aaaa0000-0000-4000-8000-000000000002";
const ID = "shlok/claude/aaaa";

interface Row {
  id: string;
  sessionId: string;
  presence: string;
  nickname?: string;
  continues?: string;
  librarian?: true;
}
const row = (id: string, sessionId: string, extra: Partial<Row> = {}): Row => ({
  id,
  sessionId,
  presence: "live",
  ...extra,
});

type Route = "join" | "register" | "list";

/** The Channels of one Worker, as far as a start asks them. It registers and lists as worker/src/agents.ts does. */
class Worker {
  readonly requests: { repo: string; route: string; body?: Record<string, unknown> }[] = [];
  /** What the Hosts sent, and the sockets to them. */
  readonly frames: Record<string, unknown>[] = [];
  private readonly hosts: WebSocket[] = [];
  agents: Row[] = [];
  /** The repos that have a Host called studio. */
  hostsOf = [REPO];
  /** The repos `/auth/config` names; none means any. */
  repos: string[] = [];
  /** What a route answers instead. */
  instead: Partial<Record<Route, number>> = {};
  private waiting: (() => void)[] = [];
  private readonly server: Server = createServer((request, response) => void this.answer(request, response));
  private readonly sockets = new WebSocketServer({ server: this.server });

  constructor() {
    this.sockets.on("connection", (socket, request) => {
      const host = new URL(request.url ?? "", "http://x").searchParams.has("host");
      if (host) this.hosts.push(socket);
      socket.on("message", (data) => {
        const text = String(data);
        if (text === LIVE_PING) return socket.send(LIVE_PONG);
        const frame = JSON.parse(text) as { type: string; events?: { id: string }[] };
        if (host) this.frames.push(frame);
        // The wrapper waits for this before it ends.
        else if (frame.events !== undefined)
          socket.send(JSON.stringify({ type: `${frame.type}.ack`, recorded: frame.events.map((e) => e.id) }));
        this.changed();
      });
      this.changed();
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async close(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
  /** Something happened: whoever waits looks again. */
  changed(): void {
    for (const look of this.waiting.splice(0)) look();
  }
  async until(holds: () => boolean): Promise<void> {
    while (!holds()) await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  get attached(): boolean {
    return this.hosts.length > 0;
  }
  send(frame: Record<string, unknown>): void {
    this.hosts.at(-1)?.send(JSON.stringify(frame));
  }
  asked(route: string): number {
    return this.requests.filter((r) => r.route === route).length;
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url ?? "", "http://x");
    const [, repo = "", path = url.pathname] = /^\/r\/([^/]+\/[^/]+)(\/.*)$/.exec(url.pathname) ?? [];
    const body = text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>);
    const [status, answer] = this.reply(repo, `${request.method} ${path}`, url.searchParams, body);
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(answer));
    this.changed();
  }

  private reply(repo: string, at: string, query: URLSearchParams, body?: Record<string, unknown>): [number, unknown] {
    const routes: Record<string, Route> = {
      "POST /api/join": "join",
      "POST /api/agents": "register",
      "GET /api/agents": "list",
    };
    const route = routes[at];
    this.requests.push({ repo, route: route ?? at, ...(body === undefined ? {} : { body }) });
    const instead = route === undefined ? undefined : this.instead[route];
    if (instead !== undefined) return [instead, { ok: false, reason: `the stand-in says ${instead}` }];
    if (at === "GET /auth/config") return [200, { repos: this.repos }];
    if (route === "join") return [200, { ok: true, person: { name: "shlok" } }];
    // Agents that are gone are listed only when they are asked for, as the Channel does.
    if (route === "list") {
      const gone = query.get("include") === "gone";
      return [200, { agents: this.agents.filter((a) => gone || a.presence !== "gone") }];
    }
    if (route === "register") return this.register(repo, body ?? {});
    const [, encoded, summary] = /^\w+ \/api\/agents\/([^/]+)(\/summary)?/.exec(at) ?? [];
    const agent = this.agents.find((a) => a.id === decodeURIComponent(encoded ?? ""));
    if (summary !== undefined) return [200, { agent, tasks: [], updates: [], files: [], notes: [], successors: [] }];
    return [200, { ok: true, agent }];
  }

  private register(repo: string, body: Record<string, unknown>): [number, unknown] {
    const conflict = (reason: string): [number, unknown] => [409, { ok: false, reason }];
    const sessionId = String(body.sessionId);
    const id = agentIdFor("shlok", "claude-code", sessionId);
    if (body.host !== undefined && !this.hostsOf.includes(repo)) return conflict("You have no Host of that name.");
    if (body.continues === id) return conflict("A session cannot continue its own Agent.");
    const existing = this.agents.find((a) => a.id === id);
    if (existing?.presence === "paused") return conflict("That Agent is Paused.");
    if (existing !== undefined && existing.sessionId !== sessionId)
      return conflict("That Agent ID is another session's.");
    if (body.librarian === true && this.agents.some((a) => a.librarian && a.id !== id && a.presence !== "gone"))
      return conflict("There is a librarian already.");
    const agent = existing ?? row(id, sessionId);
    if (existing === undefined) this.agents.push(agent);
    if (body.spawn !== undefined) this.send({ type: "host.spawned", spawn: body.spawn });
    return [200, { ok: true, agent, token: "agent-token" }];
  }
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Stands in for `claude`: notes how it was started, runs the SessionStart hook if asked, then ends or stays. */
const CLAUDE = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
appendFileSync(process.env.STAND_IN_STARTS, JSON.stringify(args) + "\\n");
if (process.env.STAND_IN_STARTS_SESSION) {
  const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
  const resumed = args.includes("--resume");
  const input = JSON.stringify({
    session_id: args[args.indexOf(resumed ? "--resume" : "--session-id") + 1],
    cwd: process.cwd(),
    hook_event_name: "SessionStart",
    source: resumed ? "resume" : "startup",
  });
  spawnSync("/bin/sh", ["-c", settings.hooks.SessionStart[0].hooks[0].command], { input });
}
if (process.env.STAND_IN_STAYS) setInterval(() => {}, 60_000);
else process.exit(Number(process.env.STAND_IN_EXIT ?? 0));
`;

/** A machine: its config, a clone of a repo, a `claude`, and the Worker it is signed in to. */
class Machine {
  readonly worker = new Worker();
  /** Short, as is its temporary folder: a wrapper's socket lies in it (test/short-tmpdir.ts). */
  readonly dir = mkdtempSync(join(tmpdir(), "ids-"));
  readonly config = join(this.dir, "config");
  cwd = join(this.dir, "app");
  url = "";
  env: Record<string, string> = {};
  args: string[] = [];

  static async make(): Promise<Machine> {
    const machine = new Machine();
    cleanups.push(
      () => rmSync(machine.dir, { recursive: true, force: true, maxRetries: 5 }),
      () => machine.worker.close(),
    );
    machine.url = await machine.worker.listen();
    for (const name of ["config", "t", "bin"]) mkdirSync(join(machine.dir, name));
    machine.script("claude", CLAUDE);
    const own = Object.entries(process.env).filter(([name]) => !/^(SWITCHBOARD_|GIT_|CLAUDE)/.test(name));
    machine.env = {
      ...(Object.fromEntries(own) as Record<string, string>),
      SWITCHBOARD_CONFIG_DIR: machine.config,
      SWITCHBOARD_CLAUDE_BIN: join(machine.dir, "bin", "claude"),
      SWITCHBOARD_DATASET: "off",
      SWITCHBOARD_USAGE: "off",
      CLAUDE_CONFIG_DIR: join(machine.dir, "claude"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      TMPDIR: join(machine.dir, "t"),
      STAND_IN_STARTS: join(machine.dir, "starts"),
    };
    machine.clone("app", REPO);
    machine.signIn({ url: machine.url, repo: REPO, session: "person-session", person: "shlok" });
    return machine;
  }

  script(name: string, text: string): void {
    writeFileSync(join(this.dir, "bin", name), text);
    chmodSync(join(this.dir, "bin", name), 0o755);
  }
  /** A folder whose origin is `repo`. Nothing is fetched. */
  clone(name: string, repo: string): string {
    const at = join(this.dir, name);
    execFileSync("git", ["init", "--quiet", at], { env: this.env });
    execFileSync("git", ["-C", at, "remote", "add", "origin", `https://github.com/${repo}.git`], { env: this.env });
    return at;
  }
  signIn(config: unknown): void {
    writeFileSync(join(this.config, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  }
  /** The arguments of each start of `claude`. */
  starts(): string[][] {
    const path = join(this.dir, "starts");
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
  }

  /** Runs the wrapper to its end, with a new session or a saved one, and answers with its exit code. */
  async run(extra: Record<string, string>, session: "--session-id" | "--resume"): Promise<number | null> {
    const child = spawn(
      process.execPath,
      [CLI, "run", "claude", session, SESSION, "--permission-mode", "dontAsk", ...this.args],
      { cwd: this.cwd, env: { ...this.env, ...extra }, stdio: ["pipe", "ignore", "ignore"] },
    );
    return new Promise((resolve) => child.on("exit", resolve));
  }

  /** The real supervisor on this machine, attached to the Channel of REPO. */
  async host(picks: string[], lines: string[]): Promise<HostSupervisor> {
    const host = new HostSupervisor({
      config: { url: this.url, repo: REPO, session: "person-session", person: "shlok" },
      settings: {
        name: "studio",
        repo: REPO,
        roots: [this.dir],
        maxPermissionMode: "default",
        maxAgents: 3,
        allow: [],
        allowChannel: false,
      },
      node: process.execPath,
      cli: CLI,
      env: this.env,
      log: (line) => {
        lines.push(line);
        this.worker.changed();
      },
      newSessionId: () => picks.shift() ?? SESSION,
    });
    cleanups.push(() => host.shutdown());
    host.start();
    await this.worker.until(() => this.worker.attached);
    return host;
  }
}

interface Case {
  name: string;
  /** The exit code for a Host's start, and for every other run. */
  host: number;
  own: number;
  set?: (machine: Machine) => void;
  /** Whether `claude` was started. */
  starts?: true;
  /** It comes only to a run that names its Host. */
  needsHost?: true;
  /** It needs --from or --repo, which a Host passes to a start and never to a resume. */
  startOnly?: true;
}
const HOST = { SWITCHBOARD_HOST: "studio" };
const START = { ...HOST, SWITCHBOARD_SPAWN: "sp_1" };

const held = (presence: string) => (m: Machine) => {
  m.worker.agents = [row(ID, ANOTHER, { presence })];
};
const from = (...agents: Row[]) => {
  return (m: Machine) => {
    m.worker.agents = agents;
    m.args = ["--from", "shlok/claude/bbbb"];
  };
};
const before = row("shlok/claude/bbbb", "bbbb");
const says = (route: Route, status: number, listed = false) => {
  return (m: Machine) => {
    if (listed) m.worker.agents = [row(ID, ANOTHER)];
    m.worker.instead = { [route]: status };
  };
};
const claude = (env: Record<string, string>) => (m: Machine) => Object.assign(m.env, env);

/** Each early exit of a start, by the number of the test that checks its code. */
const CASES: Record<number, Case[]> = {
  15: [
    { name: "its ID is another session's, which is live", host: 81, own: 1, set: held("live") },
    { name: "its ID is another session's, which is gone", host: 81, own: 1, set: held("gone") },
    { name: "its ID is a paused Agent's", host: 81, own: 1, set: held("paused") },
    {
      name: "its ID is its predecessor's",
      host: 81,
      own: 1,
      startOnly: true,
      set: (m) => {
        m.worker.agents = [row(ID, ANOTHER)];
        m.args = ["--from", ID];
      },
    },
    {
      name: "its ID is an Agent's that continues another",
      host: 81,
      own: 2,
      startOnly: true,
      set: from(before, row(ID, ANOTHER, { continues: "shlok/claude/cccc" })),
    },
  ],
  16: [
    {
      name: "a second librarian",
      host: 82,
      own: 1,
      set: (m) => {
        m.worker.agents = [row("bob/claude/dddd", "dddd", { librarian: true })];
        m.args = ["--librarian"];
      },
    },
    {
      name: "an unknown Host",
      host: 82,
      own: 1,
      needsHost: true,
      set: (m) => {
        m.worker.hostsOf = [];
      },
    },
    { name: "a join refused with 403", host: 82, own: 1, set: says("join", 403) },
    { name: "a join refused with 404", host: 82, own: 1, set: says("join", 404) },
    {
      name: "a 409 when the list cannot be read",
      host: 82,
      own: 1,
      set: (m) => {
        held("live")(m);
        m.worker.instead = { list: 500 };
      },
    },
    { name: "a registration refused with 403, its ID in the list", host: 82, own: 1, set: says("register", 403, true) },
    { name: "a registration refused with 404, its ID in the list", host: 82, own: 1, set: says("register", 404, true) },
  ],
  17: [
    { name: "500 at the join", host: 83, own: 1, set: says("join", 500) },
    { name: "503 at the join", host: 83, own: 1, set: says("join", 503) },
    { name: "500 at the registration", host: 83, own: 1, set: says("register", 500) },
    { name: "503 at the registration", host: 83, own: 1, set: says("register", 503) },
    { name: "500 at the registration, its ID in the list", host: 83, own: 1, set: says("register", 500, true) },
    { name: "503 at the registration, its ID in the list", host: 83, own: 1, set: says("register", 503, true) },
  ],
  18: [
    {
      name: "outside a repo",
      host: 84,
      own: 1,
      set: (m) => {
        m.cwd = join(m.dir, "t");
      },
    },
    {
      name: "a clone of another repo",
      host: 84,
      own: 1,
      startOnly: true,
      set: (m) => {
        m.cwd = m.clone("other", OTHER);
        m.args = ["--repo", REPO];
      },
    },
    {
      name: "a git that fails",
      host: 84,
      own: 1,
      set: (m) => {
        m.script("git", "#!/bin/sh\nexit 1\n");
        m.env.PATH = `${join(m.dir, "bin")}:${m.env.PATH}`;
      },
    },
  ],
  19: [
    { name: "no sign-in", host: 85, own: 2, set: (m) => rmSync(join(m.config, "config.json")) },
    { name: "a sign-in that is no JSON", host: 85, own: 1, set: (m) => m.signIn('{"url":') },
    { name: "a sign-in of an older form", host: 85, own: 1, set: (m) => m.signIn({ url: m.url }) },
    { name: "401 at the join", host: 85, own: 1, set: says("join", 401) },
    { name: "401 at the registration", host: 85, own: 1, set: says("register", 401) },
  ],
  20: [
    { name: "--from names no Agent", host: 86, own: 2, startOnly: true, set: from() },
    {
      name: "--from names several",
      host: 86,
      own: 2,
      startOnly: true,
      set: (m) => {
        from(before, row("bob/claude/eeee", "eeee", { nickname: "twin" }))(m);
        m.worker.agents.push(row("bob/claude/ffff", "ffff", { nickname: "twin" }));
        m.args = ["--from", "twin"];
      },
    },
    {
      name: "--from cannot be read",
      host: 86,
      own: 1,
      startOnly: true,
      set: (m) => {
        from(before)(m);
        m.worker.instead = { list: 404 };
      },
    },
  ],
  21: [
    { name: "no claude program", host: 87, own: 1, set: claude({ SWITCHBOARD_CLAUDE_BIN: "/nonexistent/claude" }) },
    { name: "claude ends with 0 at once", host: 87, own: 0, starts: true, set: claude({ STAND_IN_EXIT: "0" }) },
    { name: "claude ends with 3 at once", host: 87, own: 3, starts: true, set: claude({ STAND_IN_EXIT: "3" }) },
  ],
  22: [0, 3, 80, 81, 82, 83, 84, 85, 86, 87, 88].map((code) => ({
    name: `claude ends with ${code} after its session started`,
    host: code >= 81 && code <= 87 ? 1 : code,
    own: code,
    starts: true as const,
    set: claude({ STAND_IN_STARTS_SESSION: "1", STAND_IN_EXIT: String(code) }),
  })),
  23: [
    {
      name: "no temporary folder",
      host: 1,
      own: 1,
      set: (m) => {
        m.env.TMPDIR = join(m.dir, "missing");
      },
    },
  ],
};

/** Runs each case on a machine of its own, a few at once, and compares every exit code. */
async function check(
  cases: Case[],
  code: "host" | "own",
  env: Record<string, string>,
  session: "--session-id" | "--resume" = "--session-id",
): Promise<void> {
  const ended: Record<string, unknown> = {};
  const queue = [...cases];
  const work = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const machine = await Machine.make();
      next.set?.(machine);
      const exit = await machine.run(env, session);
      const starts = machine.starts();
      for (const args of starts) expect(args[args.indexOf(session) + 1]).toBe(SESSION);
      ended[next.name] = { exit, claude: starts.length };
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  expect(ended).toEqual(
    Object.fromEntries(cases.map((c) => [c.name, { exit: c[code], claude: c.starts === undefined ? 0 : 1 }])),
  );
}
const exits = (test: number) => check(CASES[test] as Case[], "host", START);

describe("the wrapper of a Host's start", () => {
  it("15. exits 81 when its ID is taken, and never starts Claude", () => exits(15));
  it("16. exits 82 when the Channel refuses it, and for a 409 that is not about its ID", () => exits(16));
  it("17. exits 83 when the Channel answers with an error, also while the list holds its ID", () => exits(17));
  it("18. exits 84 outside a repo, in a clone of another repo, and when git fails", () => exits(18));
  it("19. exits 85 without a valid sign-in", () => exits(19));
  it("20. exits 86 when the Agent to continue from cannot be read", () => exits(20));
  it("21. exits 87 when Claude is missing or ends before its session started, whatever its own code", () => exits(21));
  it("22. turns Claude's own codes from 81 to 87 into 1 once its session has started", () => exits(22));
  it("23. exits 1 when the temporary folder is missing", () => exits(23));
});

describe("24. the wrapper of any other run keeps its exit codes", () => {
  const all = Object.values(CASES).flat();
  it("in all these cases for a person's own run", () =>
    check(
      all.filter((c) => !c.needsHost),
      "own",
      {},
    ));
  // Not what a Host does: it tells a resume from a start by SWITCHBOARD_SPAWN only, so this
  // shows that the name of the Host alone is not enough for the codes, also for a new session.
  it("in all these cases for a new session that names its Host and no spawn", () => check(all, "own", HOST));
  it("in all cases that a resume can meet, for a real --resume by the Host", () =>
    check(
      all.filter((c) => !c.startOnly),
      "own",
      HOST,
      "--resume",
    ));
});

describe("the real supervisor and wrapper together", () => {
  const ask = (machine: Machine, spawn: string, cwd = machine.cwd) =>
    machine.worker.send({
      type: "host.spawn",
      spawn,
      cli: "claude-code",
      cwd,
      permissionMode: "default",
      by: "shlok",
      brief: "Fix --repo",
    });

  it("18. refuse a clone of another repo that the Worker allows, and ask neither Channel", async () => {
    const machine = await Machine.make();
    machine.worker.repos = [REPO, OTHER];
    await machine.host([SESSION], []);
    ask(machine, "sp_1", machine.clone("other", OTHER));
    await machine.worker.until(() => machine.worker.frames.length > 0);
    expect(machine.worker.frames).toEqual([
      {
        type: "host.spawn.failed",
        spawn: "sp_1",
        reason: "the folder could not be confirmed as a plain clone of this Channel's repo; see the Host's log",
      },
    ]);
    expect([machine.worker.asked("join"), machine.worker.asked("register")]).toEqual([0, 0]);
    expect(machine.starts()).toEqual([]);
  });

  it("25. start under a second ID when the first is taken, and can still stop the Agent that ran before", async () => {
    const machine = await Machine.make();
    const { worker } = machine;
    Object.assign(machine.env, { STAND_IN_STARTS_SESSION: "1", STAND_IN_STAYS: "1" });
    worker.agents = [row("shlok/claude/bbbb", "bbbb-another", { presence: "gone" })];
    const [first, refused, second] = ["aaaa", "bbbb", "cccc"].map((s) => `${s}0000-0000-4000-8000-000000000001`);
    const lines: string[] = [];
    await machine.host([first, refused, second] as string[], lines);
    const happened = (line: RegExp) => worker.until(() => worker.frames.length > 0 || lines.some((l) => line.test(l)));
    const saved = () =>
      (JSON.parse(readFileSync(agentsPath(machine.env), "utf8")) as HostedAgent[]).map((a) => a.sessionId);

    ask(machine, "sp_1");
    await happened(/claude\/aaaa started its session/);
    ask(machine, "sp_2");
    await happened(/claude\/cccc started its session/);
    expect(worker.frames).toEqual([]);
    expect(saved()).toEqual([first, second]);
    const registered = worker.requests.filter((r) => r.route === "register" && r.body?.rejoin !== true);
    expect(registered.map((r) => [r.repo, r.body?.sessionId])).toEqual([
      [REPO, first],
      [REPO, refused],
      [REPO, second],
    ]);
    const starts = machine.starts();
    expect(starts.map((args) => args[args.indexOf("--session-id") + 1])).toEqual([first, second]);
    for (const args of starts) {
      expect(args).not.toContain("--repo");
      expect(args.at(-1)).toContain("> Fix --repo");
    }

    worker.send({ type: "host.stop", agent: "shlok/claude/aaaa", by: "shlok" });
    await happened(/claude\/aaaa ended/);
    expect(worker.frames).toEqual([]);
    expect(saved()).toEqual([second]);
  });
});
