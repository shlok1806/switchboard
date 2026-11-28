import { env, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentExecution } from "../../shared/src/m1";
import { RegistrationReservations } from "../src/registration-reservations";
import { b2Request } from "./managed-b2a-cases";
import { queryExecutionFixture } from "./managed-query-cases";
import { verifiedRegistrationFixture } from "./managed-verified-registration";

beforeEach(reset);
afterEach(() => vi.restoreAllMocks());
const keys = ["id", "principalId", "executionId", "ownerPersonId", "cli", "presence", "startedAt", "lastSeenAt"].sort();

async function markers(f: Awaited<ReturnType<typeof queryExecutionFixture>>) {
  await runInDurableObject(f.channel, (_object, state) => {
    state.storage.sql.exec(
      `UPDATE agents SET context=?,usage=?,account=?,model=?,effort=?,nickname=?,parent=?,continues=?,history_host=? WHERE id=?`,
      '{"private":"CONTEXT_MARKER"}',
      '{"private":"USAGE_MARKER"}',
      "ACCOUNT_MARKER",
      "MODEL_MARKER",
      "EFFORT_MARKER",
      "NICKNAME_MARKER",
      "PARENT_MARKER",
      "CONTINUES_MARKER",
      "HISTORY_MARKER",
      f.targetId,
    );
  });
}

describe("XFIX2 managed response and lifecycle boundaries", () => {
  for (const operation of ["heartbeat", "end", "proxy-mode", "nickname", "model", "approval", "role"]) {
    it(`allowlists the real ${operation} response and excludes every private Agent field`, async () => {
      const f = await queryExecutionFixture();
      await markers(f);
      const body =
        operation === "heartbeat"
          ? { presence: "live" }
          : operation === "proxy-mode"
            ? { mode: "raw" }
            : operation === "nickname"
              ? { nickname: "new-name" }
              : operation === "model"
                ? { model: "new-model" }
                : operation === "approval"
                  ? { approval: null }
                  : operation === "role"
                    ? { role: "lead" }
                    : {};
      const response = await env.CHANNEL.getByName(f.repo).managedRequest(
        new Request(
          b2Request(
            f,
            `/api/agents/${encodeURIComponent(f.targetId)}/${operation}`,
            body,
            !["heartbeat", "approval"].includes(operation),
          ),
          { method: operation === "role" ? "PUT" : "POST" },
        ),
        f.repo,
      );
      expect(response.status).toBe(200);
      const answer = (await response.json()) as { ok: boolean; agent: Record<string, unknown> };
      expect(answer.ok).toBe(true);
      expect(Object.keys(answer.agent).sort()).toEqual(keys);
      expect(JSON.stringify(answer)).not.toContain("MARKER");
      expect(answer.agent).toMatchObject({
        id: f.targetId,
        principalId: f.principalId,
        executionId: f.executionId,
        ownerPersonId: f.actor.personId,
      });
    });
  }

  for (const operation of ["heartbeat", "end", "proxy-mode", "model"]) {
    it(`bounds the ${operation} authority wait and releases no roster bytes on timeout`, async () => {
      const f = await queryExecutionFixture();
      const rpc = operation === "heartbeat" ? "touchRegisteredExecution" : "registeredExecutionOwnedBy";
      await runInDurableObject(f.org, async (object) => {
        const spy = vi
          .spyOn(Object.getPrototypeOf(object) as typeof object, rpc)
          .mockImplementation(() => new Promise<never>(() => {}));
        try {
          const body =
            operation === "heartbeat"
              ? { presence: "live" }
              : operation === "proxy-mode"
                ? { mode: "raw" }
                : { model: "new-model" };
          const response = await env.CHANNEL.getByName(f.repo).managedRequest(
            b2Request(f, `/api/agents/${encodeURIComponent(f.targetId)}/${operation}`, body, operation !== "heartbeat"),
            f.repo,
          );
          expect(response.status).toBe(503);
          expect(await response.text()).not.toContain('"agent"');
        } finally {
          spy.mockRestore();
        }
      });
    });
  }

  it("bounds end delivery after commit and retains the inactive retry record without releasing roster bytes", async () => {
    const f = await queryExecutionFixture();
    await runInDurableObject(f.org, async (object) => {
      const spy = vi
        .spyOn(
          Object.getPrototypeOf(object) as {
            endRegisteredExecution(executionId: string, agentId: string): Promise<boolean>;
          },
          "endRegisteredExecution",
        )
        .mockImplementation(() => new Promise<never>(() => {}));
      try {
        const response = await env.CHANNEL.getByName(f.repo).managedRequest(
          b2Request(f, `/api/agents/${encodeURIComponent(f.targetId)}/end`, {}, true),
          f.repo,
        );
        expect(response.status).toBe(503);
        expect(await response.text()).not.toContain('"agent"');
      } finally {
        spy.mockRestore();
      }
    });
    await runInDurableObject(f.channel, (_object, state) => {
      expect(
        state.storage.sql
          .exec<{ active: number }>("SELECT active FROM m1_agent_executions WHERE agent=?", f.targetId)
          .one().active,
      ).toBe(0);
      expect(state.storage.sql.exec("SELECT * FROM m1_agent_execution_ends").toArray()).toHaveLength(1);
      expect(
        state.storage.sql.exec<{ presence: string }>("SELECT presence FROM agents WHERE id=?", f.targetId).one()
          .presence,
      ).toBe("gone");
    });
  });

  for (const operation of ["heartbeat", "end"]) {
    for (const fault of ["revoke", "rebind"]) {
      it(`denies ${operation} result release after ${fault} during post-commit delivery`, async () => {
        const f = await queryExecutionFixture();
        await markers(f);
        await runInDurableObject(f.org, async (object, state) => {
          const rpc = operation === "heartbeat" ? "touchRegisteredExecution" : "endRegisteredExecution";
          const original = object[rpc].bind(object);
          const spy = vi
            .spyOn(Object.getPrototypeOf(object) as typeof object, rpc)
            .mockImplementation(async (executionId: string, agentId: string) => {
              const result = original(executionId, agentId);
              if (fault === "revoke") {
                const aggregate = JSON.parse(
                  state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
                );
                aggregate.members[f.actor.personId].status = "revoked";
                state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
              } else {
                await runInDurableObject(env.CHANNEL.getByName(f.repo), (channel) => {
                  const binding = (channel as unknown as { binding: { generation: number } }).binding;
                  binding.generation++;
                });
              }
              return result;
            });
          try {
            const response = await env.CHANNEL.getByName(f.repo).managedRequest(
              b2Request(
                f,
                `/api/agents/${encodeURIComponent(f.targetId)}/${operation}`,
                { presence: "live" },
                operation === "end",
              ),
              f.repo,
            );
            expect(response.status).toBe(404);
            const text = await response.text();
            expect(text).not.toContain('"agent"');
            expect(text).not.toContain("MARKER");
          } finally {
            spy.mockRestore();
          }
        });
      });
    }
  }

  it("completes sequential same-Host sessions and re-registration with independently revocable attachments", async () => {
    const f = await verifiedRegistrationFixture();
    const register = async (key: string, sessionId: string, resumed = false) => {
      const response = await env.CHANNEL.getByName(f.repo).registerManagedAgent(
        new Request(`https://switchboard.test/r/${f.repo}/api/agents`, {
          method: "POST",
          headers: { Authorization: `Bearer ${f.token}`, "Idempotency-Key": key },
        }),
        { cli: "codex", sessionId, resumed, cwd: "/repo", host: "verified-host" },
        { principalId: f.principalId, workspaceId: f.workspaceId },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { execution: AgentExecution }).execution;
    };
    const second = await register("second", "second-session");
    const resumed = await register("resume-new-key", "second-session", true);
    expect(second.id).not.toBe(resumed.id);
    expect(await f.org.endRegisteredExecution(second.id, second.legacyAgentId ?? "")).toBe(true);
    await runInDurableObject(f.org, (_object, state) => {
      const rows = state.storage.sql
        .exec<{ executionId: string; revokedAt: number | null }>("SELECT executionId,revokedAt FROM host_enrollments")
        .toArray();
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.executionId === second.id)?.revokedAt).toEqual(expect.any(Number));
      expect(rows.find((row) => row.executionId === resumed.id)?.revokedAt).toBeNull();
      expect(rows.find((row) => row.executionId === f.executionId)?.revokedAt).toBeNull();
    });
    const consent = await f.org.mutateConsent({
      actor: f.actor,
      workspaceId: f.workspaceId,
      key: "after-independent-revoke",
      requestId: "consent",
      remove: false,
      body: {
        targetId: resumed.legacyAgentId,
        hostId: f.hostId,
        recipient: f.actor.personId,
        action: "terminal_control",
        expiresAt: Date.now() + 60_000,
      },
    });
    expect(consent.ok).toBe(true);
  });

  it("retains active completion provenance beyond retention and removes it after explicit revocation", async () => {
    const f = await verifiedRegistrationFixture();
    const later = Date.now() + 86_400_001;
    await runInDurableObject(f.org, (_object, state) => {
      new RegistrationReservations(state.storage.sql).prune(later);
      expect(
        state.storage.sql.exec("SELECT * FROM registration_reservations WHERE state='completed'").toArray(),
      ).toHaveLength(1);
    });
    const consent = () =>
      f.org.mutateConsent({
        actor: f.actor,
        workspaceId: f.workspaceId,
        key: crypto.randomUUID(),
        requestId: "after-prune",
        remove: false,
        body: {
          targetId: f.targetId,
          hostId: f.hostId,
          recipient: f.actor.personId,
          action: "terminal_control",
          expiresAt: Date.now() + 60_000,
        },
      });
    expect((await consent()).ok).toBe(true);
    expect(await f.org.endRegisteredExecution(f.executionId, f.targetId)).toBe(true);
    expect((await consent()).ok).toBe(false);
    await runInDurableObject(f.org, (_object, state) => {
      new RegistrationReservations(state.storage.sql).prune(later);
      expect(
        state.storage.sql.exec("SELECT * FROM registration_reservations WHERE state='completed'").toArray(),
      ).toHaveLength(0);
    });
  });
});
