import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { DirectiveDelivery, DirectiveMessage } from "../../shared/src/index";
import { dispatchManagedEffect } from "../src/managed-effect-dispatch";
import { ManagedEffectProvenances } from "../src/managed-effect-provenance";
import { LocalMutationPermits } from "../src/policy-permits";
import { invoke } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

describe("Channel-owned native Directive dispatch", () => {
  it.each(["admitted", "missing-lease", "expired-lease", "binding", "replacement", "legacy", "queue", "payload"])(
    "fences %s at the real delayed callback after a permitted HTTP enqueue",
    async (scenario) => {
      const f = await queryExecutionFixture();
      const response = await f.channel.managedRequest(
        new Request(`https://switchboard.test/r/${f.repo}/api/directives`, {
          method: "POST",
          headers: { Authorization: `Bearer ${f.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ to: f.targetId, text: "delayed-private-marker" }),
        }),
        f.repo,
      );
      expect(response.status).toBe(201);
      await runInDurableObject(f.channel, async (object, state) => {
        const row = state.storage.sql
          .exec<{ data: string }>("SELECT data FROM directive_deliveries WHERE agent=?", f.targetId)
          .one();
        const directive = JSON.parse(row.data) as DirectiveDelivery;
        const org = env.ORGANIZATION.getByName(f.organizationId);
        const eligibility = await org.issueChannelLease({
          actor: f.actor,
          credentialExpiresAt: Date.now() + 60000,
          action: "channel.subscribe",
          generation: 1,
          requestId: "recipient-lease",
          resource: {
            kind: "workspace",
            organizationId: f.organizationId,
            id: f.workspaceId,
            channel: f.repo,
            operation: "stream.subscribe",
            targetId: "stream",
          },
        });
        expect(eligibility.ok).toBe(true);
        if (!eligibility.ok) throw new Error("lease denied");
        const frames: string[] = [];
        const attachment = {
          agent: f.targetId,
          executionId: scenario === "replacement" ? "replacement" : f.executionId,
          at: Date.now(),
          managedLease:
            scenario === "missing-lease"
              ? undefined
              : {
                  ...eligibility.value,
                  ...(scenario === "expired-lease" ? { leaseExpiresAt: Date.now() } : {}),
                },
        };
        const ws = {
          readyState: WebSocket.READY_STATE_OPEN,
          deserializeAttachment: () => attachment,
          send: (frame: string) => frames.push(frame),
        };
        const original = (object as unknown as { ctx: DurableObjectState }).ctx;
        Object.assign(object, {
          ctx: {
            storage: state.storage,
            waitUntil: (work: Promise<unknown>) => state.waitUntil(work),
            getTags: () => ["alice", `agent:${f.targetId}`, scenario === "binding" ? "binding:0" : "binding:1"],
          },
        });
        try {
          if (scenario === "legacy") new ManagedEffectProvenances(state.storage.sql).remove(directive.id);
          if (scenario === "queue") state.storage.sql.exec("DELETE FROM directive_deliveries WHERE id=?", directive.id);
          const message: DirectiveMessage = {
            type: "directives",
            agent: f.targetId,
            directives: [{ ...directive, ...(scenario === "payload" ? { text: "substituted" } : {}) }],
          };
          expect(await invoke(object, "dispatchManagedDirective", ws, message)).toBe(scenario === "admitted");
          expect(frames.length).toBe(scenario === "admitted" ? 1 : 0);
          if (scenario === "admitted") {
            expect(JSON.parse(frames[0] ?? "{}")).toEqual(message);
            expect(
              state.storage.sql
                .exec("SELECT id FROM managed_outcome_outbox WHERE json_extract(body,'$.outcome')='external_intent'")
                .toArray(),
            ).toHaveLength(1);
          }
        } finally {
          Object.assign(object, { ctx: original });
        }
      });
    },
  );

  it.each(["binding", "session", "retired", "queue", "revision", "lease", "nonmember", "foreign", "outage"])(
    "suppresses %s during the final authority await with no effect",
    async (scenario) => {
      const f = await queryExecutionFixture();
      await runInDurableObject(f.channel, async (_object, state) => {
        const org = env.ORGANIZATION.getByName(f.organizationId);
        const now = Date.now();
        const revision = (await org.metadata(f.actor))?.policyRevision ?? 0;
        const binding = { version: 1, state: "linked", workspace: f.workspaceId, generation: 1 };
        let lease = { workspace: f.workspaceId, generation: 1, policyRevision: revision, leaseExpiresAt: now + 5000 };
        let queue = true;
        let effects = 0;
        const store = new ManagedEffectProvenances(state.storage.sql);
        const source = {
          id: "origin",
          actor:
            scenario === "nonmember"
              ? { kind: "person" as const, personId: crypto.randomUUID(), githubId: "999" }
              : f.actor,
          credentialExpiresAt: now + 60000,
          workspace: f.workspaceId,
          generation: 1,
          targetExecutionId: f.executionId,
          action: "channel.update.write",
          resource: {
            kind: "workspace" as const,
            organizationId: scenario === "foreign" ? "foreign" : f.organizationId,
            id: f.workspaceId,
            channel: f.repo,
            targetId: "updates",
            operation: "update.post",
          },
          requestId: "original-request",
          createdAt: now,
          expiresAt: now + 60000,
        };
        store.record(source, now);
        expect(
          await dispatchManagedEffect({
            sql: state.storage.sql,
            transaction: (write) => state.storage.transactionSync(write),
            binding: () => binding,
            lease: () => lease,
            id: source.id,
            targetExecutionId: f.executionId,
            current: () => queue,
            issue: async (input) => {
              if (scenario === "outage") throw new Error("authority unavailable");
              const result = await org.issueMutationPermit(input);
              if (scenario === "binding") binding.generation++;
              if (scenario === "retired") store.remove(source.id);
              if (scenario === "session")
                state.storage.sql.exec(
                  "UPDATE managed_effect_provenance SET body=json_set(body,'$.credentialExpiresAt',?) WHERE id=?",
                  Date.now(),
                  source.id,
                );
              if (scenario === "queue") queue = false;
              if (scenario === "revision")
                new LocalMutationPermits(state.storage.sql).observeRevision(f.workspaceId, revision + 1);
              if (scenario === "lease") lease = { ...lease, leaseExpiresAt: Date.now() };
              return result;
            },
            effect: () => {
              effects++;
              return true;
            },
          }),
        ).toBe(false);
        expect(effects).toBe(0);
      });
    },
  );

  it("skips an unlinked dispatch before storage, lease or authority access", async () => {
    const forbidden = () => {
      throw new Error("legacy path touched managed state");
    };
    expect(
      await dispatchManagedEffect({
        sql: { exec: forbidden } as unknown as SqlStorage,
        transaction: forbidden,
        binding: () => ({ version: 1, state: "unlinked", workspace: null, generation: 0 }),
        lease: forbidden,
        id: "legacy",
        targetExecutionId: "legacy",
        current: forbidden,
        issue: forbidden,
        effect: forbidden,
      }),
    ).toBe(false);
  });
});
