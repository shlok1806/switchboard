import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import type { AuthConfigResponse, SignInProblem } from "@shared/index";
import { NoChannelScreen, SignInScreen } from "@/components/domain/join";
import { HttpChannelSource } from "@/data/http";
import { ChannelProvider, ChannelStore } from "@/data/store";
import { initDensity } from "@/lib/density";
import { apiBase, channelBase, channelRepo, deviceSignIn, devSignIn, signIn, wantsMock } from "@/lib/session";
import { initTheme } from "@/lib/theme";
import { isOrgHash } from "@/org/router";
import type { OrgSource } from "@/org/source";
import App from "./App";

const OrgApp = lazy(() => import("@/org/OrgApp").then((m) => ({ default: m.OrgApp })));

initTheme();
initDensity();

// After a deploy, an open tab may ask for route chunks that no longer exist.
// Reload once to pick up the new build instead of showing a blank view.
// At most one reload per 30 seconds, so a chunk that is truly missing cannot loop.
window.addEventListener("vite:preloadError", (event) => {
  const KEY = "switchboard.reloadedForBuildAt";
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return; // storage blocked: cannot guard against a loop, so do not reload
  }
  event.preventDefault();
  window.location.reload();
});

type Boot =
  | { kind: "starting" }
  | { kind: "no-channel" }
  | { kind: "sign-in"; repo: string; problem?: string; notConfigured?: string; devSignIn: boolean }
  | { kind: "ready"; store: ChannelStore }
  | { kind: "org"; source: OrgSource };

/** What a failed sign-in came back with (`?signin=`), in words. */
const SIGN_IN_PROBLEM: Record<SignInProblem, string> = {
  "not-configured": "GitHub App not configured.",
  "not-a-member": "That GitHub account does not have write access to this repo. Ask its owner to add you.",
  denied: "Sign-in was cancelled on GitHub.",
  expired: "The sign-in took too long. Try again.",
  failed: "GitHub sign-in did not work. Try again.",
  "not-allowed": "This Switchboard has no Channel for that repo.",
  "bad-state": "The sign-in link back from GitHub was not one this Switchboard made, or it was damaged. Try again, or use Sign in with a code.",
  "no-cookie": "The sign-in finished in a different browser, or your browser blocked the cookie. Use Sign in with a code.",
  "no-code": "GitHub did not send back a sign-in code. Try again, or use Sign in with a code.",
  "exchange-failed": "GitHub refused the sign-in code. Try again, or use Sign in with a code.",
  "login-failed": "GitHub would not say which account signed in. Try again, or use Sign in with a code.",
  "login-unusable": "That GitHub account name is not one Switchboard can use.",
};

/** Reads `?signin=` once and takes it off the URL, so a reload does not show it again. */
function takeSignInProblem(): string | undefined {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("signin") as SignInProblem | null;
  if (code === null) return undefined;
  url.searchParams.delete("signin");
  window.history.replaceState(null, "", url);
  return SIGN_IN_PROBLEM[code] ?? SIGN_IN_PROBLEM.failed;
}

async function authConfig(): Promise<AuthConfigResponse | null> {
  try {
    const res = await fetch(`${channelBase()}/auth/config`, { credentials: "include" });
    return res.ok ? ((await res.json()) as AuthConfigResponse) : null;
  } catch {
    return null;
  }
}

/**
 * Picks the data source. Production builds use the live Channel of the repo in the
 * path, `/<owner>/<repo>`, signed in with GitHub (ADR 0007): the session is an
 * HttpOnly cookie, so joining is how the Dashboard learns whether it has one.
 * `?mock=1` (and `npm run dev`, unless VITE_LIVE is set) runs the simulated
 * Channel, which is loaded on demand so it never ships in the live path.
 */
function Root() {
  const [boot, setBoot] = useState<Boot>({ kind: "starting" });

  // The Organization area and a Channel never share a page: crossing between them reloads.
  useEffect(() => {
    const org = isOrgHash(window.location.hash);
    const on = () => {
      if (isOrgHash(window.location.hash) !== org) window.location.reload();
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  useEffect(() => {
    // Back from native sign-in, which lands on `/`: return to the Organization area.
    try {
      const after = sessionStorage.getItem("switchboard.afterSignIn");
      if (after) {
        // Only native sign-in's landing page, `/`, returns there; an abandoned sign-in is forgotten.
        sessionStorage.removeItem("switchboard.afterSignIn");
        if (window.location.pathname === "/" && !window.location.hash)
          window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${after}`);
      }
    } catch {
      // storage blocked: nothing to return to
    }
    if (isOrgHash(window.location.hash)) {
      // Outside any Channel (M1 Package 4): its own data, signed in with the native session.
      void (async () => {
        if (wantsMock()) {
          const { MockOrgSource, MOCK_PEOPLE } = await import("@/org/mock");
          const as = new URLSearchParams(window.location.search).get("as");
          setBoot({ kind: "org", source: new MockOrgSource(as && as in MOCK_PEOPLE ? (as as keyof typeof MOCK_PEOPLE) : "alice") });
          return;
        }
        const { HttpOrgSource } = await import("@/org/source");
        setBoot({ kind: "org", source: new HttpOrgSource() });
      })();
      return;
    }
    if (wantsMock()) {
      const params = new URLSearchParams(window.location.search);
      const speed = Number(params.get("speed") ?? "1");
      const fleet = Number(params.get("agents") ?? "0");
      // `?state=` draws a Channel in that state for the screenshot tests, on a stopped clock.
      const MOCK_STATES = ["ready", "loading", "empty", "error", "read-error", "reloading"] as const;
      const state = MOCK_STATES.find((s) => s === params.get("state"));
      void (async () => {
        if (state) (await import("@/data/mock/clock")).freezeClock("2026-10-15T10:00:00.000Z");
        const { MockChannelSource } = await import("@/data/mock/mockSource");
        setBoot({
          kind: "ready",
          store: new ChannelStore(
            new MockChannelSource({
              speed: Number.isFinite(speed) && speed > 0 ? speed : 1,
              fleet: Number.isFinite(fleet) ? Math.min(fleet, 1000) : 0,
              state,
            }),
          ),
        });
      })();
      return;
    }
    const problem = takeSignInProblem();
    const repo = channelRepo();
    void (async () => {
      if (repo === null) {
        // At `/`: open the one Channel this Switchboard has, if there is just one.
        const config = await authConfig();
        const [only, ...more] = config?.repos ?? [];
        if (only !== undefined && more.length === 0) {
          window.location.replace(`/${only}${problem ? window.location.search : ""}`);
          return;
        }
        setBoot({ kind: "no-channel" });
        return;
      }
      const joined = problem ? null : await HttpChannelSource.join(apiBase(repo), repo);
      if (joined?.ok) {
        setBoot({ kind: "ready", store: new ChannelStore(joined.source) });
        return;
      }
      const config = await authConfig();
      const notConfigured = config?.configured === false && !config.devSignIn ? (config.reason ?? "") : undefined;
      // A missing or expired session just asks to sign in; anything else says why.
      const reason = joined && joined.status !== 401 && joined.status !== 503 ? joined.reason : undefined;
      setBoot({
        kind: "sign-in",
        repo,
        problem: problem ?? reason,
        notConfigured: notConfigured === "" ? "Its secrets are not set on this Worker yet." : notConfigured,
        devSignIn: config?.devSignIn ?? false,
      });
    })();
  }, []);

  if (boot.kind === "starting") return null;
  if (boot.kind === "org")
    return (
      <Suspense fallback={null}>
        <OrgApp source={boot.source} />
      </Suspense>
    );
  if (boot.kind === "no-channel") return <NoChannelScreen />;
  if (boot.kind === "sign-in") {
    const { repo } = boot;
    return (
      <SignInScreen
        repo={repo}
        problem={boot.problem}
        notConfigured={boot.notConfigured}
        onSignIn={() => signIn(repo)}
        device={deviceSignIn}
        onSignedIn={() => window.location.reload()}
        onDevSignIn={boot.devSignIn ? (login) => devSignIn(repo, login) : undefined}
      />
    );
  }
  return (
    <ChannelProvider store={boot.store}>
      <App />
    </ChannelProvider>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
