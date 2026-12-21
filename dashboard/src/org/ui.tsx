/*
 * Small pieces the Organization area shares: loading a resource, naming a Person, labelling an
 * action, a quiet table, a field, a tag and a confirm dialog. Desk tokens only (design.md).
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/atoms/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { OrgError, type OrgSource, type Profiles } from "@/org/source";

export const OrgSourceContext = createContext<OrgSource | null>(null);

export function useOrgSource(): OrgSource {
  const source = useContext(OrgSourceContext);
  if (!source) throw new Error("useOrgSource outside the Organization area");
  return source;
}

export type Loaded<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error"; error: OrgError | Error };

/** Loads `load()` and again whenever `deps` change or `reload` is called. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [Loaded<T>, () => void] {
  const [result, setResult] = useState<Loaded<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    load().then(
      (value) => live && setResult({ state: "ready", value }),
      (error: Error) => live && setResult({ state: "error", error }),
    );
    return () => {
      live = false;
    };
  }, [...deps, attempt]);
  return [result, useCallback(() => setAttempt((n) => n + 1), [])];
}

/** Runs a change, says what happened, and reloads what shows it. */
export function useChange(after: () => void) {
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (label: string, change: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await change();
        toast.success(label);
        after();
        return true;
      } catch (error) {
        toast.error("Not changed", { description: error instanceof Error ? error.message : String(error) });
        if (error instanceof OrgError && error.reason === "stale_revision") after();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [after],
  );
  return { busy, run };
}

export function personName(profiles: Profiles | undefined, personId: string, me?: string): string {
  const login = profiles?.[personId]?.login;
  const name = login ? `@${login}` : `Person ${personId.slice(0, 8)}`;
  return personId === me ? `${name} (you)` : name;
}

const ACTION_LABELS: Record<string, string> = {
  "workspace.read": "Read the Workspace",
  "agent.view": "See its agents",
  "task.read": "Read Tasks",
  "task.claim": "Claim Tasks",
  "task.update": "Update Tasks",
  "channel.update.read": "Read Updates",
  "channel.update.write": "Post Updates",
  "channel.history.read": "Read history",
  "channel.subscribe": "Follow live",
  "workspace.manage": "Manage the Workspace",
  "workspace.member.manage": "Manage members",
  "agent.register": "Register agents",
  "agent.grant.manage": "Grant agents access",
  "agent.execution.start": "Start agent runs",
  "agent.execution.revoke": "Revoke agent runs",
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

/** Actions as quiet tags, each with its code in a tooltip-free title for the curious. */
export function ActionList({ actions, empty = "Nothing", strong }: { actions: string[]; empty?: string; strong?: string[] }) {
  if (actions.length === 0) return <span className="text-small text-ink-3">{empty}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Actions">
      {actions.map((a) => (
        <li key={a}>
          <Tag title={a} tone={strong && !strong.includes(a) ? "quiet" : "plain"}>
            {actionLabel(a)}
          </Tag>
        </li>
      ))}
    </ul>
  );
}

export function Tag({ children, tone = "plain", title }: { children: ReactNode; tone?: "plain" | "quiet" | "ink"; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center rounded-[var(--r)] border px-1.5 py-px text-label whitespace-nowrap",
        tone === "ink" && "border-ink bg-ink text-paper",
        tone === "plain" && "border-rule-2 text-ink-2",
        tone === "quiet" && "border-dashed border-rule-2 text-ink-3 line-through",
      )}
    >
      {children}
    </span>
  );
}

export function Table({ head, children, label }: { head: ReactNode[]; children: ReactNode; label: string }) {
  return (
    // On a phone nothing scrolls sideways (design.md): each row's cells wrap as one block.
    <div className="min-w-0">
      <table aria-label={label} className="w-full border-collapse text-left text-row max-sm:block">
        <thead className="shadow-[inset_0_-1px_0_var(--rule)] max-sm:sr-only">
          <tr className="text-label font-medium text-ink-3">
            {head.map((h, i) => (
              <th key={i} scope="col" className="py-2 pr-4 font-medium last:pr-0">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="max-sm:block">{children}</tbody>
      </table>
    </div>
  );
}

export function Row({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return (
    <tr
      className={cn(
        "border-b border-rule align-top max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-2.5",
        muted && "text-ink-3",
      )}
    >
      {children}
    </tr>
  );
}

export function Cell({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn("py-2.5 pr-4 last:pr-0 max-sm:block max-sm:max-w-full max-sm:p-0 max-sm:empty:hidden", className)}>{children}</td>;
}

export const FIELD =
  "h-[30px] w-full min-w-0 rounded-[var(--r)] border border-rule-2 bg-paper px-2.5 text-row text-ink placeholder:text-ink-3 hover:bg-paper-2 max-sm:text-read";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-small font-medium text-ink-2">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-label text-ink-3">{hint}</p>}
    </div>
  );
}

/** A denial is a state, said plainly: never an empty list that looks like "nobody". */
/** `whole`: the denial is the page's only content, marked for the screenshot tests. */
export function Denied({ what, children, whole }: { what: string; children?: ReactNode; whole?: boolean }) {
  return (
    <div data-view-state={whole ? "denied" : undefined} className="flex max-w-[36rem] flex-col gap-1">
      <p className="text-title font-semibold text-ink">You can't see {what}</p>
      <p className="text-row text-ink-2">{children ?? "Your role here doesn't include it. Ask a manager of this Workspace or an Organization admin."}</p>
    </div>
  );
}

export function LoadError({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-[var(--r)] border border-rule-2 p-3">
      <p className="text-row text-ink-2">{error.message}</p>
      <Button size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="text-small text-ink-3">
      Loading {what}…
    </p>
  );
}

export function when(at: number): string {
  return ago(new Date(at).toISOString());
}

export function Confirm({
  open,
  onOpenChange,
  title,
  children,
  verb,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  verb: string;
  busy?: boolean;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancel.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancel} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={onConfirm}>
            {verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
