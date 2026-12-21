import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Agent, AgentId, ChannelEvent } from "../../shared/src/index";
import { DIRECTIVES_SCHEMA, Directives } from "../src/directives";
import { Relay, type RelayHost } from "../src/relay/relay";

describe("managed invalidation cancels asynchronous delivery", () => {
  it("does not requeue a Directive when a cancelled interrupt completes later", async () => {
    await runInDurableObject(
      env.CHANNEL.getByName(`directive-cancel/${crypto.randomUUID()}`),
      async (_object, state) => {
        state.storage.sql.exec(DIRECTIVES_SCHEMA);
        const pending: Promise<unknown>[] = [];
        const agent = {
          id: "alice/codex/session",
          person: "alice",
          presence: "live",
          canReceiveInterrupts: true,
          cli: "codex",
          proxyMode: "digest",
          secretMasking: true,
          lastSeenAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
        } as Agent;
        let effects = 0;
        const directives = new Directives({
          sql: state.storage.sql,
          findAgent: () => agent,
          append: (event) => {
            effects++;
            return { ...event, id: "directive", seq: 1, at: new Date().toISOString() } as ChannelEvent;
          },
          sendTo: () => {
            effects++;
          },
          interruptTo: () => true,
          waitUntil: (work) => pending.push(work),
          schedule: async () => {},
          attachWaitMs: 5000,
        });
        expect(directives.send({ person: "alice" }, agent.id, "private-cancelled-marker").ok).toBe(true);
        const admittedEffects = effects;
        directives.cancelPending();
        directives.answered(agent.id, "directive", "typed");
        await Promise.all(pending);
        expect(effects).toBe(admittedEffects);
        expect(directives.takeDirectives(agent.id)).toEqual([]);
        expect(state.storage.sql.exec("SELECT * FROM directive_holds").toArray()).toEqual([]);
      },
    );
  });

  it("clears persisted queues and resolves Relay waiters without delivering content", async () => {
    await runInDurableObject(env.CHANNEL.getByName(`relay-cancel/${crypto.randomUUID()}`), (_object, state) => {
      // The Relay creates its own tables (upstream ADR 0030 era).
      const host = { sql: state.storage.sql } as RelayHost;
      const relay = new Relay(host);
      const agent = "alice/codex/session" as AgentId;
      state.storage.sql.exec("INSERT INTO deliveries VALUES('pending',?,1,'{}',1)", agent);
      let outcome = "";
      const waiting = new Map([
        [
          "pending",
          {
            agent,
            answer: (value: string) => {
              outcome = value;
            },
          },
        ],
      ]);
      Object.assign(relay, { waiting });
      relay.cancelPending();
      expect(outcome).toBe("wrapper-offline");
      expect(relay.takeDeliveries(agent)).toEqual([]);
    });
  });
});
