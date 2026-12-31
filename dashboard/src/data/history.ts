// Histories longer than what the Dashboard loads. The store holds only the Channel's
// latest Events (and older pages the feed asked for), so a view of one Agent or one
// Task reads that scope's own pages from the Channel and merges them with what is
// loaded, which also brings in new Events as they arrive. When the store loads its
// snapshot again, there may be Events between the two, so the scope's latest page is
// read again too.
//
// On a linked Channel a row can also be hidden from this reader, or its author renamed, with
// no word from the stream. There the store counts its refreshes (`refreshed`), and each hook
// reads the rows it holds again, showing the old ones until the new ones are there. When
// access is gone, each hook drops what it holds.

import type { AgentId, ChannelEvent, HistoryGap } from "@shared/index";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { labelEvents, MAX_REFRESH_PAGES, untilRead } from "./linked";
import type { HistoryScope } from "./source";
import { useChannel, useStore } from "./store";

export interface ScopedHistory {
  /** The scope's Events known so far, oldest first. */
  events: ChannelEvent[];
  /** The Channel has older Events in this scope. */
  more: boolean;
  /** The Local Events it could not read, because their machine is away (ADR 0037). */
  unavailable: HistoryGap[];
  loading: boolean;
  loadOlder: () => void;
}

interface Pages {
  key: string;
  events: ChannelEvent[];
  olderBefore?: number;
  unavailable?: HistoryGap[];
  loading: boolean;
}

/** The Events of `scope`: those loaded that `matches` keeps, and the scope's own pages, oldest first. */
export function useScopedHistory(scope: HistoryScope, matches: (event: ChannelEvent) => boolean): ScopedHistory {
  const store = useStore();
  const { events, loads, refreshed, names, status } = useChannel();
  const gone = status === "gone";
  const key = "agent" in scope ? `agent:${scope.agent}` : `task:${scope.task}`;
  const [pages, setPages] = useState<Pages>({ key, events: [], loading: true });

  // Stable for one scope, so the effects do not run again on every render.
  // `key` names the scope.
  const stableScope = useMemo(() => scope, [key]);

  // What a refresh must know at once, not at the next render: how many pages there are, how often
  // a read began, and the read under way.
  const held = useRef<{ pages: number; reads: number; reading?: Promise<unknown> }>({ pages: 1, reads: 0 });

  const readPage = useCallback(
    async (before?: number): Promise<boolean> => {
      held.current.reads += 1;
      const turn = held.current.reads;
      setPages((p) => (p.key === key ? { ...p, loading: true } : { key, events: [], loading: true }));
      try {
        const page = await store.source.scopedEvents(stableScope, before);
        // On a linked Channel a page asked for before a later read may hold rows hidden since.
        if (store.source.resync && turn !== held.current.reads) return true;
        held.current.pages = before === undefined ? 1 : held.current.pages + 1;
        // The latest page starts the scope's pages over; an older one goes before them.
        setPages((p) =>
          p.key === key
            ? {
                key,
                events: before === undefined ? page.events : [...page.events, ...p.events],
                olderBefore: page.olderBefore,
                // What the first page could not read is what the view is missing now.
                unavailable: before === undefined ? page.unavailable : p.unavailable,
                loading: false,
              }
            : p,
        );
        return true;
      } catch {
        // Showing what is loaded is still right; "Show older" tries again.
        setPages((p) => (p.key === key ? { ...p, loading: false } : p));
        return false;
      }
    },
    [store, stableScope, key],
  );
  const read = useCallback(
    (before?: number): Promise<boolean> => {
      const reading = readPage(before);
      held.current.reading = reading;
      return reading;
    },
    [readPage],
  );

  // The first page is what the view is about, so a failed read is tried again, a few times, backing off.
  // A new snapshot (`loads`) reads it again.
  useEffect(() => {
    if (gone) {
      held.current = { pages: 1, reads: held.current.reads + 1 };
      setPages({ key, events: [], loading: false });
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async (n: number) => {
      if (cancelled || (await read())) return;
      if (n < 3 && !cancelled) timer = setTimeout(() => void attempt(n + 1), 1000 * 2 ** n);
    };
    void attempt(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [read, loads, gone]);

  // A refresh reads as many pages as there are, and puts them in place in one change. `loading` stays as it is.
  const refreshSeen = useRef(refreshed);
  useEffect(() => {
    if (refreshSeen.current === refreshed || gone) return;
    let stopped = false;
    const refresh = async () => {
      while (!stopped) {
        await held.current.reading;
        const { reads: turn, pages: loaded } = held.current;
        const found: ChannelEvent[][] = [];
        let olderBefore: number | undefined;
        let unavailable: HistoryGap[] | undefined;
        do {
          const page = await store.source.scopedEvents(stableScope, olderBefore);
          if (found.length === 0) unavailable = page.unavailable;
          found.unshift(page.events);
          olderBefore = page.olderBefore;
        } while (!stopped && olderBefore !== undefined && found.length < Math.min(MAX_REFRESH_PAGES, loaded));
        if (stopped) return;
        // Another page was read meanwhile: with these it would be lost, so all are read again.
        if (turn !== held.current.reads) continue;
        refreshSeen.current = refreshed;
        held.current.pages = found.length;
        setPages({ key, events: found.flat(), olderBefore, unavailable, loading: false });
        return;
      }
    };
    const stop = untilRead(refresh);
    return () => {
      stopped = true;
      stop();
    };
  }, [store, stableScope, key, refreshed, gone]);

  const merged = useMemo(() => {
    const byId = new Map<string, ChannelEvent>();
    // The Channel's page for a scope may hold Events this view leaves out (a Task's Verdicts, say).
    if (pages.key === key && !gone) for (const e of labelEvents(pages.events, names)) if (matches(e)) byId.set(e.id, e);
    for (const e of events) if (matches(e)) byId.set(e.id, e);
    return [...byId.values()].sort((a, b) => a.seq - b.seq);
  }, [pages, events, matches, key, names, gone]);

  const current = pages.key === key && !gone;
  return {
    events: merged,
    more: current && pages.olderBefore !== undefined,
    unavailable: (current && pages.unavailable) || [],
    loading: !gone && (!current || pages.loading),
    loadOlder: () => {
      if (current && !pages.loading && pages.olderBefore !== undefined) void read(pages.olderBefore);
    },
  };
}

/** The Events with these IDs: those loaded, and the rest read from the Channel. */
export function useEventsById(ids: readonly string[]): Map<string, ChannelEvent> {
  const store = useStore();
  const { events, refreshed, names, status } = useChannel();
  const gone = status === "gone";
  const [read, setRead] = useState<ChannelEvent[]>([]);
  const missing = useMemo(() => {
    const loaded = new Set(events.map((e) => e.id));
    return ids.filter((id) => !loaded.has(id));
  }, [ids, events]);
  const wanted = missing.join(",");

  useEffect(() => {
    if (gone) return setRead([]);
    if (wanted === "") return;
    let cancelled = false;
    const ask = () =>
      store.source.eventsById(wanted.split(",")).then((found) => {
        if (!cancelled) setRead(found);
      });
    const stop = store.source.resync && untilRead(ask);
    if (!stop)
      ask().catch(() => {
        // The links still work: each opens its Event by ID.
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [store, wanted, refreshed, gone]);

  return useMemo(() => {
    const byId = new Map((gone ? [] : labelEvents(read, names)).map((e) => [e.id, e]));
    for (const e of events) if (ids.includes(e.id)) byId.set(e.id, e);
    return byId;
  }, [read, events, ids, names, gone]);
}

/** Whether an Event's detail is on hand: still being read, not on the Channel, or unreadable. */
export type DetailStatus = "ready" | "reading" | "missing" | "failed";

/**
 * Event `id` and the Agents a Wake delivered it to. An Event older than those loaded
 * (a link to it) is read by ID, with the Wakes after it: they come soon after it.
 */
export function useEventDetail(id: string | undefined): { event?: ChannelEvent; woken: Set<AgentId>; loaded: boolean; status: DetailStatus } {
  const store = useStore();
  const { events, refreshed, names, status } = useChannel();
  const gone = status === "gone";
  const loaded = id === undefined ? undefined : events.find((e) => e.id === id);
  const [read, setRead] = useState<{ id: string; event?: ChannelEvent; wakes: ChannelEvent[]; failed?: boolean }>();

  useEffect(() => {
    if (gone) return setRead(undefined);
    if (id === undefined || loaded !== undefined) return;
    let cancelled = false;
    const ask = async () => {
      const [event] = await store.source.eventsById([id]);
      const wakes = event === undefined ? [] : await store.source.wakesAfter(event.seq);
      if (!cancelled) setRead({ id, event, wakes });
    };
    const failed = () => {
      // The Channel is unreachable: the detail says so rather than reading forever. A refresh
      // keeps what an earlier read found.
      if (!cancelled) setRead((r) => (store.source.resync && r?.id === id && !r.failed ? r : { id, wakes: [], failed: true }));
    };
    const stop =
      store.source.resync &&
      untilRead(() =>
        ask().catch((e) => {
          failed();
          throw e;
        }),
      );
    if (!stop) ask().catch(failed);
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [store, id, loaded, refreshed, gone]);

  return useMemo(() => {
    if (id === undefined) return { woken: new Set(), loaded: true, status: "ready" as const };
    if (gone) return { woken: new Set(), loaded: false, status: "reading" as const };
    // Every Event after a loaded one is loaded too, so its Wakes and Verdicts are.
    if (loaded !== undefined) return { event: loaded, woken: wokenFor(events, id), loaded: true, status: "ready" as const };
    if (read?.id !== id) return { woken: new Set(), loaded: false, status: "reading" as const };
    if (read.failed) return { woken: new Set(), loaded: false, status: "failed" as const };
    if (!read.event) return { woken: new Set(), loaded: false, status: "missing" as const };
    return { event: labelEvents([read.event], names)[0], woken: wokenFor([...read.wakes, ...events], id), loaded: false, status: "ready" as const };
  }, [id, loaded, events, read, names, gone]);
}

/** The Agents a Wake delivered Event `id` to: their Queue on it did not wait for their next turn. */
export function wokenFor(events: readonly ChannelEvent[], id: string): Set<AgentId> {
  const woken = new Set<AgentId>();
  for (const e of events) {
    if (e.type === "wake" && e.actor.kind === "agent" && e.payload.events.includes(id)) woken.add(e.actor.agentId);
  }
  return woken;
}
