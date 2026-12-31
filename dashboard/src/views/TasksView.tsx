/*
 * The Tasks board (design.md's board): Open, Claimed, In review and Done, left to right the
 * way work flows. A Stale Claim needs a Person, so it heads the Claimed column in a group of
 * its own instead of a lane of its own. A card is the Task's title, number and labels, who
 * holds it and how far its Steps are; a click fills the inspector at the right, and Open goes
 * to the Task's page. Dragging a card claims or releases it. Below 640px the columns scroll
 * sideways one at a time, a card's menu moves it, and the inspector opens as a sheet.
 */

import type { Agent, AgentId, ChannelEvent, Task } from "@shared/index";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/atoms/Button";
import { Segmented } from "@/components/atoms/Segmented";
import { ClaimAction, ClaimForAgentItems, ClaimForLabel, ClaimForMeItem, claimable, useClaims } from "@/components/domain/claim";
import { FilterSelect } from "@/components/domain/filters";
import { decideMove, taskGlyph } from "@/components/domain/moves";
import { NewTaskButton } from "@/components/domain/new-task";
import { IssueLink } from "@/components/domain/pending";
import { Glyph, State } from "@/components/domain/state";
import { TakeoverAction } from "@/components/domain/takeover";
import { COLUMN_GLYPH, COLUMN_LABEL, type Column, columnOf, currentStep, HolderLabel, holderPerson, openBlockers, shownLabels } from "@/components/domain/task";
import { KanbanBoard, KanbanCard, KanbanCards, KanbanHeader, type KanbanMove, KanbanProvider } from "@/components/kibo-ui/kanban";
import { InspectorFrame, SheetClose } from "@/components/shell/inspector";
import { PageHead } from "@/components/shell/page-head";
import { Section } from "@/components/shell/section";
import { EmptyState, EmptyView } from "@/components/shell/states";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useScopedHistory } from "@/data/history";
import { useCapabilities, useChannel, useIndex, useMe } from "@/data/store";
import { useInspectorSheet, useIsMobile } from "@/hooks/use-mobile";
import { actorName, ago, EVENT_TYPE_LABEL, summarize } from "@/lib/format";
import { href } from "@/lib/router";
import { heldByMe } from "@/lib/state";
import { cn } from "@/lib/utils";

/* Left to right the way work flows. Stale Claims head the Claimed column. */
const FLOW: Column[] = ["open", "claimed", "review", "done"];

type Card = { id: string; name: string; column: Column; task: Task };

type Show = "all" | "mine" | "stale" | "blocked";

export function TasksView() {
  const { tasks, agents, snapshot, names: labels } = useChannel();
  const { agentById, taskByNumber } = useIndex();
  const me = useMe();
  const claims = useClaims();
  const can = useCapabilities();
  const mobile = useIsMobile();
  const narrow = useInspectorSheet();
  // Four columns need 4 x 200px; a view narrower than that sets them two by two (design.md "Tasks board").
  const [viewWidth, setViewWidth] = useState(0);
  // A callback ref: the board's view mounts only once the Channel has Tasks.
  const view = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setViewWidth(entry?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const twoByTwo = !mobile && viewWidth > 0 && viewWidth < 4 * 200 + 3 * 16;
  const stacked = mobile || twoByTwo;
  const [show, setShow] = useState<Show>("all");
  const [chosen, setPerson] = useState("");
  const [agent, setAgent] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  // On a phone the picked Task opens as a sheet, and only when a card is tapped.
  const [sheet, setSheet] = useState<number | null>(null);
  // A phone shows one column at a time, picked above the board; until one is picked, Claimed while it holds a card, else the first that does.
  const [lane, setLane] = useState<Column | null>(null);
  // Moves the Channel has not answered yet: the card waits in its new column.
  const [pending, setPending] = useState<Map<number, Column>>(new Map());

  const columns = FLOW.filter((c) => can.claims || (c !== "claimed" && c !== "review"));
  const persons = useMemo(() => {
    const names = new Set<string>((snapshot?.persons ?? []).map((p) => p.name));
    for (const t of tasks) {
      const p = holderPerson(t, agentById);
      if (p) names.add(p);
    }
    return [...names].sort();
  }, [snapshot, tasks, agentById]);
  // On a linked Channel a Person can lose their name, or their last Task: a filter by them then ends.
  const unknown = labels !== undefined && chosen !== "" && !persons.includes(chosen);
  const person = unknown ? "" : chosen;
  useEffect(() => {
    if (unknown) setPerson("");
  }, [unknown]);

  const blocked = (t: Task) => openBlockers(t, taskByNumber).length > 0 || (t.claim?.blockedBy?.length ?? 0) > 0;
  const mine = (t: Task) => (t.claim ? heldByMe(t.claim.holder, me, agentById) : false);
  const shown = useMemo(
    () =>
      tasks.filter((t) => {
        if (show === "mine" && !mine(t)) return false;
        if (show === "stale" && !t.claim?.stale) return false;
        if (show === "blocked" && !blocked(t)) return false;
        if (person && holderPerson(t, agentById) !== person) return false;
        if (agent && !(t.claim?.holder.kind === "agent" && t.claim.holder.agentId === agent)) return false;
        return true;
      }),
    [tasks, show, person, agent, me, agentById, taskByNumber],
  );

  const cards: Card[] = useMemo(
    () =>
      [...shown]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((t) => ({ id: String(t.number), name: `#${t.number} ${t.title}`, column: pending.get(t.number) ?? columnOf(t), task: t })),
    [shown, pending],
  );

  /** The card waits in `to` until the Channel answers. */
  const waitFor = async (number: number, to: Column, work: () => Promise<boolean>) => {
    setPending((p) => new Map(p).set(number, to));
    await work();
    setPending((p) => {
      const next = new Map(p);
      next.delete(number);
      return next;
    });
  };

  const move = async ({ item, from: f, to: t }: KanbanMove<Card>) => {
    const from = f as Column;
    const to = t as Column;
    const task = item.task;
    const decision = decideMove(task, from, to, me, agentById, can.takeover);
    if (decision.kind === "refuse") {
      toast.error(`Can't move #${task.number} to ${COLUMN_LABEL[to]}`, { description: decision.reason });
      return;
    }
    // A drag claims for the Person; the card's menu can claim for one of their Agents.
    await waitFor(task.number, to, () => (decision.kind === "claim" ? claims.claim(task) : claims.release(task)));
  };
  const claimFor = (task: Task, forAgent?: AgentId) => waitFor(task.number, "claimed", () => claims.claim(task, forAgent));

  if (tasks.length === 0) {
    return (
      <EmptyView view="Tasks" title="No Tasks yet" action={<NewTaskButton />}>
        Every open GitHub Issue in {snapshot?.channel.repo ?? "the Channel's repository"} is a Task here. Open one and it shows up in Ready.
      </EmptyView>
    );
  }

  const count = (c: Column) => tasks.filter((t) => columnOf(t) === c).length;
  const inColumn = (c: Column) => cards.filter((x) => x.column === c).length;
  const filtered = show !== "all" || person !== "" || agent !== "";
  const clearFilters = () => {
    setShow("all");
    setPerson("");
    setAgent("");
  };
  const chips: { id: Show; label: string; n: number }[] = [
    { id: "all", label: "All", n: tasks.length },
    { id: "mine", label: "Mine", n: tasks.filter(mine).length },
    { id: "stale", label: "Stale", n: count("stale") },
    { id: "blocked", label: "Blocked", n: tasks.filter(blocked).length },
  ];
  // The Task in the inspector: the one picked, else the first that needs a Person, else the newest at work.
  const first = cards.find((c) => c.column === "stale") ?? cards.find((c) => c.column === "claimed") ?? cards[0];
  const selected = (picked !== null && taskByNumber.get(picked)) || first?.task;
  const sheetTask = sheet !== null ? taskByNumber.get(sheet) : undefined;
  const laneTotal = (c: Column) => inColumn(c) + (c === "claimed" ? inColumn("stale") : 0);
  const phoneLane =
    (lane !== null && columns.includes(lane) ? lane : null) ??
    (columns.includes("claimed") && laneTotal("claimed") > 0 ? "claimed" : (columns.find((c) => laneTotal(c) > 0) ?? columns[0]));
  const boardColumns = mobile ? [phoneLane] : columns;

  const card = (c: Card) => {
    const waiting = pending.has(c.task.number);
    // A phone's Move menu offers only the moves the Channel will make.
    const moves = columns.filter((to) => to !== c.column && decideMove(c.task, c.column, to, me, agentById, can.takeover).kind !== "refuse");
    const claimForAgents = c.column === "open" && claimable(c.task) ? claims.mine : [];
    return (
      <KanbanCard
        key={c.id}
        {...c}
        onOpen={() => (narrow ? setSheet(c.task.number) : setPicked(c.task.number))}
        className={cn(
          "rounded-[var(--r)] border border-rule-2 bg-paper p-3 hover:bg-paper-2",
          c.column === "stale" && "border-signal outline outline-1 -outline-offset-2 outline-signal",
          !narrow && c.task === selected && "border-ink outline outline-1 -outline-offset-2 outline-ink",
          waiting && "opacity-70",
        )}
      >
        <TaskCard
          task={c.task}
          waiting={waiting}
          menu={
            !can.claims || waiting ? null : mobile ? (
              moves.length + claimForAgents.length > 0 && (
                <MoveMenu
                  column={c.column}
                  options={moves}
                  onPick={(to) => void move({ item: c, from: c.column, to })}
                  claimFor={claimForAgents}
                  onClaimFor={(id) => void claimFor(c.task, id)}
                />
              )
            ) : c.column === "open" && claimable(c.task) ? (
              <ClaimMenu me={me} agents={claims.mine} onPick={(id) => void claimFor(c.task, id)} />
            ) : null
          }
        />
      </KanbanCard>
    );
  };

  return (
    <div className="flex h-full min-h-0">
      <div ref={view} className={cn("flex min-w-0 flex-1 flex-col gap-6 px-[var(--gutter)] pt-[var(--page-top)]", stacked && "overflow-y-auto pb-12")}>
        <PageHead
          title="Tasks"
          // The first fact is the top bar's count; the next three add up to it, and done makes the whole board.
          facts={[
            `${tasks.length - count("done")} not done`,
            `${count("open")} open`,
            `${count("claimed") + count("stale")} claimed${count("stale") > 0 ? `, ${count("stale")} of them stale` : ""}`,
            `${count("review")} in review`,
            `${count("done")} done`,
          ]}
          actions={<NewTaskButton />}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Segmented label="Show" value={show} onChange={setShow} options={chips.map((c) => ({ value: c.id, label: c.label, n: c.n }))} />
          <div className="flex flex-wrap items-center gap-1.5">
            <FilterSelect label="Person" value={person} onChange={setPerson} allLabel="Any Person" options={persons.map((p) => ({ value: p, label: p }))} />
            {can.agents && (
              <FilterSelect label="Agent" value={agent} onChange={setAgent} allLabel="Any Agent" options={agents.map((a) => ({ value: a.id, label: a.id }))} />
            )}
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShow("all");
                  setPerson("");
                  setAgent("");
                }}
              >
                Clear
              </Button>
            )}
          </div>
          {shown.length !== tasks.length && (
            <span className="ml-auto text-small text-ink-3 tabular-nums max-sm:hidden">
              {shown.length} of {tasks.length} Tasks shown
            </span>
          )}
        </div>
        {!can.claims && (
          <p className="text-small text-ink-3">
            Claims arrive with <IssueLink capability="claims" />.
          </p>
        )}

        {filtered && shown.length === 0 ? (
          <EmptyState title="No Task matches these filters" action={<Button onClick={clearFilters}>Clear the filters</Button>}>
            {tasks.length} {tasks.length === 1 ? "Task is" : "Tasks are"} on the board, and none passes{" "}
            {[show !== "all", person !== "", agent !== ""].filter(Boolean).length === 1 ? "the filter" : "every filter"}.
          </EmptyState>
        ) : (
          // A phone scrolls the whole view, head and tabs with the cards; a desktop scrolls each column.
          <div className={cn("flex flex-col gap-4", !stacked && "min-h-0 flex-1")}>
            {mobile && <ColumnTabs columns={columns} current={phoneLane} count={laneTotal} onPick={setLane} />}
            {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the label is set only with the tabpanel role, on a phone. */}
            <div role={mobile ? "tabpanel" : undefined} aria-labelledby={mobile ? tabId(phoneLane) : undefined} className={cn(!stacked && "min-h-0 flex-1")}>
              <KanbanProvider<Card>
                columns={boardColumns.map((c) => ({ id: c, name: COLUMN_LABEL[c] }))}
                data={cards}
                onMove={move}
                pointerDrag={!mobile}
                className={cn(
                  "gap-4",
                  // A phone shows the picked column across its width; a board too narrow for four columns sets
                  // them two by two and the view scrolls as a whole, so no column is ever cut at an edge.
                  mobile ? "auto-cols-[100%]" : twoByTwo ? "grid-flow-row grid-cols-2 gap-y-8" : "min-h-0 auto-cols-[minmax(0,1fr)]",
                )}
              >
                {(column) => {
                  const id = column.id as Column;
                  const stale = id === "claimed" ? inColumn("stale") : 0;
                  return (
                    <KanbanBoard key={id} id={id} className={cn("rounded-none bg-transparent", !stacked && "min-h-0")}>
                      {/* On a phone the column's tab names it. */}
                      {!mobile && (
                        <KanbanHeader className="flex items-center gap-2 border-b border-rule-2 px-0 pt-0 pb-2">
                          <Glyph state={COLUMN_GLYPH[id]} />
                          <h2 className="text-title font-semibold text-ink">{column.name}</h2>
                          <span className="text-small text-ink-3 tabular-nums">{inColumn(id) + stale}</span>
                        </KanbanHeader>
                      )}
                      {stale > 0 && (
                        <section aria-label="Stale Claims" className={cn("shrink-0 pb-3", inColumn(id) > 0 && "border-b border-rule")}>
                          <p className="pt-3 pb-2 text-small text-ink-3">
                            <State state="stale" word={`${stale} Stale ${stale === 1 ? "Claim" : "Claims"}`} className="text-small" />, held by a Gone Agent.
                            Anyone may take it over.
                          </p>
                          <KanbanCards<Card> id="stale" className="min-h-0 px-0 pb-0">
                            {card}
                          </KanbanCards>
                        </section>
                      )}
                      {/* Stale Claims above already fill the column: it says nothing under them. */}
                      <KanbanCards<Card>
                        id={id}
                        className="px-0 pt-3 pb-6"
                        empty={stale > 0 ? null : <p className="py-6 text-small text-ink-3">{filtered ? "None match." : "Nothing here."}</p>}
                      >
                        {card}
                      </KanbanCards>
                    </KanbanBoard>
                  );
                }}
              </KanbanProvider>
            </div>
          </div>
        )}
      </div>
      {!narrow && selected && <TaskInspector key={selected.number} task={selected} />}
      {narrow && sheetTask && <TaskInspector key={sheetTask.number} task={sheetTask} onClose={() => setSheet(null)} />}
    </div>
  );
}

const tabId = (c: Column) => `tasks-column-${c}`;

/** A phone's column picker: tabs over the one column it shows, moved between with the arrow keys. */
function ColumnTabs({ columns, current, count, onPick }: { columns: Column[]; current: Column; count: (c: Column) => number; onPick: (c: Column) => void }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = columns.indexOf(current);
    const next =
      e.key === "ArrowRight"
        ? columns[(i + 1) % columns.length]
        : e.key === "ArrowLeft"
          ? columns[(i - 1 + columns.length) % columns.length]
          : e.key === "Home"
            ? columns[0]
            : e.key === "End"
              ? columns.at(-1)
              : undefined;
    if (!next) return;
    e.preventDefault();
    onPick(next);
    document.getElementById(tabId(next))?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Column"
      onKeyDown={onKeyDown}
      className="flex gap-2 border-b border-rule-2" /* taste-skill-ignore: the rule the current tab's ink rule sits on */
    >
      {columns.map((c) => (
        <button
          key={c}
          id={tabId(c)}
          type="button"
          role="tab"
          aria-selected={current === c}
          tabIndex={current === c ? 0 : -1}
          onClick={() => onPick(c)}
          className={cn(
            "-mb-px flex min-h-11 flex-auto items-center justify-center gap-1.5 border-b-2 px-1 text-label font-medium whitespace-nowrap focus-visible:-outline-offset-2",
            current === c ? "border-ink text-ink" : "border-transparent text-ink-2",
          )}
        >
          {COLUMN_LABEL[c]}
          <span className="text-ink-3 tabular-nums">{count(c)}</span>
        </button>
      ))}
    </div>
  );
}

/** A card: the title, its number and labels, a blocker, who holds it, its Steps and its PR. */
function TaskCard({ task, waiting, menu }: { task: Task; waiting: boolean; menu: ReactNode }) {
  const { taskByNumber } = useIndex();
  const blockers = openBlockers(task, taskByNumber);
  // Claimed, and blocked only after the Claim was taken (#11): the Claim stays held.
  const blockedAfter = task.claim?.blockedBy?.filter((n) => !blockers.includes(n)) ?? [];
  const blockedBy = [...blockers, ...blockedAfter];
  const done = task.status === "done";
  const meta = [`#${task.number}`, ...shownLabels(task)];
  const subs = task.subtasks.length;
  return (
    <article className="flex flex-col gap-1.5">
      <p className={cn("text-row font-semibold [overflow-wrap:anywhere]", done ? "text-ink-2" : "text-ink")}>{task.title}</p>
      <p className="text-small text-ink-3">
        <span className="tabular-nums">{meta.join(" · ")}</span>
        {subs > 0 && ` · ${task.subtasksDone} of ${subs} Subtasks`}
      </p>
      {blockedBy.length > 0 && <p className="text-small font-medium text-ink">Blocked by {blockedBy.map((n) => `#${n}`).join(", ")}</p>}
      {(task.claim || task.steps.length > 0 || task.pr !== undefined || menu) && (
        <footer className="mt-1 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5 text-small text-ink-2">
          {task.claim && <HolderLabel holder={task.claim.holder} link={false} className="min-w-0" />}
          <span className="ml-auto flex items-center gap-3">
            {task.steps.length > 0 && <StepMeter done={task.stepsDone} total={task.steps.length} />}
            {task.pr !== undefined && !done && <span className="tabular-nums">PR #{task.pr}</span>}
            {waiting && <span className="text-ink-3">Moving</span>}
            {menu}
          </span>
          {task.claim?.stale && <TakeoverAction task={task} compact />}
        </footer>
      )}
    </article>
  );
}

/** Steps as design.md's meter, short enough for a card, with its count. */
function StepMeter({ done, total }: { done: number; total: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums" title={`${done} of ${total} Steps done`}>
      <span aria-hidden className="h-1 w-14 bg-rule">
        <span className="block h-full bg-ink-2" style={{ width: `${(done / total) * 100}%` }} />
      </span>
      {done}/{total}
      <span className="sr-only">Steps done</span>
    </span>
  );
}

/** The selected Task, read without leaving the board: where it stands, its Steps, its branch and its last work. */
function TaskInspector({ task, onClose }: { task: Task; onClose?: () => void }) {
  const { agentById } = useIndex();
  const me = useMe();
  const can = useCapabilities();
  // Claim leads when the Task is free to claim; otherwise Open does.
  const claimHere = can.claims && claimable(task);
  const column = columnOf(task);
  const onTask = useCallback((e: ChannelEvent) => e.task === task.number, [task.number]);
  const scoped = useScopedHistory({ task: task.number }, onTask);
  const work = useMemo(() => scoped.events.slice().reverse(), [scoped.events]);
  const update = work.find((e) => e.type === "update");
  const current = currentStep(task);
  const fact = [
    task.claim
      ? `${task.claim.stale ? "Stale: its holder is Gone" : "Claimed"} ${ago(task.claim.claimedAt)}.`
      : task.status === "done"
        ? "Done."
        : "Nobody has claimed it yet.",
    task.steps.length > 0 && `${task.stepsDone} of ${task.steps.length} Steps done.`,
    task.pr !== undefined && `PR #${task.pr}${task.status === "review" ? " in review" : ""}.`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <InspectorFrame label={`#${task.number} ${task.title}, in the inspector`} onClose={onClose}>
      <div className="flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 font-display text-section font-medium [overflow-wrap:anywhere] text-ink">
            #{task.number} {task.title}
          </h2>
          <SheetClose onClose={onClose} />
        </div>
        <State state={taskGlyph(task, me, agentById)} word={COLUMN_LABEL[column]} className="text-small" />
        {task.claim && (
          <p className="text-row text-ink-2">
            Held by <HolderLabel holder={task.claim.holder} />
          </p>
        )}
        <p className="text-row text-ink-2">{fact}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          {task.claim?.stale ? (
            <>
              <TakeoverAction task={task} size="md" compact />
              <a href={href({ view: "task", number: task.number })} className={buttonVariants({ variant: "secondary" })}>
                Open
              </a>
            </>
          ) : (
            <>
              <a href={href({ view: "task", number: task.number })} className={buttonVariants({ variant: claimHere ? "secondary" : "primary" })}>
                Open
              </a>
              {claimHere && (
                <span className="w-28">
                  <ClaimAction task={task} />
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <Section title="Steps" meta={task.steps.length > 0 && `${task.stepsDone} of ${task.steps.length}`} as="h3" bodyClassName="pt-0">
        {task.steps.length > 0 ? (
          <ol>
            {task.steps.map((s, i) => {
              const next = i === current;
              return (
                <li key={s.index} className={cn("flex items-baseline gap-2.5 border-b border-rule py-2 text-row", s.done || next ? "text-ink" : "text-ink-3")}>
                  <Glyph state={s.done ? "done" : next ? "running" : "idle"} className="relative top-px" />
                  <span className="sr-only">{s.done ? "Done:" : next ? "In progress:" : "To do:"}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{s.text}</span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="pt-3 text-small text-ink-3">No Steps on this Task.</p>
        )}
      </Section>
      {update && (
        <Section title="Last Update" meta={ago(update.at)} as="h3">
          <p className="text-row text-ink [overflow-wrap:anywhere]">{summarize(update)}</p>
          <p className="mt-1 text-small text-ink-3">{actorName(update.actor)}</p>
        </Section>
      )}
      {task.branch && (
        <Section title="Branch" as="h3">
          <code className="block rounded-[var(--r)] bg-paper-2 px-2.5 py-1.5 text-small [overflow-wrap:anywhere] text-ink">git switch {task.branch}</code>
        </Section>
      )}
      <Section
        title="Timeline"
        meta={work.length > 5 && "the last five"}
        action={
          <a href={href({ view: "task", number: task.number })} className="text-ink hover:underline">
            All of it
          </a>
        }
        as="h3"
        bodyClassName="pt-0"
      >
        {work.length === 0 ? (
          <p className="pt-3 text-small text-ink-3">{scoped.loading ? "Reading the Timeline" : "Nothing on the Channel about it yet."}</p>
        ) : (
          <ol>
            {work.slice(0, 5).map((e) => (
              <li key={e.id} className="flex flex-col gap-0.5 border-b border-rule py-2">
                <span className="flex items-baseline justify-between gap-3 text-small">
                  <span className="min-w-0 [overflow-wrap:anywhere] text-ink-3">
                    <span className="font-semibold text-ink">{EVENT_TYPE_LABEL[e.type]}</span> · {actorName(e.actor)}
                  </span>
                  <time dateTime={e.at} className="shrink-0 text-ink-3">
                    {ago(e.at)}
                  </time>
                </span>
                <span className="text-row text-ink-2 [overflow-wrap:anywhere]">{summarize(e)}</span>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </InspectorFrame>
  );
}

/** The "Move to" menu that replaces dragging on a phone. An Open card can also be claimed for one of your Agents. */
function MoveMenu({
  column,
  options,
  onPick,
  claimFor,
  onClaimFor,
}: {
  column: Column;
  options: Column[];
  onPick: (c: Column) => void;
  claimFor: Agent[];
  onClaimFor: (agent: AgentId) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" onClick={(e) => e.stopPropagation()}>
          Move
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)] min-w-[180px]">
        <DropdownMenuLabel className="text-small font-normal text-ink-3">Move to</DropdownMenuLabel>
        {options
          .filter((c) => c !== column)
          .map((c) => (
            <DropdownMenuItem key={c} onSelect={() => onPick(c)}>
              <Glyph state={COLUMN_GLYPH[c]} />
              {COLUMN_LABEL[c]}
            </DropdownMenuItem>
          ))}
        {claimFor.length > 0 && (
          <>
            <DropdownMenuSeparator className="bg-rule" />
            <ClaimForLabel />
            <ClaimForAgentItems agents={claimFor} onPick={onClaimFor} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An Open card's menu on a desktop: claim for yourself or one of your own Agents. A drag claims for yourself. */
function ClaimMenu({ me, agents, onPick }: { me: string; agents: Agent[]; onPick: (agent?: AgentId) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          Claim
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(18rem,calc(100vw-2rem))]" onClick={(e) => e.stopPropagation()}>
        <ClaimForLabel />
        <ClaimForMeItem me={me} onPick={() => onPick()} />
        <ClaimForAgentItems agents={agents} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
