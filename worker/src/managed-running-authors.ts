import type { AgentId, ChannelEvent } from "../../shared/src/domain";
import type { SharedCheck } from "./managed-query";
import type { ChannelAuthorization, RunEvents } from "./organization";

/** The Events of one running agent, and the run that must have written them. */
interface Group {
  agent: AgentId;
  executionId: string;
  events: { id: string; at: number }[];
}
export interface RunningAuthors {
  /** One check for all agents of a window. Call it with the Events that only a running agent may show. */
  admit(events: readonly ChannelEvent[], check: SharedCheck): Promise<void>;
  /** Whether the Event was admitted, and the run that wrote it is still the agent's active one here. */
  admits(event: ChannelEvent): boolean;
  /** The agents that the Organization refused in this read, whatever their Events. */
  refused(): readonly AgentId[];
  /** The check to repeat at release, over the rows on the page. */
  release(keys: ReadonlySet<string>): readonly ChannelAuthorization[];
  /** Pins the agents of the last `release`: from then on the end of one of their runs withholds the page. */
  settle(): void;
}

/**
 * The rule for a wake, a presence Event or an Update without a stamp: a reader sees it only while its
 * agent's run is active, and only from that run. The Organization decides, for one read; nothing here
 * grants anything.
 */
export function runningAuthors(options: {
  input: ChannelAuthorization;
  association(agent: AgentId): { executionId: string; active: number } | undefined;
  pin(check: ChannelAuthorization): void;
}): RunningAuthors {
  const { input } = options;
  const admitted = new Map<string, { agent: AgentId; executionId: string; at: number }>();
  const refused = new Set<AgentId>();
  let pins: ChannelAuthorization[] = [];

  const activeRun = (agent: AgentId): string | undefined => {
    const association = options.association(agent);
    return association?.active === 1 ? association.executionId : undefined;
  };
  const about = ({ agent, executionId }: Group): ChannelAuthorization => ({
    ...input,
    action: "agent.view",
    targetExecutionId: executionId,
    resource: { ...input.resource, targetId: agent, operation: "history.author" },
  });
  const question = (groups: readonly Group[], all: boolean): ChannelAuthorization => {
    const list = groups.map(({ agent, executionId, events }): RunEvents => {
      const times = events.map((event) => event.at);
      return { agentId: agent, executionId, from: Math.min(...times), until: Math.max(...times) };
    });
    const [first] = groups;
    if (first && groups.length === 1) return { ...about(first), eventAt: list[0]?.from, runs: { list, all } };
    return {
      ...input,
      action: "agent.view",
      targetExecutionId: undefined,
      resource: { ...input.resource, targetId: "agents", operation: "history.runs" },
      runs: { list, all },
    };
  };

  return {
    async admit(events, check) {
      const groups = new Map<AgentId, Group>();
      for (const event of events) {
        const at = Date.parse(event.at);
        if (event.actor.kind !== "agent" || Number.isNaN(at)) continue;
        const agent = event.actor.agentId;
        if (refused.has(agent)) continue;
        let group = groups.get(agent);
        if (!group) {
          const executionId = activeRun(agent);
          if (executionId === undefined) continue;
          group = { agent, executionId, events: [] };
          groups.set(agent, group);
        }
        group.events.push({ id: event.id, at });
      }
      const asked = [...groups.values()];
      if (asked.length === 0) return;
      const answer = await check(question(asked, false));
      const [only] = asked.length === 1 ? asked : [];
      if (!answer) {
        // A refused `history.runs` is about the reader, and says nothing about any agent.
        if (only) refused.add(only.agent);
        return;
      }
      // Without ranges only the check of one agent means anything: allowed as asked.
      const ranges =
        answer.runs ??
        (only ? [{ position: 0, from: Number.NEGATIVE_INFINITY, until: Number.POSITIVE_INFINITY }] : undefined);
      if (!ranges) return;
      const inside = new Map(ranges.map((range) => [range.position, range]));
      for (const [position, { agent, executionId, events: own }] of asked.entries()) {
        const range = inside.get(position);
        if (!range) {
          refused.add(agent);
          continue;
        }
        if (activeRun(agent) !== executionId) continue;
        for (const { id, at } of own)
          if (at >= range.from && at <= range.until) admitted.set(id, { agent, executionId, at });
      }
    },
    admits(event) {
      const known = admitted.get(event.id);
      return known !== undefined && activeRun(known.agent) === known.executionId;
    },
    refused: () => [...refused],
    release(keys) {
      const groups = new Map<AgentId, Group>();
      for (const key of keys) {
        const known = admitted.get(key);
        if (!known) continue;
        // Should an agent have two runs here, the first is over: it refuses the page at release.
        const group = groups.get(known.agent) ?? { agent: known.agent, executionId: known.executionId, events: [] };
        group.events.push({ id: key, at: known.at });
        groups.set(known.agent, group);
      }
      const page = [...groups.values()];
      pins = page.map(about);
      return page.length > 0 ? [question(page, true)] : [];
    },
    settle() {
      for (const pin of pins) options.pin(pin);
    },
  };
}
