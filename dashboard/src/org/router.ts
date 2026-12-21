import { useEffect, useState } from "react";

/** The Organization area's hash routes, all under `#/org` so they never collide with a Channel's. */
export type OrgRoute =
  | { view: "orgs" }
  | { view: "org"; org: string }
  | { view: "people"; org: string }
  | { view: "agents"; org: string }
  | { view: "audit"; org: string }
  | { view: "workspace"; org: string; workspace: string }
  | { view: "missing"; path: string };

export function isOrgHash(hash: string): boolean {
  return /^#\/org(\/|$)/.test(hash);
}

export function parseOrg(hash: string): OrgRoute {
  const path = hash.replace(/^#/, "");
  const parts = path
    .split("/")
    .slice(2)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return "\u0000";
      }
    });
  const [org, view, workspace, extra] = parts;
  if (parts.some((p) => p.includes("\u0000"))) return { view: "missing", path };
  if (!org) return { view: "orgs" };
  if (view === undefined || view === "") return { view: "org", org };
  if (extra !== undefined) return { view: "missing", path };
  if (view === "people" || view === "agents" || view === "audit") return workspace ? { view: "missing", path } : { view, org };
  if (view === "w" && workspace) return { view: "workspace", org, workspace };
  return { view: "missing", path };
}

export function orgHref(route: OrgRoute): string {
  const e = encodeURIComponent;
  switch (route.view) {
    case "orgs":
      return "#/org";
    case "org":
      return `#/org/${e(route.org)}`;
    case "people":
    case "agents":
    case "audit":
      return `#/org/${e(route.org)}/${route.view}`;
    case "workspace":
      return `#/org/${e(route.org)}/w/${e(route.workspace)}`;
    case "missing":
      return `#${route.path}`;
  }
}

export function useOrgRoute(): OrgRoute {
  const [route, setRoute] = useState(() => parseOrg(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseOrg(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
