// Shared by the managed stream tests: a real Organization, directory and Channel, a credential that
// may subscribe, and admitted sockets as their clients see them.
import { runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import { type AgentId, agentIdFor, type HookEvent } from "../../shared/src/index";
import type { IdentityCommand } from "../../shared/src/m1";
import { FrameLimits, type FrameQueues } from "../src/managed-frames";
import type { MutationPermit } from "../src/policy-permits";
import type { LeaseSubject, StreamLease } from "../src/stream-lease";
import { nativeFetch } from "./m1-helpers";
import { queryExecutionFixture } from "./managed-query-cases";

export const SUBSCRIBE = [
  "workspace.read",
  "task.read",
  "channel.history.read",
  "channel.update.read",
  "agent.view",
  "channel.update.write",
  "channel.subscribe",
];
export type Fixture = Awaited<ReturnType<typeof queryExecutionFixture>>;
export type Attachment = { managedLease?: StreamLease; managedSubject?: LeaseSubject; managedChannel?: string };
/** What the tests reach inside the Channel for: its alarm, its jobs and its environment. */
export type Inside = {
  alarm(): Promise<void>;
  env: Env;
  alarms: { arm(): Promise<void> };
  tasks: { alarm(): Promise<void> };
  prepareBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  invalidateManagedPolicy(workspace: string, revision: number): unknown;
};

export const clients: WebSocket[] = [];
/** Every socket closes before the next reset. */
export function closeClients() {
  for (const ws of clients.splice(0)) {
    try {
      ws.close(1000, "test over");
    } catch {
      // Already closed.
    }
  }
}

export async function command(f: Fixture, c: IdentityCommand) {
  const result = await f.org.mutateIdentity({
    actor: f.actor,
    command: c,
    key: crypto.randomUUID(),
    requestId: "stream-admission",
    expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
  });
  if (!result.ok) throw new Error(`fixture command ${c.kind} denied: ${result.reason}`);
  return result;
}

/**
 * Waits until the Channel has acknowledged every policy change committed so far. The Organization
 * pushes each one after its commit has answered, and a push closes every socket the Channel has when
 * it lands, even one opened under that very revision. So a socket a test means to keep opens after this.
 * After a second its alarm sends a slow push again: it has no next alarm until that one is over too.
 */
export const pushesLanded = (f: Fixture) =>
  until(
    "the policy pushes to land",
    () =>
      runInDurableObject(
        f.org,
        async (_object, state) =>
          rows(state, "policy_invalidations").length === 0 && (await state.storage.getAlarm()) !== null,
      ),
    4000,
  );

export async function subscribed(): Promise<Fixture> {
  const f = await queryExecutionFixture();
  await command(f, { kind: "identity.policy", actions: SUBSCRIBE });
  await command(f, { kind: "identity.policy", workspaceId: f.workspaceId, actions: SUBSCRIBE });
  await command(f, {
    kind: "grant.put",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    actions: SUBSCRIBE,
    constraints: {},
    expiresAt: Date.now() + 600_000,
  });
  return f;
}

export interface Ask {
  token?: string;
  headers?: Record<string, string>;
  query?: string;
}
export const ask = (f: Fixture, { token, headers = {}, query = "" }: Ask = {}) =>
  nativeFetch(`/r/${f.repo}/api/stream${query}`, token, { headers: { Upgrade: "websocket", ...headers } });

/** An admitted socket as its client sees it. Whatever policy the test set before this has reached the Channel. */
export async function open(f: Fixture, input: Ask) {
  await pushesLanded(f);
  const response = await ask(f, input);
  expect(response.status).toBe(101);
  const ws = response.webSocket;
  if (!ws) throw new Error("no socket");
  const messages: unknown[] = [];
  let closed: { code: number; at: number } | null = null;
  ws.addEventListener("message", (event) => messages.push(event.data));
  ws.addEventListener("close", (event) => {
    closed = { code: event.code, at: Date.now() };
  });
  ws.accept();
  clients.push(ws);
  return { ws, messages, closed: () => closed as { code: number; at: number } | null };
}

export const inside = <T>(f: Fixture, work: (object: Inside, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(f.channel, (object, state) => work(object as unknown as Inside, state));
export const openSockets = (state: DurableObjectState) =>
  state.getWebSockets().filter((ws) => ws.readyState === WebSocket.READY_STATE_OPEN);
export const attached = (ws: WebSocket) => (ws.deserializeAttachment() ?? {}) as Attachment;

export async function until(what: string, done: () => boolean | Promise<boolean>, ms: number) {
  const start = Date.now();
  while (!(await done())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** What these tests reach inside the Channel for, beside what the admission tests do. */
export type Frames = Inside & {
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> | undefined;
  frameLimits: FrameLimits;
  frameQueues: FrameQueues<WebSocket>;
  recentLocal: Map<string, unknown>;
  agents: { heard: Map<AgentId, { seenAt: number }> };
  hooks: { touched: Map<AgentId, { path: string; edits: number }[]>; touchedFiles(id: AgentId): { path: string }[] };
  insert(id: string, event: unknown): unknown;
  registerAgent(person: string, request: object): Promise<{ ok: boolean }>;
  bindingState(): object;
  finishBinding(workspace: string, operation: string, generation: number, unlink: boolean): boolean;
  eventsById(ids: readonly string[]): unknown[];
};
export const insideFrames = <T>(f: Fixture, work: (object: Frames, state: DurableObjectState) => T | Promise<T>) =>
  inside(f, (object, state) => work(object as Frames, state));

export const edit = (path: string, id: string = crypto.randomUUID()): HookEvent => ({
  id,
  type: "file.edit",
  payload: { path, additions: 1, deletions: 0 },
});
export const hook = (agent: string, ...events: unknown[]) => JSON.stringify({ type: "hook", agent, events });

/** The server's end of the sockets of `agent`, or of Persons when null, oldest first. */
export const socketsOf = (state: DurableObjectState, agent: string | null) =>
  openSockets(state).filter((ws) => {
    const tag = state.getTags(ws)[1];
    return agent === null ? !tag?.startsWith("agent:") : tag === `agent:${agent}`;
  });
export const socketOf = (state: DurableObjectState, agent: string | null) => {
  const [ws] = socketsOf(state, agent);
  if (!ws) throw new Error("no socket");
  return ws;
};
/** Hands the Channel a frame as the runtime does, and waits for whatever it does with it. */
export const send = (f: Fixture, message: string | ArrayBuffer, from: string | null = f.targetId) =>
  insideFrames(f, async (object, state) => void (await object.webSocketMessage(socketOf(state, from), message)));
/** Tests that send many frames give their senders a fresh budget, so none is dropped for another reason. */
export const freshLimits = (f: Fixture) =>
  insideFrames(f, (object) => void Object.assign(object, { frameLimits: new FrameLimits() }));

export const rows = (state: DurableObjectState, table: string) =>
  state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table).toArray().length === 0
    ? []
    : state.storage.sql.exec(`SELECT * FROM ${table}`).toArray();
/** Everything a frame could change on either side. Leases renew on their own, so they are left out. */
export async function world(f: Fixture) {
  const channel = await insideFrames(f, (object, state) => ({
    ...Object.fromEntries(
      [
        "events",
        "touched_files",
        "agents",
        "persons",
        "deliveries",
        "directive_deliveries",
        "interrupts",
        "managed_permits",
        "managed_outcome_outbox",
        "managed_external_outcomes",
        "m1_agent_executions",
      ].map((table) => [table, rows(state, table)]),
    ),
    attachments: openSockets(state).map((ws) => {
      const { managedLease: _, managedCapped: __, ...rest } = attached(ws) as Record<string, unknown>;
      return rest;
    }),
    heard: [...object.agents.heard],
    recentLocal: [...object.recentLocal.keys()],
    touched: structuredClone([...object.hooks.touched]),
  }));
  const organization = await runInDurableObject(f.org, (_object, state) => ({
    audit: rows(state, "audit").length,
    permits: rows(state, "mutation_permits").length,
  }));
  return { channel, organization };
}
export const signsOfLife = (f: Fixture) =>
  insideFrames(f, (object, state) => ({
    heard: [...object.agents.heard.keys()],
    attachments: openSockets(state).filter((ws) => "heard" in attached(ws)).length,
  }));
export const NO_SIGN = { heard: [], attachments: 0 };
export const paths = (f: Fixture, agent: AgentId = f.targetId) =>
  insideFrames(f, (object) => object.hooks.touchedFiles(agent).map((file) => file.path));

type Org = { issueStreamPermit(input: never): Promise<{ ok: true; value: MutationPermit; policyRevision: number }> };
export type Reply = Awaited<ReturnType<Org["issueStreamPermit"]>>;
type Around = (ask: () => Promise<Reply>, call: number, object: Frames, state: DurableObjectState) => Promise<unknown>;
/**
 * Counts permit requests, and lets a test stand between the Organization and the Channel.
 * `around` runs inside the Channel, so it may touch only the Channel's own object and state.
 */
export async function permits(f: Fixture, around: Around = (ask) => ask()) {
  const calls = { count: 0, inFlight: 0, most: 0 };
  await insideFrames(f, (object, state) => {
    const original = object.env;
    const getByName = (name: string) => {
      const org = original.ORGANIZATION.getByName(name) as unknown as Org &
        Record<string, (...a: unknown[]) => unknown>;
      const issueStreamPermit = async (input: never) => {
        const call = ++calls.count;
        calls.most = Math.max(calls.most, ++calls.inFlight);
        try {
          return await around(() => org.issueStreamPermit(input), call, object, state);
        } finally {
          calls.inFlight--;
        }
      };
      return new Proxy(
        {},
        {
          get: (_target, key) =>
            key === "issueStreamPermit" ? issueStreamPermit : (...args: unknown[]) => org[String(key)]?.(...args),
        },
      );
    };
    Object.assign(object, {
      env: {
        ...original,
        CHANNEL: original.CHANNEL,
        IDENTITY_DIRECTORY: original.IDENTITY_DIRECTORY,
        ORGANIZATION: { getByName, idFromName: (name: string) => original.ORGANIZATION.idFromName(name) },
      },
    });
  });
  return calls;
}
/** Holds permit requests, before or after the Organization's answer, until the test lets each go. */
export async function held(
  f: Fixture,
  when: "before" | "after" = "after",
  holds: (call: number) => boolean = () => true,
) {
  const gates: (() => void)[] = [];
  const replies: Reply[] = [];
  const calls = await permits(f, async (ask, call) => {
    const early = when === "after" ? await ask() : undefined;
    if (holds(call))
      await new Promise<void>((resolve) => {
        gates[call - 1] = resolve;
      });
    const reply = early ?? (await ask());
    replies[call - 1] = reply;
    return reply;
  });
  const reached = (n: number) => until(`permit call ${n}`, () => gates[n - 1] !== undefined, 1500);
  // Released inside the Channel, where the promise was made.
  const release = async (n: number) => {
    await reached(n);
    await insideFrames(f, () => gates[n - 1]?.());
  };
  return { calls, replies, reached, release };
}

/** A second agent with its own credential. Its sockets, like the first's, open after this. */
export async function secondAgent(f: Fixture, person = "bob") {
  const agent = agentIdFor(person, "codex", "other");
  const started = await command(f, {
    kind: "execution.start",
    principalId: f.principalId,
    workspaceId: f.workspaceId,
    cli: "codex",
    registration: { agentId: agent, sessionId: "other", channel: f.repo },
  });
  const { execution, secret } = started.value;
  if (!execution || !secret) throw new Error("no second execution");
  await insideFrames(f, async (object, state) => {
    const binding = object.bindingState();
    Object.assign(object, {
      binding: { version: 1, generation: 0, workspace: null, operation: null, state: "unlinked" },
    });
    const registered = await object.registerAgent(person, {
      cli: "codex",
      sessionId: "other",
      resumed: false,
      cwd: "/",
    });
    if (!registered.ok) throw new Error("no second Agent");
    Object.assign(object, { binding });
    state.storage.sql.exec("INSERT INTO m1_agent_executions VALUES(?,?,?,1)", agent, f.organizationId, execution.id);
  });
  return { agent, credential: secret, executionId: execution.id };
}

/** Links the Channel in storage too: the fixture links it only in memory. */
export const storeBinding = (f: Fixture) =>
  insideFrames(f, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE m1_binding SET version=1,generation=1,workspace=?,operation='binding',state='linked' WHERE id=1",
      f.workspaceId,
    );
  });
export const setLease = (ws: WebSocket, part: Partial<StreamLease>) => {
  const notes = attached(ws);
  ws.serializeAttachment({ ...notes, managedLease: { ...(notes.managedLease as StreamLease), ...part } });
};

/** Fails the commit at `where`, once. */
export const failing = (f: Fixture, where: "second Event" | "last step") =>
  insideFrames(f, (object, state) => {
    if (where === "last step") {
      state.storage.sql.exec(
        "CREATE TRIGGER fail_commit BEFORE INSERT ON alarm_deadlines WHEN NEW.job='managed-outcomes' BEGIN SELECT RAISE(ABORT,'no room'); END",
      );
      return;
    }
    const real = object.insert.bind(object);
    let events = 0;
    object.insert = (id, event) => {
      if (++events === 2) throw new Error("the second Event fails");
      return real(id, event);
    };
  });
export const repaired = (f: Fixture) =>
  insideFrames(f, (object, state) => {
    state.storage.sql.exec("DROP TRIGGER IF EXISTS fail_commit");
    delete (object as { insert?: unknown }).insert;
  });
