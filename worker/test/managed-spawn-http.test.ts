import { env, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleHostRoute, matchHostRoute } from "../src/hosts-api";
import { managedOperationRoute } from "../src/managed-channel";
import type { ChannelAuthorization } from "../src/organization";
import { denyB2, b2Effects as snapshotEffects } from "./managed-b2a-cases";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);
// Resolve the stub in the calling I/O context, including Organization fault injection.
function b2Effects(f: Parameters<typeof snapshotEffects>[0]) {
  return snapshotEffects({ ...f, channel: env.CHANNEL.getByName(f.repo) });
}
async function fixture() {
  const f = await verifiedRegistrationFixture();
  const reserved = await f.org.reserveHostSpawn(
    {
      actor: f.actor,
      action: "agent.execution.start",
      generation: 1,
      credentialExpiresAt: Date.now() + 300000,
      requestId: "http-reservation",
      resource: {
        kind: "workspace",
        organizationId: f.organizationId,
        id: f.workspaceId,
        channel: f.repo,
        hostId: f.hostId,
        ownerPersonId: f.actor.personId,
        targetId: f.hostId,
        operation: "host.spawn.reserve",
      },
    },
    {
      host: f.hostId,
      cli: "claude-code",
      cwd: "/repo",
      targetPrincipalId: f.principalId,
      brief: "private-descriptor-marker",
    },
    "http-reservation",
  );
  if (!reserved.ok) throw new Error("reservation fixture denied");
  const path = `/api/spawn-reservations/${reserved.value.reservationId}`;
  const call = (method: string, suffix = "", credential = f.token) =>
    env.CHANNEL.getByName(f.repo).managedRequest(
      new Request(`https://switchboard.test/r/${f.repo}${path}${suffix}`, {
        method,
        headers: { Authorization: `Bearer ${credential}` },
      }),
      f.repo,
    );
  return { ...f, path, call, reservationId: reserved.value.reservationId };
}
const surfaces = [
  { method: "GET", suffix: "", operation: "host.spawn.status" },
  { method: "GET", suffix: "/descriptor", operation: "host.spawn.descriptor" },
  { method: "DELETE", suffix: "", operation: "host.spawn.cancel" },
] as const;

describe("managed reservation HTTP facade", () => {
  for (const surface of surfaces) {
    it(`admits owner ${surface.operation} with exact facade action and target without shared effects`, async () => {
      const f = await fixture();
      expect(managedOperationRoute(surface.method, f.path + surface.suffix)).toMatchObject({
        operation: surface.operation,
        targetId: f.reservationId,
        action: "workspace.read",
      });
      const before = await b2Effects(f);
      const response = await f.call(surface.method, surface.suffix);
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.reservationId).toBe(f.reservationId);
      expect(body.state).toBe(surface.method === "DELETE" ? "cancelled" : "reserved");
      if (surface.suffix) expect(body.descriptor).toContain("private-descriptor-marker");
      else expect(JSON.stringify(body)).not.toContain("private-descriptor-marker");
      expect(JSON.stringify(body)).not.toMatch(/token|credential|secret/);
      expect(await b2Effects(f)).toEqual(before);
    });
    for (const denial of [
      "non_member",
      "foreign_organization",
      "foreign_workspace",
      "wrong_generation",
      "insufficient_role",
    ])
      it(`denies ${denial} at real ${surface.operation} handler without result bytes or mutation`, async () => {
        const f = await fixture();
        await denyB2(f, denial, true);
        const before = await b2Effects(f);
        const response = await f.call(surface.method, surface.suffix);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
        expect(await b2Effects(f)).toEqual(before);
        await runInDurableObject(f.org, (_object, state) => {
          expect(
            state.storage.sql
              .exec<{ state: string }>("SELECT state FROM spawn_reservations WHERE id=?", f.reservationId)
              .one().state,
          ).toBe("reserved");
        });
      });
    for (const denial of ["revoked_execution", "expired_execution", "insufficient_scope"])
      it(`rejects ${denial} execution at human-only ${surface.operation}`, async () => {
        const f = await fixture();
        await denyB2(f, denial);
        const response = await f.call(surface.method, surface.suffix, f.credential);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      });
    it(`keeps new ${surface.operation} path unavailable on unlinked legacy dispatch`, async () => {
      const f = await fixture();
      const route = matchHostRoute(surface.method, f.path + surface.suffix);
      expect(route?.kind).toBe("reservation");
      if (!route) throw new Error("route missing");
      const response = await handleHostRoute(route, new Request("https://switchboard.test"), f.channel, {
        person: "alice",
      });
      expect(response.status).toBe(404);
    });
  }
  for (const surface of surfaces)
    it(`allows a non-manager Host owner to review or cancel through ${surface.operation}`, async () => {
      const f = await fixture();
      await runInDurableObject(f.org, (_object, state) => {
        const aggregate = JSON.parse(
          state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
        );
        aggregate.members[f.actor.personId].role = "member";
        aggregate.workspaceMembers[f.workspaceId][f.actor.personId].role = "viewer";
        state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
      });
      const response = await f.call(surface.method, surface.suffix);
      expect(response.status).toBe(200);
      expect(((await response.json()) as { reservationId: string }).reservationId).toBe(f.reservationId);
    });
  for (const failure of ["wrong_generation", "authority_unavailable"])
    it(`fences descriptor release on ${failure}`, async () => {
      const f = await fixture();
      await runInDurableObject(f.org, async (object) => {
        const prototype = Object.getPrototypeOf(object) as typeof object;
        const original = prototype.hostSpawnReservation;
        let calls = 0;
        const spy = vi.spyOn(prototype, "hostSpawnReservation").mockImplementation(function (
          this: typeof object,
          input: ChannelAuthorization,
        ) {
          if (++calls === 2 && failure === "authority_unavailable") throw new Error("private-authority-error");
          return original.call(
            this,
            failure === "wrong_generation" && calls === 2 ? { ...input, generation: 2 } : input,
          );
        });
        try {
          const response = await f.call("GET", "/descriptor");
          expect(response.status).toBe(failure === "authority_unavailable" ? 503 : 404);
          const body = await response.text();
          expect(body).not.toContain("private-descriptor-marker");
          expect(body).not.toContain("private-authority-error");
          expect(body).not.toContain(f.reservationId);
        } finally {
          spy.mockRestore();
        }
      });
    });
  it("drops private descriptor bytes when authority is revoked during release", async () => {
    const f = await fixture();
    await runInDurableObject(f.org, async (object, state) => {
      const prototype = Object.getPrototypeOf(object) as typeof object;
      const original = prototype.hostSpawnReservation;
      let calls = 0;
      const spy = vi.spyOn(prototype, "hostSpawnReservation").mockImplementation(function (
        this: typeof object,
        input: ChannelAuthorization,
      ) {
        if (++calls === 2) {
          const aggregate = JSON.parse(
            state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
          );
          delete aggregate.workspaceMembers[f.workspaceId][f.actor.personId];
          state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        }
        return original.call(this, input);
      });
      try {
        const response = await f.call("GET", "/descriptor");
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
        expect(calls).toBe(2);
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe("managed spawn reserve HTTP handler", () => {
  async function spawnFixture() {
    const f = await verifiedRegistrationFixture();
    const body = { host: f.hostId, cli: "claude-code", cwd: "/repo/", targetPrincipalId: f.principalId };
    const call = (payload: unknown = body, key: string | null = "reserve-http", credential = f.token) =>
      env.CHANNEL.getByName(f.repo).managedRequest(
        new Request(`https://switchboard.test/r/${f.repo}/api/agents/spawn`, {
          method: "POST",
          headers: { Authorization: `Bearer ${credential}`, ...(key ? { "Idempotency-Key": key } : {}) },
          body: JSON.stringify(payload),
        }),
        f.repo,
      );
    return { ...f, body, call };
  }
  it("reserves an inactive exact principal/Host through the real handler without shared effects", async () => {
    const f = await spawnFixture();
    expect(managedOperationRoute("POST", "/api/agents/spawn")).toMatchObject({
      action: "agent.execution.start",
      operation: "host.spawn.reserve",
    });
    const before = await b2Effects(f);
    const response = await f.call();
    expect(response.status).toBe(202);
    const body = (await response.json()) as { reservationId: string; state: string };
    expect(body.state).toBe("reserved");
    expect(body.reservationId).toBeTruthy();
    expect(await b2Effects(f)).toEqual(before);
    const retry = await f.call();
    expect(retry.status).toBe(202);
    expect(await retry.json()).toEqual(body);
    const changed = await f.call({ ...f.body, model: "changed-model" });
    expect(changed.status).toBe(409);
  });
  for (const denial of [
    "non_member",
    "foreign_organization",
    "foreign_workspace",
    "wrong_generation",
    "insufficient_role",
    "insufficient_scope",
  ])
    it(`denies ${denial} spawn before reservation or Channel effects`, async () => {
      const f = await spawnFixture();
      await denyB2(f, denial, true);
      const before = await b2Effects(f);
      const response = await f.call();
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      expect(await b2Effects(f)).toEqual(before);
      await runInDurableObject(f.org, (_object, state) => {
        const exists = state.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE name='spawn_reservations'")
          .toArray().length;
        if (exists) expect(state.storage.sql.exec("SELECT * FROM spawn_reservations").toArray()).toEqual([]);
      });
    });
  for (const denial of ["revoked_execution", "expired_execution", "insufficient_scope"])
    it(`denies ${denial} execution at human-only spawn reserve`, async () => {
      const f = await spawnFixture();
      await denyB2(f, denial);
      const before = await b2Effects(f);
      const response = await f.call(f.body, "reserve-http", f.credential);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      expect(await b2Effects(f)).toEqual(before);
    });
  for (const failure of ["wrong_generation", "authority_unavailable"])
    it(`fences spawn reserve release on ${failure}`, async () => {
      const f = await spawnFixture();
      await runInDurableObject(f.org, async (object) => {
        const prototype = Object.getPrototypeOf(object) as typeof object;
        const original = prototype.hostSpawnReservation;
        const spy = vi.spyOn(prototype, "hostSpawnReservation").mockImplementation(function (
          this: typeof object,
          input: ChannelAuthorization,
        ) {
          if (failure === "authority_unavailable") throw new Error("private-authority-marker");
          return original.call(this, { ...input, generation: 2 });
        });
        try {
          const before = await b2Effects(f);
          const response = await f.call();
          expect(response.status).toBe(failure === "authority_unavailable" ? 503 : 404);
          const body = await response.text();
          expect(body).not.toContain("reservationId");
          expect(body).not.toContain("reservedExecutionId");
          expect(body).not.toContain("private-authority-marker");
          expect(await b2Effects(f)).toEqual(before);
        } finally {
          spy.mockRestore();
        }
      });
    });
  for (const phase of ["admission", "release"] as const)
    it(`preserves authority 503 at spawn ${phase} without correlation bytes`, async () => {
      const f = await spawnFixture();
      const before = await b2Effects(f);
      await runInDurableObject(f.org, async (object, state) => {
        const prototype = Object.getPrototypeOf(object) as typeof object;
        const unavailable = {
          ok: false as const,
          status: 503 as const,
          reason: "authority_unavailable",
          policyRevision: 1,
        };
        const spy =
          phase === "admission"
            ? vi.spyOn(prototype, "authorizeChannelRead").mockResolvedValue(unavailable)
            : vi.spyOn(prototype, "hostSpawnReservation").mockReturnValue(unavailable);
        try {
          const response = await f.call();
          expect(response.status).toBe(503);
          expect(await response.text()).not.toMatch(/reservationId|reservedExecutionId|descriptor|fingerprint/);
          expect(await b2Effects(f)).toEqual(before);
          if (phase === "admission") {
            const exists = state.storage.sql
              .exec("SELECT name FROM sqlite_master WHERE name='spawn_reservations'")
              .toArray().length;
            if (exists) expect(state.storage.sql.exec("SELECT * FROM spawn_reservations").toArray()).toEqual([]);
          }
        } finally {
          spy.mockRestore();
        }
      });
    });
  it("withholds spawn correlation after membership revocation before release", async () => {
    const f = await spawnFixture();
    const before = await b2Effects(f);
    await runInDurableObject(f.org, async (object, state) => {
      const prototype = Object.getPrototypeOf(object) as typeof object;
      const original = prototype.hostSpawnReservation;
      const spy = vi.spyOn(prototype, "hostSpawnReservation").mockImplementation(function (
        this: typeof object,
        input: ChannelAuthorization,
      ) {
        const aggregate = JSON.parse(
          state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
        );
        delete aggregate.workspaceMembers[f.workspaceId][f.actor.personId];
        state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
        return original.call(this, input);
      });
      try {
        const response = await f.call();
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
        expect(await b2Effects(f)).toEqual(before);
      } finally {
        spy.mockRestore();
      }
    });
  });
  it("bounds reserve authority timeout to 503 without IDs or effects", async () => {
    const f = await spawnFixture();
    const before = await b2Effects(f);
    await runInDurableObject(f.org, async (object) => {
      const spy = vi
        .spyOn(Object.getPrototypeOf(object) as typeof object, "reserveHostSpawn")
        .mockImplementation(() => new Promise(() => {}));
      try {
        const response = await f.call();
        expect(response.status).toBe(503);
        expect(await response.text()).not.toMatch(/reservationId|reservedExecutionId|descriptor|fingerprint/);
      } finally {
        spy.mockRestore();
      }
    });
    expect(await b2Effects(f)).toEqual(before);
  });

  it("requires a bounded idempotency key before creating a reservation", async () => {
    const f = await spawnFixture();
    for (const key of [null, "x".repeat(129)]) {
      const response = await f.call(f.body, key);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, reason: "invalid_spawn" });
    }
  });
  for (const deferred of ["default_host", "continuation"])
    it(`keeps ${deferred} spawn closed without reservations or Channel effects`, async () => {
      const f = await spawnFixture();
      const before = await b2Effects(f);
      const body: Record<string, unknown> = { ...f.body };
      if (deferred === "default_host") delete body.host;
      else body.from = "alice/codex/session";
      const response = await f.call(body);
      expect(response.status).toBe(deferred === "default_host" ? 400 : 404);
      expect(await response.text()).not.toMatch(/reservationId|reservedExecutionId|descriptor/);
      expect(await b2Effects(f)).toEqual(before);
      await runInDurableObject(f.org, (_object, state) => {
        expect(
          state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='spawn_reservations'").toArray(),
        ).toEqual([]);
      });
    });

  it("does not dispatch a command using a reservation ID without fenced transport", async () => {
    const f = await spawnFixture();
    const before = await b2Effects(f);
    const response = await f.call({ reservationId: "untrusted-correlation" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, reason: "managed_transport_unavailable" });
    expect(await b2Effects(f)).toEqual(before);
  });
});

describe("R20 reservation failure boundaries", () => {
  for (const surface of surfaces) {
    for (const failure of ["unavailable", "timeout"])
      it(`returns 503 without identifiers or effects on ${surface.operation} authority ${failure}`, async () => {
        const f = await fixture();
        const before = await b2Effects(f);
        await runInDurableObject(f.org, async (object) => {
          const spy = vi
            .spyOn(Object.getPrototypeOf(object) as typeof object, "hostSpawnReservation")
            .mockImplementation(() => {
              if (failure === "timeout")
                return new Promise(() => {}) as unknown as ReturnType<typeof object.hostSpawnReservation>;
              throw new Error("private-outage-marker");
            });
          try {
            const response = await f.call(surface.method, surface.suffix);
            expect(response.status).toBe(503);
            expect(await response.text()).not.toMatch(/reservationId|descriptor|private|cursor|count/);
          } finally {
            spy.mockRestore();
          }
        });
        expect(await b2Effects(f)).toEqual(before);
      });
  }
});
