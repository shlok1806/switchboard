import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { b2Request } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);

it("releases no Agent bytes when the target grant is revoked during the final roster permit await", async () => {
  const f = await queryExecutionFixture();
  await runInDurableObject(f.org, async (object) => {
    const original = object.issueMutationPermit.bind(object);
    let calls = 0;
    let finalPermitRevision: number | undefined;
    const spy = vi
      .spyOn(Object.getPrototypeOf(object) as typeof object, "issueMutationPermit")
      .mockImplementation(async (input) => {
        calls++;
        if (calls === 2) {
          const revoked = await object.mutateIdentity({
            actor: f.actor,
            command: { kind: "grant.revoke", principalId: f.principalId, workspaceId: f.workspaceId },
            key: "xfix3-revoke",
            requestId: "xfix3-revoke",
            expectedRevision: (await object.metadata(f.actor))?.policyRevision,
          });
          expect(revoked.ok).toBe(true);
        }
        const result = await original(input);
        // Mutation authority survives; the compound release fence must deny.
        expect(result.ok).toBe(true);
        if (calls === 2) finalPermitRevision = result.policyRevision;
        return result;
      });
    try {
      const response = await env.CHANNEL.getByName(f.repo).managedRequest(
        new Request(b2Request(f, `/api/agents/${encodeURIComponent(f.targetId)}/role`, { role: "lead" }, true), {
          method: "PUT",
        }),
        f.repo,
      );
      expect(calls).toBe(2);
      expect(finalPermitRevision).toEqual(expect.any(Number));
      expect(response.status).toBe(404);
      const body = await response.text();
      expect(body).not.toContain('"agent"');
      expect(body).not.toContain(f.targetId);
      expect(body).not.toContain(f.executionId);
      expect(body).not.toContain(f.principalId);
    } finally {
      spy.mockRestore();
    }
  });
});
