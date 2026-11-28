import {
  cleanAbsolutePath,
  cleanModelField,
  cleanNickname,
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  MAX_BRIEF_LENGTH,
  MAX_MODEL_LENGTH,
} from "../../shared/src/index";
import { InvalidIntent } from "./registration-intents";

/** All ownership/provenance inputs are resolved by Organization, never from JSON.
 * Freeze default Host selection before calling this serializer. No credential
 * material participates in this correlation hash.
 */
export interface SpawnDescriptorScope {
  organizationId: string;
  workspaceId: string;
  channelId: string;
  generation: number;
  hostId: string;
  hostOwnerPersonId: string;
  enrollmentIntentId: string;
  enrollmentExecutionId: string;
  requesterPersonId: string;
  predecessorExecutionId: string | null;
}
export function canonicalSpawnDescriptor(scope: SpawnDescriptorScope, body: Record<string, unknown>): string {
  if (
    Object.keys(body).some(
      (key) =>
        ![
          "host",
          "targetPrincipalId",
          "cli",
          "cwd",
          "permissionMode",
          "nickname",
          "model",
          "brief",
          "from",
          "librarian",
        ].includes(key),
    ) ||
    body.host !== scope.hostId ||
    typeof body.targetPrincipalId !== "string" ||
    !body.targetPrincipalId ||
    body.targetPrincipalId.length > 256 ||
    body.cli !== "claude-code" ||
    (body.librarian !== undefined && body.librarian !== true) ||
    (body.from !== undefined &&
      (typeof body.from !== "string" || body.from.length > 256 || body.from.split("/").length !== 3)) ||
    Boolean(body.from) !== Boolean(scope.predecessorExecutionId)
  )
    throw new InvalidIntent();
  const cwd = cleanAbsolutePath(body.cwd);
  const nickname =
    body.nickname === undefined ? null : typeof body.nickname === "string" ? cleanNickname(body.nickname) : undefined;
  const model =
    body.model === undefined
      ? null
      : typeof body.model === "string"
        ? cleanModelField(body.model, MAX_MODEL_LENGTH)
        : undefined;
  const mode = body.permissionMode ?? (body.librarian ? "dontAsk" : DEFAULT_PERMISSION_MODE);
  if (
    !cwd ||
    nickname === undefined ||
    model === undefined ||
    (body.nickname !== undefined && !nickname) ||
    (body.model !== undefined && !model) ||
    !isPermissionMode(mode) ||
    (body.brief !== undefined && (typeof body.brief !== "string" || body.brief.length > MAX_BRIEF_LENGTH)) ||
    (body.librarian &&
      (mode !== "dontAsk" || body.from !== undefined || (body.brief !== undefined && body.brief !== "")))
  )
    throw new InvalidIntent();
  const descriptor = JSON.stringify([
    1,
    scope.organizationId,
    scope.workspaceId,
    scope.channelId,
    scope.generation,
    scope.hostId,
    scope.hostOwnerPersonId,
    scope.enrollmentIntentId,
    scope.enrollmentExecutionId,
    scope.requesterPersonId,
    body.targetPrincipalId,
    body.cli,
    cwd,
    mode,
    nickname,
    model,
    body.brief ?? null,
    body.from ?? null,
    scope.predecessorExecutionId,
    body.librarian === true,
    null,
    null,
  ]);
  if (new TextEncoder().encode(descriptor).length > 16 * 1024) throw new InvalidIntent();
  return descriptor;
}
export async function spawnFingerprint(descriptor: string): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(descriptor))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}
