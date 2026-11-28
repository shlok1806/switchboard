import { env, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type GitHubApp, installGitHub, installGitHubApp } from "../src/github/index";
import { sealSecretKey } from "../src/langfuse";
import { managedOperationRoute } from "../src/managed-channel";
import type { ChannelAuthorization } from "../src/organization";
import { FakeGitHub } from "./fake-github";
import { M1_SECRET, nativeFetch } from "./m1-helpers";
import { denyB2 } from "./managed-b2a-cases";
import { bareChannel, legacyBinding } from "./managed-helpers";
import { queryDenials, queryExecutionFixture } from "./managed-query-cases";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const connect = {
  host: "https://cloud.langfuse.com",
  publicKey: "pk-lf-fixture-public",
  secretKey: "sk-lf-fixture-private",
};
beforeEach(reset);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  installGitHub(null);
  installGitHubApp(null);
});
async function fixture() {
  const f = await queryExecutionFixture();
  // Exercise Workspace-manager authority without the independent Organization
  // owner administration entitlement, which Workspace demotion cannot revoke.
  await runInDurableObject(f.org, (_object, state) => {
    const aggregate = JSON.parse(
      state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
    );
    aggregate.members[f.actor.personId].role = "member";
    state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
  });
  const github = new FakeGitHub();
  Object.defineProperty(github, "repo", { value: f.repo });
  github.permissions.set("alice", "admin");
  installGitHub(github);
  let permissionId = Number(f.actor.githubId);
  installGitHubApp({
    repo: () => ({ call: async () => Response.json({ user: { id: permissionId }, permission: "admin" }) }),
  } as unknown as GitHubApp);
  const upstream = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).includes("/api/public/projects"))
      return Response.json({ data: [{ id: "managed-project", name: "managed-project-marker" }] });
    return Response.json({ data: [] });
  });
  vi.stubGlobal("fetch", upstream);
  return {
    ...f,
    github,
    upstream,
    setPermissionId: (id: number) => {
      permissionId = id;
    },
  };
}
function settings(f: Fixture, method = "GET", body: unknown = connect, token = f.token) {
  return nativeFetch(`/r/${f.repo}/api/settings/langfuse`, token, {
    method,
    ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
  });
}
function authorization(f: Fixture, costs = false): ChannelAuthorization {
  return {
    actor: costs ? { token: f.credential } : f.actor,
    credentialExpiresAt: Date.now() + 60000,
    requestId: crypto.randomUUID(),
    generation: 1,
    action: costs ? "channel.update.read" : "workspace.manage",
    resource: {
      kind: "workspace",
      organizationId: f.organizationId,
      id: f.workspaceId,
      channel: f.repo,
      targetId: "langfuse",
      operation: costs ? "langfuse.costs" : "langfuse.read",
    },
  };
}
async function legacy(f: Fixture) {
  const stored = {
    host: connect.host,
    publicKey: connect.publicKey,
    secretSealed: await sealSecretKey(M1_SECRET, f.repo, connect.secretKey),
    project: { id: "legacy-project", name: "legacy-project-marker" },
    connectedBy: "alice",
    connectedAt: new Date().toISOString(),
  };
  await runInDurableObject(f.channel, (_object, state) => {
    state.storage.sql.exec(
      `INSERT INTO langfuse_project VALUES(1,?,?,?,?,?,?,?)`,
      stored.host,
      stored.publicKey,
      stored.secretSealed,
      stored.project.id,
      stored.project.name,
      stored.connectedBy,
      stored.connectedAt,
    );
  });
  return stored;
}
async function channelSecrets(f: Fixture) {
  return runInDurableObject(f.channel, (_object, state) => ({
    legacy: state.storage.sql.exec("SELECT * FROM langfuse_project").toArray(),
    journal: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='managed_langfuse_migration'").toArray()
      .length
      ? state.storage.sql.exec("SELECT * FROM managed_langfuse_migration").toArray()
      : [],
  }));
}
async function credentialRows(f: Fixture) {
  return runInDurableObject(f.org, (_object, state) =>
    state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='integration_langfuse'").toArray().length
      ? state.storage.sql.exec("SELECT workspace,body,phase,migration FROM integration_langfuse").toArray()
      : [],
  );
}

describe("managed Langfuse HTTP settings", () => {
  it("opens GET PUT DELETE through WM plus fresh numeric repo-admin proof and keeps credentials only in Organization", async () => {
    const f = await fixture();
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      expect(managedOperationRoute(method, "/api/settings/langfuse")).toMatchObject({
        action: "workspace.manage",
        targetId: "langfuse",
        operation: `langfuse.${method === "GET" ? "read" : method === "PUT" ? "write" : "delete"}`,
      });
      const response = await settings(f, method);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(connect.secretKey);
      expect(text).not.toContain(connect.publicKey);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await channelSecrets(f)).toEqual({ legacy: [], journal: [] });
      if (method === "PUT") {
        expect(await credentialRows(f)).toHaveLength(1);
        await runInDurableObject(f.org, (_object, state) => {
          const audit = JSON.stringify(state.storage.sql.exec("SELECT body FROM audit").toArray());
          expect(audit).not.toContain(connect.publicKey);
          expect(audit).not.toContain(connect.secretKey);
          expect(audit).not.toContain("secretSealed");
        });
      }
    }
    expect(await credentialRows(f)).toEqual([]);
  });

  for (const method of ["GET", "PUT", "DELETE", "migrate"] as const)
    for (const denial of queryDenials) {
      it(`denies ${method} settings for ${denial} before integration reads or writes`, async () => {
        const f = await fixture();
        const stored = method === "migrate" ? await legacy(f) : null;
        const before = await channelSecrets(f);
        await denyB2(f, denial, true);
        const token = ["revoked_execution", "expired_execution"].includes(denial) ? f.credential : f.token;
        const response = await settings(
          f,
          method === "migrate" ? "PUT" : method,
          method === "migrate" ? { migrate: true } : connect,
          token,
        );
        expect(response.status).toBe(404);
        const text = await response.text();
        expect(text).not.toContain("langfuse");
        expect(text).not.toContain(stored?.secretSealed ?? connect.secretKey);
        expect(f.upstream).not.toHaveBeenCalled();
        expect(await channelSecrets(f)).toEqual(before);
        expect(await credentialRows(f)).toEqual([]);
      });
    }

  for (const method of ["GET", "PUT", "DELETE"] as const)
    for (const denial of ["repo_role", "recycled_login", "active_agent"] as const) {
      it(`denies ${method} settings for ${denial} despite Workspace membership`, async () => {
        const f = await fixture();
        if (denial === "repo_role") f.github.permissions.set("alice", "write");
        if (denial === "recycled_login") f.setPermissionId(Number(f.actor.githubId) + 1);
        expect((await settings(f, method, connect, denial === "active_agent" ? f.credential : f.token)).status).toBe(
          404,
        );
        expect(f.upstream).not.toHaveBeenCalled();
        expect(await credentialRows(f)).toEqual([]);
      });
    }

  it("requires explicit migration, verifies the copy, deletes the Channel row and activates only Organization storage", async () => {
    const f = await fixture();
    const stored = await legacy(f);
    expect((await settings(f)).status).toBe(200);
    expect((await settings(f, "PUT")).status).toBe(409);
    expect((await settings(f, "DELETE")).status).toBe(409);
    expect((await channelSecrets(f)).legacy).toHaveLength(1);
    const response = await settings(f, "PUT", { migrate: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ langfuse: { project: stored.project }, migrationRequired: false });
    expect(await channelSecrets(f)).toEqual({ legacy: [], journal: [] });
    expect(await credentialRows(f)).toMatchObject([{ phase: "active", workspace: f.workspaceId }]);
    expect(f.upstream).not.toHaveBeenCalled();
  });

  for (const failure of ["prepare", "verify", "activate", "lost_activation_reply"] as const) {
    it(`recovers explicit migration after ${failure} failure without destroying the legacy configuration`, async () => {
      const f = await fixture();
      await legacy(f);
      await runInDurableObject(f.org, async (object) => {
        const original = object.managedLangfuse.bind(object);
        let copies = 0;
        const spy = vi
          .spyOn(Object.getPrototypeOf(object) as typeof object, "managedLangfuse")
          .mockImplementation(async (input, login, command) => {
            if (command.kind === "migrate.prepare") copies++;
            const failing =
              (failure === "prepare" && copies === 1 && command.kind === "migrate.prepare") ||
              (failure === "verify" && copies === 2 && command.kind === "migrate.prepare") ||
              (["activate", "lost_activation_reply"].includes(failure) && command.kind === "migrate.activate");
            if (failing && failure !== "lost_activation_reply") throw new Error("injected-private-marker");
            const result = await original(input, login, command);
            if (failing) throw new Error("injected-private-marker");
            return result;
          });
        try {
          const response = await env.CHANNEL.getByName(f.repo).managedRequest(
            new Request(`https://switchboard.test/r/${f.repo}/api/settings/langfuse`, {
              method: "PUT",
              headers: { Authorization: `Bearer ${f.token}` },
              body: JSON.stringify({ migrate: true }),
            }),
            f.repo,
          );
          expect(response.status).toBe(503);
          expect(await response.text()).not.toContain("injected-private-marker");
        } finally {
          spy.mockRestore();
        }
      });
      const interrupted = await channelSecrets(f);
      expect(interrupted.journal).toHaveLength(1);
      expect(interrupted.legacy).toHaveLength(["prepare", "verify"].includes(failure) ? 1 : 0);
      const rows = await credentialRows(f);
      if (["verify", "activate"].includes(failure)) expect(rows).toMatchObject([{ phase: "prepared" }]);
      if (failure === "activate")
        await runInDurableObject(f.channel, (_object, state) => {
          // The authority recovery journal outlives the bounded local identifiers.
          state.storage.sql.exec("UPDATE managed_langfuse_migration SET expires=0");
        });
      expect((await settings(f, "PUT", { migrate: true })).status).toBe(200);
      expect(await channelSecrets(f)).toEqual({ legacy: [], journal: [] });
      expect(await credentialRows(f)).toMatchObject([{ phase: "active" }]);
    });
  }

  it("fails closed on authority timeout and releases no settings", async () => {
    const f = await fixture();
    await runInDurableObject(f.org, async (object) => {
      const spy = vi
        .spyOn(Object.getPrototypeOf(object) as typeof object, "managedLangfuse")
        .mockImplementation(() => new Promise<never>(() => {}));
      try {
        const response = await env.CHANNEL.getByName(f.repo).managedRequest(
          new Request(`https://switchboard.test/r/${f.repo}/api/settings/langfuse`, {
            headers: { Authorization: `Bearer ${f.token}` },
          }),
          f.repo,
        );
        expect(response.status).toBe(503);
        expect(await response.text()).not.toContain("langfuse");
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("returns 503 without cached owner grace when the fresh repo authority is unavailable", async () => {
    const f = await fixture();
    f.github.permissionsDown = true;
    const response = await settings(f);
    expect(response.status).toBe(503);
    expect(f.upstream).not.toHaveBeenCalled();
    expect(await credentialRows(f)).toEqual([]);
  });

  it("denies a PUT after revocation during project verification and preserves stored credentials", async () => {
    const f = await fixture();
    f.upstream.mockImplementation(async () => {
      await denyB2(
        { ...f, org: env.ORGANIZATION.getByName(f.organizationId), channel: env.CHANNEL.getByName(f.repo) },
        "non_member",
        true,
      );
      return Response.json({ data: [{ id: "private-id", name: "private-name" }] });
    });
    expect((await settings(f, "PUT")).status).toBe(404);
    expect(await credentialRows(f)).toEqual([]);
    expect(await channelSecrets(f)).toEqual({ legacy: [], journal: [] });
  });

  it("withholds GET metadata when authority disappears during result release", async () => {
    const f = await fixture();
    expect((await settings(f, "PUT")).status).toBe(200);
    await runInDurableObject(f.org, async (object) => {
      const original = object.managedLangfuse.bind(object);
      let calls = 0;
      const spy = vi
        .spyOn(Object.getPrototypeOf(object) as typeof object, "managedLangfuse")
        .mockImplementation(async (input, login, command) => {
          calls++;
          if (calls === 4) return { ok: false, status: 403, reason: "revoked", policyRevision: 999 };
          return original(input, login, command);
        });
      try {
        const response = await env.CHANNEL.getByName(f.repo).managedRequest(
          new Request(`https://switchboard.test/r/${f.repo}/api/settings/langfuse`, {
            headers: { Authorization: `Bearer ${f.token}` },
          }),
          f.repo,
        );
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("managed-project-marker");
      } finally {
        spy.mockRestore();
      }
    });
  });
  it("requires repo-owner authority again before deleting a verified migration source", async () => {
    const f = await fixture();
    await legacy(f);
    await runInDurableObject(f.org, async (object) => {
      const original = object.managedLangfuse.bind(object);
      let copies = 0;
      const spy = vi
        .spyOn(Object.getPrototypeOf(object) as typeof object, "managedLangfuse")
        .mockImplementation(async (input, login, command) => {
          const result = await original(input, login, command);
          if (command.kind === "migrate.prepare" && ++copies === 2) f.github.permissions.set("alice", "write");
          return result;
        });
      try {
        const response = await env.CHANNEL.getByName(f.repo).managedRequest(
          new Request(`https://switchboard.test/r/${f.repo}/api/settings/langfuse`, {
            method: "PUT",
            headers: { Authorization: `Bearer ${f.token}` },
            body: JSON.stringify({ migrate: true }),
          }),
          f.repo,
        );
        expect(response.status).toBe(404);
      } finally {
        spy.mockRestore();
      }
    });
    expect((await channelSecrets(f)).legacy).toHaveLength(1);
    expect(await credentialRows(f)).toMatchObject([{ phase: "prepared" }]);
    f.github.permissions.set("alice", "admin");
    expect((await settings(f, "PUT", { migrate: true })).status).toBe(200);
  });

  for (const fault of ["generation", "expired_permit"] as const) {
    it(`fences migration journal and source deletion on ${fault} at the local permit boundary`, async () => {
      const f = await fixture();
      await legacy(f);
      const before = await channelSecrets(f);
      await runInDurableObject(f.channel, async (object) => {
        const originalEnv = (object as unknown as { env: Env }).env;
        const org = originalEnv.ORGANIZATION.getByName(f.organizationId);
        Object.assign(object, {
          env: {
            ...originalEnv,
            ORGANIZATION: {
              getByName: () => ({
                managedLangfuse: (
                  input: ChannelAuthorization,
                  login: string,
                  command: Parameters<typeof org.managedLangfuse>[2],
                ) => org.managedLangfuse(input, login, command),
                issueMutationPermit: async (input: ChannelAuthorization, login?: string) => {
                  const result = await org.issueMutationPermit(input, login);
                  if (fault === "generation")
                    Object.assign(object, { binding: { ...object.bindingState(), generation: 2 } });
                  if (fault === "expired_permit" && result.ok) result.value.expiresAt = Date.now();
                  return result;
                },
              }),
            },
          },
        });
        try {
          const response = await object.managedRequest(
            new Request(`https://switchboard.test/r/${f.repo}/api/settings/langfuse`, {
              method: "PUT",
              headers: { Authorization: `Bearer ${f.token}` },
              body: JSON.stringify({ migrate: true }),
            }),
            f.repo,
          );
          expect(response.status).toBe(404);
        } finally {
          Object.assign(object, { env: originalEnv });
        }
      });
      expect(await channelSecrets(f)).toEqual(before);
      expect(await credentialRows(f)).toEqual([]);
    });
  }

  it("preserves synchronous unlinked Langfuse credential RPC dispatch without managed initialization", () => {
    const channel = bareChannel(legacyBinding);
    const stored = {
      host: connect.host,
      publicKey: connect.publicKey,
      secretSealed: "legacy-sealed-fixture",
      project: { id: "legacy", name: "Legacy" },
      connectedBy: "alice",
      connectedAt: "2026-11-15T00:00:00Z",
    };
    let written = false;
    Object.assign(channel, {
      langfuse: {
        get: () => stored,
        set: () => {
          written = true;
        },
        remove: () => true,
      },
    });
    expect(channel.langfuseProject()).toBe(stored);
    expect(channel.setLangfuseProject(stored)).toBeUndefined();
    expect(written).toBe(true);
    expect(channel.removeLangfuseProject()).toBe(true);
  });
});

describe("Organization-owned managed costs source", () => {
  it("computes costs inside Organization and never returns keys or sealed credential rows", async () => {
    const f = await fixture();
    expect((await settings(f, "PUT")).status).toBe(200);
    const result = await f.org.managedLangfuseCosts(authorization(f, true), {}, "https://switchboard.test");
    expect(result.ok).toBe(true);
    expect(f.upstream).toHaveBeenCalledTimes(4);
    const text = JSON.stringify(result);
    expect(text).not.toContain(connect.secretKey);
    expect(text).not.toContain(connect.publicKey);
    expect(text).not.toContain("secretSealed");
    expect(await channelSecrets(f)).toEqual({ legacy: [], journal: [] });
  });
  for (const denial of queryDenials.filter((denial) => denial !== "insufficient_role")) {
    it(`denies the actual costs RPC for ${denial} before credential use or metric bytes`, async () => {
      const f = await fixture();
      expect((await settings(f, "PUT")).status).toBe(200);
      f.upstream.mockClear();
      await denyB2(f, denial);
      const input = authorization(f, true);
      if (["foreign_organization", "foreign_workspace", "wrong_generation"].includes(denial)) {
        const binding = await f.channel.bindingState();
        input.generation = binding.generation;
        input.resource.id = binding.workspace ?? "unknown";
        if (denial === "foreign_organization")
          input.resource.organizationId = input.resource.id.split(":")[0] ?? "unknown";
      }
      const result = await f.org.managedLangfuseCosts(input, {}, "https://switchboard.test");
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("managed-project-marker");
      expect(f.upstream).not.toHaveBeenCalled();
    });
  }
  it("rechecks authority after metric reads and releases no costs after revocation", async () => {
    const f = await fixture();
    expect((await settings(f, "PUT")).status).toBe(200);
    f.upstream.mockImplementation(async () => {
      await denyB2(
        { ...f, org: env.ORGANIZATION.getByName(f.organizationId), channel: env.CHANNEL.getByName(f.repo) },
        "revoked_execution",
      );
      return Response.json({ data: [] });
    });
    const result = await f.org.managedLangfuseCosts(authorization(f, true), {}, "https://switchboard.test");
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("managed-project-marker");
  });
  it("denies actor-free settings and costs RPCs", async () => {
    const f = await fixture();
    const input = { ...authorization(f), actor: undefined } as unknown as ChannelAuthorization;
    expect((await f.org.managedLangfuse(input, "alice", { kind: "read" })).ok).toBe(false);
    expect((await f.org.managedLangfuseCosts(input, {}, "https://switchboard.test")).ok).toBe(false);
  });
  it("bounds costs authority waits and releases no metrics on timeout", async () => {
    const f = await fixture();
    await runInDurableObject(f.org, async (object) => {
      const spy = vi
        .spyOn(Object.getPrototypeOf(object) as typeof object, "authorizeChannelRead")
        .mockImplementation(() => new Promise<never>(() => {}));
      try {
        const result = await object.managedLangfuseCosts(authorization(f, true), {}, "https://switchboard.test");
        expect(result).toMatchObject({ ok: false, status: 503, reason: "authority_unavailable" });
        expect(f.upstream).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });
  it("refuses costs for a foreign repository even with an otherwise valid execution", async () => {
    const f = await fixture();
    expect((await settings(f, "PUT")).status).toBe(200);
    f.upstream.mockClear();
    const input = authorization(f, true);
    input.resource.channel = "foreign/repository";
    expect((await f.org.managedLangfuseCosts(input, {}, "https://switchboard.test")).ok).toBe(false);
    expect(f.upstream).not.toHaveBeenCalled();
  });
});
