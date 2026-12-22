// The screenshot tests (design.md, States): every view in each state it can be in, ready,
// loading, empty and error (and a failed read where a view has one). A ready view is drawn in
// light and dark at 1440 and 390 pixels wide (and light at 320 by 568); the other states, whose check is the marker,
// once in light at 1440 and once in dark at 390. Each page is drawn by the built Dashboard over
// the simulated Channel (`?mock=1&state=`, which also stops its clock and timed Events, so two
// runs draw the same pictures) in headless Chrome, and must show the state asked for: the
// marker `data-view-state` the state components set, or a drawn view with none. A phone picture
// must also not scroll sideways anywhere but the terminal's screen, and must reach all of its
// content (plan slice 12; PHONE_LAYOUT). A failed check fails the run. The pictures land in dashboard/screenshots/ (not committed), to look at.
//
//   npm run build && npm run shots
//
// CHROME names the browser when it is not at a usual place. SHOTS_ONLY=agents,tasks narrows
// the views.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "screenshots");

const VIEWS = ["now", "agents", "tasks", "canvas", "feed", "brief", "memory", "skills", "artifacts", "hosts"];
// Pages that show one thing: ready, loading, and an error page. With nothing on the Channel
// they have nothing to name, which is the error page too.
const PAGES = { agent: "agents/shlok%2Fclaude%2F7f3a", task: "tasks/12", artifact: "artifacts/bundle-size" };
const STATES = ["ready", "loading", "empty", "error"];
const DESK = [1440, 900];
const PHONE = [390, 844];
// The smallest phone still in use, where a view that cannot scroll loses the most.
const SMALL = [320, 568];
/** The theme and size each picture of a state is taken at. */
const SHOTS = {
  ready: [
    ["light", DESK],
    ["dark", DESK],
    ["light", PHONE],
    ["dark", PHONE],
    ["light", SMALL],
  ],
  other: [
    ["light", DESK],
    ["dark", PHONE],
  ],
};

const only = process.env.SHOTS_ONLY?.split(",");

/** What `data-view-state` must say: none for a ready view. */
function expected(page, state) {
  if (state === "ready") return null;
  if (page in PAGES && state === "empty") return "error";
  // A Channel with no Langfuse project shows the form to connect one: a drawn page.
  if (page === "settings" && state === "empty") return null;
  return state;
}

function cases() {
  const list = [];
  for (const state of STATES) {
    for (const view of VIEWS) list.push({ page: view, hash: view, state });
    for (const [page, hash] of Object.entries(PAGES)) list.push({ page, hash, state });
  }
  list.push({ page: "missing", hash: "no-such-page", state: "ready", want: "error" });
  // The views with a read of their own, failing while the Channel is up.
  for (const view of ["hosts", "brief", "memory", "skills", "artifacts"]) list.push({ page: view, hash: view, state: "read-error", want: "error" });
  // A skill open in the inspector, at an older version, with every file in full.
  list.push({ page: "skill", hash: "skills/release-notes/1", state: "ready" });
  // A skill with fonts and an image, each binary file shown by its size and SHA-256 (ADR 0050).
  list.push({ page: "skill-binary", hash: "skills/type-specimen", state: "ready" });
  // An artifact at an older version, and a small tool that runs its own script in the sandbox (ADR 0053).
  list.push({ page: "artifact-older", hash: "artifacts/bundle-size/1", state: "ready" });
  list.push({ page: "artifact-tool", hash: "artifacts/receipt-splitter", state: "ready" });
  // The Agent page's thinking orb in each state that has one (ADR 0047): `agent` above is the
  // Agent that needs you (listening); these are an idle one (breathing) and a running one (working).
  list.push({ page: "agent-idle", hash: "agents/shlok%2Fcodex%2Fc91e", state: "ready" });
  list.push({ page: "agent-running", hash: "agents/maya%2Fclaude%2F2b8d", state: "ready" });
  // An area's page of the Brief, with its age and author.
  list.push({ page: "brief-area", hash: "brief/api-client", state: "ready" });
  // The Channel's settings (ADR 0044), reached from the account menu rather than a key.
  for (const state of STATES) list.push({ page: "settings", hash: "settings", state });
  list.push({ page: "settings", hash: "settings", state: "read-error", want: "error" });
  // The Organization area (M1 Package 4), outside any Channel, over its own demo data: Org A as
  // its admin Alice, then as Bob, who contributes to Operations only, and as Dave, of Org B.
  const A = "11111111-1111-4111-8111-111111111111";
  const org = (page, hash, query = "", want) => list.push({ page, hash: `org${hash}`, query, state: "ready", ...(want ? { want } : {}) });
  org("org-list", "");
  org("org-workspaces", `/${A}`);
  org("org-workspace", `/${A}/w/${A}%3Aops`);
  org("org-people", `/${A}/people`);
  org("org-agents", `/${A}/agents`);
  org("org-audit", `/${A}/audit`);
  org("org-workspace-bob", `/${A}/w/${A}%3Aops`, "&as=bob");
  org("org-audit-bob", `/${A}/audit`, "&as=bob", "denied");
  org("org-private-bob", `/${A}/w/${A}%3Afin`, "&as=bob", "error");
  org("org-foreign-dave", `/${A}`, "&as=dave", "error");
  return list.filter((c) => !only || only.includes(c.page));
}

function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  const known = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = known.find((p) => existsSync(p));
  if (!found) throw new Error("No Chrome found. Set CHROME to its path.");
  return found;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tries of 100 ms that a server or a browser gets to start answering: 30 seconds, since a
// cold CI runner can be slow to start either.
const STARTUP = 300;

/** Sends `signal` to every process of the group `pgid`; false once there is none left. */
function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Polls `url` until it answers. `died` says why the thing that should answer is gone, if it is, which ends the wait at once. */
async function waitFor(url, what, tries = 100, died = () => null) {
  for (let i = 0; i < tries; i++) {
    const why = died();
    if (why) throw new Error(`${what} ${why}; it never answered at ${url}`);
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error(`${what} did not answer at ${url}`);
}

/** One CDP connection to a page target. */
async function connect(port, died) {
  const targets = await (await waitFor(`http://127.0.0.1:${port}/json`, "Chrome", STARTUP, died)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (pending.has(d.id)) {
      pending.get(d.id)(d);
      pending.delete(d.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  return { send, evaluate, close: () => ws.close() };
}

// What the page shows: its state marker, and whether a ready view is drawn: its fonts are in,
// it has its title, nothing in it is busy, and it holds content of its own (rows, cards,
// sections or a terminal), not just a head.
const PROBE = `(() => {
  const marked = document.querySelector("[data-view-state]");
  const main = document.querySelector("main");
  const drawn =
    !!main &&
    document.fonts.status === "loaded" &&
    !!main.querySelector("h1") &&
    !main.querySelector("[aria-busy=true]") &&
    main.querySelectorAll("li, tr, [role=row], article, section, canvas, .xterm").length > 0;
  return { state: marked ? marked.getAttribute("data-view-state") : null, drawn };
})()`;

// A phone picture's layout faults, as { fail, warn } lists of what and where. It fails when
// anything but the terminal's screen scrolls sideways, or when something sits past the bottom
// of the page (above the tab bar) with nothing that scrolls to it: html and body clip, so only
// a scrolling box reaches it. It warns when a box that clips sideways cuts its content.
const PHONE_LAYOUT = `(() => {
  const fail = [];
  const warn = [];
  const name = (el) => el.tagName.toLowerCase() + (el.getAttribute("aria-label") ? "[" + el.getAttribute("aria-label") + "]" : "." + String(el.className).split(" ")[0]);
  const page = document.scrollingElement;
  if (page.scrollWidth > page.clientWidth + 1) fail.push("the page scrolls sideways");
  const bar = document.querySelector('nav[aria-label="Views"]');
  const floor = bar ? bar.getBoundingClientRect().top : innerHeight;
  const scrolls = (el) => {
    const y = getComputedStyle(el).overflowY;
    return (y === "auto" || y === "scroll") && el.scrollHeight > el.clientHeight + 1;
  };
  const stranded = new Set();
  for (const el of document.querySelectorAll("body *")) {
    const css = getComputedStyle(el);
    const x = css.overflowX;
    if (el.scrollWidth > el.clientWidth + 1 && !el.matches("pre[aria-label=Screen]")) {
      if (x === "auto" || x === "scroll") fail.push(name(el) + " scrolls sideways");
      else if ((x === "hidden" || x === "clip") && css.textOverflow !== "ellipsis" && css.clip === "auto" && css.clipPath === "none") warn.push(name(el) + " clips its content sideways");
    }
    if (el.children.length > 0 || !el.textContent.trim()) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom <= floor + 1) continue;
    // Text kept for screen readers only is clipped on purpose, and an overlay is fixed in place.
    let reached = false;
    for (let up = el; up; up = up.parentElement) {
      const box = getComputedStyle(up);
      if ((up !== el && scrolls(up)) || box.position === "fixed" || box.clip !== "auto" || box.clipPath !== "none") {
        reached = true;
        break;
      }
    }
    if (!reached) stranded.add(name(el.parentElement ?? el));
  }
  for (const s of stranded) fail.push(s + " sits under the tab bar with nothing to scroll to it");
  return { fail, warn };
})()`;

async function main() {
  const previewPort = await freePort();
  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"], { cwd: root, stdio: "ignore" });
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "shots-"));
  // Detached, Chrome leads a process group of its own, which its helpers join: the group is
  // what gets killed, so no helper is left to write into the profile.
  const chrome = spawn(
    chromePath(),
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-sandbox",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  // How Chrome ended, once it has: startup stops waiting for a browser that is gone.
  let ended = null;
  chrome.once("exit", (code, signal) => {
    ended = signal ? `was killed by signal ${signal}` : `exited with code ${code}`;
  });
  chrome.once("error", (e) => {
    ended = `could not be started (${e.message})`;
  });
  const killChrome = () => signalGroup(chrome.pid, "SIGKILL");
  // On any way out the browser and the server go. The group no longer shares this run's
  // Ctrl-C, so the signals are turned into an exit, which runs this.
  process.on("exit", () => {
    killChrome();
    preview.kill();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  // The profile goes once the whole group has let go of it. A leftover temp dir is not a
  // failed run, so neither the wait nor the removal can fail it.
  const stop = async () => {
    killChrome();
    preview.kill();
    for (let i = 0; i < 100 && signalGroup(chrome.pid, 0); i++) await sleep(50);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (e) {
      console.warn(`Left ${profile} behind, it could not be removed (${e.code ?? e.message})`);
    }
  };

  const base = `http://127.0.0.1:${previewPort}/`;
  let page;
  try {
    await waitFor(base, "vite preview", STARTUP);
    page = await connect(debugPort, () => ended);
  } catch (e) {
    await stop();
    throw e;
  }
  await page.send("Page.enable");
  // Reduced motion stills the skeleton's pulse and every transition, so a picture never
  // catches one mid-move.
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  mkdirSync(out, { recursive: true });

  const failures = [];
  const warnings = [];
  let count = 0;
  for (const c of cases()) {
    const want = c.want ?? expected(c.page, c.state);
    for (const [theme, [w, h]] of c.state === "ready" && (c.want === undefined || c.query !== undefined) ? SHOTS.ready : SHOTS.other) {
      const name = `${c.state}-${c.page}-${theme}-${w}`;
      await page.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 640 });
      const state = `&state=${c.state}`;
      // A blank page between cases, so one case's page never answers for the next.
      await page.send("Page.navigate", { url: "about:blank" });
      await page.send("Page.navigate", { url: `${base}?mock=1&theme=${theme}${state}${c.query ?? ""}#/${c.hash}` });
      // Wait until the page shows the state asked for: a loading view keeps its skeleton, the
      // others settle on their marker, or a drawn view with none.
      let seen;
      for (let i = 0; i < 80; i++) {
        seen = await page.evaluate(PROBE);
        if (seen?.state === want && (want !== null || seen.drawn)) break;
        await sleep(100);
      }
      // Let fonts and late rows land before the picture.
      await sleep(400);
      seen = await page.evaluate(PROBE);
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
      count++;
      if (seen?.state !== want || (want === null && !seen.drawn)) {
        failures.push(`${name}: wanted ${want ?? "a ready view"}, saw ${seen?.state ?? (seen?.drawn ? "a ready view" : "nothing drawn")}`);
      }
      if (w < 640) {
        const layout = await page.evaluate(PHONE_LAYOUT);
        for (const f of layout.fail) failures.push(`${name}: ${f}`);
        for (const x of layout.warn) warnings.push(`${name}: ${x}`);
      }
    }
  }
  page.close();
  await stop();
  console.log(`${count} screenshots in ${out}`);
  if (warnings.length) console.warn(`${warnings.length} to look at:\n  ${[...new Set(warnings)].join("\n  ")}`);
  if (failures.length) {
    console.error(`${failures.length} did not show the state asked for:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
