// How the Host's supervisor picks an Agent's ID, tries another when one is taken, and what
// it tells the Channel when a start or a resume fails (OD-40, OD-42, OD-43). The pty, the
// socket and the clock are stand-ins, so nothing here waits; the wrapper's side of it is in
// host-ids-wrapper.test.ts. An Agent ID holds the first 4 characters of its session ID.

import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_PING, LIVE_PONG } from "../../shared/src/index";
import { agentsPath, type HostedAgent, type HostSettings } from "../src/host/files";
import { HostSupervisor } from "../src/host/supervisor";

type Ended = (event: { exitCode: number; signal: number }) => void;

/** One wrapper's pty, as the supervisor uses it. */
class Term {
  readonly signals: string[] = [];
  private data: (data: string) => void = () => {};
  private readonly exits: Ended[] = [];
  private gone = false;
  constructor(
    readonly args: string[],
    readonly cwd: string,
    readonly env: Record<string, string>,
  ) {}
  onData(listener: (data: string) => void) {
    this.data = listener;
  }
  onExit(listener: Ended) {
    this.exits.push(listener);
  }
  kill(signal: string) {
    this.signals.push(signal);
  }
  print(text: string) {
    this.data(`${text}\r\n`);
  }
  /** Ends once; node-pty reports a signal with exit code 0. */
  exit(exitCode: number, signal = 0) {
    if (this.gone) return;
    this.gone = true;
    for (const listener of this.exits) listener({ exitCode, signal });
  }
}

/** The Host's socket: open at once, and it answers every ping. */
class Socket {
  readyState = 1;
  readonly frames: Record<string, unknown>[] = [];
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  send(text: string) {
    if (text === LIVE_PING) this.emit("message", { data: LIVE_PONG });
    else this.frames.push(JSON.parse(text));
  }
  once() {}
  close() {
    this.readyState = 3;
  }
  terminate() {
    this.readyState = 3;
  }
}

const fake = vi.hoisted(() => ({ terms: [] as unknown[], sockets: [] as unknown[], broken: false }));
vi.mock("@lydell/node-pty", () => ({
  spawn: (_node: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
    if (fake.broken) throw new Error(`posix_spawnp failed in ${MARKER}`);
    const term = new Term(args, options.cwd, options.env);
    fake.terms.push(term);
    return term;
  },
}));
vi.mock("../src/channel-socket", async (original) => ({
  ...(await original<typeof import("../src/channel-socket")>()),
  openSocket: () => {
    const socket = new Socket();
    fake.sockets.push(socket);
    return socket;
  },
}));

/** Stands for whatever a terminal shows: it may reach the Host's log, never the Channel. */
const MARKER = "/Users/shlok/secret-plans";
const TRUST_DIALOG = "Quick safety check: Is this a project you created or one you trust? 1. Yes, I trust this folder";
const GENERAL = "its session did not start; see the Host's log";
const TIMED_OUT = "its session did not start within 90 s; see the Host's log";
const NOT_RESUMED = "its session did not resume; see the Host's log";
const ALL_TAKEN = "every Agent ID it picked was taken already (5 tries); ask again";
const TAKEN = 81;

const terms = () => fake.terms as Term[];
const socket = () => fake.sockets.at(-1) as Socket;
const term = (n: number) => terms().at(n) as Term;
const frames = () => socket().frames;
/** The session ID whose Agent is `shlok/claude/<short>`; `n` makes it another session with the same Agent ID. */
const session = (short: string, n = 1) => `${short}0000-0000-4000-8000-00000000000${n}`;
const id = (short: string) => `shlok/claude/${short}`;
const failed = (spawn: string, reason: string) => ({ type: "host.spawn.failed", spawn, reason });

let dir: string;
let work: string;
let env: NodeJS.ProcessEnv;
let lines: string[];
let hosts: HostSupervisor[];

beforeEach(() => {
  vi.useFakeTimers();
  fake.terms = [];
  fake.sockets = [];
  fake.broken = false;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "host-ids-")));
  work = realpathSync(mkdtempSync(join(tmpdir(), "host-ids-work-")));
  env = { SWITCHBOARD_CONFIG_DIR: dir };
  lines = [];
  hosts = [];
});
afterEach(async () => {
  for (const host of hosts) {
    const ended = host.shutdown();
    for (const each of terms()) each.exit(0, 15);
    await ended;
  }
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

/** A Host that is attached, and picks these session IDs; after them, ones that are free. */
function start(picks: string[] = [], settings: Partial<HostSettings> = {}): HostSupervisor {
  let free = 0xf000;
  const host = new HostSupervisor({
    config: { url: "http://channel.test", repo: "shlok/default", session: "s", person: "shlok" },
    settings: {
      name: "studio",
      repo: "shlok/app",
      roots: [work],
      maxPermissionMode: "acceptEdits",
      maxAgents: 4,
      allow: ["bob"],
      allowChannel: false,
      ...settings,
    },
    node: "node",
    cli: "switchboard.js",
    env,
    log: (line) => lines.push(line),
    newSessionId: () => picks.shift() ?? session((free++).toString(16)),
  });
  hosts.push(host);
  host.start();
  socket().emit("open");
  return host;
}

const receive = (frame: Record<string, unknown>) => socket().emit("message", { data: JSON.stringify(frame) });
const ask = (spawn: string, extra: Record<string, unknown> = {}) =>
  receive({
    type: "host.spawn",
    spawn,
    cli: "claude-code",
    cwd: work,
    permissionMode: "acceptEdits",
    by: "shlok",
    ...extra,
  });
const control = (action: "stop" | "pause" | "resume", short: string) =>
  receive({ type: `host.${action}`, agent: id(short), by: "shlok" });
const registers = (on: Term, short: string) => on.print(`switchboard: ${id(short)} is on the Channel for shlok/app`);

/** Starts Agent `short`, whose session has started. */
function runs(short: string, spawn = `sp_${short}`): Term {
  ask(spawn);
  const started = term(-1);
  registers(started, short);
  receive({ type: "host.spawned", spawn });
  return started;
}
/** Starts Agent `short` and pauses it. */
function isPaused(short: string): void {
  const running = runs(short);
  control("pause", short);
  running.exit(0, 15);
  expect(frames().splice(0)).toEqual([{ type: "host.paused", agent: id(short) }]);
}
const saved = () => JSON.parse(readFileSync(agentsPath(env), "utf8")) as HostedAgent[];
const savedIds = () => saved().map((a) => a.agent);
const logged = (text: string) => lines.filter((line) => line.includes(text));
const sessionOf = (on: Term) => on.args[on.args.indexOf("--session-id") + 1];

describe("an Agent ID that is taken", () => {
  it("1. starts again with a new ID under the same spawn, with everything that was asked for", () => {
    start([session("aaaa"), session("bbbb")]);
    const asked = { nickname: "builder", model: "opus", from: "bob/claude/0123", brief: "Fix the login bug" };
    ask("sp_1", asked);
    term(0).print(`switchboard: the Channel refused ${id("aaaa")}`);
    term(0).exit(TAKEN);

    expect(terms()).toHaveLength(2);
    const expected = (short: string) => [
      "switchboard.js",
      "run",
      "claude",
      "--repo",
      "shlok/app",
      "--nickname",
      "builder",
      "--from",
      "bob/claude/0123",
      "--model",
      "opus",
      "--permission-mode",
      "acceptEdits",
      "--session-id",
      session(short),
      "--",
      "Directive from shlok",
    ];
    for (const [at, short] of ["aaaa", "bbbb"].entries()) {
      const { args } = term(at);
      const prompt = args.at(-1) ?? "";
      expect(prompt).toContain("> Fix the login bug");
      expect([...args.slice(0, -1), "Directive from shlok"]).toEqual(expected(short));
      expect(term(at).env).toMatchObject({ SWITCHBOARD_HOST: "studio", SWITCHBOARD_SPAWN: "sp_1" });
      expect(term(at).cwd).toBe(work);
    }
    expect(term(0).args.at(-1)).toBe(term(1).args.at(-1));
    expect(saved()).toEqual([
      {
        agent: id("bbbb"),
        sessionId: session("bbbb"),
        cwd: work,
        nickname: "builder",
        model: "opus",
        permissionMode: "acceptEdits",
      },
    ]);
    expect(logged(`${id("aaaa")} is taken already`)).toHaveLength(1);

    registers(term(1), "bbbb");
    receive({ type: "host.spawned", spawn: "sp_1" });
    vi.advanceTimersByTime(200_000);
    expect(term(1).signals).toEqual([]);
    expect(frames()).toEqual([]);
  });

  it("2. gives up after five IDs and says so", () => {
    start();
    ask("sp_1");
    for (let n = 0; n < 5; n++) term(-1).exit(TAKEN);
    expect(terms()).toHaveLength(5);
    expect(new Set(terms().map(sessionOf)).size).toBe(5);
    expect(frames()).toEqual([failed("sp_1", ALL_TAKEN)]);
    expect(saved()).toEqual([]);
  });

  it("3. never picks the ID of an Agent it runs, and can still stop that Agent", () => {
    const host = start([session("aaaa"), session("aaaa", 2), session("bbbb")]);
    const running = runs("aaaa");
    ask("sp_2");
    expect(terms().map(sessionOf)).toEqual([session("aaaa"), session("bbbb")]);
    expect(savedIds()).toEqual([id("aaaa"), id("bbbb")]);
    expect(saved()[0]?.sessionId).toBe(session("aaaa"));
    expect(host.agents().map((a) => a.sessionId)).toEqual([session("aaaa"), session("bbbb")]);

    control("stop", "aaaa");
    expect(running.signals).toEqual(["SIGTERM"]);
    running.exit(143);
    expect(savedIds()).toEqual([id("bbbb")]);
    expect(frames()).toEqual([]);
  });

  it("4. never picks the ID of an Agent it has paused, and can still resume it", () => {
    start([session("aaaa"), session("aaaa", 2), session("bbbb")]);
    isPaused("aaaa");
    ask("sp_2");
    expect(terms().map(sessionOf)).toEqual([session("aaaa"), session("bbbb")]);
    expect(saved()).toContainEqual(expect.objectContaining({ sessionId: session("aaaa"), paused: true }));

    control("resume", "aaaa");
    expect(term(-1).args).toContain("--resume");
    expect(term(-1).args).toContain(session("aaaa"));
    registers(term(-1), "aaaa");
    expect(saved().find((a) => a.agent === id("aaaa"))).not.toHaveProperty("paused");
    expect(frames()).toEqual([]);
  });

  it("5. counts its own IDs as tries, and starts nothing when all five are its own", () => {
    const own = [2, 3, 4, 5, 6].map((n) => session("aaaa", n));
    start([session("aaaa"), ...own, session("aaaa", 7), session("aaaa", 8)]);
    runs("aaaa");
    ask("sp_2");
    expect(terms()).toHaveLength(1);
    expect(frames().splice(0)).toEqual([failed("sp_2", ALL_TAKEN)]);

    // Two of its own, then three that the Channel refuses: five in all.
    ask("sp_3");
    for (let n = 0; n < 3; n++) term(-1).exit(TAKEN);
    expect(terms()).toHaveLength(4);
    expect(frames()).toEqual([failed("sp_3", ALL_TAKEN)]);
    expect(savedIds()).toEqual([id("aaaa")]);
  });

  it("6. gives all tries one 90 s, and starts nothing after it", () => {
    start();
    ask("sp_1");
    vi.advanceTimersByTime(60_000);
    term(0).exit(TAKEN);
    expect(terms()).toHaveLength(2);
    vi.advanceTimersByTime(29_999);
    expect(frames()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(frames()).toEqual([failed("sp_1", TIMED_OUT)]);
    expect(term(1).signals).toEqual(["SIGTERM"]);
    term(1).exit(TAKEN);
    vi.advanceTimersByTime(90_000);
    expect(terms()).toHaveLength(2);
    expect(frames()).toHaveLength(1);
    expect(saved()).toEqual([]);
  });

  it("7. starts nothing after a stop, after a shutdown, or after the trust dialog", () => {
    const host = start([session("aaaa"), session("bbbb"), session("cccc")]);
    ask("sp_1");
    control("stop", "aaaa");
    term(0).exit(TAKEN);
    expect(terms()).toHaveLength(1);
    expect(frames().splice(0)).toEqual([failed("sp_1", GENERAL)]);

    ask("sp_2");
    term(1).print(TRUST_DIALOG);
    term(1).exit(TAKEN);
    expect(terms()).toHaveLength(2);
    expect(frames().splice(0)).toEqual([failed("sp_2", "the folder is not trusted: run claude there once")]);

    ask("sp_3");
    void host.shutdown();
    term(2).exit(TAKEN);
    expect(terms()).toHaveLength(3);
    expect(frames()).toEqual([]);
    // As before: the next Host finds it, and its resume is refused.
    expect(savedIds()).toEqual([id("cccc")]);

    // A request that was on its way when the Host began to close, so nobody told its wrapper to end.
    ask("sp_4");
    const count = terms().length;
    term(-1).exit(TAKEN);
    expect(terms()).toHaveLength(count);
    expect(frames()).toEqual([]);
  });

  it("8. asks its own limits again before each try", () => {
    const host = start();
    ask("sp_1", { by: "bob" });
    // What an allow-list change from the owner's Dashboard does (`changeAllow`).
    const inside = host as unknown as { limits: { allow: string[] } };
    inside.limits = { ...inside.limits, allow: [] };
    term(0).exit(TAKEN);
    expect(terms()).toHaveLength(1);
    expect(frames().splice(0)).toEqual([
      failed(
        "sp_1",
        "bob is not allowed on this Host: shlok has to run `switchboard host install --allow bob` on this machine",
      ),
    ]);

    ask("sp_2");
    rmSync(work, { recursive: true });
    term(1).exit(TAKEN);
    expect(terms()).toHaveLength(2);
    expect(frames()).toEqual([failed("sp_2", `${work} does not exist on this Host`)]);
    expect(saved()).toEqual([]);
  });

  it("9. keeps its place under the cap while it tries again", () => {
    start([], { maxAgents: 1 });
    ask("sp_1");
    term(0).exit(TAKEN);
    ask("sp_2");
    expect(terms()).toHaveLength(2);
    expect(term(1).env.SWITCHBOARD_SPAWN).toBe("sp_1");
    expect(frames()).toEqual([failed("sp_2", "this Host runs at most 1 Agent at once")]);
  });
});

describe("a start that fails", () => {
  /** Starts an Agent whose terminal shows the marker, and ends it. */
  function endsWith(spawn: string, exitCode: number, signal = 0, before = () => {}) {
    const count = terms().length;
    ask(spawn);
    term(-1).print(`switchboard: something about ${MARKER}`);
    before();
    term(-1).exit(exitCode, signal);
    expect(terms(), `no other try after ${exitCode}`).toHaveLength(count + 1);
    expect(logged(MARKER), `the log after ${exitCode}`).toHaveLength(1);
    lines = [];
    return frames().splice(0);
  }

  it("10. gives each code from 82 to 87 its exact sentence, once", () => {
    start();
    const sentences: Record<number, string> = {
      82: "the Channel refused it; see the Host's log",
      83: "the Channel answered with an error; see the Host's log",
      84: "the folder could not be confirmed as a plain clone of this Channel's repo; see the Host's log",
      85: "no valid sign-in to Switchboard was found on the Host's computer; see the Host's log",
      86: "the Agent to continue from could not be read from the Channel; see the Host's log",
      87: "Claude Code ended before it reported that its session started; see the Host's log",
    };
    for (const [code, reason] of Object.entries(sentences)) {
      expect(endsWith(`sp_${code}`, Number(code))).toEqual([failed(`sp_${code}`, reason)]);
    }
    expect(saved()).toEqual([]);
  });

  it("11. gives the general sentence for every other exit, for a signal and for a stopped start, and does not try again", () => {
    start([session("aaaa")]);
    expect(endsWith("sp_stopped", 82, 0, () => control("stop", "aaaa"))).toEqual([failed("sp_stopped", GENERAL)]);
    for (const code of [0, 1, 2, 80, 88, 143, 255]) {
      expect(endsWith(`sp_${code}`, code)).toEqual([failed(`sp_${code}`, GENERAL)]);
    }
    expect(endsWith("sp_signal", 0, 9)).toEqual([failed("sp_signal", GENERAL)]);
    expect(endsWith("sp_signal_82", 82, 9)).toEqual([failed("sp_signal_82", GENERAL)]);
  });

  it("13. answers a start that throws with the general sentence, on the first try and on a later one, and keeps running", () => {
    start();
    fake.broken = true;
    ask("sp_1");
    expect(frames().splice(0)).toEqual([failed("sp_1", GENERAL)]);
    expect(logged(MARKER)).toHaveLength(1);

    fake.broken = false;
    ask("sp_2");
    fake.broken = true;
    expect(() => term(0).exit(TAKEN)).not.toThrow();
    expect(frames().splice(0)).toEqual([failed("sp_2", GENERAL)]);
    expect(saved()).toEqual([]);

    fake.broken = false;
    ask("sp_3");
    expect(terms()).toHaveLength(2);
    expect(frames()).toEqual([]);
  });
});

describe("a resume", () => {
  it("12. is never given another ID, nor the Host's repo: one asked for, one after a crash, one after a restart", async () => {
    const host = start([session("aaaa"), session("bbbb")]);
    const resumes = (on: Term, short: string) => {
      expect(on.args).toContain("--resume");
      expect(on.args[on.args.indexOf("--resume") + 1]).toBe(session(short));
      expect(on.args).not.toContain("--repo");
      expect(on.args).not.toContain("--session-id");
      expect(on.env).not.toHaveProperty("SWITCHBOARD_SPAWN");
    };
    isPaused("aaaa");
    control("resume", "aaaa");
    expect(terms()).toHaveLength(2);
    resumes(term(1), "aaaa");
    term(1).exit(TAKEN);
    expect(terms()).toHaveLength(2);
    expect(saved()).toEqual([expect.objectContaining({ sessionId: session("aaaa"), paused: true })]);

    const crashes = runs("bbbb");
    crashes.exit(1);
    expect(terms()).toHaveLength(4);
    resumes(term(3), "bbbb");
    registers(term(3), "bbbb");

    const ended = host.shutdown();
    term(3).exit(0, 15);
    await ended;
    start();
    expect(terms()).toHaveLength(5);
    resumes(term(4), "bbbb");
    term(4).exit(TAKEN);
    expect(terms()).toHaveLength(5);
  });

  it("14. that never registered is answered with the fixed sentence, and the Agent stays paused", () => {
    start([session("aaaa")]);
    isPaused("aaaa");
    const ways: Record<string, (on: Term) => void> = {
      "an early exit": (on) => on.exit(1),
      "90 s": (on) => {
        vi.advanceTimersByTime(90_000);
        expect(on.signals).toEqual(["SIGTERM"]);
        on.exit(0, 15);
      },
      "the trust dialog": (on) => {
        on.print(TRUST_DIALOG);
        on.print(MARKER);
        expect(on.signals).toEqual(["SIGTERM"]);
        on.exit(0, 15);
      },
    };
    for (const [way, end] of Object.entries(ways)) {
      lines = [];
      control("resume", "aaaa");
      term(-1).print(`cannot read ${MARKER}`);
      end(term(-1));
      expect(frames().splice(0), way).toEqual([
        { type: "host.control.failed", action: "resume", agent: id("aaaa"), by: "shlok", reason: NOT_RESUMED },
      ]);
      expect(logged(MARKER), way).toHaveLength(1);
      expect(saved(), way).toEqual([expect.objectContaining({ sessionId: session("aaaa"), paused: true })]);
    }
  });
});
