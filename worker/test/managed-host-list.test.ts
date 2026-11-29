import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hosts } from "../src/hosts";
import type { ChannelAuthorization } from "../src/organization";
import { b2Effects, denyB2 } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);
async function fixture() {
  const f = await queryExecutionFixture();
  await runInDurableObject(f.channel, (object) => {
    (object as unknown as { hosts: Hosts }).hosts.register("alice", {
      name: "machine",
      roots: ["/private-root-marker"],
      allow: ["private-allow-marker"],
      allowChannel: true,
      maxPermissionMode: "bypassPermissions",
    });
  });
  const call = (credential = f.token) =>
    env.CHANNEL.getByName(f.repo).managedRequest(
      new Request(`https://switchboard.test/r/${f.repo}/api/hosts`, {
        headers: { Authorization: `Bearer ${credential}` },
      }),
      f.repo,
    );
  return { ...f, call };
}

describe("managed Host list", () => {
  it("releases only allowlisted Host discovery after real handler admission", async () => {
    const f = await fixture();
    const before = await b2Effects(f);
    const response = await f.call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      hosts: [{ id: "alice/machine", person: "alice", name: "machine", live: false }],
    });
    expect(await b2Effects(f)).toEqual(before);
  });
  for (const denial of [
    "non_member",
    "foreign_organization",
    "foreign_workspace",
    "wrong_generation",
    "insufficient_role",
    "revoked_execution",
    "expired_execution",
    "insufficient_scope",
  ])
    it(`denies ${denial} without Host bytes, counts or effects`, async () => {
      const f = await fixture();
      const execution = ["revoked_execution", "expired_execution", "insufficient_scope"].includes(denial);
      await denyB2(f, denial, !execution);
      const before = await b2Effects(f);
      await runInDurableObject(f.channel, async () => {
        const read = vi.spyOn(Hosts.prototype, "list");
        try {
          const response = await f.call(execution ? f.credential : f.token);
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
          expect(read).not.toHaveBeenCalled();
        } finally {
          read.mockRestore();
        }
      });
      expect(await b2Effects(f)).toEqual(before);
    });
  for (const failure of ["release_denied", "wrong_generation", "authority_unavailable", "authority_timeout"])
    it(`withholds prepared Host bytes on ${failure} at final authority await`, async () => {
      const f = await fixture();
      await runInDurableObject(f.org, async (object) => {
        const prototype = Object.getPrototypeOf(object) as typeof object;
        const original = prototype.authorizeChannelRead;
        let calls = 0;
        const spy = vi.spyOn(prototype, "authorizeChannelRead").mockImplementation(async function (
          this: typeof object,
          input: ChannelAuthorization,
        ) {
          if (++calls === 2) {
            if (failure === "authority_timeout") return new Promise(() => {});
            if (failure === "authority_unavailable") throw new Error("private-authority-marker");
            if (failure === "wrong_generation")
              await runInDurableObject(env.CHANNEL.getByName(f.repo), (channel) => {
                Object.assign(channel, { binding: { ...channel.bindingState(), generation: 2 } });
              });
            else return { ok: false, status: 403, reason: "resource_denied", policyRevision: 2 };
          }
          return original.call(this, input);
        });
        try {
          const response = await f.call();
          expect(response.status).toBe(failure.startsWith("authority_") ? 503 : 404);
          const body = await response.text();
          expect(body).not.toMatch(/machine|alice|private|hosts|cursor|count/);
        } finally {
          spy.mockRestore();
        }
      });
    });
});
