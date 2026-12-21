import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ChannelEvent } from "../../shared/src/index";
import { ManagedEffectProvenances } from "../src/managed-effect-provenance";
import { MANAGED_RECORD_CAP } from "../src/managed-retention";
import { signNativeSession } from "../src/session";
import { M1_ORIGIN, M1_SECRET } from "./m1-helpers";
import { b2Request, denyB2 } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

describe("Update original-commit native provenance", () => {
  it("pins a native Person and exact recipient execution without authorizing Relay or storing credentials", async () => {
    const f = await queryExecutionFixture();
    const response = await f.channel.managedRequest(
      b2Request(f, "/api/updates", { text: "update-source-marker", to: [f.targetId] }, true),
      f.repo,
    );
    expect(response.status).toBe(201);
    const { event } = await response.json<{ event: ChannelEvent }>();
    await runInDurableObject(f.channel, (_object, state) => {
      const store = new ManagedEffectProvenances(state.storage.sql);
      const id = `${event.id}:${f.executionId}`;
      const evidence = store.resolve(id, f.workspaceId, 1, f.executionId);
      expect(evidence).toMatchObject({
        id,
        actor: f.actor,
        workspace: f.workspaceId,
        generation: 1,
        targetExecutionId: f.executionId,
        action: "channel.update.write",
        resource: {
          kind: "workspace",
          organizationId: f.organizationId,
          id: f.workspaceId,
          channel: f.repo,
          targetId: "updates",
          operation: "update.post",
        },
      });
      if (!evidence) throw new Error("missing source provenance");
      expect(evidence.expiresAt).toBeLessThanOrEqual(evidence.credentialExpiresAt);
      expect(store.resolve(id, f.workspaceId, 1, "replacement")).toBeNull();
      expect(store.resolve(id, f.workspaceId, 2, f.executionId)).toBeNull();
      expect(store.resolve(id, f.workspaceId, 1, f.executionId, evidence.credentialExpiresAt)).toBeNull();
      const serialized = JSON.stringify(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray());
      expect(serialized).not.toContain(f.token);
      expect(serialized).not.toContain(f.credential);
      expect(serialized).not.toContain("update-source-marker");
      expect(state.storage.sql.exec("SELECT * FROM deliveries").toArray()).toEqual([]);
      expect(state.storage.sql.exec("SELECT * FROM interrupts").toArray()).toEqual([]);
      store.endExecution(f.executionId);
      expect(store.resolve(id, f.workspaceId, 1, f.executionId)).toBeNull();
    });
  });

  it.each(["inactive", "gone", "foreign-association"])(
    "does not create a recipient envelope for %s targets",
    async (kind) => {
      const f = await queryExecutionFixture();
      await runInDurableObject(f.channel, (_object, state) => {
        if (kind === "inactive") state.storage.sql.exec("UPDATE m1_agent_executions SET active=0");
        if (kind === "gone") state.storage.sql.exec("UPDATE agents SET presence='gone'");
        if (kind === "foreign-association")
          state.storage.sql.exec("UPDATE m1_agent_executions SET organizationId='foreign'");
      });
      const response = await f.channel.managedRequest(
        b2Request(f, "/api/updates", { text: "no-recipient", to: [f.targetId] }, true),
        f.repo,
      );
      expect(response.status).toBe(201);
      await runInDurableObject(f.channel, (_object, state) => {
        expect(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray()).toEqual([]);
      });
    },
  );

  it.each(["non_member", "foreign_organization", "foreign_workspace", "wrong_generation", "insufficient_scope"])(
    "records no Event or provenance when %s admission fails",
    async (denial) => {
      const f = await queryExecutionFixture();
      await denyB2(f, denial, true);
      const before = await runInDurableObject(f.channel, (_object, state) => {
        new ManagedEffectProvenances(state.storage.sql);
        return state.storage.sql.exec("SELECT * FROM events").toArray();
      });
      const response = await f.channel.managedRequest(
        b2Request(f, "/api/updates", { text: "denied-source-marker", to: [f.targetId] }, true),
        f.repo,
      );
      expect(response.status).toBe(404);
      await runInDurableObject(f.channel, (_object, state) => {
        expect(state.storage.sql.exec("SELECT * FROM events").toArray()).toEqual(before);
        expect(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray()).toEqual([]);
      });
    },
  );

  it("rolls back the Update when bounded provenance capacity is exhausted", async () => {
    const f = await queryExecutionFixture();
    const before = await runInDurableObject(f.channel, (_object, state) => {
      new ManagedEffectProvenances(state.storage.sql);
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
         INSERT INTO managed_effect_provenance SELECT 'full-'||i, '{}', ? FROM n`,
        MANAGED_RECORD_CAP,
        Date.now() + 600000,
      );
      return state.storage.sql.exec("SELECT * FROM events").toArray();
    });
    const response = await f.channel.managedRequest(
      b2Request(f, "/api/updates", { text: "overflow-source-marker", to: [f.targetId] }, true),
      f.repo,
    );
    expect(response.status).toBe(503);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(state.storage.sql.exec("SELECT * FROM events").toArray()).toEqual(before);
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM managed_effect_provenance").one().n).toBe(
        MANAGED_RECORD_CAP,
      );
      expect(state.storage.sql.exec("SELECT * FROM deliveries").toArray()).toEqual([]);
    });
  });

  it.each(["revoked_execution", "expired_execution"])("does not record source evidence for %s", async (denial) => {
    const f = await queryExecutionFixture();
    await denyB2(f, denial);
    const before = await runInDurableObject(f.channel, (_object, state) => {
      new ManagedEffectProvenances(state.storage.sql);
      return state.storage.sql.exec("SELECT * FROM events").toArray();
    });
    const response = await f.channel.managedRequest(
      b2Request(f, "/api/updates", { text: "invalid-execution-source", to: [f.targetId] }),
      f.repo,
    );
    expect(response.status).toBe(404);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(state.storage.sql.exec("SELECT * FROM events").toArray()).toEqual(before);
      expect(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray()).toEqual([]);
    });
  });

  it("rejects an expired native session before recording an Update or source envelope", async () => {
    const f = await queryExecutionFixture();
    const token = await signNativeSession(M1_SECRET, M1_ORIGIN, f.actor, "alice", Date.now() - 30 * 86400000);
    const before = await runInDurableObject(f.channel, (_object, state) => {
      new ManagedEffectProvenances(state.storage.sql);
      return state.storage.sql.exec("SELECT * FROM events").toArray();
    });
    const response = await f.channel.managedRequest(
      new Request(`${M1_ORIGIN}/r/${f.repo}/api/updates`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: "expired-native-source", to: [f.targetId] }),
      }),
      f.repo,
    );
    expect(response.status).toBe(404);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(state.storage.sql.exec("SELECT * FROM events").toArray()).toEqual(before);
      expect(state.storage.sql.exec("SELECT * FROM managed_effect_provenance").toArray()).toEqual([]);
    });
  });
});
