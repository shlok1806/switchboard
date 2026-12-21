import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);

describe("reservation HTTP binding release fence (B3R-3)", () => {
  it.each(["GET", "DELETE"])(
    "normalizes %s binding changes during authority await to 404 without target bytes",
    async (method) => {
      const f = await verifiedRegistrationFixture();
      await runInDurableObject(f.org, async (object) => {
        const prototype = Object.getPrototypeOf(object) as typeof object;
        const spy = vi.spyOn(prototype, "hostSpawnReservation").mockImplementation(() => {
          return (async () => {
            await runInDurableObject(env.CHANNEL.getByName(f.repo), (channel) => {
              Object.assign(channel, { binding: { ...channel.bindingState(), generation: 2 } });
            });
            return { ok: false, status: 404, reason: "resource_denied", policyRevision: 1 };
          })() as unknown as ReturnType<typeof object.hostSpawnReservation>;
        });
        try {
          const response = await env.CHANNEL.getByName(f.repo).managedRequest(
            new Request(`https://switchboard.test/r/${f.repo}/api/spawn-reservations/unknown`, {
              method,
              headers: { Authorization: `Bearer ${f.token}` },
            }),
            f.repo,
          );
          expect(spy).toHaveBeenCalledOnce();
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
        } finally {
          spy.mockRestore();
        }
      });
    },
  );
});
