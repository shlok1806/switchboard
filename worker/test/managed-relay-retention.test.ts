import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Agent, ChannelEvent, Delivery } from "../../shared/src/index";
import type { JevAnswer } from "../src/relay/jev";
import { Relay } from "../src/relay/relay";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

async function enqueue() {
  const f = await queryExecutionFixture();
  const response = await f.channel.managedRequest(
    new Request(`https://switchboard.test/r/${f.repo}/api/updates`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "relay-retention-private-marker", to: [f.targetId] }),
    }),
    f.repo,
  );
  expect(response.status).toBe(201);
  const { event } = await response.json<{ event: ChannelEvent }>();
  return { ...f, event };
}

const queued: JevAnswer = {
  choice: "queue",
  confidence: 1,
  probabilities: { drop: 0, queue: 1, interrupt: 0 },
};

describe("managed Relay source retention", () => {
  it("suppresses unproven managed Update sources before Jev, Verdict and queue effects", async () => {
    const f = await enqueue();
    await runInDurableObject(f.channel, async (object, state) => {
      const relay = (object as unknown as { relay: Relay }).relay;
      const before = state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events").one().n;
      // Actual Channel-owned callbacks can outlive the binding they started in.
      await (relay as unknown as { relay(event: ChannelEvent): Promise<void> }).relay(f.event);
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events").one().n).toBe(before);
      expect(state.storage.sql.exec("SELECT * FROM deliveries").toArray()).toEqual([]);
      expect(state.storage.sql.exec("SELECT * FROM interrupts").toArray()).toEqual([]);
    });
  });

  it.each(["live", "retired-during-jev", "retired-before-jev"])(
    "fences %s at the delayed Relay callback without reviving a delivery",
    async (scenario) => {
      const f = await enqueue();
      await runInDurableObject(f.channel, async (object, state) => {
        const agent = (object as unknown as { agents: { find(id: string): Agent } }).agents.find(f.targetId);
        let current = scenario !== "retired-before-jev";
        let release: ((value: JevAnswer) => void) | undefined;
        let calls = 0;
        let effects = 0;
        const pending: Promise<unknown>[] = [];
        const relay = new Relay({
          sql: state.storage.sql,
          liveAgents: () => [agent],
          agent: () => agent,
          heldTasks: () => [],
          task: () => null,
          touchedFiles: () => [],
          current: () => current,
          jev: () => ({
            model: "retention-test",
            verdict: () => {
              calls++;
              return new Promise<JevAnswer>((resolve) => {
                release = resolve;
              });
            },
          }),
          threshold: 0.5,
          interruptIntervalMs: 0,
          append: (id, event) => {
            effects++;
            return { ...event, id, seq: 2, at: new Date().toISOString() } as ChannelEvent;
          },
          sendTo: () => {
            effects++;
          },
          interruptTo: () => {
            effects++;
            return true;
          },
          waitUntil: (work) => pending.push(work),
        });
        relay.consider(f.event);
        await Promise.resolve();
        expect(calls).toBe(scenario === "retired-before-jev" ? 0 : 1);
        if (scenario === "retired-during-jev") current = false;
        release?.(queued);
        await Promise.all(pending);
        const admitted = scenario === "live";
        expect(effects).toBe(admitted ? 2 : 0);
        const rows = state.storage.sql.exec<{ data: string }>("SELECT data FROM deliveries").toArray();
        expect(rows).toHaveLength(admitted ? 1 : 0);
        if (admitted) expect((JSON.parse(rows[0]?.data ?? "{}") as Delivery).event).toBe(f.event.id);
      });
    },
  );
});
