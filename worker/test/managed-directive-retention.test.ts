import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Agent, DirectiveDelivery } from "../../shared/src/index";
import type { Directives } from "../src/directives";
import { ManagedEffectProvenances } from "../src/managed-effect-provenance";
import { invoke } from "./managed-helpers";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

describe("managed Directive callback retention", () => {
  for (const operation of ["alarm", "attached", "late-failure", "late-success"] as const) {
    it.each(["live", "expired", "retired", "generation", "replacement", "inactive"])(
      `${operation} suppresses %s provenance before queue or delivery effects`,
      async (scenario) => {
        const f = await queryExecutionFixture();
        const response = await f.channel.managedRequest(
          new Request(`https://switchboard.test/r/${f.repo}/api/directives`, {
            method: "POST",
            headers: { Authorization: `Bearer ${f.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ to: f.targetId, text: "retention-private-marker" }),
          }),
          f.repo,
        );
        expect(response.status).toBe(201);
        await runInDurableObject(f.channel, async (object, state) => {
          const sql = state.storage.sql;
          const directive = JSON.parse(
            sql.exec<{ data: string }>("SELECT data FROM directive_deliveries WHERE agent=?", f.targetId).one().data,
          ) as DirectiveDelivery;
          const target = (invoke(object, "managedAssociation", f.targetId) as { executionId: string }).executionId;
          const evidence = new ManagedEffectProvenances(sql);
          expect(evidence.resolve(directive.id, f.workspaceId, 1, target)).not.toBeNull();
          if (scenario === "expired") sql.exec("UPDATE managed_effect_provenance SET expires_at=0");
          if (scenario === "retired") evidence.remove(directive.id);
          if (scenario === "generation") {
            const binding = invoke(object, "bindingState") as { generation: number };
            Object.assign(object, { binding: { ...binding, generation: 2 } });
          }
          // Replace only the local lookup, to model a replacement/end after the
          // original permitted enqueue. No historical identity is reconstructed.
          const originalAssociation = object["managedAssociation" as keyof typeof object];
          if (scenario === "replacement" || scenario === "inactive")
            Object.assign(object, {
              managedAssociation: () => ({
                executionId: scenario === "replacement" ? "replacement" : target,
                active: scenario === "inactive" ? 0 : 1,
              }),
            });
          const directives = (object as unknown as { directives: Directives }).directives;
          const agent = (object as unknown as { agents: { find(id: string): Agent } }).agents.find(f.targetId);
          sql.exec("DELETE FROM directive_deliveries WHERE id=?", directive.id);
          const eventsBefore = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events").one().n;
          try {
            if (operation === "alarm" || operation === "attached") {
              sql.exec(
                "INSERT INTO directive_holds VALUES(?,?,?,?,?)",
                directive.id,
                directive.to,
                directive.seq,
                Date.now() - 1,
                JSON.stringify(directive),
              );
              if (operation === "alarm") await directives.alarm();
              else directives.attached(f.targetId);
            } else {
              const settle = (
                directives as unknown as {
                  settle(agent: Agent, directive: DirectiveDelivery, outcome: string): void;
                }
              ).settle;
              settle.call(directives, agent, directive, operation === "late-success" ? "typed" : "no-answer");
            }
            const admitted = scenario === "live";
            expect(sql.exec("SELECT id FROM directive_holds WHERE id=?", directive.id).toArray()).toEqual([]);
            expect(sql.exec("SELECT id FROM directive_deliveries WHERE id=?", directive.id).toArray()).toHaveLength(
              admitted && operation !== "late-success" ? 1 : 0,
            );
            expect(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events").one().n - eventsBefore).toBe(
              admitted ? 1 : 0,
            );
          } finally {
            Object.assign(object, { managedAssociation: originalAssociation });
          }
        });
      },
    );
  }
});
