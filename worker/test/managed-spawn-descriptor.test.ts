import { describe, expect, it } from "vitest";
import { InvalidIntent } from "../src/registration-intents";
import { canonicalSpawnDescriptor, type SpawnDescriptorScope, spawnFingerprint } from "../src/spawn-descriptor";

const scope: SpawnDescriptorScope = {
  organizationId: "org",
  workspaceId: "workspace",
  channelId: "channel",
  generation: 1,
  hostId: "alice/machine",
  hostOwnerPersonId: "owner",
  enrollmentIntentId: "intent",
  enrollmentExecutionId: "execution",
  requesterPersonId: "requester",
  predecessorExecutionId: null,
};
const body = {
  host: scope.hostId,
  targetPrincipalId: "principal",
  cli: "claude-code",
  cwd: "/repo/",
  brief: " exact brief ",
};
describe("canonical spawn request correlation", () => {
  it("normalizes cwd and explicit defaults while preserving exact brief bytes", async () => {
    const descriptor = canonicalSpawnDescriptor(scope, body);
    expect(canonicalSpawnDescriptor(scope, { ...body, cwd: "/repo", permissionMode: "default" })).toBe(descriptor);
    expect(JSON.parse(descriptor)).toContain(body.brief);
    expect(await spawnFingerprint(descriptor)).toMatch(/^[0-9a-f]{64}$/);
    expect(await spawnFingerprint(descriptor)).toBe(await spawnFingerprint(descriptor));
    for (const change of [
      { brief: "exact brief" },
      { model: "other" },
      { targetPrincipalId: "other" },
      { permissionMode: "dontAsk" },
      { nickname: "Other" },
    ])
      expect(await spawnFingerprint(canonicalSpawnDescriptor(scope, { ...body, ...change }))).not.toBe(
        await spawnFingerprint(descriptor),
      );
    for (const change of [
      { generation: 2 },
      { hostOwnerPersonId: "other" },
      { enrollmentIntentId: "other" },
      { enrollmentExecutionId: "other" },
      { requesterPersonId: "other" },
    ])
      expect(await spawnFingerprint(canonicalSpawnDescriptor({ ...scope, ...change }, body))).not.toBe(
        await spawnFingerprint(descriptor),
      );
  });
  it("rejects unknown, malformed and unpaired predecessor fields before serialization", () => {
    for (const change of [
      { cwd: "relative" },
      { targetPrincipalId: "" },
      { cli: "codex" },
      { host: "other/machine" },
      { permissionMode: "unknown" },
      { brief: "x".repeat(4001) },
      { librarian: true },
      { from: "alice/codex/previous" },
      { credential: "never-store" },
      { lead: "untrusted" },
    ])
      expect(() => canonicalSpawnDescriptor(scope, { ...body, ...change })).toThrow(InvalidIntent);
    expect(() => canonicalSpawnDescriptor({ ...scope, predecessorExecutionId: "previous-execution" }, body)).toThrow(
      InvalidIntent,
    );
  });
});
