// Shared by the managed stream tests: a real Organization, directory and Channel, a credential that
// may subscribe, and admitted sockets as their clients see them.
import { runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import type { IdentityCommand } from "../../shared/src/m1";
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

/** An admitted socket as its client sees it. */
export async function open(f: Fixture, input: Ask) {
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
