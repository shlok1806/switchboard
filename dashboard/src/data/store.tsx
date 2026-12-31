import type { AccountUsage, Agent, AgentId, ChannelEvent, ChannelSnapshot, StreamMessage, Task, TaskNumber, Verdict } from "@shared/index";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { labelAgents, labelEvents, type Names, Refresh, type RefreshHost, readerOf, Strangers, unnamed } from "./linked";
import type { ChannelSource, ConnectionState, Resync } from "./source";

export interface ChannelState {
  /** `gone`: this Person's access to a linked Channel ended, and the page holds nothing of it. */
  status: "loading" | "ready" | "error" | "gone";
  error?: string;
  connection: ConnectionState;
  snapshot?: Omit<ChannelSnapshot, "events" | "verdicts" | "agents" | "tasks" | "accounts">;
  agents: Agent[];
  /** Seen Agents retained for direct pages and links after they leave the current roster. */
  historicalAgents: Agent[];
  /** Every account with usage readings (ADR 0011), most recently read first. */
  accounts: AccountUsage[];
  tasks: Task[];
  /** Oldest first. */
  events: ChannelEvent[];
  verdictsByEvent: Map<string, Verdict[]>;
  /** Event ids that arrived live in this session, for enter animations. */
  fresh: Set<string>;
  /** Set while the Channel has Events older than `events` to page back to: the `seq` to page back from. */
  olderBefore?: number;
  loadingOlder: boolean;
  /**
   * How many times the snapshot has been loaded. It is loaded again when the stream fell
   * too far behind to replay what it missed, which replaces what was loaded: views that
   * read pages of their own read them again, and the log starts at the newest.
   */
  loads: number;
  /** Only on a linked Channel: what the reader may call each Person. */
  names?: Names;
  /** Only on a linked Channel: the reader's own login, or null while it is not loaded. */
  myLogin?: string | null;
  /**
   * How often a linked Channel's page began to read its history again, without a new snapshot:
   * views that hold rows of their own read them again too. It never changes on another Channel.
   */
  refreshed: number;
}

type Listener = () => void;
type LiveMessage = Exclude<StreamMessage, { type: "reload" }>;

/** One run of the store: following the stream until it is stopped. */
interface Run {
  stopped: boolean;
  /** Which load is the latest: an earlier one that answers late is not taken in. */
  load: number;
  /** Stops following the stream, while it is followed. */
  unsubscribe?: () => void;
  retry?: ReturnType<typeof setTimeout>;
  /** Only on a linked Channel: what keeps the loaded page current. */
  refresh?: Refresh;
  /** Only on a linked Channel: stops watching whether access is gone. */
  unwatch?: () => void;
}

const nothing = (): ChannelState => ({
  status: "loading",
  connection: "connecting",
  agents: [],
  historicalAgents: [],
  accounts: [],
  tasks: [],
  events: [],
  verdictsByEvent: new Map(),
  fresh: new Set(),
  loadingOlder: false,
  loads: 0,
  refreshed: 0,
});

/** Holds Channel state and applies stream messages. Views read it through hooks. */
export class ChannelStore {
  private allAgents: Agent[] = [];
  private state = nothing();
  private listeners = new Set<Listener>();
  private messageListeners = new Set<(m: StreamMessage) => void>();
  private run?: Run;
  /** How many pages of history are loaded, and the read of an older one. */
  private pages = 1;
  private olderPage?: Promise<void>;
  /** The Persons without a name whom the names were read for already. */
  private strangers = new Strangers();

  constructor(readonly source: ChannelSource) {}

  get = () => this.state;

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  /**
   * Take in a Task the Channel just answered with (a Claim or a release), so the
   * board settles without waiting for the stream to echo it.
   */
  applyTask(task: Task) {
    // The answer came after this Person's access ended.
    if (this.state.status === "gone") return;
    this.run?.refresh?.tasks.live(String(task.number));
    const tasks = upsert(this.state.tasks, task, (t) => t.number === task.number);
    this.set({ tasks, agents: visibleAgents(this.allAgents, tasks) });
  }

  /** For side effects such as toasts. */
  onMessage(l: (m: StreamMessage) => void) {
    this.messageListeners.add(l);
    return () => {
      this.messageListeners.delete(l);
    };
  }

  private set(patch: Partial<ChannelState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  start(): () => void {
    const run: Run = { stopped: false, load: 0 };
    this.run = run;
    this.watch(run);
    void this.load(run, false);
    return () => {
      run.stopped = true;
      this.unfollow(run);
      run.unwatch?.();
    };
  }

  /** From here on, also while there is no stream, hears when access to a linked Channel is gone. */
  private watch(run: Run) {
    run.unwatch?.();
    run.unwatch = this.source.watchAccess?.(() => this.gone(run));
  }

  /** Stops the stream, the next try of a load and the refresh. */
  private unfollow(run: Run) {
    clearTimeout(run.retry);
    run.refresh?.end();
    run.refresh = undefined;
    run.unsubscribe?.();
    run.unsubscribe = undefined;
  }

  /** Access is gone: forgets everything of the Channel, and takes in nothing that is still on its way. */
  private gone(run: Run) {
    if (run.stopped) return;
    run.load += 1;
    this.unfollow(run);
    this.allAgents = [];
    this.strangers = new Strangers();
    const { loads, refreshed } = this.state;
    this.state = { ...nothing(), status: "gone", loads: loads + 1, refreshed };
    this.set({});
  }

  /** After access was gone: loads the Channel again. The page goes on saying so until that succeeds. */
  async tryAgain(): Promise<void> {
    const { run } = this;
    if (!run || run.stopped || this.state.status !== "gone") return;
    this.watch(run);
    await this.load(run, false);
  }

  /**
   * Loads the snapshot, then follows the stream from its cursor. Loading it `again` keeps
   * what is drawn until the new snapshot replaces it in one change, so nothing flashes,
   * and a failed reload is tried again rather than ending on the error page.
   */
  private load(run: Run, again: boolean, attempt = 0): Promise<void> {
    run.load += 1;
    const turn = run.load;
    const began = Date.now();
    return this.source
      .snapshot()
      .then((snap) => {
        if (run.stopped || turn !== run.load) return;
        const { events, verdicts, agents, tasks, accounts = [], olderBefore, names: read, ...rest } = snap;
        const { resync } = this.source;
        // Refused, nobody has a name. Without an answer, the names of before still hold.
        const names = resync && (read?.ok ? read.value : read?.refused ? resync.nameless : (this.state.names ?? resync.nameless));
        this.allAgents = labelAgents(agents, names);
        this.pages = 1;
        const byEvent = new Map<string, Verdict[]>();
        for (const v of verdicts) byEvent.set(v.event, [...(byEvent.get(v.event) ?? []), v]);
        this.set({
          status: "ready",
          snapshot: names ? { ...rest, persons: [readerOf(names)] } : rest,
          events: labelEvents(events, names),
          agents: visibleAgents(this.allAgents, tasks),
          historicalAgents: this.allAgents,
          accounts,
          tasks,
          verdictsByEvent: byEvent,
          olderBefore,
          loadingOlder: false,
          // A reload brings Events in at once: none of them arrived live.
          fresh: again ? new Set() : this.state.fresh,
          loads: this.state.loads + 1,
          ...(names ? { names, myLogin: names.myLogin } : {}),
        });
        const refresh = resync && new Refresh(this.refreshHost(run, resync), began, this.strangers);
        run.refresh = refresh;
        if (read?.ok) this.noteUnnamed();
        else refresh?.namesSoon();
        run.unsubscribe = this.source.subscribe(
          snap.cursor,
          (m) => (m.type === "reload" ? this.reload(run) : this.apply(refresh ? this.arrived(m, refresh) : m)),
          (connection) => {
            this.set({ connection });
            refresh?.connected(connection);
          },
        );
      })
      .catch((e: unknown) => {
        // Trying again after access was gone changed nothing, and the page says so already.
        if (run.stopped || turn !== run.load || this.state.status === "gone") return;
        if (!again) {
          this.set({ status: "error", error: e instanceof Error ? e.message : String(e) });
          return;
        }
        run.retry = setTimeout(() => void this.load(run, true, attempt + 1), Math.min(10_000, 1000 * 2 ** attempt));
      });
  }

  /**
   * The stream fell too far behind to replay what it missed: load the snapshot again,
   * which reads no more, and follow the stream from there.
   */
  private reload(run: Run) {
    this.unfollow(run);
    this.set({ connection: "reconnecting" });
    void this.load(run, true);
  }

  /** Loads the page of Events before the oldest one loaded, if the Channel has older ones. */
  async loadOlder(): Promise<void> {
    const before = this.state.olderBefore;
    if (before === undefined || this.state.loadingOlder) return;
    this.set({ loadingOlder: true });
    this.olderPage = this.readOlder(before);
    await this.olderPage;
  }

  private async readOlder(before: number): Promise<void> {
    const loads = this.state.loads;
    try {
      const page = await this.source.olderEvents(before);
      const s = this.state;
      // The snapshot was loaded again meanwhile: this page is older than what is loaded now.
      if (s.loads !== loads) return;
      const known = new Set(s.events.map((e) => e.id));
      // The page's Verdicts are older than the loaded ones: they go first, in their own order.
      const older = new Map<string, Verdict[]>();
      for (const v of page.verdicts) older.set(v.event, [...(older.get(v.event) ?? []), v]);
      const byEvent = new Map(s.verdictsByEvent);
      for (const [event, vs] of older) byEvent.set(event, [...vs, ...(byEvent.get(event) ?? [])]);
      this.pages += 1;
      this.set({
        events: [...labelEvents(page.events, s.names).filter((e) => !known.has(e.id)), ...s.events],
        verdictsByEvent: byEvent,
        olderBefore: page.olderBefore,
        loadingOlder: false,
      });
    } catch {
      // Scrolling up again tries again.
      if (this.state.loads === loads) this.set({ loadingOlder: false });
    }
  }

  /** The Persons on the page whom the names just read leave out need no other read of the names. */
  private noteUnnamed() {
    const { names, events } = this.state;
    if (names) for (const id of unnamed(events, this.allAgents, names)) this.strangers.asked.add(id);
  }

  /** What the refresh of a linked Channel's page changes here. */
  private refreshHost(run: Run, resync: Resync): RefreshHost {
    return {
      resync,
      setAgents: (read, newer) => {
        const { names, tasks } = this.state;
        this.allAgents = labelAgents(
          withNewer(read, this.allAgents, (a) => a.id, newer),
          names,
        );
        this.set({ agents: visibleAgents(this.allAgents, tasks), historicalAgents: this.allAgents });
        if (names) run.refresh?.met(unnamed([], this.allAgents, names));
      },
      setTasks: (read, newer) => {
        const tasks = withNewer(read, this.state.tasks, (t) => String(t.number), newer);
        this.set({ tasks, agents: visibleAgents(this.allAgents, tasks) });
      },
      setNames: (read) => {
        const names = read ?? resync.nameless;
        const { snapshot, events, tasks } = this.state;
        this.allAgents = labelAgents(this.allAgents, names);
        this.set({
          names,
          myLogin: names.myLogin,
          snapshot: snapshot && { ...snapshot, persons: [readerOf(names)] },
          events: labelEvents(events, names),
          agents: visibleAgents(this.allAgents, tasks),
          historicalAgents: this.allAgents,
        });
        if (read) this.noteUnnamed();
      },
      setHistory: (read, newer) => {
        const { snapshot, events, names } = this.state;
        this.pages = read.pages;
        this.set({
          events: labelEvents(
            withNewer(read.events, events, (e) => e.id, newer).sort((a, b) => a.seq - b.seq),
            names,
          ),
          olderBefore: read.olderBefore,
          snapshot: snapshot && { ...snapshot, unavailable: read.unavailable },
        });
      },
      refreshing: () => this.set({ refreshed: this.state.refreshed + 1 }),
      pages: async () => {
        await this.olderPage;
        const count = this.pages;
        return { count, same: () => this.pages === count && !this.state.loadingOlder };
      },
    };
  }

  /** On a linked Channel: a live message with its Persons named, noted as newer than any read under way. */
  private arrived(m: LiveMessage, refresh: Refresh): LiveMessage {
    const { names } = this.state;
    if (!names) return m;
    if (m.type === "event") {
      refresh.history.live(m.event.id);
      refresh.met(unnamed([m.event], [], names));
      return { ...m, event: labelEvents([m.event], names)[0] };
    }
    if (m.type === "agent") {
      refresh.agents.live(m.agent.id);
      refresh.met(unnamed([], [m.agent], names));
      return { ...m, agent: labelAgents([m.agent], names)[0] };
    }
    if (m.type === "task") refresh.tasks.live(String(m.task.number));
    return m;
  }

  private apply(m: LiveMessage) {
    const s = this.state;
    switch (m.type) {
      case "event": {
        if (s.events.some((e) => e.id === m.event.id)) return;
        const fresh = new Set(s.fresh);
        fresh.add(m.event.id);
        this.set({ events: [...s.events, m.event], fresh });
        break;
      }
      case "verdict": {
        const map = new Map(s.verdictsByEvent);
        map.set(m.verdict.event, [...(map.get(m.verdict.event) ?? []), m.verdict]);
        this.set({ verdictsByEvent: map });
        break;
      }
      case "agent":
        this.allAgents = upsert(this.allAgents, m.agent, (a) => a.id === m.agent.id);
        this.set({ agents: visibleAgents(this.allAgents, s.tasks), historicalAgents: this.allAgents });
        break;
      case "account":
        this.set({ accounts: upsert(s.accounts, m.account, (a) => a.email === m.account.email) });
        break;
      case "task":
        {
          const tasks = upsert(s.tasks, m.task, (t) => t.number === m.task.number);
          this.set({ tasks, agents: visibleAgents(this.allAgents, tasks) });
        }
        break;
      case "person":
        if (s.snapshot)
          this.set({
            snapshot: { ...s.snapshot, persons: upsert(s.snapshot.persons, m.person, (p) => p.name === m.person.name) },
          });
        break;
    }
    for (const l of this.messageListeners) l(m);
  }
}

/** The roster: Agents not Gone, and Gone ones still holding a Task not done (a Stale Claim). */
function visibleAgents(agents: Agent[], tasks: Task[]): Agent[] {
  const holders = new Set(tasks.flatMap((task) => (task.status !== "done" && task.claim?.holder.kind === "agent" ? [task.claim.holder.agentId] : [])));
  return agents.filter((agent) => agent.presence !== "gone" || holders.has(agent.id));
}

function upsert<T>(list: T[], item: T, match: (x: T) => boolean): T[] {
  const i = list.findIndex(match);
  if (i === -1) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/** What was read, except that what the page has `newer` stays as the page has it. */
function withNewer<T>(read: T[], current: T[], idOf: (item: T) => string, newer: (id: string) => boolean): T[] {
  const kept = new Map(current.flatMap((item) => (newer(idOf(item)) ? [[idOf(item), item] as const] : [])));
  const merged = read.map((item) => {
    const id = idOf(item);
    const mine = kept.get(id);
    kept.delete(id);
    return mine ?? item;
  });
  return [...merged, ...kept.values()];
}

const StoreContext = createContext<ChannelStore | null>(null);

export function ChannelProvider({ store, children }: { store: ChannelStore; children: ReactNode }) {
  useEffect(() => store.start(), [store]);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): ChannelStore {
  const s = useContext(StoreContext);
  if (!s) throw new Error("useStore outside ChannelProvider");
  return s;
}

export function useChannel(): ChannelState {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, store.get);
}

export function useMe(): string {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => store.get().names?.me ?? store.source.me);
}

/**
 * The login to send for a Person who acts for themselves. On a linked Channel it is null while
 * it is not loaded: what `useMe` gives then is only a label, and is never sent.
 */
export function useMyLogin(): string | null {
  const { myLogin } = useChannel();
  const me = useMe();
  return myLogin === undefined ? me : myLogin;
}

/** What the Channel behind this Dashboard can do today. */
export function useCapabilities() {
  return useStore().source.capabilities;
}

/** Lookups that views use everywhere. */
export function useIndex() {
  const { historicalAgents, tasks } = useChannel();
  return useMemo(() => {
    const agentById = new Map<AgentId, Agent>(historicalAgents.map((a) => [a.id, a]));
    const taskByNumber = new Map<TaskNumber, Task>(tasks.map((t) => [t.number, t]));
    return { agentById, taskByNumber };
  }, [historicalAgents, tasks]);
}
