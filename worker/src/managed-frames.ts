// What a linked Channel does with a frame before any policy decision: how much a sender may
// send, whether the frame is one the Channel reads at all, and in what order a socket's frames
// run. Nothing here decides who may do what: `Channel.#managedFrame` checks the sender and asks
// the Organization for a permit for each frame.
import type { AgentId, HookEvent, ProxyEvent } from "../../shared/src/index";
import { parseHookEvents } from "./hook-capture";
import { refillBucket, type UpdateBucket } from "./managed-budgets";
import { parseProxyDigests } from "./proxy-capture";
import type { LeaseSubject } from "./stream-lease";

/** Every frame type a client may send, and whether a linked Channel reads it, or the slice that will. */
export const INBOUND_FRAMES = {
  hook: "open",
  proxy: "open",
  "delivery.ack": "B4a-4b",
  "directive.ack": "B4a-4b",
  "interrupt.attach": "B4a-4b",
  "interrupt.result": "B4a-4b",
  "directive.result": "B4a-4b",
  wake: "B4a-4b",
  "wake.capped": "B4a-4b",
  "transcript.page": "B4a-4c",
  "terminal.text": "B4a-4c",
  // From a wrapper in B4a-4c, from a Host in B4a-5.
  "history.page": "B4a-4c",
  "terminal.watch": "B4a-4c",
  "terminal.input": "B4a-4c",
  "terminal.screen": "B4a-4c",
  "terminal.refused": "B4a-4c",
  "terminal.attached": "B4a-4c",
  "host.spawn.failed": "B4a-5",
  "host.control.failed": "B4a-5",
  "host.paused": "B4a-5",
  "host.allow.result": "B4a-5",
} as const;

/** The longest frame read, in characters, checked before parsing. A full hook frame is about 33,000 before escaping. */
export const MAX_FRAME_CHARACTERS = 131_072;
/** What one socket may have waiting behind the frame in flight. */
export const MAX_WAITING_FRAMES = 8;
export const MAX_WAITING_CHARACTERS = 262_144;
/** What one execution or Person may send, over all its sockets. */
export const SENDER_LIMIT = { burst: 20, perMinute: 60 } as const;
/** What a whole Channel may ask permits for: it protects the outcome outbox every managed write needs. */
export const CHANNEL_LIMIT = { burst: 100, perMinute: 600 } as const;
/** What the agents of one owner may ask of that: 40% of it, so one Person's many runs leave room for others. */
export const OWNER_LIMIT = { burst: 40, perMinute: 240 } as const;
/** Above this many senders or owners, those with a full bucket are forgotten: a new bucket is full too. */
const MAX_BUCKETS = 1000;

/** A `hook` or `proxy` frame, checked and cut to size. `agent` is only what the frame claims. */
export type ManagedFrame = { agent: AgentId; characters: number } & (
  | { type: "hook"; events: HookEvent[] }
  | { type: "proxy"; events: ProxyEvent[] }
);

/** The frame, or null for anything a linked Channel does not read. A null has no effect and gets no answer. */
export function parseManagedFrame(message: string | ArrayBuffer): ManagedFrame | null {
  if (typeof message !== "string" || message.length > MAX_FRAME_CHARACTERS) return null;
  let body: unknown;
  try {
    body = JSON.parse(message);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { type: name, agent, event, events } = body as Record<string, unknown>;
  if (typeof name !== "string" || !Object.hasOwn(INBOUND_FRAMES, name)) return null;
  if (INBOUND_FRAMES[name as keyof typeof INBOUND_FRAMES] !== "open") return null;
  if (typeof agent !== "string") return null;
  const from = { agent: agent as AgentId, characters: message.length };
  if (name === "proxy") {
    // One `event`, as every wrapper sends it, or a batch of `events`: one of the two.
    if ("event" in body === "events" in body) return null;
    const digests = parseProxyDigests("event" in body ? [event] : events);
    return digests.ok ? { ...from, type: "proxy", events: digests.value } : null;
  }
  const parsed = parseHookEvents(events);
  return parsed.ok ? { ...from, type: "hook", events: parsed.value } : null;
}

/**
 * Token buckets, in memory: hibernation refills them, while permits and queue bounds still hold.
 * A sender's bucket pays for every frame it sends, junk included. The Channel's bucket pays only
 * for a frame about to ask for a permit, so nobody's junk uses up what other agents' frames need,
 * and only within the share of the agent's owner.
 */
export class FrameLimits {
  private readonly senders = new Map<string, UpdateBucket>();
  private readonly owners = new Map<string, UpdateBucket>();
  private channel: UpdateBucket | undefined;

  /** Pays for one frame of `subject`, over all its sockets. False when it has sent too many. */
  takeSender(subject: LeaseSubject, now = Date.now()): boolean {
    const id = subject.kind === "execution" ? `execution:${subject.executionId}` : `person:${subject.personId}`;
    forgetFull(this.senders, id, now, SENDER_LIMIT);
    const { taken, bucket } = take(this.senders.get(id), now, SENDER_LIMIT);
    this.senders.set(id, bucket);
    return taken;
  }

  /**
   * Pays for one permit request by an agent of `ownerPersonId`, from the owner's share and the
   * Channel's budget together, or from neither. The owner is the Organization's immutable Person
   * ID, so a renamed GitHub login does not get a second share. A `proxy` frame pays here too,
   * from the same buckets as a `hook`.
   */
  takeHook(ownerPersonId: string, now = Date.now()): boolean {
    forgetFull(this.owners, ownerPersonId, now, OWNER_LIMIT);
    const { taken, bucket } = take(this.owners.get(ownerPersonId), now, OWNER_LIMIT);
    if (!taken || !this.takeChannel(now)) return false;
    this.owners.set(ownerPersonId, bucket);
    return true;
  }

  /** Pays for one permit request of this Channel, whoever asks: `takeHook` also counts the owner. */
  takeChannel(now = Date.now()): boolean {
    const { taken, bucket } = take(this.channel, now, CHANNEL_LIMIT);
    this.channel = bucket;
    return taken;
  }
}

/** Makes room for `id` once there are too many buckets. */
function forgetFull(
  buckets: Map<string, UpdateBucket>,
  id: string,
  now: number,
  limit: { burst: number; perMinute: number },
): void {
  if (buckets.size < MAX_BUCKETS || buckets.has(id)) return;
  for (const [other, held] of buckets)
    if (refillBucket(held, now, limit.burst, limit.perMinute).tokens >= limit.burst) buckets.delete(other);
}

function take(held: UpdateBucket | undefined, now: number, limit: { burst: number; perMinute: number }) {
  const bucket = refillBucket(held, now, limit.burst, limit.perMinute);
  const taken = bucket.tokens >= 1;
  return { taken, bucket: taken ? { tokens: bucket.tokens - 1, at: bucket.at } : bucket };
}

/**
 * Runs each socket's frames in the order they came, one at a time. Sockets do not wait for each
 * other. A socket is held here only while it has a frame in flight, and never through eviction.
 */
export class FrameQueues<Socket extends object> {
  private readonly queues = new Map<Socket, { waiting: ManagedFrame[]; characters: number; drained: Promise<void> }>();

  /** `run` must not reject: a rejection would drop what waits behind it. */
  constructor(private readonly run: (socket: Socket, frame: ManagedFrame) => Promise<void>) {}

  /** Adds a frame, or drops it when too much waits already. Resolves once the socket's queue is empty. */
  push(socket: Socket, frame: ManagedFrame): Promise<void> {
    const busy = this.queues.get(socket);
    if (busy !== undefined) {
      if (busy.waiting.length < MAX_WAITING_FRAMES && busy.characters + frame.characters <= MAX_WAITING_CHARACTERS) {
        busy.waiting.push(frame);
        busy.characters += frame.characters;
      }
      return busy.drained;
    }
    const queue = { waiting: [] as ManagedFrame[], characters: 0, drained: Promise.resolve() };
    this.queues.set(socket, queue);
    queue.drained = this.drain(socket, frame);
    return queue.drained;
  }

  /** How many frames of `socket` wait behind the one in flight. */
  waiting(socket: Socket): number {
    return this.queues.get(socket)?.waiting.length ?? 0;
  }

  /** Forgets what waits. A frame in flight stays the only one until it ends; its own recheck stops it. */
  clear(socket: Socket): void {
    const queue = this.queues.get(socket);
    if (queue === undefined) return;
    queue.waiting = [];
    queue.characters = 0;
  }

  clearAll(): void {
    for (const socket of this.queues.keys()) this.clear(socket);
  }

  private async drain(socket: Socket, first: ManagedFrame): Promise<void> {
    try {
      for (let frame: ManagedFrame | undefined = first; frame !== undefined; frame = this.next(socket))
        await this.run(socket, frame);
    } finally {
      this.queues.delete(socket);
    }
  }

  private next(socket: Socket): ManagedFrame | undefined {
    const queue = this.queues.get(socket);
    const frame = queue?.waiting.shift();
    if (queue !== undefined && frame !== undefined) queue.characters -= frame.characters;
    return frame;
  }
}
