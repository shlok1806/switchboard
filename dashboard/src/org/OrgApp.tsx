/*
 * The Organization area (M1 Package 4), at `/#/org`. It lives outside any Channel: an
 * Organization's Workspaces may have no GitHub repo at all. One top bar names the area and
 * the Organization, a section bar lists its four pages, and the page fills the rest.
 */
import type { NativeOrganization } from "@shared/m1";
import { Check, ChevronDown, LogOut } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/atoms/Button";
import { Mark } from "@/components/shell/nav";
import { ErrorPage } from "@/components/shell/states";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { signOut } from "@/lib/session";
import { cn } from "@/lib/utils";
import { MOCK_PEOPLE, type MockPerson } from "@/org/mock";
import { type OrgRoute, orgHref, useOrgRoute } from "@/org/router";
import { nativeSignIn, OrgError, type OrgSource } from "@/org/source";
import { OrgSourceContext, useLoad } from "@/org/ui";
import { AgentsPage, AuditPage, OrgPage, OrgsPage, PeoplePage } from "@/org/views";
import { WorkspacePage } from "@/org/workspace";

export function OrgApp({ source }: { source: OrgSource }) {
  const route = useOrgRoute();
  const [orgs, reloadOrgs] = useLoad(() => source.organizations(), [source]);
  const orgId = route.view === "orgs" || route.view === "missing" ? undefined : route.org;
  const current = orgs.state === "ready" ? orgs.value.items.find((o) => o.id === orgId) : undefined;

  let page: ReactNode;
  if (orgs.state === "error" && orgs.error instanceof OrgError && orgs.error.status === 401) {
    page = (
      <ErrorPage
        missing
        title="Sign in to manage your Organizations"
        actions={
          <Button variant="primary" onClick={nativeSignIn}>
            Sign in with GitHub
          </Button>
        }
      >
        Organizations and their Workspaces use your Switchboard identity, not one repo's Channel. Sign in once to see the ones you belong to.
      </ErrorPage>
    );
  } else if (orgId && orgs.state === "ready" && !current) {
    page = (
      <ErrorPage
        missing
        title="No such Organization"
        actions={
          <a href={orgHref({ view: "orgs" })} className="text-small text-ink underline">
            Go to your Organizations
          </a>
        }
      >
        It doesn't exist, or you aren't a member of it. An Organization's admins can invite your GitHub account.
      </ErrorPage>
    );
  } else if (route.view === "missing") {
    page = (
      <ErrorPage
        missing
        title="No such page"
        actions={
          <a href={orgHref({ view: "orgs" })} className="text-small text-ink underline">
            Go to your Organizations
          </a>
        }
      >
        <code className="[overflow-wrap:anywhere]">#{route.path}</code> is not a page of the Organization area.
      </ErrorPage>
    );
  } else if (route.view === "orgs") {
    page = <OrgsPage orgs={orgs} reload={reloadOrgs} />;
  } else if (route.view === "org") {
    page = <OrgPage org={route.org} />;
  } else if (route.view === "people") {
    page = <PeoplePage org={route.org} />;
  } else if (route.view === "agents") {
    page = <AgentsPage org={route.org} />;
  } else if (route.view === "audit") {
    page = <AuditPage org={route.org} />;
  } else {
    page = <WorkspacePage key={route.workspace} org={route.org} workspace={route.workspace} />;
  }

  return (
    <OrgSourceContext.Provider value={source}>
      <TooltipProvider delayDuration={500}>
        <div className="flex h-dvh flex-col bg-paper">
          <header className="flex h-[var(--topbar-h)] shrink-0 items-center gap-3 border-b border-rule px-[var(--gutter)]">
            <a href={orgHref({ view: "orgs" })} className="flex items-center gap-2 text-ink" aria-label="Your Organizations">
              <Mark className="size-5" />
              <span className="font-display text-title font-medium max-sm:sr-only">Organizations</span>
            </a>
            {orgs.state === "ready" && orgs.value.items.length > 0 && <OrgPicker orgs={orgs.value.items} current={current} />}
            <div className="ml-auto flex items-center gap-2">
              {source.isMock && <ViewingAs />}
              {!source.isMock && (
                <Button variant="ghost" size="sm" onClick={() => void signOut()}>
                  <LogOut className="size-4" aria-hidden />
                  <span className="max-sm:sr-only">Sign out</span>
                </Button>
              )}
            </div>
          </header>
          {current && route.view !== "missing" && <SectionTabs route={route} org={current.id} />}
          <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
            {page}
          </main>
        </div>
        <Toaster position="bottom-right" closeButton />
      </TooltipProvider>
    </OrgSourceContext.Provider>
  );
}

function OrgPicker({ orgs, current }: { orgs: NativeOrganization[]; current?: NativeOrganization }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label="Choose an Organization">
          <span className="text-ink-3" aria-hidden>
            /
          </span>
          {current?.name ?? "Choose an Organization"}
          <ChevronDown className="size-3.5 text-ink-3" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="text-small font-normal text-ink-3">Your Organizations</DropdownMenuLabel>
        {orgs.map((o) => (
          <DropdownMenuItem key={o.id} asChild>
            <a href={orgHref({ view: "org", org: o.id })}>
              <span className="flex-1">{o.name}</span>
              {o.id === current?.id && <Check className="size-4" aria-label="Current" />}
            </a>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href={orgHref({ view: "orgs" })}>All Organizations</a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const TABS = [
  { view: "org", label: "Workspaces" },
  { view: "people", label: "People" },
  { view: "agents", label: "Agents" },
  { view: "audit", label: "Audit log" },
] as const;

function SectionTabs({ route, org }: { route: OrgRoute; org: string }) {
  const active = route.view === "workspace" ? "org" : route.view;
  return (
    <nav aria-label="Organization" className="flex shrink-0 gap-1 overflow-x-auto border-b border-rule px-[var(--gutter)]">
      {TABS.map((t) => (
        <a
          key={t.view}
          href={orgHref(t.view === "org" ? { view: "org", org } : { view: t.view, org })}
          aria-current={active === t.view ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-2 py-2.5 text-small whitespace-nowrap",
            active === t.view ? "border-ink font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink",
          )}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}

/** Demo only: see the area as another of the acceptance cast, to see what each may see. */
function ViewingAs() {
  const as = (new URLSearchParams(window.location.search).get("as") ?? "alice") as MockPerson;
  return (
    <label className="flex items-center gap-1.5 text-small text-ink-3">
      <span className="max-sm:sr-only">Demo · viewing as</span>
      <select
        className="h-7 rounded-[var(--r)] border border-rule-2 bg-paper px-1.5 text-small text-ink"
        value={as}
        onChange={(e) => {
          const url = new URL(window.location.href);
          url.searchParams.set("as", e.target.value);
          window.location.assign(url);
        }}
      >
        {(Object.keys(MOCK_PEOPLE) as MockPerson[]).map((p) => (
          <option key={p} value={p}>
            @{MOCK_PEOPLE[p].login}
          </option>
        ))}
      </select>
    </label>
  );
}
