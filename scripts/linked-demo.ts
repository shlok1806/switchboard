// A linked Channel on this Mac, to see its live updates in two browser windows
// (m1/p3/B4A4A_3B_PLAN.md, section 11). The Dashboard has no screen to link a repo or to
// accept an invitation, so this does both, for two made-up people:
//
//   npm run linked-demo              in worker/: starts everything and prints the steps
//   npm run linked-demo -- --check   the same without a browser: checks it, then ends
//
// It runs `npm run dev` beside a stand-in for GitHub and for Jev, both on 127.0.0.1 only, so
// nothing anybody writes here leaves the Mac. Every secret is made in memory for this run, and
// none is printed. It never reads `.dev.vars`, the file with a developer's real secrets:
//
// - wrangler opens that file only without an `--env-file`; it always gets one, which is empty.
//   Every setting goes in as `--var`, which also wins over any file.
// - wrangler's environment is built from nothing (`environment`), so it finds no secret there.
// - It is told to take no setting from a file or from its environment. Should it do so after
//   all, it says "Using secrets defined in", and this stops.
//
// It ends only what it started, and removes its one temporary folder: when it is done, after an
// error and after Ctrl-C. So package.json starts it with `node --import tsx`: the `tsx` command
// kills a script that is busy for 60 ms after a Ctrl-C, and then nothing would be cleaned up.

import { type ChildProcess, spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { type ChannelEvent, channelApiBase, SESSION_COOKIE, type StreamMessage } from "../shared/src/index";

const PORT = 8799;
/** Where the browser goes. The Worker itself listens on 127.0.0.1 only. */
const SITE = `http://localhost:${PORT}`;
const WORKER = join(dirname(fileURLToPath(import.meta.url)), "..", "worker");
const REPO = "demo/linked";
/** The only people the stand-in knows. Neither is anybody's account. */
const PEOPLE = { alice: { id: 1001, permission: "admin" }, bob: { id: 1002, permission: "read" } } as const;
type Login = keyof typeof PEOPLE;
const isLogin = (name: unknown): name is Login => typeof name === "string" && Object.hasOwn(PEOPLE, name);

/** The first start builds the Dashboard, and may install its packages before that. */
const START_MS = 300_000;
const ANSWER_MS = 20_000;
const STOP_MS = 10_000;

/** An end that needs one sentence and no stack. */
class Stop extends Error {}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const secret = () => randomBytes(32).toString("base64url");

/** Every secret and session of this run. Nothing printed holds one. */
const secrets = new Set<string>();
function keep(value: string): string {
  for (const line of value.split("\n")) if (line.length >= 16) secrets.add(line);
  return value;
}
function hide(text: string): string {
  let shown = text;
  for (const value of secrets) shown = shown.replaceAll(value, "[hidden]");
  return shown;
}
const say = (text: string) => console.log(hide(text));

/* ── The stand-in for GitHub and Jev ──────────────────────── */

interface Answer {
  status?: number;
  body?: unknown;
  html?: string;
  location?: string;
}

/** What the Worker asks of GitHub and of Jev, for one repo with one Issue. It keeps everything in memory. */
class StandIn {
  url = "";
  /** What a sign-in was approved as: by the web flow's code, the device's code and the user's token. */
  private readonly codes = new Map<string, Login>();
  private readonly devices = new Map<string, { userCode: string; login?: Login }>();
  private readonly tokens = new Map<string, Login>();
  private readonly issue = {
    number: 1,
    title: "Try the linked Channel",
    body: "A Task of the demo. It exists on this Mac only.",
    labels: [] as string[],
    assignees: [] as string[],
    comments: 0,
  };
  private readonly server: Server = createServer((request, response) => {
    void this.answer(request)
      .catch((): Answer => ({ status: 500, body: { message: "The stand-in failed." } }))
      .then(({ status = 200, body, html, location }) => {
        response.writeHead(location === undefined ? status : 302, {
          "Content-Type": html === undefined ? "application/json" : "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          ...(location === undefined ? {} : { Location: location }),
        });
        response.end(html ?? (body === undefined ? "" : JSON.stringify(body)));
      });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
  /** The person at the device's page says yes. */
  approve(userCode: string, login: Login): void {
    for (const device of this.devices.values()) if (device.userCode === userCode) device.login = login;
  }

  private page(title: string, link: (login: Login) => string): Answer {
    const people = Object.keys(PEOPLE).filter(isLogin);
    const buttons = people.map((login) => `<p><a href="${link(login)}">${login}</a></p>`).join("");
    return {
      html: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><style>body{font:16px system-ui;max-width:24rem;margin:15vh auto;padding:0 1rem}
a{display:block;padding:.8rem;border:1px solid #888;border-radius:6px;text-align:center;color:inherit;text-decoration:none}
a:hover,a:focus{background:#eee}</style><h1>${title}</h1>
<p>This is the demo's stand-in for GitHub, on this Mac. Both people are made up.</p>${buttons}</html>`,
    };
  }

  private async answer(request: IncomingMessage): Promise<Answer> {
    const url = new URL(request.url ?? "/", this.url);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const at = `${request.method} ${url.pathname}`;
    if (at === "GET /login/oauth/authorize") return this.authorize(url);
    if (at === "GET /login/device") {
      const login = url.searchParams.get("as");
      if (!isLogin(login)) return this.page("Who signs in with the code?", (name) => `/login/device?as=${name}`);
      for (const device of this.devices.values()) device.login ??= login;
      return { html: `<!doctype html><title>Done</title><p>Signed in as ${login}. Go back to the other page.</p>` };
    }
    if (at === "POST /login/device/code") {
      const code = keep(secret());
      const userCode = `DEMO-${randomBytes(2).toString("hex").toUpperCase()}`;
      this.devices.set(code, { userCode });
      const uri = `${this.url}/login/device`;
      return {
        body: { device_code: code, user_code: userCode, verification_uri: uri, interval: 1, expires_in: 600 },
      };
    }
    if (at === "POST /login/oauth/access_token") {
      const form = new URLSearchParams(text);
      const code = form.get("code") ?? form.get("device_code") ?? "";
      const login = this.codes.get(code) ?? this.devices.get(code)?.login;
      if (login === undefined)
        return { body: { error: this.devices.has(code) ? "authorization_pending" : "bad_verification_code" } };
      this.codes.delete(code);
      this.devices.delete(code);
      const token = keep(secret());
      this.tokens.set(token, login);
      return { body: { access_token: token, token_type: "bearer" } };
    }
    if (at === "GET /user") {
      const login = this.tokens.get((request.headers.authorization ?? "").replace(/^Bearer /, ""));
      return login === undefined ? { status: 401, body: {} } : { body: { id: PEOPLE[login].id, login } };
    }
    if (at === "POST /jev") {
      const probabilities = { drop: 0.1, queue: 0.8, interrupt: 0.1 };
      const verdict = { type: "choice", choice: "queue", confidence: 0.8, probabilities };
      return { body: { model: "stand-in", answers: { verdict } } };
    }
    if (at === "POST /app/installations/1/access_tokens") {
      const expires = new Date(Date.now() + 3_600_000).toISOString();
      return { status: 201, body: { token: keep(secret()), expires_at: expires } };
    }
    const repo = `/repos/${REPO}`;
    if (url.pathname !== repo && !url.pathname.startsWith(`${repo}/`)) return { status: 404, body: {} };
    return this.repo(request.method ?? "GET", url.pathname.slice(repo.length), text);
  }

  /** GitHub's page "who are you?", which sends the browser back to the demo's own Worker and nowhere else. */
  private authorize(url: URL): Answer {
    const back = url.searchParams.get("redirect_uri") ?? "";
    const own = [SITE, `http://127.0.0.1:${PORT}`].map((origin) => `${origin}/auth/github/callback`);
    if (!own.includes(back)) return { status: 400, html: "This stand-in signs in to the demo only." };
    const login = url.searchParams.get("as");
    const query = (extra: Record<string, string>) =>
      new URLSearchParams({ ...extra, state: url.searchParams.get("state") ?? "" }).toString();
    // URLSearchParams escapes quotes and angle brackets, so the state cannot add to the page.
    if (!isLogin(login))
      return this.page("Who signs in?", (name) => `/login/oauth/authorize?${query({ redirect_uri: back, as: name })}`);
    const code = keep(secret());
    this.codes.set(code, login);
    return { location: `${back}?${query({ code })}` };
  }

  private repo(method: string, path: string, text: string): Answer {
    const { issue } = this;
    const shown = {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: "open",
      html_url: `${this.url}/${REPO}/issues/1`,
      repository_url: `${this.url}/repos/${REPO}`,
      user: { login: "alice" },
      labels: issue.labels.map((name) => ({ name })),
      assignees: issue.assignees.map((login) => ({ login })),
      sub_issues_summary: { total: 0 },
      issue_dependencies_summary: { blocked_by: 0 },
    };
    if (method === "GET") {
      if (path === "") return { body: { full_name: REPO, default_branch: "main" } };
      if (path === "/installation") return { body: { id: 1 } };
      if (path === "/issues") return { body: [shown] };
      if (path === "/issues/1") return { body: shown };
      const login = /^\/collaborators\/([^/]+)\/permission$/.exec(path)?.[1];
      if (!isLogin(login)) return { status: 404, body: {} };
      const { id, permission } = PEOPLE[login];
      return { body: { permission, role_name: permission, user: { id, login } } };
    }
    // What the Channel writes when somebody takes or gives back the Task.
    const input = (text === "" ? {} : JSON.parse(text)) as { body?: string; labels?: string[]; assignees?: string[] };
    const change = (list: string[], names: string[]) =>
      method === "POST" ? [...new Set([...list, ...names])] : list.filter((name) => !names.includes(name));
    const label = /^\/issues\/1\/labels\/(.+)$/.exec(path)?.[1];
    if (path === "/issues/1/assignees") issue.assignees = change(issue.assignees, input.assignees ?? []);
    else if (path === "/issues/1/labels") issue.labels = change(issue.labels, input.labels ?? []);
    else if (label !== undefined) issue.labels = change(issue.labels, [decodeURIComponent(label)]);
    else if (path === "/issues/1" && method === "PATCH") issue.body = input.body ?? issue.body;
    else if (path === "/issues/1/comments") return { status: 201, body: { id: ++issue.comments } };
    else if (!path.startsWith("/issues/comments/")) return { status: 404, body: {} };
    return { body: shown };
  }
}

/* ── The Worker ───────────────────────────────────────────── */

/** Everything wrangler and what it starts get from this shell, and the switches they need. No other name passes. */
function environment(folder: string): Record<string, string> {
  const env: Record<string, string> = {
    // In the demo's own folder, because wrangler leaves folders in it.
    TMPDIR: join(folder, "tmp"),
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_SEND_ERROR_REPORTS: "false",
    // wrangler asks npm for a newer version when it shows its banner, and Cloudflare where this Mac is.
    WRANGLER_HIDE_BANNER: "true",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    // Takes no setting from `--env-file` or from this environment either, so it has no reason to say it did.
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
    // Neither keeps a log: it would hold the `--var` values. npm also deletes the logs beyond its
    // limit, so it gets a folder of its own, and those of this Mac's user stay.
    WRANGLER_WRITE_LOGS: "false",
    npm_config_logs_max: "0",
    npm_config_logs_dir: join(folder, "npm-logs"),
    npm_config_update_notifier: "false",
    // Apart from any other `wrangler dev` on this Mac.
    WRANGLER_REGISTRY_PATH: join(folder, "registry"),
    // The Dashboard talks to the Worker it came from, whatever a file in dashboard/ says.
    VITE_CHANNEL_URL: "",
  };
  for (const name of ["PATH", "HOME", "LANG", "TERM"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Whether anything on this Mac answers at the port. The browser may try ::1 before 127.0.0.1. */
async function portTaken(): Promise<boolean> {
  const answers = (host: string) =>
    new Promise<boolean>((resolve) => {
      const socket = connect({ host, port: PORT });
      const end = (taken: boolean) => {
        socket.destroy();
        resolve(taken);
      };
      socket.once("connect", () => end(true));
      socket.once("error", () => end(false));
      socket.setTimeout(2_000, () => end(true));
    });
  return (await answers("127.0.0.1")) || (await answers("::1"));
}

/** `npm run dev`, its own process group, and what it says. */
class DevWorker {
  /** The end of what it said, for an error. */
  private tail: string[] = [];
  private servesDashboard = false;
  private readonly child: ChildProcess;

  constructor(folder: string, vars: Record<string, string>, fail: (why: Error) => void) {
    mkdirSync(join(folder, "tmp"));
    const noSettings = join(folder, "empty.env");
    writeFileSync(noSettings, "");
    this.child = spawn(
      "npm",
      [
        ...["run", "--silent", "dev", "--", "--ip", "127.0.0.1", "--port", String(PORT)],
        ...["--persist-to", join(folder, "state"), "--env-file", noSettings],
        ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]),
        "--show-interactive-dev-session=false",
      ],
      // Detached: a group of its own, so that all of it, and nothing else, can be ended.
      { cwd: WORKER, env: environment(folder), stdio: ["ignore", "pipe", "pipe"], detached: true },
    );
    this.child.once("error", (error) => fail(new Stop(`npm could not be started: ${error.message}`)));
    this.child.once("exit", () => fail(new Stop(`The dev command ended by itself.\n${this.said()}`)));
    for (const stream of [this.child.stdout, this.child.stderr]) {
      let rest = "";
      stream?.setEncoding("utf8").on("data", (data: string) => {
        const lines = (rest + data).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) this.read(stripVTControlCharacters(line), fail);
      });
    }
  }

  private read(line: string, fail: (why: Error) => void): void {
    this.tail = [...this.tail, line].slice(-25);
    if (/Using secrets defined in/i.test(line))
      fail(new Stop(`wrangler took settings from somewhere else than this script, so it is stopped. It said: ${line}`));
    if (/serving the stopgap page/.test(line))
      fail(
        new Stop(
          `The Dashboard did not build, so the dev command serves the stopgap page. Try \`npm run build\` in dashboard/.\n${this.said()}`,
        ),
      );
    if (/serving the Dashboard from/.test(line)) this.servesDashboard = true;
  }
  private said(): string {
    return `The last lines of the dev command:\n${this.tail.join("\n")}`;
  }

  async ready(): Promise<void> {
    for (const until = Date.now() + START_MS; Date.now() < until; await sleep(250)) {
      const config = await fetch(`${SITE}/auth/config`)
        .then(async (response) => (await response.json()) as { configured?: boolean; repos?: string[] })
        .catch(() => null);
      if (config === null) continue;
      if (config.configured !== true || config.repos?.join() !== REPO)
        throw new Stop(`Port ${PORT} does not answer as the demo's Worker.`);
      if (!this.servesDashboard)
        throw new Stop(`The dev command did not say that it serves the Dashboard.\n${this.said()}`);
      return;
    }
    throw new Stop(`The Worker did not answer within ${START_MS / 1000} seconds.\n${this.said()}`);
  }

  /** Signals its group; false when nobody is left in it. */
  signal(signal: NodeJS.Signals | 0): boolean {
    if (this.child.pid === undefined) return false;
    try {
      process.kill(-this.child.pid, signal);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
  async stop(): Promise<void> {
    const gone = async (ms: number) => {
      for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) if (!this.signal(0)) return true;
      return false;
    };
    this.signal("SIGTERM");
    if (await gone(STOP_MS)) return;
    this.signal("SIGKILL");
    await gone(STOP_MS);
  }
}

/* ── The people, through the public API ───────────────────── */

interface Reply {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: the demo reads a few fields of many answers.
  body: any;
}

/** One person, signed in as a browser is: by the session cookie, from the site's own origin. */
class Person {
  private constructor(
    readonly login: Login,
    private readonly session: string,
  ) {}

  static async signIn(login: Login, standIn: StandIn): Promise<Person> {
    const post = async (path: string, body: unknown): Promise<Reply> => {
      const response = await fetch(`${SITE}${path}`, { method: "POST", body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const device = await post("/auth/device/code?destination=native", {});
    standIn.approve(String(device.body.userCode), login);
    const answer = await post("/auth/device/token", { destination: "native", deviceCode: device.body.deviceCode });
    if (typeof answer.body.session !== "string") throw new Stop(`${login} could not sign in (${answer.status}).`);
    return new Person(login, keep(answer.body.session));
  }

  headers(): Record<string, string> {
    return { Cookie: `${SESSION_COOKIE}=${this.session}`, Origin: SITE };
  }
  async ask(method: string, path: string, body?: unknown, revision?: number): Promise<Reply> {
    const response = await fetch(`${SITE}${path}`, {
      method,
      headers: {
        ...this.headers(),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...(revision === undefined ? {} : { "If-Match": String(revision) }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  /** As `ask`, for what has to work. */
  async must(what: string, ...call: Parameters<Person["ask"]>): Promise<Reply["body"]> {
    const { status, body } = await this.ask(...call);
    if (status < 200 || status > 299)
      throw new Stop(
        `${this.login} could not ${what}: ${status} ${JSON.stringify(body?.error?.reason ?? body?.reason)}`,
      );
    return body;
  }
}

interface World {
  alice: Person;
  bob: Person;
  workspace: string;
}

/** Alice's Organization and Workspace, Bob in it as a viewer, and the repo linked to it. */
async function seed(standIn: StandIn): Promise<World> {
  const alice = await Person.signIn("alice", standIn);
  const bob = await Person.signIn("bob", standIn);
  const m1 = "/api/m1";
  const org = await alice.must("create an Organization", "POST", `${m1}/organizations`, { name: "Demo" });
  const made = await alice.must("create a Workspace", "POST", `${m1}/organizations/${org.value.id}/workspaces`, {
    name: "Linked demo",
    description: "The Workspace of the demo's repo.",
    acceptManager: true,
  });
  const workspace = `${m1}/workspaces/${encodeURIComponent(made.value.id)}`;
  const invitation = await alice.must("invite Bob", "POST", `${workspace}/members`, {
    githubId: String(PEOPLE.bob.id),
    organizationRole: "member",
    workspaceRole: "viewer",
  });
  const accept = `${m1}/invitations/${encodeURIComponent(invitation.value.id)}/accept`;
  await bob.must("accept the invitation", "POST", accept, {});
  const link = await alice.must("link the repo", "POST", `${workspace}/channel`, { repo: REPO });
  if (link.value?.phase !== "done") throw new Stop("The repo was not linked to the end.");
  return { alice, bob, workspace };
}

/* ── --check ──────────────────────────────────────────────── */

const api = channelApiBase(REPO);

/** The status a new stream of `person` gets: 101 when it is let in. */
function streamStatus(person: Person): Promise<number> {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString("base64");
    const upgrade = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13" };
    const request = httpRequest(`${SITE}${api}/api/stream?after=0`, {
      headers: { ...person.headers(), ...upgrade, "Sec-WebSocket-Key": key },
      timeout: ANSWER_MS,
    });
    const end = (status: number | undefined) => {
      request.destroy();
      resolve(status ?? 0);
    };
    request.once("response", (response) => end(response.statusCode));
    request.once("upgrade", (response) => end(response.statusCode));
    request.once("timeout", () => request.destroy(new Stop("The stream did not answer.")));
    request.once("error", reject);
    request.end();
  });
}

async function check({ alice, bob, workspace }: World): Promise<void> {
  const ok = (what: string, holds: boolean, saw: unknown) => {
    if (!holds) throw new Stop(`Not as expected: ${what}. Seen: ${JSON.stringify(saw)}`);
    say(`ok  ${what}`);
  };
  const within = async <T>(what: string, look: () => T | undefined): Promise<T> => {
    for (const until = Date.now() + ANSWER_MS; Date.now() < until; await sleep(20)) {
      const seen = look();
      if (seen !== undefined) return seen;
    }
    throw new Stop(`Not within ${ANSWER_MS / 1000} seconds: ${what}.`);
  };
  const roster = (person: Person) => person.ask("GET", `${workspace}/roster`);

  const { body: hers } = await roster(alice);
  const { body: his } = await roster(bob);
  const [aliceId, bobId] = [hers.value.you.personId, his.value.you.personId] as [string, string];
  ok("Alice's Workspace page names Bob to her", hers.profiles[bobId]?.login === "bob", hers.profiles);
  ok("Bob's Workspace page does not name Alice to him", his.profiles[aliceId] === undefined, his.profiles);
  ok(
    "Both may read the Channel",
    [hers, his].every((r) => r.value.you.actions.includes("channel.history.read")),
    his,
  );
  ok("The Channel has its Task", (await bob.ask("GET", `${api}/api/tasks`)).body?.tasks?.length === 1, "no Task");

  // Node's WebSocket takes headers, which its DOM type does not know. A browser sends these two by itself.
  const options = { headers: bob.headers() } as unknown as string[];
  const stream = new WebSocket(`${SITE.replace("http", "ws")}${api}/api/stream?after=0`, options);
  const events: ChannelEvent[] = [];
  let open = false;
  let closed: number | undefined;
  stream.onopen = () => {
    open = true;
  };
  stream.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as StreamMessage;
    if (message.type === "event") events.push(message.event);
  };
  stream.onclose = ({ code }) => {
    closed = code;
  };
  await within("Bob's stream opens", () => open || undefined);
  say("ok  Bob's stream is open");

  const text = "Hello from Alice";
  await alice.must("post an Update", "POST", `${api}/api/updates`, { text });
  const event = await within("Alice's Update reaches Bob", () =>
    events.find((e) => e.type === "update" && e.payload.text === text),
  );
  const actor = event.actor as { kind: string; personId?: string };
  ok("Alice's Update reached Bob live, by her Person ID", actor.personId === aliceId, actor);
  ok("It does not name her", !JSON.stringify(event).toLowerCase().includes('"alice"'), event);

  const { body: now } = await roster(alice);
  const remove = { reason: "The demo removes him" };
  const member = `${workspace}/members/${encodeURIComponent(bobId)}`;
  await alice.must("remove Bob", "DELETE", member, remove, now.value.policyRevision);
  ok("Bob's stream is closed with 4403", (await within("Bob's stream closes", () => closed)) === 4403, closed);
  await alice.must("post another Update", "POST", `${api}/api/updates`, { text: "Bob is gone" });
  ok("He cannot open it again (404)", (await streamStatus(bob)) === 404, "another status");
  const probe = await bob.ask("GET", `${api}/api/relay`);
  ok("The page's question whether he still has access gets 404", probe.status === 404, probe);
  ok("Alice still can open hers (101)", (await streamStatus(alice)) === 101, "another status");
  ok("Nothing reached Bob after his removal", events.filter((e) => e.type === "update").length === 1, events);
}

/* ── Start and stop ───────────────────────────────────────── */

const STEPS = `
Ready. Use Chrome or Firefox: Safari may refuse the sign-in cookie here. Leave this running.

1. Window A: open ${SITE}/#/org and press "Sign in with GitHub". On the stand-in's page choose alice.
   Open the Organization "Demo", then the Workspace "Linked demo", and follow the link ${REPO} under its name.
2. Window B, a private window or another browser: the same, as bob.
3. In A, open Activity and post an Update. It appears in both windows without a reload.
   A shows it by alice. B shows it by "Person" and a short ID, because a viewer may not see who the
   members are. Neither top bar lists the other person.
4. In A, open ${SITE}/#/org again, go to the Workspace, press Remove beside @bob and confirm it.
   Follow the link ${REPO} again and post another Update.
5. B gets nothing more. Within about ten seconds its page is empty and says that access is gone.
6. Press Ctrl-C here. Nothing is left.

${SITE}/${REPO}, typed in the same window, works as well as the link.
`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--check")) {
    console.error("Usage: npm run linked-demo [-- --check]\nIt always runs on this Mac, and takes no address.");
    return 2;
  }
  const checking = args.length > 0;

  let end: (why: Error | NodeJS.Signals) => void = () => {};
  const ended = new Promise<Error | NodeJS.Signals>((resolve) => {
    end = resolve;
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => end(signal));
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, (error) => end(error as Error));
  // A terminal that is gone cannot be written to; the clean-up still has to run.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

  if (await portTaken()) {
    console.error(
      `Port ${PORT} is in use on this Mac, perhaps by another linked-demo. End that first; nothing was started.`,
    );
    return 1;
  }
  const standIn = new StandIn();
  const folder = mkdtempSync(join(tmpdir(), "linked-demo-"));
  let worker: DevWorker | undefined;
  // For an end that skips the clean-up below.
  process.on("exit", () => {
    worker?.signal("SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  });

  const run = async (): Promise<"done"> => {
    await standIn.start();
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    say("Starting the Worker and building the Dashboard. This can take a minute.");
    worker = new DevWorker(
      folder,
      {
        SESSION_SECRET: keep(secret()),
        JEV_API_KEY: keep(secret()),
        GITHUB_WEBHOOK_SECRET: keep(secret()),
        GITHUB_APP_ID: "1",
        GITHUB_APP_PRIVATE_KEY: keep(privateKey.export({ type: "pkcs8", format: "pem" }).toString()),
        GITHUB_APP_CLIENT_ID: "linked-demo",
        GITHUB_APP_CLIENT_SECRET: keep(secret()),
        ALLOWED_REPOS: REPO,
        GITHUB_API_URL: standIn.url,
        GITHUB_WEB_URL: standIn.url,
        JEV_API_URL: `${standIn.url}/jev`,
        DEV_FAKE_GITHUB: "false",
      },
      end,
    );
    await worker.ready();
    const world = await seed(standIn);
    if (checking) await check(world);
    else {
      say(STEPS);
      await new Promise(() => {});
    }
    return "done";
  };
  const why = await Promise.race([run().catch((error: unknown) => error as Error), ended]);

  if (why instanceof Error) console.error(hide(why instanceof Stop ? why.message : (why.stack ?? String(why))));
  say(why === "done" ? "All as expected. Stopping." : "Stopping.");
  await worker?.stop();
  standIn.stop();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  say("Stopped. Nothing is left running, and the demo's folder is removed.");
  if (why instanceof Error) return 1;
  return why === "done" || !checking ? 0 : 130;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(hide(String((error as Error).stack ?? error)));
    process.exit(1);
  },
);
