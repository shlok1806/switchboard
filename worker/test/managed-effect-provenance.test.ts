import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AgentId, DirectiveDelivery } from "../../shared/src/index";
import type { Directives } from "../src/directives";
import { type ManagedEffectProvenance, ManagedEffectProvenances } from "../src/managed-effect-provenance";
import { MANAGED_RECORD_CAP } from "../src/managed-retention";

function envelope(now: number): ManagedEffectProvenance {
  return {
    id: "event",
    actor: { kind: "person", personId: "owner", githubId: "42" },
    credentialExpiresAt: now + 1000,
    workspace: "workspace",
    generation: 1,
    targetExecutionId: "execution",
    action: "directive.send",
    resource: { kind: "workspace", organizationId: "org", id: "workspace", targetId: "agent" },
    requestId: "intent",
    createdAt: now,
    expiresAt: now + 1000,
  };
}

describe("managed immutable native effect provenance", () => {
  it("pins binding and execution and denies missing legacy provenance and exact expiry", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      store.record(value, value.createdAt);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toEqual(value);
      for (const [id, workspace, generation, execution, now] of [
        ["legacy", "workspace", 1, "execution", value.createdAt],
        [value.id, "foreign", 1, "execution", value.createdAt],
        [value.id, "workspace", 2, "execution", value.createdAt],
        [value.id, "workspace", 1, "replacement", value.createdAt],
        [value.id, "workspace", 1, "execution", value.expiresAt],
      ] as const)
        expect(store.resolve(id, workspace, generation, execution, now)).toBeNull();
    });
  });

  it("does not replace or extend provenance and never persists extra credential fields", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      store.record({ ...value, token: "private-marker" } as ManagedEffectProvenance, value.createdAt);
      expect(() => store.record(value, value.createdAt)).toThrow();
      expect(JSON.stringify(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray())).not.toContain(
        "private-marker",
      );
      store.remove(value.id);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toBeNull();
    });
  });

  it("rejects retention beyond the sender session with no persisted effect", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      expect(() => store.record({ ...value, expiresAt: value.credentialExpiresAt + 1 }, value.createdAt)).toThrow();
      expect(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray()).toEqual([]);
    });
  });

  it("prunes expired, legacy, foreign binding and target-substituted Directive queues without removing live evidence", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      store.record(value, value.createdAt);
      for (const table of ["directive_deliveries", "directive_holds"] as const) {
        for (const id of [value.id, "legacy"]) {
          if (table === "directive_holds")
            state.storage.sql.exec(`INSERT INTO ${table} VALUES(?,?,1,?,'{}')`, id, "agent", value.expiresAt);
          else state.storage.sql.exec(`INSERT INTO ${table} VALUES(?,?,1,'{}')`, id, "agent");
        }
      }
      store.pruneDirectiveQueues("workspace", 1, value.createdAt);
      for (const table of ["directive_deliveries", "directive_holds"] as const)
        expect(state.storage.sql.exec(`SELECT id FROM ${table}`).toArray()).toEqual([{ id: value.id }]);
      // A queue target is not allowed to reuse another target's evidence.
      state.storage.sql.exec("UPDATE directive_deliveries SET agent='substitution'");
      store.pruneDirectiveQueues("workspace", 1, value.createdAt);
      expect(state.storage.sql.exec("SELECT id FROM directive_deliveries").toArray()).toEqual([]);
      store.pruneDirectiveQueues("workspace", 2, value.createdAt);
      expect(state.storage.sql.exec("SELECT id FROM directive_holds").toArray()).toEqual([]);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toEqual(value);
      store.pruneDirectiveQueues("workspace", 1, value.expiresAt);
      expect(state.storage.sql.exec("SELECT id FROM managed_effect_provenance").toArray()).toEqual([]);
    });
  });

  it("retires evidence only for the acknowledging Agent's removed row and at next-turn removal", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (object, state) => {
      Object.assign(object, {
        binding: { version: 1, state: "linked", workspace: "workspace", generation: 1, operation: "binding" },
      });
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      store.record(value, value.createdAt);
      const directive: DirectiveDelivery = {
        id: value.id,
        to: "alice/codex/session",
        seq: 1,
        at: new Date(value.createdAt).toISOString(),
        from: "alice",
        text: "private-marker",
      };
      const directives = (object as unknown as { directives: Directives }).directives;
      const insert = () =>
        state.storage.sql.exec(
          "INSERT INTO directive_deliveries VALUES(?,?,1,?)",
          value.id,
          directive.to,
          JSON.stringify(directive),
        );
      insert();
      directives.acknowledge("foreign/codex/session" as AgentId, [value.id]);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toEqual(value);
      directives.acknowledge(directive.to, [value.id]);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toBeNull();
      store.record(value, value.createdAt);
      insert();
      expect(directives.takeDirectives(directive.to)).toEqual([directive]);
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toBeNull();
    });
  });

  it("bounds pending evidence and rolls back retirement together with queue removal", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const value = envelope(Date.now());
      store.record(value, value.createdAt);
      state.storage.sql.exec("INSERT INTO directive_deliveries VALUES(?,'agent',1,'{}')", value.id);
      expect(() =>
        state.storage.transactionSync(() => {
          state.storage.sql.exec("DELETE FROM directive_deliveries WHERE id=?", value.id);
          store.remove(value.id);
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      expect(store.resolve(value.id, "workspace", 1, "execution", value.createdAt)).toEqual(value);
      expect(state.storage.sql.exec("SELECT id FROM directive_deliveries").toArray()).toEqual([{ id: value.id }]);
      for (let i = 1; i < MANAGED_RECORD_CAP; i++) store.record({ ...value, id: `event-${i}` }, value.createdAt);
      expect(() => store.record({ ...value, id: "overflow" }, value.createdAt)).toThrow();
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM managed_effect_provenance").one().n).toBe(
        MANAGED_RECORD_CAP,
      );
      store.remove(value.id);
      store.record({ ...value, id: "replacement" }, value.createdAt);
    });
  });

  it("keeps legacy next-turn and acknowledgment cleanup free of managed schema initialization", async () => {
    await runInDurableObject(env.CHANNEL.getByName(crypto.randomUUID()), (object, state) => {
      const directives = (object as unknown as { directives: Directives }).directives;
      const to = "alice/codex/session" as AgentId;
      const delivery: DirectiveDelivery = {
        id: "legacy",
        seq: 1,
        to,
        from: "alice",
        at: new Date().toISOString(),
        text: "legacy-text",
      };
      state.storage.sql.exec(
        "INSERT INTO directive_deliveries VALUES(?,?,1,?)",
        delivery.id,
        to,
        JSON.stringify(delivery),
      );
      expect(directives.takeDirectives(to)).toEqual([delivery]);
      directives.acknowledge(to, [delivery.id]);
      expect(
        state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='managed_effect_provenance'").toArray(),
      ).toEqual([]);
    });
  });
});
