import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Hosts } from "../src/hosts";
import { b2Request } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);

// Advisory metadata cannot establish native ownership or machine authority.
// Host discovery alone is opened with an explicit minimal projection.
describe("managed Host authority with advisory-only metadata", () => {
  for (const [method, path, body] of [
    ["GET", "/api/hosts", undefined],
    ["POST", "/api/hosts", { name: "machine", roots: ["/repo"] }],
    ["DELETE", "/api/hosts/machine", {}],
    ["POST", "/api/hosts/machine/allow", { allow: ["alice"], allowChannel: true }],
    ["POST", "/api/agents/spawn", { host: "alice/machine", cli: "claude-code", cwd: "/repo" }],
    ...["stop", "pause", "resume"].map((action) => [
      "POST",
      `/api/agents/${encodeURIComponent("alice/codex/session")}/${action}`,
      {},
    ]),
  ] as const)
    it(`enforces ${method} ${path} authority even for an administrator with an advisory broad Host allow`, async () => {
      const f = await queryExecutionFixture();
      await runInDurableObject(f.channel, (object) => {
        (object as unknown as { hosts: Hosts }).hosts.register("alice", {
          name: "machine",
          roots: ["/private-root-marker"],
          allowChannel: true,
        });
      });
      const snapshot = () =>
        runInDurableObject(f.channel, (_object, state) => ({
          hosts: state.storage.sql.exec("SELECT * FROM hosts").toArray(),
          spawns: state.storage.sql.exec("SELECT * FROM host_spawns").toArray(),
          resumes: state.storage.sql.exec("SELECT * FROM host_resumes").toArray(),
          agents: state.storage.sql.exec("SELECT * FROM agents").toArray(),
          events: state.storage.sql.exec("SELECT * FROM events").toArray(),
        }));
      const before = await snapshot();
      const request = new Request(
        b2Request(
          f,
          String(path),
          path === "/api/agents/spawn" ? { ...body, targetPrincipalId: f.principalId } : body,
          true,
        ),
        {
          method: String(method),
          headers: { Authorization: `Bearer ${f.token}`, "Idempotency-Key": "advisory-host-denied" },
          ...(method === "GET" ? { body: null } : {}),
        },
      );
      const response = await f.channel.managedRequest(request, f.repo);
      if (method === "GET" && path === "/api/hosts") {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          hosts: [{ id: "alice/machine", person: "alice", name: "machine", live: false }],
        });
      } else {
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      }
      expect(await snapshot()).toEqual(before);
    });

  for (const action of ["agent.execution.start", "terminal_control"])
    it(`cannot issue ${action} consent for a foreign Host spawn without an existing execution target`, async () => {
      const f = await queryExecutionFixture();
      const result = await f.org.mutateConsent({
        actor: f.actor,
        workspaceId: f.workspaceId,
        key: "spawn-consent",
        requestId: "spawn-consent",
        remove: false,
        body: {
          action,
          hostId: "alice/machine",
          targetId: "not-yet-created-execution",
          recipient: f.recipient.personId,
          expiresAt: Date.now() + 60000,
        },
      });
      expect(result.ok).toBe(false);
      await runInDurableObject(f.org, (_object, state) => {
        expect(state.storage.sql.exec("SELECT * FROM owner_consents").toArray()).toEqual([]);
      });
    });
});

// R20: even trusted ownership must not open the B4 command/metadata transport.
describe("R20 deferred Host operations with verified enrollment", () => {
  for (const [method, path, body] of [
    ["POST", "/api/hosts", { name: "verified-host", roots: ["/changed"] }],
    ["DELETE", "/api/hosts/verified-host", {}],
    ["POST", "/api/hosts/verified-host/allow", { allow: ["bob"], allowChannel: true }],
    ...["stop", "pause", "resume"].map((action) => ["POST", `/api/agents/alice%2Fcodex%2Fsession/${action}`, {}]),
  ] as const)
    it(`keeps enrolled-owner ${method} ${path} fail-closed without local effects`, async () => {
      const f = await verifiedRegistrationFixture();
      const snapshot = () =>
        runInDurableObject(f.channel, (_object, state) =>
          Object.fromEntries(
            ["hosts", "host_spawns", "host_resumes", "agents", "events", "persons", "tasks"].map((table) => [
              table,
              state.storage.sql.exec(`SELECT * FROM ${table}`).toArray(),
            ]),
          ),
        );
      const before = await snapshot();
      const response = await f.channel.managedRequest(
        new Request(b2Request(f, String(path), body, true), {
          method: String(method),
        }),
        f.repo,
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
      expect(await snapshot()).toEqual(before);
    });
});
