import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { manifestOf, sha256Hex, toBase64 } from "../../shared/src/index";
import { managedWriteRoute } from "../src/managed-channel";
import type { ChannelAuthorization } from "../src/organization";
import { Skills } from "../src/skills";
import { nativeFetch } from "./m1-helpers";
import { denyB2 } from "./managed-b2a-cases";
import { bareChannel, legacyBinding } from "./managed-helpers";
import { queryDenials, queryExecutionFixture } from "./managed-query-cases";

beforeEach(reset);
async function bundle() {
  const bytes = new TextEncoder().encode("---\nname: guide\ndescription: Managed publishing.\n---\nRead this guide.\n");
  const digest = await sha256Hex(bytes);
  return {
    upload: { chunks: [{ digest, size: bytes.length, index: 0, data: toBase64(bytes) }] },
    publish: { files: await manifestOf([{ path: "SKILL.md", bytes }]) },
  };
}
const paths = { upload: "/api/skill-files", publish: "/api/skills/guide" };
function request(
  f: Awaited<ReturnType<typeof queryExecutionFixture>>,
  kind: keyof typeof paths,
  body: unknown,
  token = f.credential,
) {
  return nativeFetch(`/r/${f.repo}${paths[kind]}`, token, { method: "POST", body: JSON.stringify(body) });
}
async function rows(f: Awaited<ReturnType<typeof queryExecutionFixture>>) {
  return runInDurableObject(f.channel, (_object, state) => ({
    versions: state.storage.sql.exec("SELECT * FROM skill_versions").toArray(),
    entries: state.storage.sql.exec("SELECT * FROM skill_entries").toArray(),
    blobs: state.storage.sql.exec("SELECT * FROM skill_blobs").toArray(),
    chunks: state.storage.sql.exec("SELECT * FROM skill_chunks").toArray(),
  }));
}

describe("managed skill write HTTP handlers", () => {
  it("admits upload and publication with exact policy targets, consumes commit permits and preserves idempotence", async () => {
    const f = await queryExecutionFixture();
    const data = await bundle();
    const missing = await request(f, "publish", data.publish);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ ok: false, missing: [data.upload.chunks[0]?.digest] });
    for (const kind of ["upload", "publish"] as const) {
      expect(managedWriteRoute("POST", paths[kind])).toEqual({
        action: "channel.update.write",
        operation: kind === "upload" ? "skill-files.upload" : "skill.publish",
        targetId: kind === "upload" ? "skill-files" : "skills/guide",
      });
      const response = await request(f, kind, data[kind]);
      expect(response.status).toBe(kind === "upload" ? 200 : 201);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    expect((await request(f, "publish", data.publish)).status).toBe(200);
    expect((await rows(f)).versions).toHaveLength(1);
    await runInDurableObject(f.channel, (_object, state) => {
      expect(
        state.storage.sql.exec("SELECT id FROM managed_permits WHERE json_extract(body,'$.used')=1").toArray(),
      ).toHaveLength(3);
    });
  });

  for (const kind of ["upload", "publish"] as const)
    for (const denial of queryDenials) {
      it(`denies ${kind} for ${denial} before skill bytes or version side effects`, async () => {
        const f = await queryExecutionFixture();
        const data = await bundle();
        if (kind === "publish") expect((await request(f, "upload", data.upload)).status).toBe(200);
        const before = await rows(f);
        await denyB2(f, denial);
        const response = await request(f, kind, data[kind]);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
        expect(await rows(f)).toEqual(before);
      });
    }

  for (const kind of ["upload", "publish"] as const) {
    it(`denies librarian ${kind} at the synchronous commit`, async () => {
      const f = await queryExecutionFixture();
      const data = await bundle();
      if (kind === "publish") expect((await request(f, "upload", data.upload)).status).toBe(200);
      await runInDurableObject(f.channel, (_object, state) => {
        state.storage.sql.exec("UPDATE agents SET librarian='1' WHERE id=?", f.targetId);
      });
      const before = await rows(f);
      expect((await request(f, kind, data[kind])).status).toBe(404);
      expect(await rows(f)).toEqual(before);
    });

    for (const fault of ["generation", "expired_permit", "outage", "revoked"] as const) {
      it(`fences ${kind} on ${fault} after preparation without committing`, async () => {
        const f = await queryExecutionFixture();
        const data = await bundle();
        if (kind === "publish") expect((await request(f, "upload", data.upload)).status).toBe(200);
        const before = await rows(f);
        await runInDurableObject(f.channel, async (object) => {
          const originalEnv = (object as unknown as { env: Env }).env;
          const org = originalEnv.ORGANIZATION.getByName(f.organizationId);
          let calls = 0;
          Object.assign(object, {
            env: {
              ...originalEnv,
              ORGANIZATION: {
                getByName: () => ({
                  verifyExecution: (token: string) => org.verifyExecution(token),
                  authorizeChannelRead: (input: ChannelAuthorization) => org.authorizeChannelRead(input),
                  issueMutationPermit: async (input: ChannelAuthorization) => {
                    calls++;
                    if (calls === 2 && fault === "outage") throw new Error("private-authority-error");
                    const result = await org.issueMutationPermit(input);
                    if (calls === 2 && fault === "generation")
                      Object.assign(object, { binding: { ...object.bindingState(), generation: 2 } });
                    if (calls === 2 && fault === "expired_permit" && result.ok) result.value.expiresAt = Date.now();
                    if (calls === 2 && fault === "revoked") {
                      await org.mutateIdentity({
                        actor: f.actor,
                        key: "revoke-skill",
                        requestId: "revoke-skill",
                        expectedRevision: (await org.metadata(f.actor))?.policyRevision,
                        command: { kind: "execution.revoke", executionId: f.executionId },
                      });
                      await object.invalidateManagedPolicy(
                        f.workspaceId,
                        (await org.metadata(f.actor))?.policyRevision ?? 0,
                      );
                    }
                    return result;
                  },
                }),
              },
            },
          });
          try {
            const response = await object.managedRequest(
              new Request(`https://switchboard.test/r/${f.repo}${paths[kind]}`, {
                method: "POST",
                headers: { Authorization: `Bearer ${f.credential}` },
                body: JSON.stringify(data[kind]),
              }),
              f.repo,
            );
            expect(response.status).toBe(fault === "outage" ? 503 : 404);
            expect(await response.text()).not.toContain("private-authority-error");
          } finally {
            Object.assign(object, { env: originalEnv });
          }
        });
        expect(await rows(f)).toEqual(before);
      });
    }
  }

  it("retains publisher ownership without changing versions on refusal", async () => {
    const f = await queryExecutionFixture();
    const data = await bundle();
    expect((await request(f, "upload", data.upload)).status).toBe(200);
    expect((await request(f, "publish", data.publish)).status).toBe(201);
    await runInDurableObject(f.channel, (_object, state) => {
      state.storage.sql.exec("UPDATE skill_versions SET person='another-owner'");
    });
    const before = await rows(f);
    expect((await request(f, "publish", data.publish)).status).toBe(403);
    expect(await rows(f)).toEqual(before);
  });

  it("releases no publication metadata after result-time authority denial", async () => {
    const f = await queryExecutionFixture();
    const data = await bundle();
    expect((await request(f, "upload", data.upload)).status).toBe(200);
    await runInDurableObject(f.channel, async (object) => {
      const originalEnv = (object as unknown as { env: Env }).env;
      const org = originalEnv.ORGANIZATION.getByName(f.organizationId);
      Object.assign(object, {
        env: {
          ...originalEnv,
          ORGANIZATION: {
            getByName: () => ({
              verifyExecution: (token: string) => org.verifyExecution(token),
              issueMutationPermit: (input: ChannelAuthorization) => org.issueMutationPermit(input),
              authorizeChannelRead: async () => ({ ok: false, status: 403, reason: "revoked", policyRevision: 999 }),
            }),
          },
        },
      });
      try {
        const response = await object.managedRequest(
          new Request(`https://switchboard.test/r/${f.repo}${paths.publish}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${f.credential}` },
            body: JSON.stringify(data.publish),
          }),
          f.repo,
        );
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("skill");
      } finally {
        Object.assign(object, { env: originalEnv });
      }
    });
    expect((await rows(f)).versions).toHaveLength(1);
  });
  it("preserves synchronous unlinked upload and publication dispatch without authority or extra storage", () => {
    const channel = bareChannel(legacyBinding);
    const value = Promise.resolve({ ok: true as const, value: { complete: [] } });
    Object.assign(channel, { skills: { upload: () => value, publish: () => value } });
    expect(channel.uploadSkillFiles([])).toBe(value);
    expect(channel.publishSkill({ person: "alice" }, "guide", [])).toBe(value);
  });

  it("rejects publication ownership changes during the permit await with no version write", async () => {
    const f = await queryExecutionFixture();
    const data = await bundle();
    expect((await request(f, "upload", data.upload)).status).toBe(200);
    expect((await request(f, "publish", data.publish)).status).toBe(201);
    await runInDurableObject(f.channel, async (_object, state) => {
      const skills = new Skills(state.storage);
      const result = await skills.publish({ person: "alice" }, "guide", data.publish.files, async () => {
        state.storage.sql.exec("UPDATE skill_versions SET person='changed-owner'");
        return { commit: (write) => state.storage.transactionSync(write) };
      });
      expect(result).toMatchObject({ ok: false, status: 409, reason: "publication_changed" });
      expect(state.storage.sql.exec("SELECT version FROM skill_versions").toArray()).toEqual([{ version: 1 }]);
    });
  });
  for (const kind of ["upload", "publish"] as const) {
    it(`rejects replayed ${kind} receipts for a new request without a second skill mutation`, async () => {
      const f = await queryExecutionFixture();
      const data = await bundle();
      if (kind === "publish") expect((await request(f, "upload", data.upload)).status).toBe(200);
      await runInDurableObject(f.channel, async (object) => {
        const originalEnv = (object as unknown as { env: Env }).env;
        const org = originalEnv.ORGANIZATION.getByName(f.organizationId);
        let calls = 0;
        let saved: Awaited<ReturnType<typeof org.issueMutationPermit>> | undefined;
        Object.assign(object, {
          env: {
            ...originalEnv,
            ORGANIZATION: {
              getByName: () => ({
                verifyExecution: (token: string) => org.verifyExecution(token),
                authorizeChannelRead: (input: ChannelAuthorization) => org.authorizeChannelRead(input),
                issueMutationPermit: async (input: ChannelAuthorization) => {
                  if (saved) return saved;
                  const result = await org.issueMutationPermit(input);
                  if (++calls === 2) saved = result;
                  return result;
                },
              }),
            },
          },
        });
        const send = () =>
          object.managedRequest(
            new Request(`https://switchboard.test/r/${f.repo}${paths[kind]}`, {
              method: "POST",
              headers: { Authorization: `Bearer ${f.credential}` },
              body: JSON.stringify(data[kind]),
            }),
            f.repo,
          );
        try {
          expect((await send()).status).toBe(kind === "upload" ? 200 : 201);
          expect((await send()).status).toBe(404);
        } finally {
          Object.assign(object, { env: originalEnv });
        }
      });
      expect((await rows(f)).versions).toHaveLength(kind === "publish" ? 1 : 0);
      expect((await rows(f)).chunks).toHaveLength(1);
    });
  }
});
