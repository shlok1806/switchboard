import { DurableObject } from "cloudflare:workers";
import { MAX_HISTORY_PAGE, type PersonName } from "../../shared/src/index";
import type {
  AdminAuditRecord,
  AgentConstraints,
  AgentExecution,
  AgentGrant,
  AgentPrincipal,
  AuditView,
  BindingOperation,
  IdentityCommand,
  IdentityMutation,
  IdentityValue,
  MembershipInvitation,
  NativeMutation,
  NativeOrganization,
  NativeResult,
  NativeWorkspace,
  OrganizationCommand,
  OrganizationMembership,
  PersonActor,
  PolicyResource,
  VerifiedExecution,
  WorkspaceMembership,
} from "../../shared/src/m1";
import { channelRepo, sessionSecret } from "./auth";
import {
  credentialExpiry,
  equalDigest,
  parseCredential,
  prepareCredential,
  type StoredCredential,
  secretDigest,
  validConstraints,
} from "./executions";
import { connection, openKeys } from "./langfuse";
import { type LangfuseCommand, type ManagedLangfuseMetadata, OrganizationLangfuse } from "./managed-langfuse";
import { managedOutcome, OUTCOME_BATCH_SIZE, outcomeAuditId } from "./managed-outcomes";
import { MANAGED_RECORD_CAP } from "./managed-retention";
import { costsTool } from "./mcp/costs";
import {
  decide,
  type OwnerConsent,
  POLICY_ACTIONS,
  type PolicyContext,
  PRIVATE_ACTIONS,
  validPerson,
  workspaceParent,
} from "./policy";
import { PolicyInvalidations } from "./policy-invalidation";
import { acknowledgesPolicyInvalidation, POLICY_INVALIDATION_PATH } from "./policy-invalidation-protocol";
import { AuthorityUnavailable, authorityRequest, type MutationPermit, resourceKey } from "./policy-permits";
import { administrator, DELEGABLE_ACTIONS, effectiveActions, humanActions, managesPrincipal } from "./principals";
import { type HostEnrollment, RegistrationEnrollments } from "./registration-enrollments";
import { IntentConflict, InvalidIntent, registrationIntentRequest } from "./registration-intents";
import type { PreparedRegistration, RegistrationPreparation, RegistrationProof } from "./registration-protocol";
import {
  type RegistrationAcknowledgement,
  type RegistrationReservation,
  RegistrationReservations,
} from "./registration-reservations";
import { canonicalSpawnDescriptor, spawnFingerprint } from "./spawn-descriptor";
import { SPAWN_RESERVATION_TTL_MS, SpawnReservations, type StoredSpawnReservation } from "./spawn-reservations";
import { ANSWER_MS, type LeaseSubject, leaseSubject, STREAM_ACTION_DENIED, type StreamLease } from "./stream-lease";

const DAY = 86_400_000;
/** The verified writer of a stored Update, and for an agent the Agent ID that the Event names. */
export type UpdateAuthor =
  | { kind: "execution"; executionId: string; agentId: string }
  | { kind: "person"; personId: string };
/** A full page of Updates and its lookahead row, each by another author. */
export const MAX_UPDATE_AUTHORS = MAX_HISTORY_PAGE + 1;
/** The Events of one running agent that a check is about: those from `from` to `until`. */
export interface RunEvents {
  agentId: string;
  executionId: string;
  from: number;
  until: number;
}
/**
 * For an admitted agent, given by its position in the list: the part of its Events' range inside its
 * current run. `from` is after `until` when no part of the range is.
 */
export interface RunRange {
  position: number;
  from: number;
  until: number;
}
/** Whose run an answer is about. */
export interface TargetIdentity {
  principalId: string;
  executionId: string;
  ownerPersonId: string;
}
/** The most recipients one `authorizeStreamFlush` may ask for, and the most authors and the most runs. */
export const MAX_FLUSH_RECIPIENTS = 250;
export const MAX_FLUSH_FACTS = 1000;
/** What a live stream can carry, and every right its recipient needs for it, beside `channel.subscribe`. */
const STREAM_KINDS = {
  events: ["channel.history.read", "channel.update.read", "agent.view"],
  agents: ["agent.view"],
  tasks: ["task.read"],
} as const;
type StreamKinds = Record<keyof typeof STREAM_KINDS, boolean>;
export interface StreamFlush {
  resource: PolicyResource;
  generation: number;
  requestId: string;
  /** Each with the kinds it is asked for. Two may be the same subject: one reader with two tabs. */
  recipients: ({ subject: LeaseSubject } & StreamKinds)[];
  authors: UpdateAuthor[];
  runs: RunEvents[];
}
export interface StreamFlushAnswer {
  /** In the order of the question. `null` may be sent nothing, whatever its other rights. */
  recipients: (({ deadline: number } & StreamKinds) | null)[];
  /** The positions of the admitted authors. */
  authors: number[];
  /** The admitted runs. Each answer ends with its own grant, and with no other's. */
  runs: (RunRange & { deadline: number; target: TargetIdentity })[];
}
export interface ChannelAuthorization {
  actor: PersonActor | { token: string };
  action: string;
  resource: PolicyResource;
  generation: number;
  requestId: string;
  targetExecutionId?: string;
  /** Stored Event timestamp. An Event without a stamp must belong to the author's current execution. */
  eventAt?: number;
  /**
   * Who wrote some stored Updates, as their stamps say; only for `history.authors`. `all` refuses the
   * whole check when one of them is hidden.
   */
  authors?: { list: readonly UpdateAuthor[]; all: boolean };
  /**
   * Only for `history.author` and `history.runs`. `all` refuses the whole check unless every agent is
   * admitted and every range lies inside its agent's current run.
   */
  runs?: { list: readonly RunEvents[]; all: boolean };
  credentialExpiresAt?: number;
}
interface State {
  organization: NativeOrganization;
  members: Record<string, OrganizationMembership>;
  workspaces: Record<string, NativeWorkspace>;
  workspaceMembers: Record<string, Record<string, WorkspaceMembership>>;
  invitations: Record<string, MembershipInvitation>;
}
type MutationValue =
  | NativeOrganization
  | NativeWorkspace
  | OrganizationMembership
  | WorkspaceMembership
  | MembershipInvitation;
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
/**
 * 1 for a routine audit row, else 0: an allowed frame or heartbeat, its permit or its outcome.
 * These rows are many and say little, so they are kept for less time and listed apart (B4a-4a).
 * Everything else is a decision, anything unknown included: a denial, also of a frame, and every
 * change to a member, grant, credential or link. The indexes and the queries must use this very
 * text, or SQLite cannot match them.
 */
const ROUTINE_AUDIT = `COALESCE(json_extract(body, '$.decision')='allow'
  AND json_extract(body, '$.action')='channel.update.write'
  AND json_extract(body, '$.resource.operation') IN ('frame.hook','frame.proxy','agent.heartbeat'), 0)`;
/** Each kind of audit row: how to find it by time, and how long it is kept. Routine rows are cleaned first. */
const AUDIT_KINDS = {
  routine: { index: "audit_routine", where: `${ROUTINE_AUDIT}=1`, keptMs: 14 * DAY },
  decisions: { index: "audit_decisions", where: `${ROUTINE_AUDIT}=0`, keptMs: 90 * DAY },
} as const;
export const AUDIT_PAGE = 100;
/** Expired audit rows each permit or change removes. It adds at most 3, so cleanup outpaces growth. */
const AUDIT_CLEANUP = 100;
/** And how many more each alarm removes. */
const AUDIT_ALARM_CLEANUP = 1000;
export const AUDIT_VIEWS: readonly AuditView[] = ["all", "decisions", "routine"];
/** Where an audit page ends: the next one starts at the record just before it in time. */
export interface AuditPosition {
  timestamp: number;
  id: string;
}

function text(value: unknown, max = 200): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
/** `every` skips holes, so a caller that must refuse them passes a copy, which has none. */
function authorList(list: unknown, least: number, most: number): list is UpdateAuthor[] {
  return (
    Array.isArray(list) &&
    list.length >= least &&
    list.length <= most &&
    list.every((author: Partial<Record<string, unknown>> | null | undefined) =>
      author?.kind === "execution"
        ? text(author.executionId, 500) && text(author.agentId, 500)
        : author?.kind === "person" && text(author.personId, 500),
    )
  );
}
/** Names no agent twice. */
function runList(value: unknown, least: number, most: number): value is RunEvents[] {
  if (!Array.isArray(value)) return false;
  // A copy has no holes, which `every` would skip.
  const list: (Partial<Record<string, unknown>> | null | undefined)[] = [...value];
  return (
    list.length >= least &&
    list.length <= most &&
    list.every(
      (run) =>
        text(run?.agentId, 500) &&
        text(run?.executionId, 500) &&
        Number.isFinite(run?.from) &&
        Number.isFinite(run?.until) &&
        (run?.until as number) >= (run?.from as number),
    ) &&
    new Set(list.map((run) => run?.agentId)).size === list.length
  );
}
/** Whether this is the one check that may name authors, with a well-formed list of them. */
function validAuthors({ action, resource, authors }: ChannelAuthorization): boolean {
  return (
    action === "channel.update.read" &&
    resource?.operation === "history.authors" &&
    resource.targetId === "authors" &&
    typeof authors?.all === "boolean" &&
    authorList(authors.list, 1, MAX_UPDATE_AUTHORS)
  );
}
/** Whether this is a check that may name the Events of running agents, with a well-formed list of them. */
function validRuns({ action, resource, targetExecutionId, runs }: ChannelAuthorization): boolean {
  if (action !== "agent.view" || typeof runs?.all !== "boolean" || !runList(runs.list, 1, MAX_UPDATE_AUTHORS))
    return false;
  const { list } = runs;
  return resource?.operation === "history.runs"
    ? resource.targetId === "agents"
    : resource?.operation === "history.author" &&
        list.length === 1 &&
        list[0]?.agentId === resource.targetId &&
        list[0]?.executionId === targetExecutionId;
}
/** Whether this is a well-formed question about one flush, with nothing but the stream as its resource. */
function validFlush(input: StreamFlush): boolean {
  const { resource, recipients, authors } = input ?? {};
  return (
    text(input?.requestId, 200) &&
    !!resource &&
    typeof resource === "object" &&
    Object.keys(resource).sort().join() === "channel,id,kind,operation,organizationId,targetId" &&
    resource.kind === "workspace" &&
    resource.operation === "stream.flush" &&
    resource.targetId === "stream" &&
    [resource.organizationId, resource.id, resource.channel].every((value) => text(value, 500)) &&
    Array.isArray(recipients) &&
    recipients.length >= 1 &&
    recipients.length <= MAX_FLUSH_RECIPIENTS &&
    // Copies have no holes, which `every` would skip.
    [...recipients].every(
      (recipient) =>
        leaseSubject(recipient?.subject) &&
        typeof recipient.events === "boolean" &&
        typeof recipient.agents === "boolean" &&
        typeof recipient.tasks === "boolean",
    ) &&
    Array.isArray(authors) &&
    authorList([...authors], 0, MAX_FLUSH_FACTS) &&
    runList(input.runs, 0, MAX_FLUSH_FACTS)
  );
}
function orgRole(value: unknown) {
  return value === "owner" || value === "admin" || value === "member";
}
function workspaceRole(value: unknown) {
  return value === "manager" || value === "contributor" || value === "viewer";
}

/** Internal RPC aggregate. HTTP must resolve identity before invoking these methods. */
export class Organization extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS aggregate (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS creation (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS replay (scope TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, body TEXT NOT NULL, bucket TEXT UNIQUE, count INTEGER NOT NULL DEFAULT 1, last_timestamp INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS binding_operations (id TEXT PRIMARY KEY, scope TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS binding_reservations (workspace TEXT PRIMARY KEY, repo TEXT UNIQUE NOT NULL, operation TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS principals (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, body TEXT NOT NULL, constraints_body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_policy (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS execution_credentials (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS redemption_codes (digest TEXT PRIMARY KEY, body TEXT NOT NULL, retain_until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_consents (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mutation_permits (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS directory_outbox (person TEXT PRIMARY KEY, generation TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS audit_request_decision ON audit(json_extract(body, '$.requestId'), json_extract(body, '$.reason'), json_extract(body, '$.policyRevision'));
      CREATE INDEX IF NOT EXISTS audit_by_time ON audit(timestamp, id);
      CREATE INDEX IF NOT EXISTS ${AUDIT_KINDS.routine.index} ON audit(timestamp, id) WHERE ${AUDIT_KINDS.routine.where};
      CREATE INDEX IF NOT EXISTS ${AUDIT_KINDS.decisions.index} ON audit(timestamp, id) WHERE ${AUDIT_KINDS.decisions.where};`);
  }
  private load(): State | undefined {
    const row = this.ctx.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").toArray()[0];
    return row ? (JSON.parse(row.body) as State) : undefined;
  }
  private save(state: State) {
    // Any authority change cancels every outstanding authorization from older revisions.
    this.ctx.storage.sql.exec("DELETE FROM mutation_permits WHERE revision<>?", state.organization.policyRevision);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO aggregate VALUES(1, ?)", JSON.stringify(state));
    const revision = state.organization.policyRevision;
    const linked = Object.values(state.workspaces).flatMap((workspace) =>
      workspace.channel ? [{ id: workspace.id, channel: workspace.channel }] : [],
    );
    if (linked.length) {
      const outbox = new PolicyInvalidations(this.ctx.storage.sql);
      for (const workspace of linked) outbox.enqueue(workspace.id, workspace.channel, revision);
      const deadline = Date.now() + 2000;
      // Enqueue is part of the authority transaction; delivery starts after commit.
      this.ctx.waitUntil(Promise.resolve().then(() => this.deliverPolicyInvalidations(deadline)));
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 1000));
    }
  }
  private async deliverPolicyInvalidations(deadline: number) {
    await new PolicyInvalidations(this.ctx.storage.sql).deliver(async (row, signal) => {
      const response = await this.env.CHANNEL.getByName(row.channel).fetch(
        new Request(`https://channel${POLICY_INVALIDATION_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(row),
          signal,
        }),
      );
      if (!response.ok || !acknowledgesPolicyInvalidation(await response.json(), row)) throw new AuthorityUnavailable();
    }, deadline);
  }

  /** Directory reserves a random org id before calling; repeat initialization never mutates it. */
  initialize(id: string, name: string, actor: PersonActor, requestId: string): NativeResult<NativeOrganization> {
    if (!validPerson(actor) || !text(name) || !this.env.ORGANIZATION.idFromName(id).equals(this.ctx.id))
      return { ok: false, status: 400, reason: "invalid_creation", policyRevision: 0 };
    return this.ctx.storage.transactionSync(() => {
      const old = this.load();
      if (old)
        return old.members[actor.personId]?.role === "owner" && old.members[actor.personId]?.status === "active"
          ? (JSON.parse(
              this.ctx.storage.sql.exec<{ body: string }>("SELECT body FROM creation WHERE id=1").one().body,
            ) as NativeResult<NativeOrganization>)
          : { ok: false, status: 403, reason: "creation_conflict", policyRevision: 0 };
      const now = Date.now();
      const organization: NativeOrganization = { id, name, status: "active", createdAt: now, policyRevision: 1 };
      this.save({
        organization,
        members: {
          [actor.personId]: {
            personId: actor.personId,
            role: "owner",
            status: "active",
            grantedBy: actor.personId,
            grantedAt: now,
          },
        },
        workspaces: {},
        workspaceMembers: {},
        invitations: {},
      });
      this.ctx.storage.sql.exec(
        "INSERT INTO creation VALUES(1,?)",
        JSON.stringify({ ok: true, value: organization, policyRevision: 1 }),
      );
      this.enqueue(actor.personId);
      this.audit(
        actor,
        "organization.create",
        { kind: "organization", organizationId: id, id },
        true,
        "created",
        1,
        requestId,
      );
      return { ok: true, value: organization, policyRevision: 1 };
    });
  }
  private identityRow<T>(table: string, id: string): T | undefined {
    const row = this.ctx.storage.sql.exec<{ body: string }>(`SELECT body FROM ${table} WHERE id=?`, id).toArray()[0];
    return row ? (JSON.parse(row.body) as T) : undefined;
  }
  private identityWrite(table: string, id: string, value: unknown) {
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO ${table} VALUES(?,?)`, id, JSON.stringify(value));
  }
  private identityCeiling(id: string): string[] {
    return this.identityRow<string[]>("identity_policy", id) ?? [];
  }
  private grantFor(principal: string, workspace: string) {
    return this.identityRow<AgentGrant>("grants", canonical([principal, workspace]));
  }
  async mutateIdentity(input: IdentityMutation): Promise<NativeResult<IdentityValue>> {
    const initial = this.load();
    if (!initial) return { ok: false, status: 404, reason: "not_found", policyRevision: 0 };
    const c = input.command;
    const prepared =
      c.kind === "execution.start" || c.kind === "execution.rotate" || c.kind === "execution.redeem"
        ? await prepareCredential(initial.organization.id)
        : undefined;
    const code =
      c.kind === "execution.start" && c.mode === "redemption" ? crypto.randomUUID() + crypto.randomUUID() : undefined;
    const codeDigest =
      code || c.kind === "execution.redeem"
        ? Array.from(await secretDigest(code ?? (c.kind === "execution.redeem" ? c.code : "")), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("")
        : undefined;
    const fingerprint =
      input.requestFingerprint ??
      Array.from(await secretDigest(canonical([c, input.expectedRevision])), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
    return this.ctx.storage.transactionSync(() => {
      this.cleanup();
      const state = this.load();
      if (!state) return { ok: false, status: 404, reason: "not_found", policyRevision: 0 };
      const now = Date.now(),
        revision = state.organization.policyRevision;
      const actor = input.actor;
      const execution = "executionId" in c ? this.identityRow<AgentExecution>("executions", c.executionId) : undefined;
      const principalId = "principalId" in c ? c.principalId : execution?.principalId;
      const principal = principalId ? this.identityRow<AgentPrincipal>("principals", principalId) : undefined;
      const workspaceId = "workspaceId" in c ? c.workspaceId : execution?.workspaceId;
      const resource: PolicyResource = {
        kind: workspaceId ? "workspace" : "organization",
        organizationId: state.organization.id,
        id: workspaceId ?? state.organization.id,
      };
      const refuse = (reason: string, status: 400 | 403 | 409 | 410 = 403): NativeResult<IdentityValue> => {
        this.audit(
          actor,
          c.kind,
          resource,
          false,
          reason,
          revision,
          text(input.requestId, 100) ? input.requestId : "invalid",
        );
        return { ok: false, status, reason, policyRevision: revision };
      };
      if (!validPerson(actor) || !text(input.key, 128) || !text(input.requestId, 100))
        return refuse("invalid_request", 400);
      let redemption:
        | {
            personId: string;
            executionId: string;
            expiresAt: number;
            used: boolean;
            generation: number;
            lifetimeMs?: number;
          }
        | undefined;
      if (c.kind === "execution.redeem") {
        const row = this.ctx.storage.sql
          .exec<{ body: string }>("SELECT body FROM redemption_codes WHERE digest=?", codeDigest ?? "")
          .toArray()[0];
        redemption = row ? JSON.parse(row.body) : undefined;
        if (!redemption || redemption.personId !== actor.personId || redemption.executionId !== c.executionId)
          return refuse("CODE_INVALID", 400);
        if (redemption.used) return refuse("CODE_USED", 409);
        if (redemption.expiresAt <= now) return refuse("CODE_EXPIRED", 410);
        if (execution?.credentialGeneration !== redemption.generation) return refuse("CODE_INVALID", 400);
      }
      if (state.members[actor.personId]?.status !== "active") return refuse("action_denied");
      if (
        workspaceId &&
        (workspaceParent(workspaceId) !== state.organization.id || state.workspaces[workspaceId]?.status !== "active")
      )
        return refuse("resource_denied");
      if (
        ("principalId" in c || "executionId" in c) &&
        (!principal || principal.organizationId !== state.organization.id)
      )
        return refuse("resource_denied");
      if ("executionId" in c && !execution) return refuse("resource_denied");
      const admin = administrator(state, actor.personId);
      const actions = workspaceId ? humanActions(state, actor.personId, workspaceId) : [];
      const permits = (action: string) =>
        decide(actor, action, resource, this.context(state, actor, workspaceId, false, true)).decision === "allow";
      if (principal && !managesPrincipal(state, actor.personId, principal)) return refuse("sponsor_authority_required");
      if (c.kind === "principal.create") {
        if (
          !text(c.displayName) ||
          !Array.isArray(c.capabilities) ||
          c.capabilities.length > 32 ||
          !c.capabilities.every((v) => text(v, 100))
        )
          return refuse("invalid_principal", 400);
        if (
          !c.sponsor ||
          (c.sponsor.kind === "organization"
            ? !admin || c.sponsor.id !== state.organization.id
            : c.sponsor.kind !== "person" || c.sponsor.id !== actor.personId)
        )
          return refuse("sponsor_denied");
        if (
          !admin &&
          !Object.keys(state.workspaces).some((w) => humanActions(state, actor.personId, w).includes("agent.register"))
        )
          return refuse("action_denied");
      } else if (c.kind === "identity.policy") {
        if (!admin || !Array.isArray(c.actions) || !c.actions.every((a) => DELEGABLE_ACTIONS.includes(a)))
          return refuse("policy_denied");
      } else if (c.kind === "grant.put" || c.kind === "grant.revoke") {
        if (!permits("agent.grant.manage")) return refuse("action_denied");
      } else if (c.kind === "execution.start" || c.kind === "execution.rotate" || c.kind === "execution.redeem") {
        if (!permits("agent.execution.start") || principal?.status !== "active") return refuse("start_denied");
      } else if (c.kind === "execution.revoke") {
        if (!permits("agent.execution.revoke")) return refuse("action_denied");
      } else if (c.kind !== "principal.update") return refuse("unknown_command", 400);
      const scope = canonical(["identity", actor.personId, input.key]);
      const replay = this.ctx.storage.sql
        .exec<{ fingerprint: string; result: string }>(
          "SELECT fingerprint,result FROM replay WHERE scope=? AND expires>?",
          scope,
          now,
        )
        .toArray()[0];
      if (replay)
        return replay.fingerprint === fingerprint
          ? (JSON.parse(replay.result) as NativeResult<IdentityValue>)
          : refuse("idempotency_conflict", 409);
      if (
        c.kind !== "principal.create" &&
        c.kind !== "execution.start" &&
        c.kind !== "execution.redeem" &&
        input.expectedRevision === undefined
      )
        return refuse("revision_required", 409);
      if (input.expectedRevision !== undefined && input.expectedRevision !== revision)
        return refuse("stale_revision", 409);
      const value: IdentityValue = {};
      if (c.kind === "principal.create") {
        const p: AgentPrincipal = {
          id: `${state.organization.id}:${crypto.randomUUID()}`,
          organizationId: state.organization.id,
          sponsor: c.sponsor,
          displayName: c.displayName,
          capabilities: c.capabilities,
          status: "active",
          createdBy: actor.personId,
          createdAt: now,
        };
        this.identityWrite("principals", p.id, p);
        value.principal = p;
      } else if (c.kind === "principal.update" && principal) {
        c.displayName ??= principal.displayName;
        c.status ??= principal.status;
        if (
          !text(c.displayName) ||
          !["active", "disabled", "revoked"].includes(c.status) ||
          principal.status === "revoked"
        )
          return refuse("invalid_principal", 400);
        principal.displayName = c.displayName;
        principal.status = c.status;
        this.identityWrite("principals", principal.id, principal);
        value.principal = principal;
      } else if (c.kind === "identity.policy") {
        this.identityWrite("identity_policy", workspaceId ?? state.organization.id, [...new Set(c.actions)]);
      } else if (c.kind === "grant.revoke" && principal && workspaceId) {
        this.ctx.storage.sql.exec("DELETE FROM grants WHERE id=?", canonical([principal.id, workspaceId]));
      } else if (c.kind === "grant.put" && principal && workspaceId) {
        if (
          !Array.isArray(c.actions) ||
          c.actions.length > 32 ||
          !validConstraints(c.constraints) ||
          !Number.isSafeInteger(c.expiresAt) ||
          c.expiresAt <= now
        )
          return refuse("invalid_grant", 400);
        const grant: AgentGrant = {
          principalId: principal.id,
          workspaceId,
          actions: [...new Set(c.actions)],
          constraints: c.constraints,
          grantedBy: actor.personId,
          expiresAt: c.expiresAt,
          policyRevision: revision + 1,
        };
        const allowed = effectiveActions(
          state,
          principal,
          { ...grant, constraints: {} },
          this.identityCeiling(state.organization.id),
          this.identityCeiling(workspaceId),
          now,
        );
        if (
          grant.actions.some((a) => !allowed.includes(a) || !actions.includes(a)) ||
          c.constraints.actions?.some((a) => !grant.actions.includes(a))
        )
          return refuse("delegation_denied");
        this.identityWrite("grants", canonical([principal.id, workspaceId]), grant);
        value.grant = grant;
      } else if (
        (c.kind === "execution.start" || c.kind === "execution.rotate" || c.kind === "execution.redeem") &&
        principal &&
        workspaceId &&
        prepared
      ) {
        const grant = this.grantFor(principal.id, workspaceId);
        const constraints =
          c.kind === "execution.start"
            ? (c.constraints ?? {})
            : (JSON.parse(
                this.ctx.storage.sql
                  .exec<{ constraints_body: string }>(
                    "SELECT constraints_body FROM executions WHERE id=?",
                    execution?.id ?? "",
                  )
                  .one().constraints_body,
              ) as AgentConstraints);
        const expiresAt = grant
          ? credentialExpiry(
              now,
              c.kind === "execution.redeem" ? redemption?.lifetimeMs : c.lifetimeMs,
              grant.expiresAt,
            )
          : null;
        if (
          !grant ||
          !expiresAt ||
          !validConstraints(constraints) ||
          !effectiveActions(
            state,
            principal,
            grant,
            this.identityCeiling(state.organization.id),
            this.identityCeiling(workspaceId),
            now,
            undefined,
            constraints,
          ).length
        )
          return refuse("grant_or_lifetime_denied", 400);
        if (c.kind === "execution.start" && !text(c.cli, 80)) return refuse("invalid_cli", 400);
        // Activated prepared identities cannot obtain credentials through the
        // ordinary rotate/redeem path before registration completion. IDs and
        // lifecycle activation alone are not usable registration authority.
        if (
          execution &&
          this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='registration_reservations'").toArray()
            .length &&
          this.ctx.storage.sql
            .exec(
              "SELECT id FROM registration_reservations WHERE json_extract(payload,'$.executionId')=? AND state!='completed' LIMIT 1",
              execution.id,
            )
            .toArray().length
        )
          return refuse("registration_incomplete", 409);
        if (
          execution &&
          (execution.status !== "active" ||
            (c.kind !== "execution.rotate" && c.kind !== "execution.redeem") ||
            (c.kind === "execution.rotate" && c.expectedGeneration !== execution.credentialGeneration))
        )
          return refuse("stale_generation", 409);
        const e: AgentExecution = execution ?? {
          id: `${state.organization.id}:${crypto.randomUUID()}`,
          principalId: principal.id,
          workspaceId,
          ownerPersonId: actor.personId,
          cli: c.kind === "execution.start" ? c.cli : "",
          startedAt: now,
          lastSeen: now,
          status: "active",
          credentialGeneration: 0,
        };
        if (c.kind === "execution.start" && c.registration) {
          if (
            state.workspaces[workspaceId]?.channel !== c.registration.channel ||
            !c.registration.agentId ||
            !c.registration.sessionId
          )
            return refuse("registration_denied");
          e.legacyAgentId = c.registration.agentId;
          e.sessionReference = c.registration.sessionId;
          e.legacyChannel = c.registration.channel;
        }
        e.credentialGeneration++;
        const credential: StoredCredential = {
          id: prepared.id,
          executionId: e.id,
          principalId: principal.id,
          workspaceId,
          generation: e.credentialGeneration,
          expiresAt,
          digest: prepared.digest,
        };
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO executions VALUES(?,?,?)",
          e.id,
          JSON.stringify(e),
          JSON.stringify(constraints),
        );
        if (code && codeDigest) {
          this.ctx.storage.sql.exec(
            "INSERT INTO redemption_codes VALUES(?,?,?)",
            codeDigest,
            JSON.stringify({
              personId: actor.personId,
              executionId: e.id,
              expiresAt: now + 60_000,
              used: false,
              generation: e.credentialGeneration,
              lifetimeMs: c.kind === "execution.start" ? c.lifetimeMs : undefined,
            }),
            now + 60_000 + DAY,
          );
          value.code = code;
        } else {
          this.identityWrite("execution_credentials", credential.id, credential);
          if (redemption && codeDigest)
            this.ctx.storage.sql.exec(
              "UPDATE redemption_codes SET body=?,retain_until=? WHERE digest=?",
              JSON.stringify({ ...redemption, used: true }),
              now + DAY,
              codeDigest,
            );
        }
        const { digest: _digest, ...metadata } = credential;
        value.execution = e;
        if (!code) value.credential = metadata;
        if (!code) value.secret = prepared.token;
      } else if (c.kind === "execution.revoke" && execution) {
        this.invalidateHostEnrollment(execution.id);
        execution.status = "revoked";
        execution.endedAt = now;
        this.ctx.storage.sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(execution), execution.id);
        value.execution = execution;
      } else return refuse("invalid_command", 400);
      state.organization.policyRevision++;
      this.save(state);
      this.audit(
        actor,
        c.kind,
        resource,
        true,
        "identity_committed",
        state.organization.policyRevision,
        input.requestId,
        undefined,
        value.execution
          ? { kind: "execution", id: value.execution.id }
          : value.principal
            ? { kind: "principal", id: value.principal.id }
            : principal
              ? { kind: "principal", id: principal.id }
              : undefined,
      );
      const { secret: _secret, code: _code, ...metadata } = value;
      const result: NativeResult<IdentityValue> = {
        ok: true,
        value: metadata,
        policyRevision: state.organization.policyRevision,
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO replay VALUES(?,?,?,?)",
        scope,
        fingerprint,
        JSON.stringify(result),
        now + DAY,
      );
      return { ...result, value };
    });
  }
  identityCatalog(actor: PersonActor, after = "") {
    const state = this.load();
    if (!state || !validPerson(actor) || state.members[actor.personId]?.status !== "active") return null;
    const resource: PolicyResource = {
      kind: "organization",
      organizationId: state.organization.id,
      id: state.organization.id,
    };
    const context = this.context(state, actor, undefined, true, true);
    const admin = decide(actor, "agent.view", resource, context).decision === "allow";
    const own =
      decide(actor, "agent.view", { ...resource, ownerPersonId: actor.personId }, context).decision === "allow";
    const visibleWorkspaces = Object.keys(state.workspaces).filter(
      (workspaceId) =>
        decide(
          actor,
          "agent.view",
          { kind: "workspace", organizationId: state.organization.id, id: workspaceId },
          { ...this.context(state, actor, workspaceId, false, true), managedPolicy: true },
        ).decision === "allow",
    );
    // Filter and keyset LIMIT in SQL: never load the entire principal catalog before pagination.
    const items = this.ctx.storage.sql
      .exec<{ body: string }>(
        `SELECT body FROM principals WHERE id>? AND (
        ?=1 OR (?=1 AND json_extract(body, '$.sponsor.kind')='person' AND json_extract(body, '$.sponsor.id')=?) OR
        EXISTS(SELECT 1 FROM grants WHERE json_extract(grants.body, '$.principalId')=principals.id AND
          json_extract(grants.body, '$.workspaceId') IN (SELECT value FROM json_each(?)))
      ) ORDER BY id LIMIT 101`,
        after,
        admin ? 1 : 0,
        own ? 1 : 0,
        actor.personId,
        JSON.stringify(visibleWorkspaces),
      )
      .toArray()
      .map((row) => JSON.parse(row.body) as AgentPrincipal);
    return {
      items: items.slice(0, 100),
      next: items.length > 100 ? items[99]?.id : null,
      policyRevision: state.organization.policyRevision,
    };
  }
  /**
   * P4 permissions-visible roster for one Workspace. Read-only; every permission shown is
   * computed here with the same functions `decide()` and `mutateIdentity` use, never by the
   * client. People are listed only to a caller allowed `workspace.member.manage`; agents only
   * to a caller with `agent.view` there or who manages them. `grantable` is exactly what
   * `grant.put` would accept from this caller (DD: Bob cannot grant what Bob lacks).
   */
  workspaceRoster(actor: PersonActor, workspaceId: string) {
    const state = this.load();
    if (!state || !validPerson(actor) || !this.workspace(actor, workspaceId, true)) return null;
    const workspace = state.workspaces[workspaceId];
    if (!workspace) return null;
    const now = Date.now();
    const resource: PolicyResource = { kind: "workspace", organizationId: state.organization.id, id: workspaceId };
    const yours = humanActions(state, actor.personId, workspaceId);
    const organizationCeiling = this.identityCeiling(state.organization.id);
    const workspaceCeiling = this.identityCeiling(workspaceId);
    const seesPeople =
      decide(actor, "workspace.member.manage", resource, this.context(state, actor, workspaceId)).decision === "allow";
    const people = seesPeople
      ? Object.values(state.workspaceMembers[workspaceId] ?? {})
          .sort((a, b) => a.personId.localeCompare(b.personId))
          .slice(0, 200)
          .map((m) => ({
            personId: m.personId,
            role: m.role,
            status: m.status,
            reason: m.reason,
            grantedAt: m.grantedAt,
            organizationRole: state.members[m.personId]?.role ?? null,
            organizationStatus: state.members[m.personId]?.status ?? null,
            actions: humanActions(state, m.personId, workspaceId),
          }))
      : null;
    // Agents, grants and runs here are Workspace data: seen only as identityCatalog sees them, by
    // decide agent.view in this Workspace, or by managing the agent as a member of it. An
    // Organization administrator outside the Workspace manages every agent but sees none here.
    const seesAgents =
      decide(actor, "agent.view", resource, {
        ...this.context(state, actor, workspaceId, false, true),
        managedPolicy: true,
      }).decision === "allow";
    const member = yours.length > 0;
    const principals = this.ctx.storage.sql
      .exec<{ body: string }>("SELECT body FROM principals ORDER BY id")
      .toArray()
      .map((row) => JSON.parse(row.body) as AgentPrincipal);
    // This Workspace's runs, newest first; an Organization's older runs never crowd them out.
    const executions = this.ctx.storage.sql
      .exec<{ body: string }>(
        "SELECT body FROM executions WHERE json_extract(body,'$.workspaceId')=? ORDER BY json_extract(body,'$.startedAt') DESC LIMIT 2000",
        workspaceId,
      )
      .toArray()
      .map((row) => JSON.parse(row.body) as AgentExecution)
      // The roster shows a run, not the CLI session or legacy Channel identity behind it.
      .map(({ sessionReference: _s, legacyAgentId: _a, legacyChannel: _c, ...run }) => run);
    // The same gates `mutateIdentity` applies to grant and execution commands.
    const permits = (action: string) =>
      decide(actor, action, resource, this.context(state, actor, workspaceId, false, true)).decision === "allow";
    const grantAuthority = permits("agent.grant.manage");
    const revokeAuthority = permits("agent.execution.revoke");
    const agents = principals
      .map((principal) => ({ principal, grant: this.grantFor(principal.id, workspaceId) ?? null }))
      .filter(
        ({ principal, grant }) =>
          (seesAgents && grant !== null) || (member && managesPrincipal(state, actor.personId, principal)),
      )
      .map(({ principal, grant }) => {
        const manages = managesPrincipal(state, actor.personId, principal);
        // grant.put accepts an action when effectiveActions allows it and the caller holds it.
        const grantable =
          manages && grantAuthority && principal.status === "active"
            ? effectiveActions(
                state,
                principal,
                {
                  principalId: principal.id,
                  workspaceId,
                  actions: DELEGABLE_ACTIONS,
                  constraints: {},
                  grantedBy: actor.personId,
                  expiresAt: now + 1,
                  policyRevision: state.organization.policyRevision,
                },
                organizationCeiling,
                workspaceCeiling,
                now,
              ).filter((a) => yours.includes(a))
            : null;
        return {
          principal,
          manages,
          grant,
          effective: grant ? effectiveActions(state, principal, grant, organizationCeiling, workspaceCeiling, now) : [],
          grantable,
          /** grant.revoke and execution.revoke, as the mutation path would decide them. */
          may: { revokeGrant: manages && grantAuthority, revokeExecutions: manages && revokeAuthority },
          executions: executions
            .filter((e) => e.principalId === principal.id)
            .filter((e) => seesAgents || (member && manages) || e.ownerPersonId === actor.personId)
            .sort((a, b) => b.startedAt - a.startedAt)
            .slice(0, 50),
        };
      });
    return {
      workspace,
      policyRevision: state.organization.policyRevision,
      you: {
        personId: actor.personId,
        organizationRole: state.members[actor.personId]?.role ?? null,
        actions: yours,
      },
      ceilings: { organization: organizationCeiling, workspace: workspaceCeiling },
      people,
      agents: seesAgents || agents.length > 0 ? agents : null,
    };
  }

  /** P4: pending (unaccepted, unexpired) invitations, to a caller allowed organization.member.manage. */
  invitationCatalog(actor: PersonActor) {
    const state = this.load();
    if (!state || !validPerson(actor) || !this.metadata(actor)) return null;
    const resource: PolicyResource = {
      kind: "organization",
      organizationId: state.organization.id,
      id: state.organization.id,
    };
    if (decide(actor, "organization.member.manage", resource, this.context(state, actor)).decision !== "allow")
      return null;
    const now = Date.now();
    return {
      items: Object.values(state.invitations)
        .filter((i) => !i.acceptedAt && i.expiresAt > now)
        .sort((a, b) => a.expiresAt - b.expiresAt)
        .slice(0, 200),
      policyRevision: state.organization.policyRevision,
    };
  }

  identityGrant(actor: PersonActor, workspaceId: string, principalId: string) {
    const state = this.load();
    const p = this.identityRow<AgentPrincipal>("principals", principalId);
    if (
      !state ||
      !validPerson(actor) ||
      !p ||
      !managesPrincipal(state, actor.personId, p) ||
      !humanActions(state, actor.personId, workspaceId).includes("agent.grant.manage") ||
      decide(
        actor,
        "agent.grant.manage",
        { kind: "workspace", organizationId: state.organization.id, id: workspaceId },
        this.context(state, actor, workspaceId, false, true),
      ).decision !== "allow"
    )
      return null;
    return this.grantFor(principalId, workspaceId) ?? null;
  }
  async auditExecutionDenial(token: string, requestId: string, action: IdentityCommand["kind"]) {
    const actor = await this.verifyExecution(token);
    if (!actor || !text(requestId, 100)) return;
    this.ctx.storage.transactionSync(() => {
      const state = this.load();
      if (state)
        this.audit(
          actor,
          action,
          { kind: "workspace", organizationId: state.organization.id, id: actor.workspaceId },
          false,
          "human_required",
          state.organization.policyRevision,
          requestId,
        );
    });
  }
  async executionPrincipal(token: string) {
    const actor = await this.verifyExecution(token);
    if (!actor) return null;
    const state = this.load();
    const execution = this.identityRow<AgentExecution>("executions", actor.executionId);
    const principal = this.identityRow<AgentPrincipal>("principals", actor.principalId);
    const grant = this.grantFor(actor.principalId, actor.workspaceId);
    const parsed = parseCredential(token);
    const credential = parsed ? this.identityRow<StoredCredential>("execution_credentials", parsed.credentialId) : null;
    const row = this.ctx.storage.sql
      .exec<{ constraints_body: string }>("SELECT constraints_body FROM executions WHERE id=?", actor.executionId)
      .toArray()[0];
    if (!state || !execution || !principal || !grant || !credential || !row) return null;
    const context: PolicyContext = {
      available: true,
      organizationId: state.organization.id,
      policyRevision: state.organization.policyRevision,
      workspaceActive: state.workspaces[actor.workspaceId]?.status === "active",
      managedPolicy: true,
      verifiedExecution: actor,
      executionAuthority: {
        state,
        execution,
        principal,
        grant,
        credentialExpiresAt: credential.expiresAt,
        organizationCeiling: this.identityCeiling(state.organization.id),
        workspacePolicy: this.identityCeiling(actor.workspaceId),
        constraints: JSON.parse(row.constraints_body) as AgentConstraints,
      },
    };
    return decide(
      actor,
      "agent.view",
      { kind: "workspace", organizationId: state.organization.id, id: actor.workspaceId },
      context,
    ).decision === "allow"
      ? principal
      : null;
  }
  touchRegisteredExecution(executionId: string, agentId: string): void {
    this.ctx.storage.transactionSync(() => {
      const execution = this.identityRow<AgentExecution>("executions", executionId);
      if (!execution || execution.legacyAgentId !== agentId || execution.status !== "active") return;
      execution.lastSeen = Date.now();
      this.ctx.storage.sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(execution), executionId);
    });
  }

  registeredExecutionOwnedBy(executionId: string, personId: string): boolean {
    return this.identityRow<AgentExecution>("executions", executionId)?.ownerPersonId === personId;
  }

  /** Internal Channel lifecycle notification, never exposed as a credential endpoint. */
  endRegisteredExecution(executionId: string, agentId: string): boolean {
    try {
      this.ctx.storage.transactionSync(() => {
        const state = this.load();
        const execution = this.identityRow<AgentExecution>("executions", executionId);
        if (
          !state ||
          !execution ||
          execution.legacyAgentId !== agentId ||
          !execution.legacyChannel ||
          execution.status !== "active"
        )
          return;
        this.invalidateHostEnrollment(executionId);
        execution.status = "ended";
        execution.endedAt = Date.now();
        execution.credentialGeneration++;
        this.ctx.storage.sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(execution), executionId);
        state.organization.policyRevision++;
        this.save(state);
        this.audit(
          { kind: "execution", principalId: execution.principalId, executionId, workspaceId: execution.workspaceId },
          "execution.end",
          { kind: "workspace", organizationId: state.organization.id, id: execution.workspaceId },
          true,
          "session_gone",
          state.organization.policyRevision,
          crypto.randomUUID(),
          undefined,
          { kind: "execution", id: executionId },
        );
      });
      return true;
    } catch {
      return false;
    }
  }

  async verifyExecution(token: string): Promise<VerifiedExecution | null> {
    const parsed = parseCredential(token);
    if (!parsed) return null;
    const digest = await secretDigest(parsed.secret);
    const hint = this.identityRow<StoredCredential>("execution_credentials", parsed.credentialId);
    if (!hint || !equalDigest(digest, new Uint8Array(hint.digest)) || hint.expiresAt <= Date.now()) return null;
    return this.#verifyCredentialReference(parsed.organizationId, parsed.credentialId, hint.generation, digest);
  }

  /**
   * Every check verifyExecution makes after the secret: the credential row, its generation
   * against the execution's current one, expiry, the execution, principal and grant, a linked
   * legacy association, and nonempty effective actions. `digest` is given when the secret was
   * just presented; a stream lease renewal passes none, having proven it at admission, and is
   * bound instead to the exact credential generation that authenticated the stream.
   */
  async #verifyCredentialReference(
    organizationId: string,
    credentialId: string,
    generation: number,
    digest?: Uint8Array,
  ): Promise<VerifiedExecution | null> {
    const hint = this.identityRow<StoredCredential>("execution_credentials", credentialId);
    if (!hint || hint.expiresAt <= Date.now() || hint.generation !== generation) return null;
    const linked = this.identityRow<AgentExecution>("executions", hint.executionId);
    // Linked legacy executions also require a live matching Channel association.
    // Perform that await before re-reading every mutable authorization row below.
    if (linked?.legacyChannel && linked.legacyAgentId) {
      try {
        if (
          !(await this.env.CHANNEL.getByName(linked.legacyChannel).registeredExecutionActive(
            linked.legacyAgentId as import("../../shared/src/index").AgentId,
            linked.id,
          ))
        )
          return null;
      } catch {
        return null;
      }
    }
    const state = this.load();
    if (!state || state.organization.id !== organizationId) return null;
    return this.#credentialExecution(state, credentialId, generation, digest);
  }

  /**
   * The execution that a credential names, on current authority: every check of
   * #verifyCredentialReference but the Channel's own word that the run is active there, which needs an
   * await. A caller that leaves that out must have it from the Channel.
   */
  #credentialExecution(
    state: State,
    credentialId: string,
    generation: number,
    digest?: Uint8Array,
  ): VerifiedExecution | null {
    const credential = this.identityRow<StoredCredential>("execution_credentials", credentialId);
    if (
      !credential ||
      credential.id !== credentialId ||
      credential.generation !== generation ||
      (digest !== undefined && !equalDigest(digest, new Uint8Array(credential.digest))) ||
      credential.expiresAt <= Date.now()
    )
      return null;
    const execution = this.identityRow<AgentExecution>("executions", credential.executionId);
    const principal = this.identityRow<AgentPrincipal>("principals", credential.principalId);
    const grant = this.grantFor(credential.principalId, credential.workspaceId);
    if (
      !execution ||
      !principal ||
      !grant ||
      execution.id !== credential.executionId ||
      workspaceParent(execution.id) !== state.organization.id ||
      workspaceParent(principal.id) !== state.organization.id ||
      execution.credentialGeneration !== credential.generation ||
      execution.workspaceId !== credential.workspaceId ||
      execution.principalId !== credential.principalId
    )
      return null;
    const constraints = JSON.parse(
      this.ctx.storage.sql
        .exec<{ constraints_body: string }>("SELECT constraints_body FROM executions WHERE id=?", execution.id)
        .one().constraints_body,
    ) as AgentConstraints;
    const actions = effectiveActions(
      state,
      principal,
      grant,
      this.identityCeiling(state.organization.id),
      this.identityCeiling(execution.workspaceId),
      Date.now(),
      execution,
      constraints,
    );
    if (!actions.length) return null;
    return {
      kind: "execution",
      actions,
      executionId: execution.id,
      principalId: principal.id,
      workspaceId: execution.workspaceId,
    };
  }
  /** Self-only permission explanation; no foreign grant or private-target metadata. */
  permissions(
    actor: PersonActor,
    workspaceId: string,
  ): NativeResult<Record<string, { decision: string; reason: string }>> {
    const state = this.load();
    const revision = state?.organization.policyRevision ?? 0;
    if (!state || !validPerson(actor))
      return { ok: false, status: 403, reason: "resource_denied", policyRevision: revision };
    const resource: PolicyResource = { kind: "workspace", organizationId: state.organization.id, id: workspaceId };
    const context = { ...this.context(state, actor, workspaceId), managedPolicy: true };
    if (decide(actor, "workspace.read", resource, context).decision !== "allow")
      return { ok: false, status: 403, reason: "resource_denied", policyRevision: revision };
    return {
      ok: true,
      value: Object.fromEntries(
        POLICY_ACTIONS.map((action) => {
          const { decision, reason } = decide(actor, action, resource, context);
          return [action, { decision, reason }];
        }),
      ),
      policyRevision: revision,
    };
  }

  /** Reservation-target consent is separate from consent to a running Agent.
   * This helper runs inside mutateConsent's single synchronous transaction.
   */
  private mutateSpawnConsent(
    state: State,
    input: {
      actor: PersonActor;
      workspaceId: string;
      id?: string;
      body: Record<string, unknown>;
      key: string;
      requestId: string;
      remove: boolean;
      expectedRevision?: number;
    },
    body: Record<string, unknown> | OwnerConsent,
    fingerprint: string,
  ): NativeResult<{ id: string }> {
    const revision = state.organization.policyRevision;
    const deny = (status: 400 | 403 | 409 | 503 = 403): NativeResult<never> => ({
      ok: false,
      status,
      reason:
        status === 400
          ? "invalid_consent"
          : status === 409
            ? "consent_conflict"
            : status === 503
              ? "consent_capacity"
              : "owner_required",
      policyRevision: revision,
    });
    const reservation = typeof body.targetId === "string" ? this.spawnRecord(body.targetId) : undefined;
    if (!reservation) return deny();
    const p = reservation.identity;
    const now = Date.now();
    const resource: PolicyResource = {
      kind: "workspace",
      organizationId: state.organization.id,
      id: input.workspaceId,
      channel: p.channelId,
      targetId: p.reservationId,
      ownerPersonId: p.hostOwnerPersonId,
      hostId: p.hostId,
      operation: "consent.issue",
    };
    const enrollment = this.activeHostEnrollment(state, input.workspaceId, p.hostId, p.provenanceExecutionId);
    const context: PolicyContext = {
      ...this.context(state, input.actor, input.workspaceId, false, true),
      managedPolicy: true,
      consentIssuance: {
        kind: "terminal_control",
        hostId: p.hostId,
        hostOwnerPersonId: p.hostOwnerPersonId,
        targetId: p.reservationId,
        targetOwnerPersonId: p.hostOwnerPersonId,
      },
    };
    if (
      p.workspaceId !== input.workspaceId ||
      p.organizationId !== state.organization.id ||
      !this.channelLinked(state, resource, p.bindingGeneration) ||
      !enrollment ||
      enrollment.intentId !== p.provenanceEnrollmentIntentId ||
      enrollment.ownerPersonId !== p.hostOwnerPersonId ||
      this.hostOwner(state, p.workspaceId, p.hostId) !== p.hostOwnerPersonId ||
      decide(input.actor, "workspace.read", resource, context).decision !== "allow"
    )
      return deny();
    const scope = canonical([
      input.actor.personId,
      input.workspaceId,
      input.id ?? "create",
      "spawn-consent",
      input.key,
    ]);
    const replay = this.ctx.storage.sql
      .exec<{ fingerprint: string; result: string; expires: number }>(
        "SELECT fingerprint,result,expires FROM replay WHERE scope=?",
        scope,
      )
      .toArray()[0];
    if (replay && replay.expires > now)
      return replay.fingerprint === fingerprint
        ? (JSON.parse(replay.result) as NativeResult<{ id: string }>)
        : deny(409);
    if (input.remove) {
      if (input.expectedRevision !== revision) return deny(409);
      if (!input.id || reservation.consentId !== input.id || body.ownerPersonId !== input.actor.personId) return deny();
      // No running execution is required. Revocation never pretends to roll back
      // completed effects; dispatch integration must reconcile effect-bearing states.
      if (!["active", "cancelled", "expired", "failed", "reserved", "consented"].includes(reservation.state))
        return deny(409);
      if (["reserved", "consented"].includes(reservation.state))
        new SpawnReservations(this.ctx.storage.sql).cancel(p.reservationId, now);
      this.ctx.storage.sql.exec("DELETE FROM owner_consents WHERE id=?", input.id);
    } else {
      if (
        Object.keys(input.body).some(
          (key) =>
            ![
              "action",
              "operation",
              "targetId",
              "targetExecutionId",
              "hostId",
              "fingerprint",
              "recipient",
              "expiresAt",
            ].includes(key),
        ) ||
        body.action !== "terminal_control" ||
        body.hostId !== p.hostId ||
        body.fingerprint !== p.fingerprint ||
        body.targetExecutionId !== p.reservedExecutionId ||
        !("recipient" in body) ||
        body.recipient !== p.requesterPersonId ||
        typeof body.expiresAt !== "number" ||
        !Number.isSafeInteger(body.expiresAt) ||
        body.expiresAt <= now ||
        body.expiresAt > p.expiresAt
      )
        return deny(400);
      if (!["reserved", "consented"].includes(reservation.state) || p.expiresAt <= now || reservation.consentId)
        return deny(409);
      const requester: PersonActor = { kind: "person", personId: p.requesterPersonId, githubId: p.requesterGithubId };
      const principal = this.identityRow<AgentPrincipal>("principals", p.targetPrincipalId);
      const grant = this.grantFor(p.targetPrincipalId, p.workspaceId);
      const start = { ...resource, operation: "host.spawn.reserve" };
      const requesterContext: PolicyContext = {
        ...this.context(state, requester, p.workspaceId, false, true),
        managedPolicy: true,
        hostAuthority: { hostId: p.hostId, ownerPersonId: p.hostOwnerPersonId },
      };
      if (
        !principal ||
        !grant ||
        !managesPrincipal(state, p.requesterPersonId, principal) ||
        !managesPrincipal(state, p.hostOwnerPersonId, principal) ||
        effectiveActions(
          state,
          principal,
          grant,
          this.identityCeiling(state.organization.id),
          this.identityCeiling(p.workspaceId),
          now,
        ).length === 0 ||
        decide(requester, "agent.execution.start", start, requesterContext).decision !== "allow" ||
        body.expiresAt > grant.expiresAt
      )
        return deny();
      this.ctx.storage.sql.exec("DELETE FROM owner_consents WHERE json_extract(body,'$.expiresAt')<=?", now);
      if (
        this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM owner_consents").one().n >=
        MANAGED_RECORD_CAP
      )
        return deny(503);
      const id = crypto.randomUUID();
      const consent: OwnerConsent = {
        ownerPersonId: input.actor.personId,
        personId: p.requesterPersonId,
        workspaceId: p.workspaceId,
        targetId: p.reservationId,
        action: "terminal_control",
        operation: "host.spawn",
        fingerprint: p.fingerprint,
        hostId: p.hostId,
        targetOwnerPersonId: p.hostOwnerPersonId,
        targetExecutionId: p.reservedExecutionId,
        enrollmentIntentId: p.provenanceEnrollmentIntentId,
        expiresAt: body.expiresAt,
      };
      this.ctx.storage.sql.exec("INSERT INTO owner_consents VALUES(?,?)", id, JSON.stringify(consent));
      new SpawnReservations(this.ctx.storage.sql).consent(p.reservationId, id, now);
      input = { ...input, id };
    }
    state.organization.policyRevision++;
    this.save(state);
    this.audit(
      input.actor,
      "workspace.read",
      resource,
      true,
      input.remove ? "spawn_consent_revoked" : "spawn_consent_granted",
      state.organization.policyRevision,
      input.requestId,
    );
    const result: NativeResult<{ id: string }> = {
      ok: true,
      value: { id: input.id as string },
      policyRevision: state.organization.policyRevision,
    };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO replay VALUES(?,?,?,?)",
      scope,
      fingerprint,
      JSON.stringify(result),
      now + DAY,
    );
    return result;
  }

  /** Resolve target ownership from enrolled executions, never from resource/body owner claims. */
  private consentTarget(workspaceId: string, targetId: string, channel?: string): AgentExecution | undefined {
    const rows = this.ctx.storage.sql
      .exec<{ body: string }>(
        "SELECT body FROM executions WHERE json_extract(body, '$.workspaceId')=? AND (json_extract(body, '$.legacyAgentId')=? OR id=?) AND json_extract(body, '$.status')='active' ORDER BY json_extract(body, '$.startedAt') DESC LIMIT 1",
        workspaceId,
        targetId,
        targetId,
      )
      .toArray();
    const execution = rows[0] ? (JSON.parse(rows[0].body) as AgentExecution) : undefined;
    return execution && (!channel || execution.legacyChannel === channel) ? execution : undefined;
  }

  /** What `consentTarget` finds for each of these Agent IDs before it looks at the Channel, in one query. */
  #latestRuns(workspaceId: string, agentIds: readonly string[]): Map<string, AgentExecution> {
    const wanted = JSON.stringify(agentIds);
    const rows = this.ctx.storage.sql
      .exec<{ id: string; body: string }>(
        "SELECT id,body FROM executions WHERE json_extract(body, '$.workspaceId')=? AND (json_extract(body, '$.legacyAgentId') IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?))) AND json_extract(body, '$.status')='active' ORDER BY json_extract(body, '$.startedAt') DESC",
        workspaceId,
        wanted,
        wanted,
      )
      .toArray();
    const latest = new Map<string, AgentExecution>();
    for (const { id, body } of rows) {
      const execution = JSON.parse(body) as AgentExecution;
      for (const key of [execution.legacyAgentId, id]) if (key && !latest.has(key)) latest.set(key, execution);
    }
    return latest;
  }

  /** The run a check names is the agent's current one, and its owner is an active member here. */
  #namesCurrentRun(
    state: State,
    workspaceId: string,
    target: AgentExecution | undefined,
    executionId: string | undefined,
  ): target is AgentExecution {
    return (
      target !== undefined &&
      target.id === executionId &&
      state.members[target.ownerPersonId]?.status === "active" &&
      state.workspaceMembers[workspaceId]?.[target.ownerPersonId]?.status === "active"
    );
  }

  /** The grant that lets this run do anything here at all, or undefined. */
  #runGrant(
    state: State,
    workspaceId: string,
    target: AgentExecution,
    now: number,
    ceilings = this.#ceilings(state, workspaceId),
  ): AgentGrant | undefined {
    const principal = this.identityRow<AgentPrincipal>("principals", target.principalId);
    const grant = this.grantFor(target.principalId, workspaceId);
    return principal &&
      grant &&
      effectiveActions(state, principal, grant, ceilings.organization, ceilings.workspace, now, target).length > 0
      ? grant
      : undefined;
  }
  #identityOf(run: AgentExecution): TargetIdentity {
    return { principalId: run.principalId, executionId: run.id, ownerPersonId: run.ownerPersonId };
  }
  #ceilings(state: State, workspaceId: string) {
    return {
      organization: this.identityCeiling(state.organization.id),
      workspace: this.identityCeiling(workspaceId),
    };
  }

  /** Owner-only, action/recipient/target-bound consent; replay cannot renew expired consent. */
  async mutateConsent(input: {
    actor: PersonActor;
    workspaceId: string;
    id?: string;
    body: Record<string, unknown>;
    key: string;
    requestId: string;
    remove: boolean;
    expectedRevision?: number;
  }): Promise<NativeResult<{ id: string }>> {
    const fingerprint = Array.from(
      await secretDigest(canonical([input.body, input.remove, input.expectedRevision])),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    return this.ctx.storage.transactionSync(() => {
      const state = this.load();
      const revision = state?.organization.policyRevision ?? 0;
      const deny = (reason: string, status: 400 | 403 | 409 = 403): NativeResult<{ id: string }> => ({
        ok: false,
        status,
        reason,
        policyRevision: revision,
      });
      if (!state || !validPerson(input.actor) || !text(input.key, 128) || !text(input.requestId, 100))
        return deny("invalid_request", 400);
      const prior = input.id
        ? this.ctx.storage.sql
            .exec<{ body: string }>("SELECT body FROM owner_consents WHERE id=?", input.id)
            .toArray()[0]
        : undefined;
      // A retained correlation permits idempotent DELETE after the consent row
      // is gone. It confers no authority; the owner decision is repeated below.
      const revokedSpawn =
        input.remove &&
        !prior &&
        input.id &&
        this.ctx.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='spawn_reservations'")
          .toArray().length
          ? this.ctx.storage.sql
              .exec<{ identity: string }>(
                "SELECT identity FROM spawn_reservations WHERE consent_id=? LIMIT 1",
                input.id,
              )
              .toArray()[0]
          : undefined;
      const revokedIdentity = revokedSpawn
        ? (JSON.parse(revokedSpawn.identity) as import("./spawn-reservations").SpawnReservationIdentity)
        : undefined;
      const body =
        input.remove && prior
          ? (JSON.parse(prior.body) as OwnerConsent)
          : revokedIdentity
            ? {
                operation: "host.spawn",
                action: "terminal_control",
                targetId: revokedIdentity.reservationId,
                ownerPersonId: revokedIdentity.hostOwnerPersonId,
              }
            : input.body;
      if ("operation" in body && body.operation === "host.spawn")
        return this.mutateSpawnConsent(state, input, body, fingerprint);
      const targetId = "targetId" in body ? body.targetId : undefined;
      const action = body.action;
      const CONSENT_ACTIONS = [...PRIVATE_ACTIONS, "terminal_control", "channel.history.read"];
      if (typeof targetId !== "string" || typeof action !== "string" || !CONSENT_ACTIONS.includes(action))
        return deny("invalid_consent", 400);
      const target = this.consentTarget(input.workspaceId, targetId);
      const hostId = "hostId" in body && typeof body.hostId === "string" ? body.hostId : undefined;
      const hostScoped =
        action === "terminal_control" ||
        Boolean(hostId && (PRIVATE_ACTIONS.includes(action) || action === "channel.history.read"));
      const resource: PolicyResource = {
        kind: "workspace",
        organizationId: state.organization.id,
        id: input.workspaceId,
        targetId,
        ownerPersonId: target?.ownerPersonId,
        ...(hostId ? { hostId } : {}),
        ...(hostScoped && !input.remove ? { operation: "consent.issue" } : {}),
      };
      const context: PolicyContext = { ...this.context(state, input.actor, input.workspaceId), managedPolicy: true };
      const enrollment =
        hostScoped && target && hostId
          ? this.activeHostEnrollment(state, input.workspaceId, hostId, target.id)
          : undefined;
      if (hostScoped && !input.remove && target && hostId) {
        if (enrollment)
          context.consentIssuance = {
            kind: action,
            hostId,
            hostOwnerPersonId: enrollment.ownerPersonId,
            targetId,
            targetOwnerPersonId: target.ownerPersonId,
          };
      }
      if (
        !target ||
        ((!hostScoped || input.remove) &&
          (input.remove ? (body as OwnerConsent).ownerPersonId : target.ownerPersonId) !== input.actor.personId) ||
        decide(input.actor, "workspace.read", resource, context).decision !== "allow" ||
        (PRIVATE_ACTIONS.includes(action) &&
          decide(input.actor, action, { ...resource, operation: undefined }, context).decision !== "allow")
      )
        return deny("owner_required");
      const scope = canonical([input.actor.personId, input.workspaceId, input.id ?? "create", "consent", input.key]);
      const replay = this.ctx.storage.sql
        .exec<{ fingerprint: string; result: string; expires: number }>(
          "SELECT fingerprint,result,expires FROM replay WHERE scope=?",
          scope,
        )
        .toArray()[0];
      if (replay && replay.expires > Date.now())
        return replay.fingerprint === fingerprint
          ? (JSON.parse(replay.result) as NativeResult<{ id: string }>)
          : deny("idempotency_conflict", 409);
      if (input.remove && input.expectedRevision !== revision) return deny("revision_conflict", 409);
      const id = input.id ?? crypto.randomUUID();
      if (input.remove) this.ctx.storage.sql.exec("DELETE FROM owner_consents WHERE id=?", id);
      else {
        const { recipient, expiresAt, hostId } = input.body;
        if (
          Object.keys(input.body).some(
            (k) => !["targetId", "action", "recipient", "expiresAt", "hostId"].includes(k),
          ) ||
          typeof recipient !== "string" ||
          state.members[recipient]?.status !== "active" ||
          state.workspaceMembers[input.workspaceId]?.[recipient]?.status !== "active" ||
          typeof expiresAt !== "number" ||
          !Number.isSafeInteger(expiresAt) ||
          expiresAt <= Date.now() ||
          expiresAt > Date.now() + DAY ||
          (hostId !== undefined && (typeof hostId !== "string" || hostId.length === 0 || hostId.length > 500))
        )
          return deny("invalid_consent", 400);
        this.ctx.storage.sql.exec("DELETE FROM owner_consents WHERE json_extract(body, '$.expiresAt')<=?", Date.now());
        if (
          this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM owner_consents").one().n >=
          MANAGED_RECORD_CAP
        )
          return { ok: false, status: 503, reason: "consent_capacity", policyRevision: revision };
        const consent: OwnerConsent = {
          ownerPersonId: input.actor.personId,
          personId: recipient,
          workspaceId: input.workspaceId,
          targetId,
          action,
          expiresAt,
          ...(typeof hostId === "string" ? { hostId } : {}),
          ...(hostScoped && enrollment
            ? {
                targetOwnerPersonId: target.ownerPersonId,
                enrollmentIntentId: enrollment.intentId,
                targetExecutionId: target.id,
              }
            : {}),
        };
        this.ctx.storage.sql.exec("INSERT INTO owner_consents VALUES(?,?)", id, JSON.stringify(consent));
      }
      state.organization.policyRevision++;
      this.save(state);
      this.audit(
        input.actor,
        action,
        resource,
        true,
        input.remove ? "consent_removed" : "consent_granted",
        state.organization.policyRevision,
        input.requestId,
      );
      const result: NativeResult<{ id: string }> = {
        ok: true,
        value: { id },
        policyRevision: state.organization.policyRevision,
      };
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO replay VALUES(?,?,?,?)",
        scope,
        fingerprint,
        JSON.stringify(result),
        Date.now() + DAY,
      );
      return result;
    });
  }

  /** Binding facts shared by user and typed mirror authority; no caller-supplied membership. */
  private channelLinked(state: State, resource: PolicyResource, generation: number): boolean {
    const workspace = state.workspaces[resource.id];
    const pending =
      this.ctx.storage.sql
        .exec(
          "SELECT id FROM binding_operations WHERE json_extract(body, '$.workspaceId')=? AND json_extract(body, '$.phase') NOT IN ('done','conflict') LIMIT 1",
          resource.id,
        )
        .toArray().length > 0;
    const completed = this.ctx.storage.sql
      .exec<{ body: string }>(
        "SELECT body FROM binding_operations WHERE json_extract(body, '$.workspaceId')=? AND json_extract(body, '$.repo')=? AND json_extract(body, '$.phase')='done' ORDER BY json_extract(body, '$.generation') DESC LIMIT 1",
        resource.id,
        resource.channel,
      )
      .toArray()[0];
    const operation = completed ? (JSON.parse(completed.body) as BindingOperation) : undefined;
    const linked =
      !pending &&
      operation?.mode === "bind" &&
      operation.generation !== null &&
      operation.generation + 1 === generation &&
      workspace?.channel === resource.channel;

    if (!linked || !Number.isSafeInteger(generation) || generation <= 0) return false;
    return true;
  }

  /** Lifecycle invalidation never creates managed tables for legacy identities. */
  private invalidateHostEnrollment(executionId: string): void {
    if (
      !this.ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='host_enrollments'")
        .toArray().length
    )
      return;
    new RegistrationEnrollments(this.ctx.storage.sql).revokeExecution(executionId);
  }

  /** Read trusted completion provenance only. Advisory Channel Host rows never
   * establish ownership; absence of the lazy completion table is a denial.
   */
  private activeHostEnrollment(
    state: State,
    workspaceId: string,
    hostId: string,
    executionId: string,
  ): HostEnrollment | undefined {
    if (
      this.ctx.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('host_enrollments','registration_reservations')",
        )
        .toArray().length !== 2
    )
      return undefined;
    const row = this.ctx.storage.sql
      .exec<HostEnrollment>(
        "SELECT * FROM host_enrollments WHERE organizationId=? AND workspaceId=? AND hostId=? AND executionId=? AND revokedAt IS NULL",
        state.organization.id,
        workspaceId,
        hostId,
        executionId,
      )
      .toArray()[0];
    if (!row || row.executionId !== executionId) return undefined;
    const execution = this.identityRow<AgentExecution>("executions", executionId);
    if (
      execution?.status !== "active" ||
      execution.workspaceId !== workspaceId ||
      execution.ownerPersonId !== row.ownerPersonId ||
      !execution.legacyChannel ||
      state.workspaces[workspaceId]?.channel !== execution.legacyChannel ||
      state.members[row.ownerPersonId]?.status !== "active" ||
      state.workspaceMembers[workspaceId]?.[row.ownerPersonId]?.status !== "active"
    )
      return undefined;
    const completed = this.ctx.storage.sql
      .exec<{ payload: string }>(
        "SELECT payload FROM registration_reservations WHERE json_extract(payload, '$.intentId')=? AND state='completed' LIMIT 1",
        row.intentId,
      )
      .toArray()[0];
    if (!completed) return undefined;
    const proof = JSON.parse(completed.payload) as RegistrationReservation;
    if (
      proof.organizationId !== row.organizationId ||
      proof.workspaceId !== workspaceId ||
      proof.hostId !== hostId ||
      proof.executionId !== executionId ||
      proof.ownerPersonId !== row.ownerPersonId ||
      proof.actorPersonId !== row.ownerPersonId ||
      proof.startPermitId === proof.handoffPermitId ||
      !this.channelLinked(
        state,
        {
          kind: "workspace",
          id: workspaceId,
          organizationId: row.organizationId,
          channel: proof.channelId,
        },
        proof.generation,
      )
    )
      return undefined;
    const principal = this.identityRow<AgentPrincipal>("principals", execution.principalId);
    const grant = this.grantFor(execution.principalId, workspaceId);
    if (
      !principal ||
      !grant ||
      effectiveActions(
        state,
        principal,
        grant,
        this.identityCeiling(row.organizationId),
        this.identityCeiling(workspaceId),
        Date.now(),
        execution,
      ).length === 0
    )
      return undefined;
    return row;
  }

  /** Immutable owner evidence survives attachment revocation. Metadata is never evidence. */
  private hostOwner(state: State, workspaceId: string, hostId: string): string | undefined {
    if (
      !this.ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='host_enrollment_owners'")
        .toArray().length
    )
      return undefined;
    return this.ctx.storage.sql
      .exec<{ ownerPersonId: string }>(
        "SELECT ownerPersonId FROM host_enrollment_owners WHERE organizationId=? AND workspaceId=? AND hostId=?",
        state.organization.id,
        workspaceId,
        hostId,
      )
      .toArray()[0]?.ownerPersonId;
  }

  private spawnRecord(id: string): StoredSpawnReservation | undefined {
    if (
      !this.ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='spawn_reservations'")
        .toArray().length
    )
      return undefined;
    return new SpawnReservations(this.ctx.storage.sql).get(id);
  }

  /** Populate trusted policy facts for Host operations, with no caller owner claims.
   * A reservation always reuses its exact original provenance attachment.
   */
  private hostContext(state: State, input: ChannelAuthorization, context: PolicyContext): boolean {
    const { resource } = input;
    if (resource.operation === "host.list") return true;
    const hostId = resource.hostId;
    if (!hostId) return false;
    const owner = this.hostOwner(state, resource.id, hostId);
    if (!owner || resource.ownerPersonId !== owner) return false;
    const reservationOperation = /^host\.spawn(?::|\.(status|descriptor|cancel)$)/.test(resource.operation ?? "");
    const reservation = reservationOperation ? this.spawnRecord(resource.targetId ?? "") : undefined;
    if (reservationOperation) {
      if (!reservation) return false;
      const p = reservation.identity;
      if (
        p.organizationId !== state.organization.id ||
        p.workspaceId !== resource.id ||
        p.channelId !== resource.channel ||
        p.bindingGeneration !== input.generation ||
        p.hostId !== hostId ||
        p.hostOwnerPersonId !== owner
      )
        return false;
      const enrollment = this.activeHostEnrollment(state, resource.id, hostId, p.provenanceExecutionId);
      if (!enrollment || enrollment.intentId !== p.provenanceEnrollmentIntentId || enrollment.ownerPersonId !== owner)
        return false;
      context.hostAuthority = {
        hostId,
        ownerPersonId: owner,
        reservation: {
          reservationId: p.reservationId,
          requesterPersonId: p.requesterPersonId,
          reservedExecutionId: p.reservedExecutionId,
          fingerprint: p.fingerprint,
          enrollmentIntentId: p.provenanceEnrollmentIntentId,
        },
      };
      if (resource.operation?.startsWith("host.spawn:")) {
        // Dispatch admission is opened only with the prepared local intent +
        // confirmation/send receipt protocol. A precursor is never a permit.
        return false;
      }
    } else context.hostAuthority = { hostId, ownerPersonId: owner };
    return true;
  }

  /** Inactive precursor only. No Channel/Host command, execution or credential is
   * created here. Both pre-hash and commit-time checks use current authority.
   */
  async reserveHostSpawn(
    input: ChannelAuthorization,
    body: Record<string, unknown>,
    key: string,
  ): Promise<NativeResult<{ reservationId: string; reservedExecutionId: string; state: string; expiresAt: number }>> {
    const denied = (status: 400 | 404 | 409 | 503 = 404): NativeResult<never> => ({
      ok: false,
      status,
      reason:
        status === 400
          ? "invalid_spawn"
          : status === 409
            ? "spawn_conflict"
            : status === 503
              ? "authority_unavailable"
              : "resource_denied",
      policyRevision: this.load()?.organization.policyRevision ?? 0,
    });
    if (!text(key, 128) || new TextEncoder().encode(key).length > 128) return denied(400);
    const prepare = () => {
      const state = this.load();
      if (
        !state ||
        !validPerson(input.actor) ||
        input.action !== "agent.execution.start" ||
        input.resource.operation !== "host.spawn.reserve" ||
        !Number.isSafeInteger(input.credentialExpiresAt) ||
        (input.credentialExpiresAt ?? 0) <= Date.now()
      )
        return undefined;
      // Native ownership is resolved here, never supplied by HTTP callers.
      if (!input.resource.hostId) return undefined;
      const resolvedOwner = this.hostOwner(state, input.resource.id, input.resource.hostId);
      if (!resolvedOwner) return undefined;
      input = { ...input, resource: { ...input.resource, ownerPersonId: resolvedOwner } };
      const admission = this.channelDecision(input);
      if (!admission.ok || !input.resource.hostId) return undefined;
      const owner = this.hostOwner(state, input.resource.id, input.resource.hostId);
      if (!owner || input.resource.ownerPersonId !== owner) return undefined;
      const row = this.ctx.storage.sql
        .exec<{ executionId: string }>(
          "SELECT executionId FROM host_enrollments WHERE organizationId=? AND workspaceId=? AND hostId=? AND revokedAt IS NULL ORDER BY createdAt DESC LIMIT 1",
          state.organization.id,
          input.resource.id,
          input.resource.hostId,
        )
        .toArray()[0];
      const enrollment = row
        ? this.activeHostEnrollment(state, input.resource.id, input.resource.hostId, row.executionId)
        : undefined;
      const principal =
        typeof body.targetPrincipalId === "string"
          ? this.identityRow<AgentPrincipal>("principals", body.targetPrincipalId)
          : undefined;
      const grant = principal ? this.grantFor(principal.id, input.resource.id) : undefined;
      if (
        !enrollment ||
        enrollment.ownerPersonId !== owner ||
        !principal ||
        !grant ||
        !managesPrincipal(state, (input.actor as PersonActor).personId, principal) ||
        !managesPrincipal(state, owner, principal) ||
        effectiveActions(
          state,
          principal,
          grant,
          this.identityCeiling(state.organization.id),
          this.identityCeiling(input.resource.id),
          Date.now(),
        ).length === 0
      )
        return undefined;
      const ownerProof = this.ctx.storage.sql
        .exec<{ payload: string }>(
          "SELECT payload FROM registration_reservations WHERE json_extract(payload,'$.intentId')=? AND state='completed' LIMIT 1",
          enrollment.intentId,
        )
        .toArray()[0];
      if (!ownerProof) return undefined;
      const ownerActor: PersonActor = {
        kind: "person",
        personId: owner,
        githubId: (JSON.parse(ownerProof.payload) as RegistrationReservation).actorGithubId,
      };
      const ownerContext = {
        ...this.context(state, ownerActor, input.resource.id, false, true),
        managedPolicy: true,
        hostAuthority: { hostId: input.resource.hostId, ownerPersonId: owner },
      };
      if (decide(ownerActor, "agent.execution.start", input.resource, ownerContext).decision !== "allow")
        return undefined;
      // Continuation joins the existing handoff protocol in the next integration
      // stage; never reserve a predecessor without both recipient checks.
      if (body.from !== undefined) return undefined;
      return { state, enrollment, principal, grant, owner };
    };
    try {
      const first = prepare();
      if (!first) return denied();
      const descriptor = canonicalSpawnDescriptor(
        {
          organizationId: first.state.organization.id,
          workspaceId: input.resource.id,
          channelId: input.resource.channel as string,
          generation: input.generation,
          hostId: input.resource.hostId as string,
          hostOwnerPersonId: first.owner,
          enrollmentIntentId: first.enrollment.intentId,
          enrollmentExecutionId: first.enrollment.executionId,
          requesterPersonId: (input.actor as PersonActor).personId,
          predecessorExecutionId: null,
        },
        body,
      );
      const fingerprint = await spawnFingerprint(descriptor);
      return this.ctx.storage.transactionSync(() => {
        const current = prepare();
        if (
          !current ||
          current.owner !== first.owner ||
          current.enrollment.intentId !== first.enrollment.intentId ||
          current.enrollment.executionId !== first.enrollment.executionId ||
          current.state.organization.policyRevision !== first.state.organization.policyRevision
        )
          return denied();
        const now = Date.now();
        const record = new SpawnReservations(this.ctx.storage.sql).reserve(
          {
            schemaVersion: 1,
            reservationId: crypto.randomUUID(),
            reservedExecutionId: `${current.state.organization.id}:${crypto.randomUUID()}`,
            organizationId: current.state.organization.id,
            workspaceId: input.resource.id,
            channelId: input.resource.channel as string,
            bindingGeneration: input.generation,
            requesterPersonId: (input.actor as PersonActor).personId,
            requesterGithubId: (input.actor as PersonActor).githubId,
            targetPrincipalId: current.principal.id,
            hostId: input.resource.hostId as string,
            hostOwnerPersonId: current.owner,
            provenanceEnrollmentIntentId: current.enrollment.intentId,
            provenanceExecutionId: current.enrollment.executionId,
            canonicalDescriptor: descriptor,
            fingerprint,
            idempotencyKey: key,
            createdAt: now,
            expiresAt: Math.min(
              now + SPAWN_RESERVATION_TTL_MS,
              input.credentialExpiresAt as number,
              current.grant.expiresAt,
            ),
          },
          now,
        );
        this.audit(
          input.actor as PersonActor,
          input.action,
          { ...input.resource, targetId: record.identity.reservationId },
          true,
          "spawn_reserved",
          current.state.organization.policyRevision,
          input.requestId,
        );
        return {
          ok: true,
          value: {
            reservationId: record.identity.reservationId,
            reservedExecutionId: record.identity.reservedExecutionId,
            state: record.state,
            expiresAt: record.identity.expiresAt,
          },
          policyRevision: current.state.organization.policyRevision,
        };
      });
    } catch (error) {
      if (error instanceof InvalidIntent) return denied(400);
      if (error instanceof IntentConflict) return denied(409);
      if (error instanceof AuthorityUnavailable) return denied(503);
      throw error;
    }
  }

  /** Participant status, owner-only descriptor, and Org-local pre-dispatch cancel.
   * No await between the fresh decision and projection/commit. IDs confer no access.
   */
  hostSpawnReservation(
    input: ChannelAuthorization,
  ): NativeResult<{ reservationId: string; state: string; expiresAt: number; descriptor?: string }> {
    return this.ctx.storage.transactionSync(() => {
      // Resolve target facts internally. Caller-provided Host/owner hints never
      // establish identity; channelDecision still verifies scope and provenance.
      const target = this.spawnRecord(input.resource.targetId ?? "");
      if (target)
        input = {
          ...input,
          resource: {
            ...input.resource,
            hostId: target.identity.hostId,
            ownerPersonId: target.identity.hostOwnerPersonId,
          },
        };
      const admission = this.channelDecision(input);
      const deny = (status: 404 | 409 = 404): NativeResult<never> => ({
        ok: false,
        status,
        reason: status === 409 ? "spawn_conflict" : "resource_denied",
        policyRevision: admission.policyRevision,
      });
      if (
        !admission.ok ||
        !Number.isSafeInteger(input.credentialExpiresAt) ||
        (input.credentialExpiresAt ?? 0) <= Date.now() ||
        input.action !== "workspace.read" ||
        !["host.spawn.status", "host.spawn.descriptor", "host.spawn.cancel"].includes(input.resource.operation ?? "")
      )
        return deny();
      let record = this.spawnRecord(input.resource.targetId ?? "");
      if (!record) return deny();
      const store = new SpawnReservations(this.ctx.storage.sql);
      if (input.resource.operation === "host.spawn.cancel") {
        const previousState = record.state;
        try {
          record = store.cancel(record.identity.reservationId);
        } catch (error) {
          if (error instanceof IntentConflict) return deny(409);
          throw error;
        }
        if (record.state !== previousState) {
          const state = this.load();
          if (!state) throw new AuthorityUnavailable();
          if (record.consentId) this.ctx.storage.sql.exec("DELETE FROM owner_consents WHERE id=?", record.consentId);
          state.organization.policyRevision++;
          this.save(state);
          this.audit(
            admission.value.actor,
            "workspace.read",
            input.resource,
            true,
            "spawn_cancelled",
            state.organization.policyRevision,
            input.requestId,
          );
          admission.policyRevision = state.organization.policyRevision;
        }
      } else {
        store.prune();
        record = store.get(record.identity.reservationId);
        if (!record) return deny();
      }
      return {
        ok: true,
        value: {
          reservationId: record.identity.reservationId,
          state: record.state,
          expiresAt: record.identity.expiresAt,
          ...(input.resource.operation === "host.spawn.descriptor"
            ? { descriptor: record.identity.canonicalDescriptor }
            : {}),
        },
        policyRevision: admission.policyRevision,
      };
    });
  }

  /** Current facts and exact finalized binding, shared by read decisions and permit issuance. */
  private channelDecision(
    input: ChannelAuthorization,
    verified?: VerifiedExecution | null,
    maximumLifetime = 2000,
    credentialReference?: string,
  ): NativeResult<{
    actor: PersonActor | VerifiedExecution;
    deadline: number;
    target?: TargetIdentity;
  }> {
    const state = this.load();
    const revision = state?.organization.policyRevision ?? 0;
    const deny = (
      reason: string,
    ): NativeResult<{
      actor: PersonActor | VerifiedExecution;
      deadline: number;
      target?: TargetIdentity;
    }> => ({
      ok: false,
      status: 403,
      reason,
      policyRevision: revision,
    });
    if (
      !state ||
      !input.resource ||
      input.resource.kind !== "workspace" ||
      !text(input.requestId, 200) ||
      !text(input.resource.channel, 500) ||
      !text(input.resource.targetId, 500) ||
      !text(input.resource.operation, 500)
    )
      return deny("invalid_permit");
    if (!this.channelLinked(state, input.resource, input.generation)) return deny("binding_mismatch");
    const actor = verified ?? ("token" in input.actor ? undefined : input.actor);
    if (!actor) return deny("invalid_actor");
    const parsed = "token" in input.actor ? parseCredential(input.actor.token) : null;
    const reader = this.#readerContext(state, input.resource.id, actor, maximumLifetime, {
      credentialId: parsed?.credentialId ?? credentialReference,
      expiresAt: input.credentialExpiresAt,
    });
    if ("refused" in reader) return deny(reader.refused);
    const { context, now } = reader;
    let { deadline } = reader;
    if (input.resource.operation?.startsWith("host.") && !this.hostContext(state, input, context))
      return deny("host_authority_unavailable");
    let targetIdentity: TargetIdentity | undefined;
    if (input.action === "agent.view" && input.resource.targetId !== "agents") {
      const target = this.consentTarget(input.resource.id, input.resource.targetId ?? "", input.resource.channel);
      if (!this.#namesCurrentRun(state, input.resource.id, target, input.targetExecutionId))
        return deny("target_enrollment_required");
      if (
        input.resource.operation === "history.author" &&
        // With a list, authorizeChannelRead compares its range with the run instead.
        !input.runs &&
        (!Number.isFinite(input.eventAt) ||
          !Number.isFinite(target.startedAt) ||
          (input.eventAt as number) < target.startedAt ||
          (input.eventAt as number) > now)
      )
        return deny("historical_enrollment_required");
      const grant = this.#runGrant(state, input.resource.id, target, now);
      if (!grant) return deny("target_enrollment_required");
      deadline = Math.min(deadline, grant.expiresAt);
      targetIdentity = this.#identityOf(target);
    }
    const isControlEffect =
      input.resource.operation === "terminal.input" ||
      input.resource.operation === "agent.approval.deny" ||
      input.resource.operation === "approval.control";
    let controlEnrollment: HostEnrollment | undefined;
    if (isControlEffect) {
      const target = this.consentTarget(input.resource.id, input.resource.targetId ?? "", input.resource.channel);
      if (!target || actor.kind !== "person" || !input.resource.hostId || target.id !== input.targetExecutionId)
        return deny("host_authority_unavailable");
      controlEnrollment = this.activeHostEnrollment(state, input.resource.id, input.resource.hostId, target.id);
      if (!controlEnrollment || controlEnrollment.ownerPersonId !== target.ownerPersonId)
        return deny("host_authority_unavailable");
    }
    const isHistoryRead =
      input.action === "channel.history.read" &&
      Boolean(
        input.resource.ownerPersonId &&
          input.resource.ownerPersonId !== (actor.kind === "person" ? actor.personId : undefined),
      );
    const isHostLocalRead = Boolean(input.resource.hostId) && (PRIVATE_ACTIONS.includes(input.action) || isHistoryRead);
    if (isHostLocalRead && !controlEnrollment) {
      const target = this.consentTarget(input.resource.id, input.resource.targetId ?? "", input.resource.channel);
      if (!target || !input.resource.hostId) return deny("host_authority_unavailable");
      controlEnrollment = this.activeHostEnrollment(state, input.resource.id, input.resource.hostId, target.id);
      if (!controlEnrollment || controlEnrollment.ownerPersonId !== target.ownerPersonId)
        return deny("host_authority_unavailable");
    }
    if (PRIVATE_ACTIONS.includes(input.action) || isControlEffect || isHistoryRead) {
      const target = this.consentTarget(input.resource.id, input.resource.targetId ?? "", input.resource.channel);
      if (!target || actor.kind !== "person" || (input.targetExecutionId && input.targetExecutionId !== target.id))
        return deny("owner_consent_required");
      if (input.resource.ownerPersonId && input.resource.ownerPersonId !== target.ownerPersonId)
        return deny("owner_mismatch");
      input = { ...input, resource: { ...input.resource, ownerPersonId: target.ownerPersonId } };
      const requiredConsentAction = isControlEffect
        ? "terminal_control"
        : isHistoryRead
          ? "channel.history.read"
          : input.action;
      const isScopedHostConsent = isControlEffect || isHistoryRead;
      const consentRows = this.ctx.storage.sql
        .exec<{ body: string }>(
          isScopedHostConsent && input.resource.hostId
            ? "SELECT body FROM owner_consents WHERE json_extract(body, '$.ownerPersonId')=? AND json_extract(body, '$.personId')=? AND json_extract(body, '$.workspaceId')=? AND json_extract(body, '$.targetId')=? AND json_extract(body, '$.action')=? AND json_extract(body, '$.hostId')=? AND json_extract(body, '$.expiresAt')>? ORDER BY json_extract(body, '$.expiresAt') DESC LIMIT 1"
            : "SELECT body FROM owner_consents WHERE json_extract(body, '$.ownerPersonId')=? AND json_extract(body, '$.personId')=? AND json_extract(body, '$.workspaceId')=? AND json_extract(body, '$.targetId')=? AND json_extract(body, '$.action')=? AND json_extract(body, '$.expiresAt')>? ORDER BY json_extract(body, '$.expiresAt') DESC LIMIT 1",
          ...(isScopedHostConsent && input.resource.hostId
            ? [
                target.ownerPersonId,
                actor.personId,
                input.resource.id,
                input.resource.targetId,
                requiredConsentAction,
                input.resource.hostId,
                now,
              ]
            : [
                target.ownerPersonId,
                actor.personId,
                input.resource.id,
                input.resource.targetId,
                requiredConsentAction,
                now,
              ]),
        )
        .toArray();
      const consent = consentRows[0];
      if (consent) {
        const parsed = JSON.parse(consent.body) as OwnerConsent;
        const hostMatches = isScopedHostConsent
          ? Boolean(parsed.hostId && input.resource.hostId && parsed.hostId === input.resource.hostId)
          : (!parsed.hostId && !input.resource.hostId) || parsed.hostId === input.resource.hostId;
        const verifiedControl =
          (!isControlEffect && !isHostLocalRead) ||
          (controlEnrollment &&
            parsed.enrollmentIntentId === controlEnrollment.intentId &&
            parsed.ownerPersonId === controlEnrollment.ownerPersonId &&
            parsed.targetOwnerPersonId === target.ownerPersonId &&
            parsed.targetExecutionId === target.id);
        if (hostMatches && verifiedControl) {
          context.consent = parsed;
          deadline = Math.min(deadline, context.consent.expiresAt);
        }
      }
    }
    const decision = decide(actor, input.action, input.resource, context);
    if (decision.decision !== "allow" || deadline <= now) return deny(decision.reason);
    return {
      ok: true,
      value: { actor, deadline, ...(targetIdentity ? { target: targetIdentity } : {}) },
      policyRevision: revision,
    };
  }

  /**
   * What decide() is told about a reader of this Workspace, from current rows, and until when an answer
   * may hold: at most `maximumLifetime`, and never past the reader's own credential, session or grant.
   * `credential` names the reader's credential, or says when a Person's session ends.
   */
  #readerContext(
    state: State,
    workspaceId: string,
    actor: PersonActor | VerifiedExecution,
    maximumLifetime: number,
    credential: { credentialId?: string; expiresAt?: number },
  ): { context: PolicyContext; deadline: number; now: number } | { refused: string } {
    const now = Date.now();
    let context: PolicyContext;
    let deadline = now + maximumLifetime;
    if (actor.kind === "person" && credential.expiresAt !== undefined) {
      if (!Number.isFinite(credential.expiresAt)) return { refused: "credential_expired" };
      deadline = Math.min(deadline, credential.expiresAt);
    }
    if (actor.kind === "execution") {
      const execution = this.identityRow<AgentExecution>("executions", actor.executionId);
      const principal = this.identityRow<AgentPrincipal>("principals", actor.principalId);
      const grant = this.grantFor(actor.principalId, actor.workspaceId);
      const stored = credential.credentialId
        ? this.identityRow<StoredCredential>("execution_credentials", credential.credentialId)
        : null;
      if (!execution || !principal || !grant || !stored || stored.generation !== execution.credentialGeneration)
        return { refused: "execution_scope_denied" };
      const row = this.ctx.storage.sql
        .exec<{ constraints_body: string }>("SELECT constraints_body FROM executions WHERE id=?", execution.id)
        .one();
      deadline = Math.min(deadline, stored.expiresAt, grant.expiresAt);
      context = {
        available: true,
        organizationId: state.organization.id,
        policyRevision: state.organization.policyRevision,
        workspaceActive: state.workspaces[workspaceId]?.status === "active",
        managedPolicy: true,
        now,
        verifiedExecution: actor,
        executionAuthority: {
          state,
          execution,
          principal,
          grant,
          credentialExpiresAt: stored.expiresAt,
          organizationCeiling: this.identityCeiling(state.organization.id),
          workspacePolicy: this.identityCeiling(actor.workspaceId),
          constraints: JSON.parse(row.constraints_body) as AgentConstraints,
        },
      };
    } else context = { ...this.context(state, actor, workspaceId, false, true), managedPolicy: true, now };
    return { context, deadline, now };
  }

  /** Worker/Channel-only mirror scope. Grants no user content read or control authority. */
  issueIntegrationPermit(input: {
    actor: import("./policy-permits").IntegrationActor;
    resource: PolicyResource;
    requestId: string;
  }): NativeResult<import("./policy-permits").MutationPermit<import("./policy-permits").IntegrationActor>> {
    return this.ctx.storage.transactionSync(() => {
      this.cleanup();
      const state = this.load();
      const revision = state?.organization.policyRevision ?? 0;
      const bound =
        state &&
        state.organization.status === "active" &&
        this.channelLinked(state, input.resource, input.actor.generation);
      const decision = decide(input.actor, "task.update", input.resource, {
        organizationId: state?.organization.id ?? "",
        policyRevision: revision,
        available: !!bound,
        workspaceActive: state?.workspaces[input.resource.id]?.status === "active",
        integration: bound ? input.actor : undefined,
      });
      if (decision.decision !== "allow" || !text(input.requestId, 200))
        return { ok: false, status: 403, reason: "integration_scope_denied", policyRevision: revision };
      const now = Date.now();
      const permit: import("./policy-permits").MutationPermit<import("./policy-permits").IntegrationActor> = {
        id: crypto.randomUUID(),
        actor: input.actor,
        action: "task.update",
        resource: input.resource,
        requestId: input.requestId,
        generation: input.actor.generation,
        policyRevision: revision,
        issuedAt: now,
        expiresAt: now + 2000,
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO mutation_permits VALUES(?,?,?,?)",
        permit.id,
        revision,
        permit.expiresAt,
        JSON.stringify(permit),
      );
      this.audit(
        permit.actor,
        permit.action,
        permit.resource,
        true,
        "permit_issued",
        revision,
        input.requestId,
        undefined,
        undefined,
        permit.id,
      );
      return { ok: true, value: permit, policyRevision: revision };
    });
  }

  /** Internal RPC: callers resolve native Persons or pass execution credentials for fresh verification. */
  async authorizeChannelRead(input: ChannelAuthorization) {
    const verified = "token" in input.actor ? await this.verifyExecution(input.actor.token) : undefined;
    // Read-only attenuation: this RPC never issues permission for mutation/control.
    if (
      ![
        "workspace.read",
        "task.read",
        "agent.view",
        "channel.update.read",
        "channel.history.read",
        "agent.private_transcript.read",
        "agent.private_screen.read",
      ].includes(input.action)
    )
      return { ok: false as const, status: 403 as const, reason: "read_action_required", policyRevision: 0 };
    const { authors, runs } = input;
    if ((authors || input.resource?.operation === "history.authors") && !validAuthors(input))
      return { ok: false as const, status: 403 as const, reason: "invalid_authors", policyRevision: 0 };
    if ((runs !== undefined || input.resource?.operation === "history.runs") && !validRuns(input))
      return { ok: false as const, status: 403 as const, reason: "invalid_runs", policyRevision: 0 };
    const audit = (allowed: boolean, reason: string, revision: number, resource = input.resource) =>
      this.audit(
        verified ?? ("token" in input.actor ? undefined : input.actor),
        input.action,
        resource,
        allowed,
        reason,
        revision,
        input.requestId,
      );
    const result = this.channelDecision(input, verified);
    if (!result.ok || PRIVATE_ACTIONS.includes(input.action))
      audit(result.ok, result.ok ? "private_read_authorized" : result.reason, result.policyRevision);
    // The reader comes first: a refused one learns nothing about any author or running agent.
    if (!result.ok) return result;
    const { policyRevision } = result;
    if (runs) {
      const { admitted, refusals } = this.#admittedRuns(input.resource, runs.list);
      for (const [reason, targetId] of refusals) audit(false, reason, policyRevision, { ...input.resource, targetId });
      const [refusal] = refusals.keys();
      if (runs.all && refusal) return { ok: false as const, status: 403 as const, reason: refusal, policyRevision };
      return {
        ok: true as const,
        value: {
          ...result.value,
          // One answer for all: it holds no longer than the first of the admitted agents' grants.
          deadline: Math.min(result.value.deadline, ...admitted.map((run) => run.deadline)),
          runs: admitted.map(({ position, from, until }): RunRange => ({ position, from, until })),
        },
        policyRevision,
      };
    }
    if (!authors) return result;
    const admitted = this.#admittedAuthors(input, authors.list);
    if (admitted.length < authors.list.length) {
      // The one trace of a hidden author, also when the reader still gets the rest of the page.
      audit(false, "author_hidden", policyRevision);
      if (authors.all) return { ok: false as const, status: 403 as const, reason: "author_hidden", policyRevision };
    }
    return { ok: true as const, value: { ...result.value, authors: admitted }, policyRevision };
  }

  /**
   * For each agent whose Events anyone allowed to view agents here may read, the part of its range
   * inside its current run: the rules of channelDecision for one target, for many at once. Call it as
   * #admittedAuthors is called. An entry ends with its own agent's grant, and names whose run it is.
   * `refusals` has the first agent for each reason to leave out an agent or a part of a range.
   */
  #admittedRuns(resource: PolicyResource, list: readonly RunEvents[], state = this.load()) {
    const admitted: StreamFlushAnswer["runs"] = [];
    const refusals = new Map<string, string>();
    const refuse = (reason: string, agentId: string) => {
      if (!refusals.has(reason)) refusals.set(reason, agentId);
    };
    const ceilings = state && this.#ceilings(state, resource.id);
    const now = Date.now();
    const latest = this.#latestRuns(
      resource.id,
      list.map((run) => run.agentId),
    );
    for (const [position, { agentId, executionId, from, until }] of list.entries()) {
      const run = latest.get(agentId);
      const grant =
        state && this.#namesCurrentRun(state, resource.id, run, executionId) && run.legacyChannel === resource.channel
          ? this.#runGrant(state, resource.id, run, now, ceilings)
          : undefined;
      if (!run || !grant) {
        refuse("target_enrollment_required", agentId);
        continue;
      }
      // A run without a usable start has no Events.
      const start = Number.isFinite(run.startedAt) ? run.startedAt : Number.POSITIVE_INFINITY;
      const range = { position, from: Math.max(from, start), until: Math.min(until, now) };
      if (range.from !== from || range.until !== until) refuse("historical_enrollment_required", agentId);
      admitted.push({ ...range, deadline: grant.expiresAt, target: this.#identityOf(run) });
    }
    return { admitted, refusals };
  }

  /**
   * The positions of the authors whose Updates anyone allowed to read Updates here may read. Call only
   * in the same synchronous step as the reader's decision, after channelLinked has tied the resource
   * to its Channel. How long an answer holds never depends on the author.
   */
  #admittedAuthors(
    { resource, targetExecutionId }: Pick<ChannelAuthorization, "resource" | "targetExecutionId">,
    list: readonly UpdateAuthor[],
    state = this.load(),
  ): number[] {
    const members = state?.workspaceMembers[resource.id] ?? {};
    const page =
      targetExecutionId === undefined
        ? undefined
        : this.identityRow<AgentExecution>("executions", targetExecutionId)?.principalId;
    const admits = (author: UpdateAuthor): boolean => {
      // A membership of any status: a Person's Updates outlive their leaving (OD-12).
      if (author.kind === "person") return targetExecutionId === undefined && Object.hasOwn(members, author.personId);
      const execution = this.identityRow<AgentExecution>("executions", author.executionId);
      if (
        !execution ||
        execution.workspaceId !== resource.id ||
        execution.legacyChannel !== resource.channel ||
        execution.legacyAgentId !== author.agentId ||
        // An agent's own page shows only the registered agent it belongs to now (OD-21).
        (targetExecutionId !== undefined && execution.principalId !== page)
      )
        return false;
      // Only revoking the agent for good hides what it wrote (OD-11): not the end of a run, its
      // grant, `disabled`, nor its owner leaving.
      const principal = this.identityRow<AgentPrincipal>("principals", execution.principalId);
      return principal?.organizationId === resource.organizationId && principal.status !== "revoked";
    };
    return list.flatMap((author, position) => (admits(author) ? [position] : []));
  }

  /** Trusted internal authority protocol; SUB is eligibility, never content or control.
   * The absolute deadline is established after credential verification and bounded by
   * the same fresh grant/session facts used by decide(). No token enters the lease.
   */
  async issueChannelLease(input: ChannelAuthorization) {
    if (!input?.actor || typeof input.actor !== "object" || !input.resource)
      return { ok: false as const, status: 403 as const, reason: "subscription_required", policyRevision: 0 };
    const verified = "token" in input.actor ? await this.verifyExecution(input.actor.token) : undefined;
    if (
      input.action !== "channel.subscribe" ||
      input.resource.operation !== "stream.subscribe" ||
      input.resource.targetId !== "stream" ||
      (!("token" in input.actor) &&
        (!Number.isFinite(input.credentialExpiresAt) || (input.credentialExpiresAt ?? 0) <= Date.now()))
    )
      return { ok: false as const, status: 403 as const, reason: "subscription_required", policyRevision: 0 };
    const result = this.channelDecision(input, verified, 5000);
    if (!result.ok) return result;
    let subject: LeaseSubject;
    if ("token" in input.actor) {
      const parsed = parseCredential(input.actor.token);
      const credential = parsed
        ? this.identityRow<StoredCredential>("execution_credentials", parsed.credentialId)
        : null;
      const execution = verified ? this.identityRow<AgentExecution>("executions", verified.executionId) : undefined;
      if (!parsed || !credential || !verified || !execution)
        return { ok: false as const, status: 403 as const, reason: "subscription_required", policyRevision: 0 };
      subject = {
        kind: "execution",
        executionId: verified.executionId,
        credentialId: parsed.credentialId,
        credentialGeneration: credential.generation,
        ownerPersonId: execution.ownerPersonId,
      };
    } else
      subject = {
        kind: "person",
        personId: input.actor.personId,
        githubId: input.actor.githubId,
        sessionExpiresAt: input.credentialExpiresAt as number,
      };
    return {
      ok: true as const,
      policyRevision: result.policyRevision,
      value: {
        workspace: input.resource.id,
        generation: input.generation,
        policyRevision: result.policyRevision,
        leaseExpiresAt: result.value.deadline,
      },
      // Beside the lease, never in it: the lease carries only IDs, revision and deadline.
      subject,
    };
  }

  /**
   * Renews a live stream's eligibility from its subject reference, with a fresh decision on
   * current authority: a new lease never outlives decision-time + 5000 ms, the credential or
   * session, or the grant. No token is presented or accepted, and nothing here can grant more
   * than issueChannelLease did: same action, operation, target and binding checks.
   */
  async renewChannelLease(input: {
    subject: LeaseSubject;
    action: string;
    resource: PolicyResource;
    generation: number;
    requestId: string;
  }) {
    const denied = { ok: false as const, status: 403 as const, reason: "subscription_required", policyRevision: 0 };
    if (
      !input ||
      !leaseSubject(input.subject) ||
      input.action !== "channel.subscribe" ||
      !input.resource ||
      input.resource.operation !== "stream.subscribe" ||
      input.resource.targetId !== "stream"
    )
      return denied;
    const subject = input.subject;
    const base = {
      action: input.action,
      resource: input.resource,
      generation: input.generation,
      requestId: input.requestId,
    };
    let result: ReturnType<Organization["channelDecision"]>;
    if (subject.kind === "person") {
      if (subject.sessionExpiresAt <= Date.now()) return denied;
      const actor: PersonActor = { kind: "person", personId: subject.personId, githubId: subject.githubId };
      if (!validPerson(actor)) return denied;
      // The same directory association every native request is checked against.
      let associated = false;
      try {
        associated = await this.env.IDENTITY_DIRECTORY.getByName("directory-v1").associated(actor);
      } catch {
        return { ...denied, status: 503 as const, reason: "authority_unavailable" };
      }
      if (!associated) return denied;
      result = this.channelDecision({ ...base, actor, credentialExpiresAt: subject.sessionExpiresAt }, undefined, 5000);
    } else {
      const organizationId = this.load()?.organization.id ?? "";
      const verified = await this.#verifyCredentialReference(
        organizationId,
        subject.credentialId,
        subject.credentialGeneration,
      );
      if (!verified || verified.executionId !== subject.executionId) return denied;
      result = this.channelDecision(
        // An execution with no secret presented: `verified` is the actor, found by reference.
        { ...base, actor: { token: "" } },
        verified,
        5000,
        subject.credentialId,
      );
    }
    if (!result.ok) return result;
    return {
      ok: true as const,
      policyRevision: result.policyRevision,
      value: {
        workspace: input.resource.id,
        generation: input.generation,
        policyRevision: result.policyRevision,
        leaseExpiresAt: result.value.deadline,
      } satisfies StreamLease,
    };
  }

  /**
   * What may go out on a linked Channel's live streams now: for each recipient the kinds of what it is
   * asked for that it may be sent, and beside them which of these authors and runs anyone may see. It
   * grants nothing and names nothing the Channel did not ask about. A refused recipient is `null` or
   * `false`, without a reason; the reason is in the audit log, once for each kind that was asked for.
   *
   * Nothing here waits, so all of it is one policy revision. That leaves out two checks of a renewal:
   * the Identity directory is asked only there, and whether an execution's run is still active on the
   * Channel is for the Channel to check, before it asks and at every send.
   */
  authorizeStreamFlush(input: StreamFlush): NativeResult<StreamFlushAnswer> {
    if (!validFlush(input)) return { ok: false, status: 403, reason: "invalid_flush", policyRevision: 0 };
    const { resource } = input;
    const state = this.load();
    const policyRevision = state?.organization.policyRevision ?? 0;
    if (!state || !this.channelLinked(state, resource, input.generation))
      return { ok: false, status: 403, reason: "binding_mismatch", policyRevision };
    const recipients = input.recipients.map((recipient) => this.#streamRecipient(state, input, recipient));
    // Without a reader who may be sent something, nobody asked about any author or run.
    const wanted = recipients.some((recipient) => recipient?.events || recipient?.agents || recipient?.tasks);
    return {
      ok: true,
      value: {
        recipients,
        authors: wanted ? this.#admittedAuthors({ resource }, input.authors, state) : [],
        runs: wanted ? this.#admittedRuns(resource, input.runs, state).admitted : [],
      },
      policyRevision,
    };
  }

  /** One recipient's part of the answer: may it have a stream here at all, and then each kind it is asked for. */
  #streamRecipient(
    state: State,
    { resource, requestId }: StreamFlush,
    { subject, ...asked }: StreamFlush["recipients"][number],
  ): StreamFlushAnswer["recipients"][number] {
    const kinds = (Object.keys(STREAM_KINDS) as (keyof StreamKinds)[]).filter((kind) => asked[kind]);
    const actor = this.#streamActor(state, resource, subject);
    const audit = (action: string, reason: string) =>
      this.audit(actor, action, resource, false, reason, state.organization.policyRevision, requestId);
    // Without the stream itself, every kind that was asked for is refused.
    const refuse = (reason: string) => {
      for (const _ of kinds) audit("channel.subscribe", reason);
      return null;
    };
    if (!actor) return refuse("invalid_actor");
    const reader = this.#readerContext(
      state,
      resource.id,
      actor,
      ANSWER_MS,
      subject.kind === "person" ? { expiresAt: subject.sessionExpiresAt } : { credentialId: subject.credentialId },
    );
    if ("refused" in reader) return refuse(reader.refused);
    if (reader.deadline <= reader.now) return refuse("credential_expired");
    const decisions = new Map<string, ReturnType<typeof decide>>();
    /** The first of these rights that the recipient does not have, and why. */
    const lacks = (...actions: readonly string[]) => {
      for (const action of actions) {
        const decision = decisions.get(action) ?? decide(actor, action, resource, reader.context);
        decisions.set(action, decision);
        if (decision.decision !== "allow") return { action, reason: decision.reason };
      }
      return undefined;
    };
    const closed = lacks("channel.subscribe");
    if (closed) return refuse(closed.reason);
    const answer = { deadline: reader.deadline, events: false, agents: false, tasks: false };
    for (const kind of kinds) {
      const missing = lacks(...STREAM_KINDS[kind]);
      if (missing) audit(missing.action, missing.reason);
      else answer[kind] = true;
    }
    return answer;
  }

  /** Whom a lease's subject names now, held to the checks of a renewal that need no await. */
  #streamActor(
    state: State,
    resource: PolicyResource,
    subject: LeaseSubject,
  ): PersonActor | VerifiedExecution | undefined {
    if (subject.kind === "person") {
      const actor: PersonActor = { kind: "person", personId: subject.personId, githubId: subject.githubId };
      return validPerson(actor) ? actor : undefined;
    }
    const verified = this.#credentialExecution(state, subject.credentialId, subject.credentialGeneration);
    return verified?.executionId === subject.executionId &&
      // A renewal asks the Channel of this run. Here that is the Channel asking, so it must be the same one.
      this.identityRow<AgentExecution>("executions", verified.executionId)?.legacyChannel === resource.channel
      ? verified
      : undefined;
  }

  /** Managed configuration RPC: only a freshly verified native repo-admin + WM may use it.
   * No credential row ever leaves this DO, even via internal RPC results. */
  async managedLangfuse(
    input: ChannelAuthorization,
    login: string,
    command: LangfuseCommand,
  ): Promise<NativeResult<ManagedLangfuseMetadata>> {
    const denied = { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 } as const;
    if (
      !command ||
      !["read", "put", "delete", "migrate.prepare", "migrate.activate"].includes(command.kind) ||
      ((command.kind === "put" || command.kind === "migrate.prepare") && !("stored" in command)) ||
      ((command.kind === "migrate.prepare" || command.kind === "migrate.activate") && !("id" in command)) ||
      !input?.actor ||
      "token" in input.actor ||
      input.actor.kind !== "person" ||
      input.action !== "workspace.manage" ||
      input.resource?.targetId !== "langfuse" ||
      input.resource.operation !==
        (command.kind === "read" ? "langfuse.read" : command.kind === "delete" ? "langfuse.delete" : "langfuse.write")
    )
      return denied;
    const initial = this.channelDecision(input);
    if (!initial.ok) return initial;
    const owner = await authorityRequest(
      async () =>
        await this.env.CHANNEL.getByName(input.resource.channel ?? "").bindingOwner(
          input.resource.channel ?? "",
          login,
          input.actor && "githubId" in input.actor ? input.actor.githubId : "",
          true,
        ),
    );
    if (!owner) return denied;
    return this.ctx.storage.transactionSync(() => {
      const admitted = this.channelDecision(input);
      if (!admitted.ok) return admitted;
      // Credential inputs originate only in the trusted Channel adapter. Validate shape
      // before storage, and never include their values in denial or audit payloads.
      if ("stored" in command) {
        const value = command.stored;
        if (
          !value ||
          !text(value.host, 500) ||
          !text(value.publicKey, 500) ||
          !text(value.secretSealed, 16000) ||
          !text(value.project?.id, 500) ||
          !text(value.project?.name, 500) ||
          !text(value.connectedBy, 200) ||
          !text(value.connectedAt, 100)
        )
          return denied;
      }
      if ("id" in command && !text(command.id, 100)) return denied;
      const store = new OrganizationLangfuse(this.ctx.storage.sql);
      if (!store.apply(input.resource.id, input.resource.channel ?? "", command)) return { ...denied, status: 409 };
      this.audit(
        admitted.value.actor,
        input.action,
        input.resource,
        true,
        `langfuse_${command.kind}`,
        admitted.policyRevision,
        input.requestId,
      );
      return {
        ok: true,
        value: store.metadata(input.resource.id, input.resource.channel ?? ""),
        policyRevision: admitted.policyRevision,
      };
    });
  }

  /** B3 credential-backed costs preparation; B4 supplies the external connector actor.
   * Keys are opened and used here, never passed to Channel or connector closures. */
  async managedLangfuseCosts(input: ChannelAuthorization, args: Record<string, unknown>, origin: string) {
    const denied = { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 } as const;
    if (
      !input?.actor ||
      input.action !== "channel.update.read" ||
      input.resource?.targetId !== "langfuse" ||
      input.resource.operation !== "langfuse.costs"
    )
      return denied;
    try {
      const admitted = await authorityRequest(async () => await this.authorizeChannelRead(input));
      if (!admitted.ok) return admitted;
      const store = new OrganizationLangfuse(this.ctx.storage.sql);
      const row = store.get(input.resource.id, input.resource.channel ?? "");
      if (row?.phase === "prepared") return denied;
      const stored = row ? JSON.parse(row.body) : null;
      const secret = sessionSecret(this.env, false);
      const keys = stored && secret ? await openKeys(secret, input.resource.channel ?? "", stored) : null;
      const beforeUse = await authorityRequest(async () => await this.authorizeChannelRead(input));
      if (
        !beforeUse.ok ||
        beforeUse.policyRevision !== admitted.policyRevision ||
        store.get(input.resource.id, input.resource.channel ?? "")?.body !== row?.body ||
        beforeUse.value.deadline <= Date.now()
      )
        return denied;
      const unavailable = async (): Promise<never> => {
        throw new Error("managed_costs_only");
      };
      const result = await costsTool.run(
        {
          repo: input.resource.channel ?? "",
          origin,
          now: Date.now(),
          github: null,
          channel: { askChannel: unavailable, askBrief: unavailable },
          langfuse: async () => (stored ? { connection: connection(stored), keys } : null),
        },
        args,
      );
      const released = await authorityRequest(async () => await this.authorizeChannelRead(input));
      const latest = store.get(input.resource.id, input.resource.channel ?? "");
      if (
        !released.ok ||
        released.policyRevision !== admitted.policyRevision ||
        latest?.phase === "prepared" ||
        latest?.body !== row?.body ||
        released.value.deadline <= Date.now()
      )
        return denied;
      // External diagnostics can reflect request credentials; never export those bytes.
      const safe = {
        ...result,
        text: keys
          ? result.text.split(keys.secretKey).join("[redacted]").split(keys.publicKey).join("[redacted]")
          : result.text,
      };
      return { ok: true as const, value: safe, policyRevision: released.policyRevision };
    } catch {
      return { ok: false as const, status: 503, reason: "authority_unavailable", policyRevision: 0 };
    }
  }

  /** Native roster only: legacy login rows cannot establish Person identity. */
  async readChannelPersons(input: ChannelAuthorization): Promise<NativeResult<{ persons: { personId: string }[] }>> {
    if (
      input.action !== "workspace.read" ||
      input.resource.operation !== "persons.read" ||
      input.resource.targetId !== "persons"
    )
      return { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 };
    const admission = await this.authorizeChannelRead(input);
    if (!admission.ok) return admission;
    // Recheck after asynchronous credential verification before touching roster
    // facts. No await between this decision, membership load and projection.
    const current = this.channelDecision(
      input,
      admission.value.actor.kind === "execution" ? admission.value.actor : undefined,
    );
    if (!current.ok) return current;
    const state = this.load();
    if (!state) return { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 };
    const persons = Object.values(state.workspaceMembers[input.resource.id] ?? {})
      .filter(
        (member) =>
          member.workspaceId === input.resource.id &&
          member.status === "active" &&
          state.members[member.personId]?.status === "active",
      )
      .map((member) => ({ personId: member.personId }))
      .sort((a, b) => a.personId.localeCompare(b.personId));
    return { ok: true, value: { persons }, policyRevision: current.policyRevision };
  }

  /** Trusted Worker/Channel RPC: actor comes from the verified native session.
   * Reservation is deliberately non-authorizing and creates no execution/credential.
   */
  prepareRegistration(input: RegistrationPreparation): NativeResult<PreparedRegistration> {
    try {
      return this.ctx.storage.transactionSync(() => {
        const state = this.load();
        const revision = state?.organization.policyRevision ?? 0;
        const denied = (): NativeResult<PreparedRegistration> => ({
          ok: false,
          status: 404,
          reason: "registration_denied",
          policyRevision: revision,
        });
        if (
          !state ||
          !validPerson(input.actor) ||
          !text(input.requestId, 128) ||
          !text(input.agentId, 256) ||
          !text(input.principalId, 256) ||
          (input.hostId !== null && !text(input.hostId, 256)) ||
          !Number.isFinite(input.credentialExpiresAt)
        )
          return denied();
        const body: unknown = JSON.parse(input.request);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new InvalidIntent();
        const request = registrationIntentRequest(body as Record<string, unknown>);
        const resource: PolicyResource = {
          kind: "workspace",
          organizationId: state.organization.id,
          id: input.workspaceId,
          channel: input.channelId,
          targetId: input.agentId,
          ownerPersonId: input.actor.personId,
          hostId: input.hostId ?? undefined,
          operation: "agent.register.prepare",
        };
        if (!this.channelLinked(state, resource, input.generation)) return denied();
        const context = { ...this.context(state, input.actor, input.workspaceId, false, true), managedPolicy: true };
        // START remains manager-only; HAND independently attests the verified owner session.
        if (
          ["agent.execution.start", "agent.handoff.cross_owner"].some(
            (action) => decide(input.actor, action, resource, context).decision !== "allow",
          )
        )
          return denied();
        const principal = this.identityRow<AgentPrincipal>("principals", input.principalId);
        const grant = this.grantFor(input.principalId, input.workspaceId);
        const now = Date.now();
        if (
          !principal ||
          !grant ||
          !managesPrincipal(state, input.actor.personId, principal) ||
          !effectiveActions(
            state,
            principal,
            grant,
            this.identityCeiling(state.organization.id),
            this.identityCeiling(input.workspaceId),
            now,
          ).length
        )
          return denied();
        const expiresAt = Math.min(now + 30_000, grant.expiresAt, input.credentialExpiresAt);
        if (expiresAt <= now) return denied();
        const reservations = new RegistrationReservations(this.ctx.storage.sql);
        const existing = this.ctx.storage.sql
          .exec<{ id: string }>(
            "SELECT id FROM registration_reservations WHERE workspace=? AND generation=? AND actor=? AND request_id=?",
            input.workspaceId,
            input.generation,
            input.actor.personId,
            input.requestId,
          )
          .toArray()[0];
        if (existing) {
          const previous = reservations.get(existing.id);
          if (
            !previous ||
            previous.payload.request !== request ||
            previous.payload.principalId !== input.principalId ||
            previous.payload.agentId !== input.agentId ||
            previous.payload.hostId !== input.hostId
          )
            throw new IntentConflict();
          // Observing an old key must never mint fresh receipts or resurrect a handoff.
          throw new IntentConflict();
        }
        const reservation: RegistrationReservation = {
          reservationId: crypto.randomUUID(),
          intentId: crypto.randomUUID(),
          organizationId: state.organization.id,
          workspaceId: input.workspaceId,
          channelId: input.channelId,
          generation: input.generation,
          actorPersonId: input.actor.personId,
          actorGithubId: input.actor.githubId,
          principalId: input.principalId,
          executionId: `${state.organization.id}:${crypto.randomUUID()}`,
          agentId: input.agentId,
          hostId: input.hostId,
          ownerPersonId: input.actor.personId,
          requestId: input.requestId,
          request,
          startPermitId: crypto.randomUUID(),
          handoffPermitId: crypto.randomUUID(),
          policyRevision: revision,
          createdAt: now,
          expiresAt,
        };
        const permits = ["agent.execution.start", "agent.handoff.cross_owner"].map(
          (action, index): MutationPermit => ({
            id: index === 0 ? reservation.startPermitId : reservation.handoffPermitId,
            actor: input.actor,
            action,
            resource: { ...resource, operation: `agent.register.prepare:${reservation.intentId}` },
            requestId: input.requestId,
            generation: input.generation,
            policyRevision: revision,
            issuedAt: now,
            expiresAt: Math.min(now + 2000, expiresAt),
          }),
        ) as [MutationPermit, MutationPermit];
        reservations.reserve(reservation, now);
        this.ctx.storage.sql.exec("DELETE FROM mutation_permits WHERE expires<=?", now);
        if (
          this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM mutation_permits").one().n + 2 >
          MANAGED_RECORD_CAP
        )
          throw new Error("registration_capacity");
        for (const permit of permits)
          this.ctx.storage.sql.exec(
            "INSERT INTO mutation_permits VALUES(?,?,?,?)",
            permit.id,
            revision,
            permit.expiresAt,
            JSON.stringify(permit),
          );
        return { ok: true, value: { reservation, permits }, policyRevision: revision };
      });
    } catch (error) {
      return {
        ok: false,
        status:
          error instanceof IntentConflict
            ? 409
            : error instanceof InvalidIntent || error instanceof SyntaxError
              ? 400
              : 503,
        reason: "registration_unavailable",
        policyRevision: this.load()?.organization.policyRevision ?? 0,
      };
    }
  }

  /** Fresh central decision plus lifecycle narrowing. Never a positive authorization cache. */
  private registrationCurrent(reservation: RegistrationReservation): number | false {
    const state = this.load();
    if (!state || state.organization.policyRevision < reservation.policyRevision) return false;
    const actor: PersonActor = {
      kind: "person",
      personId: reservation.actorPersonId,
      githubId: reservation.actorGithubId,
    };
    const resource: PolicyResource = {
      kind: "workspace",
      organizationId: reservation.organizationId,
      id: reservation.workspaceId,
      channel: reservation.channelId,
      targetId: reservation.agentId,
      ownerPersonId: reservation.ownerPersonId,
      hostId: reservation.hostId ?? undefined,
      operation: `agent.register.apply:${reservation.intentId}`,
    };
    if (!this.channelLinked(state, resource, reservation.generation)) return false;
    let deadline = reservation.expiresAt;
    const context = { ...this.context(state, actor, reservation.workspaceId, false, true), managedPolicy: true };
    for (const action of ["agent.execution.start", "agent.handoff.cross_owner"]) {
      if (decide(actor, action, resource, context).decision !== "allow") return false;
    }
    const request = JSON.parse(reservation.request) as { continues?: string };
    if (request.continues) {
      const target = this.consentTarget(reservation.workspaceId, request.continues, reservation.channelId);
      if (!target) return false;
      const predecessor = this.channelDecision({
        actor,
        action: "agent.handoff.cross_owner",
        generation: reservation.generation,
        requestId: reservation.requestId,
        targetExecutionId: target.id,
        resource: {
          ...resource,
          targetId: request.continues,
          ownerPersonId: target.ownerPersonId,
          operation: "agent.handoff",
        },
      });
      if (!predecessor.ok) return false;
      deadline = Math.min(deadline, predecessor.value.deadline);
    }
    const principal = this.identityRow<AgentPrincipal>("principals", reservation.principalId);
    const grant = this.grantFor(reservation.principalId, reservation.workspaceId);
    if (grant) deadline = Math.min(deadline, grant.expiresAt);
    return principal &&
      grant &&
      managesPrincipal(state, actor.personId, principal) &&
      effectiveActions(
        state,
        principal,
        grant,
        this.identityCeiling(state.organization.id),
        this.identityCeiling(reservation.workspaceId),
        Date.now(),
      ).length
      ? deadline
      : false;
  }

  private async registrationProof(
    ack: RegistrationAcknowledgement,
    cancellation = false,
  ): Promise<RegistrationProof | null> {
    const stored = new RegistrationReservations(this.ctx.storage.sql).get(ack.reservationId);
    if (
      !stored ||
      !Object.keys(ack).every(
        (key) => stored.payload[key as keyof RegistrationReservation] === ack[key as keyof RegistrationAcknowledgement],
      )
    )
      return null;
    const proof = await authorityRequest(
      async () =>
        await this.env.CHANNEL.getByName(stored.payload.channelId).preparedRegistrationProof(ack, cancellation),
    );
    if (!proof) return null;
    const p = stored.payload;
    const local = proof.payload;
    if (
      local.organizationId !== p.organizationId ||
      local.actorPersonId !== p.actorPersonId ||
      local.actorGithubId !== p.actorGithubId ||
      local.principalId !== p.principalId ||
      local.agentId !== p.agentId ||
      local.hostId !== p.hostId ||
      local.ownerPersonId !== p.ownerPersonId ||
      local.requestId !== p.requestId ||
      local.request !== p.request ||
      local.policyRevision !== p.policyRevision ||
      local.createdAt !== p.createdAt ||
      local.expiresAt !== p.expiresAt
    )
      return null;
    return proof;
  }

  /** Activation is unusable until Channel apply AND completion acknowledgement. */
  async activateRegistration(ack: RegistrationAcknowledgement): Promise<NativeResult<MutationPermit>> {
    try {
      const proof = await this.registrationProof(ack);
      return this.ctx.storage.transactionSync(() => {
        const reservations = new RegistrationReservations(this.ctx.storage.sql);
        const record = reservations.get(ack.reservationId);
        if (proof?.state !== "prepared" || !record || !this.registrationCurrent(record.payload))
          return {
            ok: false,
            status: 404,
            reason: "registration_denied",
            policyRevision: this.load()?.organization.policyRevision ?? 0,
          };
        const activated = reservations.activate(ack);
        const p = activated.payload;
        const authorityDeadline = this.registrationCurrent(p);
        if (!authorityDeadline) throw new Error("registration_denied");
        const request = JSON.parse(p.request) as { cli: string; sessionId: string };
        const execution: AgentExecution = {
          id: p.executionId,
          principalId: p.principalId,
          workspaceId: p.workspaceId,
          ownerPersonId: p.ownerPersonId,
          cli: request.cli,
          startedAt: Date.now(),
          lastSeen: Date.now(),
          status: "active",
          credentialGeneration: 0,
          legacyAgentId: p.agentId,
          sessionReference: request.sessionId,
          legacyChannel: p.channelId,
        };
        // A retry may observe the same activation; never revive an ended execution.
        const previous = this.identityRow<AgentExecution>("executions", p.executionId);
        if (previous && previous.status !== "active") throw new Error("registration_denied");
        if (!previous) {
          if (
            this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM executions").one().n >=
            MANAGED_RECORD_CAP
          )
            throw new Error("registration_capacity");
          this.ctx.storage.sql.exec(
            "INSERT INTO executions VALUES(?,?,?)",
            p.executionId,
            JSON.stringify(execution),
            "{}",
          );
        }
        const now = Date.now();
        this.ctx.storage.sql.exec("DELETE FROM mutation_permits WHERE expires<=?", now);
        if (
          this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM mutation_permits").one().n >=
          MANAGED_RECORD_CAP
        )
          throw new Error("registration_capacity");
        const permit: MutationPermit = {
          id: crypto.randomUUID(),
          actor: { kind: "person", personId: p.actorPersonId, githubId: p.actorGithubId },
          action: "agent.execution.start",
          resource: {
            kind: "workspace",
            organizationId: p.organizationId,
            id: p.workspaceId,
            channel: p.channelId,
            targetId: p.agentId,
            ownerPersonId: p.ownerPersonId,
            hostId: p.hostId ?? undefined,
            operation: `agent.register.apply:${p.intentId}`,
          },
          requestId: p.requestId,
          generation: p.generation,
          policyRevision: this.load()?.organization.policyRevision ?? 0,
          issuedAt: now,
          expiresAt: Math.min(now + 2000, p.expiresAt, authorityDeadline),
        };
        this.ctx.storage.sql.exec(
          "INSERT INTO mutation_permits VALUES(?,?,?,?)",
          permit.id,
          permit.policyRevision,
          permit.expiresAt,
          JSON.stringify(permit),
        );
        this.audit(
          permit.actor,
          permit.action,
          permit.resource,
          true,
          "permit_issued",
          permit.policyRevision,
          permit.requestId,
          undefined,
          undefined,
          permit.id,
        );
        return { ok: true, value: permit, policyRevision: permit.policyRevision };
      });
    } catch {
      return {
        ok: false,
        status: 503,
        reason: "registration_activation_unavailable",
        policyRevision: this.load()?.organization.policyRevision ?? 0,
      };
    }
  }

  /** Cancellation is a bound-Channel lifecycle operation, never an ID-only API. */
  async cancelRegistration(ack: RegistrationAcknowledgement): Promise<boolean> {
    const proof = await this.registrationProof(ack, true);
    if (!proof || !["cancelling", "applied", "applied-failed"].includes(proof.state)) return false;
    return this.ctx.storage.transactionSync(() => {
      const reservations = new RegistrationReservations(this.ctx.storage.sql);
      const record = reservations.get(ack.reservationId);
      if (!record) return false;
      const applied = proof.state === "applied" || proof.state === "applied-failed";
      reservations.cancel(ack, applied);
      const execution = this.identityRow<AgentExecution>("executions", ack.executionId);
      if (execution) {
        execution.status = "ended";
        execution.endedAt = Date.now();
        this.ctx.storage.sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(execution), execution.id);
        this.invalidateHostEnrollment(execution.id);
      }
      return true;
    });
  }

  /** Sole enrollment writer. Channel applied proof and current authority are
   * checked after credential preparation; both local SQL commits are synchronous.
   */
  async completeRegistration(ack: RegistrationAcknowledgement): Promise<NativeResult<IdentityValue>> {
    try {
      const record = new RegistrationReservations(this.ctx.storage.sql).get(ack.reservationId);
      if (!record) return { ok: false, status: 404, reason: "registration_denied", policyRevision: 0 };
      const prepared = await prepareCredential(record.payload.organizationId);
      const proof = await this.registrationProof(ack);
      return this.ctx.storage.transactionSync(() => {
        const reservations = new RegistrationReservations(this.ctx.storage.sql);
        const current = reservations.get(ack.reservationId);
        const revision = this.load()?.organization.policyRevision ?? 0;
        const execution = this.identityRow<AgentExecution>("executions", ack.executionId);
        if (
          !current ||
          !proof ||
          !["applied", "completed"].includes(proof.state) ||
          !this.registrationCurrent(current.payload) ||
          execution?.status !== "active"
        )
          return { ok: false, status: 404, reason: "registration_denied", policyRevision: revision };
        if (current.state === "completed") return { ok: true, value: { execution }, policyRevision: revision };
        const grant = this.grantFor(execution.principalId, execution.workspaceId);
        const expiresAt = grant && credentialExpiry(Date.now(), undefined, grant.expiresAt);
        if (!expiresAt) throw new Error("registration_expired");
        const completed = reservations.complete(ack);
        new RegistrationEnrollments(this.ctx.storage.sql).complete(completed);
        execution.credentialGeneration++;
        this.ctx.storage.sql.exec("UPDATE executions SET body=? WHERE id=?", JSON.stringify(execution), execution.id);
        const credential: StoredCredential = {
          id: prepared.id,
          executionId: execution.id,
          principalId: execution.principalId,
          workspaceId: execution.workspaceId,
          generation: execution.credentialGeneration,
          expiresAt,
          digest: prepared.digest,
        };
        this.identityWrite("execution_credentials", credential.id, credential);
        const { digest: _digest, ...metadata } = credential;
        return {
          ok: true,
          value: { execution, credential: metadata, secret: prepared.token },
          policyRevision: revision,
        };
      });
    } catch {
      return {
        ok: false,
        status: 503,
        reason: "registration_completion_unavailable",
        policyRevision: this.load()?.organization.policyRevision ?? 0,
      };
    }
  }

  /** Internal authority RPC; HTTP adapters must resolve the Person, never accept body actors. */
  async issueMutationPermit(
    input: ChannelAuthorization,
    repoAdminLogin?: string,
  ): Promise<NativeResult<MutationPermit>> {
    // Configuration journal/deletion permits retain the additional fresh GitHub
    // predicate in the authority, rather than treating WM as repo ownership.
    if (input.resource?.operation?.startsWith("langfuse.")) {
      if (!repoAdminLogin) return { ok: false, status: 403, reason: "resource_denied", policyRevision: 0 };
      const admin = await this.managedLangfuse(
        { ...input, resource: { ...input.resource, operation: "langfuse.read" } },
        repoAdminLogin,
        { kind: "read" },
      );
      if (!admin.ok) return admin;
    }
    const verified = "token" in input.actor ? await this.verifyExecution(input.actor.token) : undefined;
    return this.ctx.storage.transactionSync(() => {
      this.#pruneAudit(AUDIT_CLEANUP);
      const result = this.channelDecision(input, verified);
      if (!result.ok) return result;
      const { actor, deadline } = result.value;
      const revision = result.policyRevision;
      // These foundations cover Channel local commits; lifecycle/admin writes stay in their existing Org transactions.
      if (
        ![
          "task.claim",
          "task.update",
          "channel.update.write",
          "agent.directive.send",
          "agent.handoff.cross_owner",
          "agent.execution.start",
          "agent.grant.manage",
          "workspace.manage",
        ].includes(input.action) &&
        !(
          input.action === "workspace.read" &&
          (input.resource.operation === "host.spawn.cancel" ||
            (input.resource.operation === "presence.join" &&
              actor.kind === "person" &&
              input.resource.targetId === actor.personId))
        )
      )
        return { ok: false, status: 403, reason: "unsupported_permit_action", policyRevision: revision };
      return this.#mintPermit(input, actor, deadline, revision);
    });
  }

  /**
   * B4a-3: a permit for one frame of an admitted agent's stream. A socket holds no secret, only
   * the reference that renews its lease, so this verifies that reference as renewal does and
   * then decides the frame's own action on current authority. It is an allowlist: only an
   * execution, only `hook` and `proxy` (`channel.update.write` on `frame.hook` or `frame.proxy`),
   * and only itself as the target. Later slices add their frames here. The permit is for one use,
   * like any other. `decide()` refuses for more than one reason: when it is that the execution's
   * own verified actions leave this one out, the refusal says so (`STREAM_ACTION_DENIED`).
   */
  async issueStreamPermit(input: {
    subject: LeaseSubject;
    action: string;
    resource: PolicyResource;
    generation: number;
    requestId: string;
  }): Promise<NativeResult<MutationPermit>> {
    const denied = { ok: false as const, status: 403 as const, reason: "stream_permit_denied", policyRevision: 0 };
    if (
      !input ||
      !leaseSubject(input.subject) ||
      input.subject.kind !== "execution" ||
      input.action !== "channel.update.write" ||
      !input.resource ||
      (input.resource.operation !== "frame.hook" && input.resource.operation !== "frame.proxy") ||
      input.resource.targetId !== input.subject.executionId
    )
      return denied;
    const { executionId, credentialId, credentialGeneration } = input.subject;
    const verified = await this.#verifyCredentialReference(
      this.load()?.organization.id ?? "",
      credentialId,
      credentialGeneration,
    );
    if (!verified || verified.executionId !== executionId) return denied;
    return this.ctx.storage.transactionSync(() => {
      // Frames mint far more permits and audit rows than the periodic cleanup removes, so each takes its share out.
      this.#pruneExpiredPermits(Date.now());
      this.#pruneAudit(AUDIT_CLEANUP);
      const decided = {
        action: input.action,
        resource: input.resource,
        generation: input.generation,
        requestId: input.requestId,
        // No secret is presented: `verified` is the actor, found by reference.
        actor: { token: "" },
      };
      const result = this.channelDecision(decided, verified, 2000, credentialId);
      if (!result.ok)
        return result.reason === "execution_scope_denied" && !verified.actions.includes(input.action)
          ? { ...result, reason: STREAM_ACTION_DENIED }
          : result;
      return this.#mintPermit(decided, result.value.actor, result.value.deadline, result.policyRevision);
    });
  }

  /** Writes a decided permit and its audit record. Caller holds the transaction the decision was made in. */
  #mintPermit(
    input: ChannelAuthorization,
    actor: MutationPermit["actor"],
    deadline: number,
    revision: number,
  ): NativeResult<MutationPermit> {
    const now = Date.now();
    const deny = (reason: string): NativeResult<MutationPermit> => ({
      ok: false,
      status: 403,
      reason,
      policyRevision: revision,
    });
    if (deadline <= now) return deny("permit_expired");
    const permit: MutationPermit = {
      id: crypto.randomUUID(),
      actor,
      action: input.action,
      resource: input.resource,
      requestId: input.requestId,
      generation: input.generation,
      policyRevision: revision,
      issuedAt: now,
      expiresAt: deadline,
    };
    // Resource serialization is deliberately bounded to known identifiers, not arbitrary request content.
    if (resourceKey(input.resource).length > 2000) return deny("invalid_resource");
    this.ctx.storage.sql.exec(
      "INSERT INTO mutation_permits VALUES(?,?,?,?)",
      permit.id,
      revision,
      deadline,
      JSON.stringify(permit),
    );
    this.audit(
      actor,
      input.action,
      input.resource,
      true,
      "permit_issued",
      revision,
      input.requestId,
      undefined,
      undefined,
      permit.id,
    );
    return { ok: true, value: permit, policyRevision: revision };
  }

  #pruneExpiredPermits(now: number): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM mutation_permits WHERE id IN (SELECT id FROM mutation_permits WHERE expires<=? LIMIT 100)",
      now,
    );
  }
  /** Removes at most `limit` audit rows whose own retention is over, oldest first. */
  #pruneAudit(limit: number, now = Date.now()): void {
    let left = limit;
    for (const { index, where, keptMs } of Object.values(AUDIT_KINDS))
      left -= this.ctx.storage.sql
        .exec(
          `DELETE FROM audit WHERE id IN (
            SELECT id FROM audit INDEXED BY ${index} WHERE ${where} AND timestamp<? ORDER BY timestamp, id LIMIT ?
          ) RETURNING id`,
          now - keptMs,
          left,
        )
        .toArray().length;
  }
  #auditExpired(now = Date.now()): boolean {
    return Object.values(AUDIT_KINDS).some(
      ({ index, where, keptMs }) =>
        this.ctx.storage.sql
          .exec(`SELECT 1 FROM audit INDEXED BY ${index} WHERE ${where} AND timestamp<? LIMIT 1`, now - keptMs)
          .toArray().length > 0,
    );
  }
  /** Internal audit sink. Historical outcomes confer no present content or mutation authority. */
  recordChannelOutcomes(batch: import("./managed-outcomes").ManagedOutcome[]): string[] {
    if (!Array.isArray(batch) || batch.length < 1 || batch.length > OUTCOME_BATCH_SIZE) return [];
    // An unverifiable historical row cannot poison unrelated evidence in the batch.
    // Each acknowledgment still follows its own atomic, fully validated audit append.
    const seen = new Map<string, string>();
    for (const candidate of batch) {
      if (!candidate || typeof candidate !== "object") continue;
      const outcome = managedOutcome(candidate.table, candidate.id, candidate);
      if (!outcome) continue;
      const id = outcomeAuditId(outcome);
      const body = canonical(outcome);
      if (seen.has(id) && seen.get(id) !== body) return [];
      seen.set(id, body);
    }
    return batch.flatMap((candidate) => this.#recordChannelOutcome(candidate));
  }
  #recordChannelOutcome(candidate: import("./managed-outcomes").ManagedOutcome): string[] {
    const batch = [candidate];
    const state = this.load();
    if (!state || !this.env.ORGANIZATION.idFromName(state.organization.id).equals(this.ctx.id)) return [];
    const records: { id: string; body: string; at: number }[] = [];
    for (const candidate of batch) {
      if (!candidate || typeof candidate !== "object") return [];
      const outcome = managedOutcome(candidate.table, candidate.id, candidate);
      if (
        !outcome ||
        outcome.resource.organizationId !== state.organization.id ||
        workspaceParent(outcome.resource.id) !== state.organization.id ||
        !state.workspaces[outcome.resource.id] ||
        !POLICY_ACTIONS.includes(outcome.action)
      )
        return [];
      // Accept historical commits after revocation/unlink, but never from a foreign Channel.
      const linked = this.ctx.storage.sql
        .exec(
          "SELECT id FROM binding_operations WHERE json_extract(body, '$.workspaceId')=? AND json_extract(body, '$.repo')=? AND json_extract(body, '$.mode')='bind' AND json_extract(body, '$.phase')='done' LIMIT 1",
          outcome.resource.id,
          outcome.resource.channel,
        )
        .toArray().length;
      if (!linked) return [];
      const actor = outcome.actor;
      if (actor.kind === "person") {
        if (!state.members[actor.personId]) return [];
      } else if (actor.kind === "execution") {
        const execution = this.identityRow<AgentExecution>("executions", actor.executionId);
        if (
          !execution ||
          execution.principalId !== actor.principalId ||
          execution.workspaceId !== outcome.resource.id ||
          actor.workspaceId !== outcome.resource.id
        )
          return [];
      } else if (actor.kind === "integration") {
        // Exact issued audit fact below is the durable proof after the short receipt expires.
        if (
          actor.provider !== "github" ||
          actor.repository !== outcome.resource.channel ||
          actor.workspaceId !== outcome.resource.id ||
          !["github.mirror", "github.code", "github.coordination"].includes(outcome.resource.operation ?? "")
        )
          return [];
      } else return [];
      // Correlate to a decision actually issued here. The internal sink cannot mint authority.
      // Pre-export rows used permit id as their key; recover its request id while retained.
      const permit = this.identityRow<MutationPermit>("mutation_permits", outcome.id);
      const requestId = permit?.requestId ?? outcome.requestId;
      const decisions = this.ctx.storage.sql
        .exec<{ body: string }>(
          "SELECT body FROM audit WHERE json_extract(body, '$.requestId')=? AND json_extract(body, '$.reason')='permit_issued' AND json_extract(body, '$.policyRevision')=? LIMIT 10",
          requestId,
          outcome.policyRevision,
        )
        .toArray();
      if (
        !decisions.some(({ body }) => {
          const decision = JSON.parse(body) as AdminAuditRecord;
          return (
            (outcome.table === "managed_outcome_outbox"
              ? decision.mutationId === outcome.id || (!decision.mutationId && permit?.id === outcome.id)
              : outcome.id === requestId) &&
            decision.action === outcome.action &&
            canonical(decision.actor) === canonical(outcome.actor) &&
            canonical(decision.resource) === canonical(outcome.resource) &&
            decision.timestamp <= outcome.at
          );
        })
      )
        return [];
      const id = outcomeAuditId(outcome);
      const denied = ["local_restriction_denied", "update_budget_exhausted", "pr_failed", "issue_failed"].includes(
        outcome.outcome,
      );
      const record: AdminAuditRecord = {
        id,
        timestamp: outcome.at,
        requestId,
        ...(outcome.table === "managed_outcome_outbox" ? { mutationId: outcome.id } : {}),
        actor,
        action: outcome.action,
        resource: outcome.resource,
        policyRevision: outcome.policyRevision,
        decision: denied ? "deny" : "allow",
        outcome:
          outcome.outcome.startsWith("external_") || outcome.outcome.startsWith("pr_")
            ? (outcome.outcome as AdminAuditRecord["outcome"])
            : denied
              ? "denied"
              : "committed",
        reason: `channel_outcome:${outcome.outcome}${outcome.issue === undefined ? "" : `:${outcome.issue}`}`,
      };
      const body = canonical(record);
      const existing = this.ctx.storage.sql
        .exec<{ body: string }>("SELECT body FROM audit WHERE id=?", id)
        .toArray()[0];
      // Conflicting replay never overwrites an immutable audit fact or acknowledges it.
      if ((existing && existing.body !== body) || records.some((record) => record.id === id && record.body !== body))
        return [];
      records.push({ id, body, at: outcome.at });
    }
    return this.ctx.storage.transactionSync(() => {
      for (const record of records)
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO audit VALUES(?,?,?,?,1,?)",
          record.id,
          record.at,
          record.body,
          null,
          record.at,
        );
      return records.map((record) => record.id);
    });
  }
  private enqueue(person: string) {
    this.ctx.storage.sql.exec(
      "INSERT INTO directory_outbox VALUES(?,?) ON CONFLICT(person) DO UPDATE SET generation=excluded.generation",
      person,
      crypto.randomUUID(),
    );
    this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 1000));
  }
  override async alarm() {
    try {
      this.ctx.storage.transactionSync(() => {
        this.cleanup();
        this.#pruneAudit(AUDIT_ALARM_CLEANUP);
      });
      await Promise.all([this.repairDirectory(), this.deliverPolicyInvalidations(Date.now() + 2000)]);
    } finally {
      const pending =
        this.ctx.storage.sql.exec("SELECT person FROM directory_outbox LIMIT 1").toArray().length ||
        new PolicyInvalidations(this.ctx.storage.sql).pending() ||
        this.#auditExpired();
      await this.ctx.storage.setAlarm(Date.now() + (pending ? 60_000 : DAY));
    }
  }
  private audit(
    actor: unknown,
    action: string,
    resource: PolicyResource,
    allowed: boolean,
    reason: string,
    revision: number,
    requestId: string,
    command?: OrganizationCommand,
    identityTarget?: AdminAuditRecord["target"],
    mutationId?: string,
  ) {
    const now = Date.now();
    // One redacted denial per actor/action/resource/reason/minute bounds amplification.
    // Execution actors reach this seam only from internal authenticated adapters.
    // Retain attribution only when the referenced authoritative association matches.
    const candidate =
      actor && typeof actor === "object" && "kind" in actor && actor.kind === "execution"
        ? (actor as Partial<VerifiedExecution>)
        : undefined;
    const execution =
      candidate && typeof candidate.executionId === "string"
        ? this.identityRow<AgentExecution>("executions", candidate.executionId)
        : undefined;
    const mirrorActor =
      actor && typeof actor === "object" && "kind" in actor && actor.kind === "integration"
        ? (actor as Partial<import("./policy-permits").IntegrationActor>)
        : undefined;
    const integration: import("./policy-permits").IntegrationActor | undefined =
      mirrorActor?.provider === "github" &&
      typeof mirrorActor.repository === "string" &&
      mirrorActor.repository === resource.channel &&
      mirrorActor.workspaceId === resource.id &&
      typeof mirrorActor.generation === "number" &&
      Number.isSafeInteger(mirrorActor.generation) &&
      mirrorActor.generation > 0 &&
      ["github.mirror", "github.code", "github.coordination"].includes(resource.operation ?? "")
        ? {
            kind: "integration",
            provider: "github",
            repository: mirrorActor.repository,
            workspaceId: mirrorActor.workspaceId,
            generation: mirrorActor.generation,
          }
        : undefined;
    const safeActor: AdminAuditRecord["actor"] = validPerson(actor)
      ? { kind: "person", personId: actor.personId }
      : execution &&
          execution.id === candidate?.executionId &&
          execution.principalId === candidate.principalId &&
          execution.workspaceId === candidate.workspaceId
        ? {
            kind: "execution",
            executionId: execution.id,
            principalId: execution.principalId,
            workspaceId: execution.workspaceId,
          }
        : (integration ?? { kind: "unknown" });
    const bucket = allowed
      ? null
      : canonical([safeActor, action.slice(0, 80), resource.id.slice(0, 100), reason, Math.floor(now / 60_000)]);
    const record: AdminAuditRecord = {
      id: crypto.randomUUID(),
      timestamp: now,
      requestId: requestId.slice(0, 100),
      actor: safeActor,
      action: action.slice(0, 80),
      resource: { ...resource, id: resource.id.slice(0, 100) },
      decision: allowed ? "allow" : "deny",
      outcome: allowed ? "committed" : "denied",
      reason,
      policyRevision: revision,
      ...(mutationId ? { mutationId: mutationId.slice(0, 100) } : {}),
      target:
        identityTarget ??
        (command && "personId" in command
          ? { kind: "person", id: command.personId }
          : command?.kind === "invitation.accept"
            ? { kind: "invitation", id: command.invitationId }
            : undefined),
    };
    this.ctx.storage.sql.exec(
      "INSERT INTO audit VALUES(?,?,?,?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1,last_timestamp=excluded.last_timestamp",
      record.id,
      now,
      JSON.stringify(record),
      bucket,
      now,
    );
  }
  private cleanup() {
    const now = Date.now();
    this.#pruneExpiredPermits(now);
    this.ctx.storage.sql.exec(
      "DELETE FROM redemption_codes WHERE digest IN (SELECT digest FROM redemption_codes WHERE retain_until<=? LIMIT 100)",
      now,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM replay WHERE scope IN (SELECT scope FROM replay WHERE expires<=? LIMIT 100)",
      now,
    );
    this.#pruneAudit(AUDIT_CLEANUP, now);
  }
  private context(
    state: State,
    actor: PersonActor,
    workspaceId?: string,
    metadataOnly = false,
    identityPolicy = false,
  ) {
    return {
      available: true,
      organizationId: state.organization.id,
      policyRevision: state.organization.policyRevision,
      organizationMembership: state.members[actor.personId],
      workspaceMembership: workspaceId ? state.workspaceMembers[workspaceId]?.[actor.personId] : undefined,
      workspaceActive: workspaceId ? state.workspaces[workspaceId]?.status === "active" : undefined,
      metadataOnly,
      identityPolicy,
    };
  }
  async mutate(input: NativeMutation): Promise<NativeResult<MutationValue>> {
    const invitationTarget =
      input.command.kind === "invitation.create" && input.command.workspaceId
        ? await this.env.IDENTITY_DIRECTORY.getByName("directory-v1").personForGithub(input.command.githubId)
        : null;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(input.requestFingerprint ?? canonical([input.command, input.expectedRevision])),
    );
    const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return this.ctx.storage.transactionSync(() => {
      this.cleanup();
      const state = this.load();
      if (!state) return { ok: false, status: 404, reason: "not_found", policyRevision: 0 };
      const { actor, command: c } = input;
      const revision = state.organization.policyRevision;
      const workspaceId = "workspaceId" in c ? c.workspaceId : undefined;
      const workspaceResource = workspaceId;
      const resource: PolicyResource = {
        kind: workspaceResource ? "workspace" : "organization",
        organizationId: state.organization.id,
        id: workspaceResource ? workspaceId : state.organization.id,
      };
      const refuse = (reason: string, status: 400 | 403 | 409 = 403): NativeResult<MutationValue> => {
        this.audit(
          actor,
          c.kind,
          resource,
          false,
          reason,
          revision,
          typeof input.requestId === "string" ? input.requestId : "invalid",
        );
        return { ok: false, status, reason, policyRevision: revision };
      };
      if (!validPerson(actor) || !text(input.key, 128) || !text(input.requestId, 100))
        return refuse("invalid_request", 400);
      if (workspaceId && (workspaceParent(workspaceId) !== state.organization.id || !state.workspaces[workspaceId]))
        return refuse("resource_denied");
      const action =
        c.kind === "organization.rename"
          ? "organization.manage"
          : c.kind === "organization.member" || (c.kind === "invitation.create" && !workspaceId)
            ? "organization.member.manage"
            : c.kind === "workspace.create"
              ? "workspace.create"
              : c.kind === "workspace.update"
                ? "workspace.manage"
                : c.kind === "workspace.member" || c.kind === "invitation.create"
                  ? "workspace.member.manage"
                  : "invitation.accept";
      const invitation = c.kind === "invitation.accept" ? state.invitations[c.invitationId] : undefined;
      if (c.kind === "invitation.accept") {
        if (!invitation || invitation.githubId !== actor.githubId) return refuse("invitation_denied");
      } else if (decide(actor, action, resource, this.context(state, actor, workspaceId)).decision !== "allow")
        return refuse("action_denied");
      const scope = canonical([actor.personId, input.key]);
      const replay = this.ctx.storage.sql
        .exec<{ fingerprint: string; result: string }>(
          "SELECT fingerprint,result FROM replay WHERE scope=? AND expires>?",
          scope,
          Date.now(),
        )
        .toArray()[0];
      if (replay)
        return replay.fingerprint === fingerprint
          ? (JSON.parse(replay.result) as NativeResult<MutationValue>)
          : refuse("idempotency_conflict", 409);
      if (input.expectedRevision !== undefined && input.expectedRevision !== revision)
        return refuse("stale_revision", 409);
      if (
        (c.kind === "organization.rename" ||
          c.kind === "workspace.update" ||
          c.kind === "organization.member" ||
          c.kind === "workspace.member") &&
        input.expectedRevision === undefined
      )
        return refuse("revision_required", 400);
      const now = Date.now();
      let value: MutationValue;
      switch (c.kind) {
        case "organization.rename":
          if (!text(c.name)) return refuse("invalid_name", 400);
          state.organization.name = c.name;
          value = state.organization;
          break;
        case "organization.member": {
          if (!orgRole(c.role) || !["active", "revoked"].includes(c.status)) return refuse("invalid_membership", 400);
          if (!validPerson({ ...actor, personId: c.personId })) return refuse("invalid_person", 400);
          const existing = state.members[c.personId];
          // New org membership requires invitee acceptance; no direct enrollment.
          if (!existing || (existing.status !== "active" && c.status === "active"))
            return refuse("invitation_required");
          if ((existing.role === "owner" || c.role === "owner") && state.members[actor.personId]?.role !== "owner")
            return refuse("owner_required");
          if (
            existing.role === "owner" &&
            (c.role !== "owner" || c.status !== "active") &&
            Object.values(state.members).filter((m) => m.role === "owner" && m.status === "active").length === 1
          )
            return refuse("last_owner");
          value = state.members[c.personId] = {
            personId: c.personId,
            role: c.role,
            status: c.status,
            grantedBy: actor.personId,
            grantedAt: now,
          };
          this.enqueue(c.personId);
          break;
        }
        case "workspace.create": {
          if (
            !text(c.name) ||
            typeof c.description !== "string" ||
            c.description.length > 2000 ||
            c.acceptManager !== true
          )
            return refuse("invalid_workspace_or_acceptance", 400);
          const id = `${state.organization.id}:${crypto.randomUUID()}`;
          value = state.workspaces[id] = {
            id,
            organizationId: state.organization.id,
            name: c.name,
            description: c.description,
            visibility: "private",
            status: "active",
            createdAt: now,
          };
          state.workspaceMembers[id] = {
            [actor.personId]: {
              personId: actor.personId,
              workspaceId: id,
              role: "manager",
              status: "active",
              grantedBy: actor.personId,
              grantedAt: now,
              reason: "creator_accepted",
            },
          };
          break;
        }
        case "workspace.update": {
          if (
            !text(c.name) ||
            typeof c.description !== "string" ||
            c.description.length > 2000 ||
            !["active", "archived"].includes(c.status)
          )
            return refuse("invalid_workspace", 400);
          const w = state.workspaces[c.workspaceId];
          if (!w) return refuse("resource_denied");
          Object.assign(w, { name: c.name, description: c.description, status: c.status });
          value = w;
          break;
        }
        case "workspace.member": {
          if (!workspaceRole(c.role) || !["active", "revoked"].includes(c.status) || !text(c.reason, 500))
            return refuse("invalid_membership", 400);
          if (!validPerson({ ...actor, personId: c.personId })) return refuse("invalid_person", 400);
          if (state.members[c.personId]?.status !== "active") return refuse("organization_membership_required");
          const members = state.workspaceMembers[c.workspaceId];
          if (!members) return refuse("resource_denied");
          value = members[c.personId] = {
            personId: c.personId,
            workspaceId: c.workspaceId,
            role: c.role,
            status: c.status,
            grantedBy: actor.personId,
            grantedAt: now,
            reason: c.reason,
          };
          break;
        }
        case "invitation.create": {
          if (
            !/^[1-9][0-9]{0,19}$/.test(c.githubId) ||
            !orgRole(c.organizationRole) ||
            (c.organizationRole === "owner" && state.members[actor.personId]?.role !== "owner") ||
            (c.workspaceId ? !workspaceRole(c.workspaceRole) : c.workspaceRole !== undefined)
          )
            return refuse("invalid_invitation", 400);
          // Workspace managers may invite existing org members, never enroll or promote org members.
          if (
            c.workspaceId &&
            !["owner", "admin"].includes(state.members[actor.personId]?.role ?? "") &&
            (!invitationTarget ||
              state.members[invitationTarget]?.status !== "active" ||
              state.members[invitationTarget]?.role !== c.organizationRole)
          )
            return refuse("organization_membership_required");
          value = {
            id: `${state.organization.id}:${crypto.randomUUID()}`,
            organizationId: state.organization.id,
            githubId: c.githubId,
            organizationRole: c.organizationRole,
            workspaceId: c.workspaceId,
            workspaceRole: c.workspaceRole,
            createdBy: actor.personId,
            expiresAt: now + 7 * DAY,
          };
          state.invitations[value.id] = value;
          this.enqueue(actor.personId);
          break;
        }
        case "invitation.accept": {
          if (!invitation || invitation.acceptedAt || invitation.expiresAt <= now)
            return refuse("invitation_expired_or_consumed", 409);
          // Recheck inviter authority: revocation/demotion cannot preserve an outstanding escalation.
          const inviter = state.members[invitation.createdBy];
          if (
            inviter?.status !== "active" ||
            (!["owner", "admin"].includes(inviter.role) &&
              (!invitation.workspaceId ||
                state.members[actor.personId]?.status !== "active" ||
                state.members[actor.personId]?.role !== invitation.organizationRole ||
                decide(
                  { ...actor, personId: invitation.createdBy },
                  "workspace.member.manage",
                  { kind: "workspace", organizationId: state.organization.id, id: invitation.workspaceId },
                  this.context(state, { ...actor, personId: invitation.createdBy }, invitation.workspaceId),
                ).decision !== "allow")) ||
            (invitation.organizationRole === "owner" && inviter.role !== "owner")
          )
            return refuse("inviter_authority_lost");
          const existing = state.members[actor.personId];
          // Conflicting active roles require an explicit membership change, never a hidden demotion.
          if (existing?.status === "active" && existing.role !== invitation.organizationRole)
            return refuse("membership_role_conflict");
          if (existing?.status !== "active")
            state.members[actor.personId] = {
              personId: actor.personId,
              role: invitation.organizationRole,
              status: "active",
              grantedBy: invitation.createdBy,
              grantedAt: now,
            };
          if (invitation.workspaceId && invitation.workspaceRole) {
            const members = state.workspaceMembers[invitation.workspaceId];
            if (!members || state.workspaces[invitation.workspaceId]?.status !== "active")
              return refuse("workspace_inactive");
            members[actor.personId] = {
              personId: actor.personId,
              workspaceId: invitation.workspaceId,
              role: invitation.workspaceRole,
              status: "active",
              grantedBy: invitation.createdBy,
              grantedAt: now,
              reason: "invitation_accepted",
            };
          }
          invitation.acceptedAt = now;
          this.enqueue(actor.personId);
          value = invitation;
          break;
        }
        default:
          return refuse("unknown_command", 400);
      }
      state.organization.policyRevision++;
      this.save(state);
      this.audit(
        actor,
        c.kind,
        c.kind === "workspace.create"
          ? { kind: "workspace", organizationId: state.organization.id, id: (value as NativeWorkspace).id }
          : resource,
        true,
        "committed",
        state.organization.policyRevision,
        input.requestId,
        c,
      );
      const result: NativeResult<MutationValue> = {
        ok: true,
        value,
        policyRevision: state.organization.policyRevision,
      };
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO replay VALUES(?,?,?,?)",
        scope,
        fingerprint,
        JSON.stringify(result),
        now + DAY,
      );
      return result;
    });
  }
  private bindingAllowed(state: State, actor: PersonActor, workspaceId: string): boolean {
    return (
      validPerson(actor) &&
      workspaceParent(workspaceId) === state.organization.id &&
      !!state.workspaces[workspaceId] &&
      decide(
        actor,
        "workspace.manage",
        { kind: "workspace", organizationId: state.organization.id, id: workspaceId },
        this.context(state, actor, workspaceId),
      ).decision === "allow"
    );
  }
  private loadBinding(id: string): BindingOperation | null {
    const row = this.ctx.storage.sql
      .exec<{ body: string }>("SELECT body FROM binding_operations WHERE id=?", id)
      .toArray()[0];
    return row ? (JSON.parse(row.body) as BindingOperation) : null;
  }
  private saveBinding(operation: BindingOperation) {
    this.ctx.storage.sql.exec(
      "UPDATE binding_operations SET body=? WHERE id=?",
      JSON.stringify(operation),
      operation.id,
    );
  }
  /** Polling is metadata only; it never resumes a mutation without fresh dual authority. */
  bindingOperation(actor: PersonActor, id: string): BindingOperation | null {
    const state = this.load();
    const operation = this.loadBinding(id);
    if (!state || !operation || !validPerson(actor)) return null;
    if (
      operation.actor.personId === actor.personId ||
      decide(
        actor,
        "organization.manage",
        { kind: "organization", organizationId: state.organization.id, id: state.organization.id },
        this.context(state, actor),
      ).decision === "allow"
    )
      return operation;
    return null;
  }
  /** Native HTTP adapter supplies only the authenticated signed-session login. */
  async coordinateBinding(input: {
    actor: PersonActor;
    login: string;
    workspaceId: string;
    repo: string;
    mode: "bind" | "unbind";
    key: string;
    requestId: string;
    operationId?: string;
    expectedRevision?: number;
    acknowledgeLegacyAccess?: boolean;
  }): Promise<NativeResult<BindingOperation>> {
    const { actor, workspaceId, mode, key, requestId } = input;
    let operationId: string | undefined;
    const state = this.load();
    const resource: PolicyResource = {
      kind: "workspace",
      organizationId: state?.organization.id ?? "",
      id: workspaceId,
    };
    const refuse = (status: 400 | 403 | 409 | 503, reason: string): NativeResult<BindingOperation> => {
      const revision = this.load()?.organization.policyRevision ?? 0;
      this.audit(actor, `channel.${mode}`, resource, false, reason, revision, requestId);
      return { ok: false, status, reason, policyRevision: revision, ...(operationId ? { operationId } : {}) };
    };
    if (!state || !this.bindingAllowed(state, actor, workspaceId)) return refuse(403, "workspace_manage_required");
    const repo = channelRepo(this.env, input.repo);
    if (
      !repo ||
      repo !== input.repo ||
      !text(key, 128) ||
      !text(requestId, 100) ||
      !/^[a-zA-Z0-9-]{1,39}$/.test(input.login) ||
      !["bind", "unbind"].includes(mode)
    )
      return refuse(400, "invalid_binding");
    if (mode === "unbind" && input.acknowledgeLegacyAccess !== true)
      return refuse(400, "legacy_access_warning_required");
    const channel = this.env.CHANNEL.getByName(repo);
    if (!(await channel.bindingOwner(repo, input.login as PersonName, actor.githubId)))
      return refuse(403, "fresh_repo_admin_required");
    // Reservation and replay are serialized with workspace authority, never with cached GitHub admission.
    const reserved = this.ctx.storage.transactionSync((): NativeResult<BindingOperation> => {
      const current = this.load();
      if (!current || !this.bindingAllowed(current, actor, workspaceId))
        return refuse(403, "workspace_manage_required");
      const scope = canonical([actor.personId, workspaceId, key]);
      const replay = this.ctx.storage.sql
        .exec<{ body: string }>("SELECT body FROM binding_operations WHERE scope=?", scope)
        .toArray()[0];
      const old = input.operationId
        ? this.loadBinding(input.operationId)
        : replay
          ? (JSON.parse(replay.body) as BindingOperation)
          : null;
      if (old) {
        if (
          old.actor.personId !== actor.personId ||
          old.workspaceId !== workspaceId ||
          old.repo !== repo ||
          old.mode !== mode ||
          (replay && (JSON.parse(replay.body) as BindingOperation).id !== old.id)
        )
          return refuse(409, "operation_conflict");
        return { ok: true, value: old, policyRevision: current.organization.policyRevision };
      }
      if (input.operationId) return refuse(409, "operation_conflict");
      if (input.expectedRevision !== undefined && input.expectedRevision !== current.organization.policyRevision)
        return refuse(409, "stale_revision");
      const linked = current.workspaces[workspaceId]?.channel;
      if ((mode === "bind" && linked) || (mode === "unbind" && linked !== repo)) return refuse(409, "binding_conflict");
      const held = this.ctx.storage.sql
        .exec("SELECT workspace FROM binding_reservations WHERE workspace=? OR repo=? LIMIT 1", workspaceId, repo)
        .toArray();
      if (held.length) return refuse(409, "binding_conflict");
      const operation: BindingOperation = {
        id: `${current.organization.id}:${crypto.randomUUID()}`,
        actor,
        workspaceId,
        repo,
        mode,
        phase: "reserved",
        generation: null,
        key,
        ...(mode === "unbind" ? { warning: "Unbinding restores legacy repository access." } : {}),
      };
      this.ctx.storage.sql.exec("INSERT INTO binding_reservations VALUES(?,?,?)", workspaceId, repo, operation.id);
      // A new binding transition permanently invalidates old completion provenance.
      // Do not create managed enrollment storage on pre-protocol organizations.
      if (
        this.ctx.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='host_enrollments'")
          .toArray().length
      )
        new RegistrationEnrollments(this.ctx.storage.sql).revokeWorkspace(current.organization.id, workspaceId);
      this.ctx.storage.sql.exec(
        "INSERT INTO binding_operations VALUES(?,?,?)",
        operation.id,
        scope,
        JSON.stringify(operation),
      );
      this.audit(
        actor,
        `channel.${mode}.reserve`,
        resource,
        true,
        "reserved",
        current.organization.policyRevision,
        requestId,
      );
      return { ok: true, value: operation, policyRevision: current.organization.policyRevision };
    });
    if (!reserved.ok) return reserved;
    operationId = reserved.value.id;
    try {
      let operation = reserved.value;
      if (operation.phase === "done") return reserved;
      if (operation.phase === "conflict") return refuse(409, "channel_binding_conflict");
      if (operation.generation === null) {
        using snapshot = await channel.bindingState();
        operation = this.ctx.storage.transactionSync(() => {
          const stored = this.loadBinding(operation.id);
          if (!stored) throw new Error("Missing binding operation");
          if (stored.generation === null) {
            stored.generation = snapshot.generation;
            this.saveBinding(stored);
          }
          return stored;
        });
      }
      const expected = operation.generation;
      if (expected === null) return refuse(503, "binding_recovery_required");
      const advance = (from: BindingOperation["phase"], to: BindingOperation["phase"]): BindingOperation | null =>
        this.ctx.storage.transactionSync(() => {
          const current = this.load();
          const stored = this.loadBinding(operation.id);
          if (!current || !stored || !this.bindingAllowed(current, actor, workspaceId)) return null;
          if (stored.phase !== from) return stored;
          if (to === "committed") {
            const workspace = current.workspaces[workspaceId];
            if (!workspace) return null;
            if (mode === "bind") workspace.channel = repo;
            else delete workspace.channel;
            current.organization.policyRevision++;
            this.save(current);
            this.audit(
              actor,
              `channel.${mode}`,
              resource,
              true,
              "committed",
              current.organization.policyRevision,
              requestId,
            );
          }
          stored.phase = to;
          this.saveBinding(stored);
          if (to === "done") {
            this.audit(
              actor,
              `channel.${mode}.complete`,
              resource,
              true,
              "both_sides_agree",
              current.organization.policyRevision,
              requestId,
            );
            this.ctx.storage.sql.exec("DELETE FROM binding_reservations WHERE operation=?", stored.id);
          }
          return stored;
        });
      if (operation.phase === "reserved") {
        using prepared = await channel.transitionBinding(
          "prepare",
          workspaceId,
          operation.id,
          expected,
          mode === "unbind",
        );
        if (!prepared.ok) return refuse(503, "binding_recovery_required");
        if (!prepared.accepted) {
          // A losing CAS has made no Channel change. Release only our own reservation;
          // keep the terminal conflict journal so changed-key retries cannot revive it.
          this.ctx.storage.transactionSync(() => {
            const stored = this.loadBinding(operation.id);
            if (stored?.phase === "reserved") {
              stored.phase = "conflict";
              this.saveBinding(stored);
              this.ctx.storage.sql.exec("DELETE FROM binding_reservations WHERE operation=?", stored.id);
            }
          });
          return refuse(409, "channel_binding_conflict");
        }
        const next = advance("reserved", "prepared");
        if (!next) return refuse(403, "workspace_manage_required");
        operation = next;
      }
      if (operation.phase === "prepared") {
        const next = advance("prepared", "committed");
        if (!next) return refuse(403, "workspace_manage_required");
        operation = next;
      }
      if (operation.phase === "committed") {
        // Lost authority leaves the local pending fence closed for an authorized retry.
        const current = this.load();
        if (!current || !this.bindingAllowed(current, actor, workspaceId))
          return refuse(403, "workspace_manage_required");
        using finished = await channel.transitionBinding(
          "finish",
          workspaceId,
          operation.id,
          expected + 1,
          mode === "unbind",
        );
        if (!finished.ok) return refuse(503, "binding_recovery_required");
        if (!finished.accepted) return refuse(409, "channel_binding_conflict");
        const next = advance("committed", "done");
        if (!next) return refuse(403, "workspace_manage_required");
        operation = next;
      }
      return { ok: true, value: operation, policyRevision: this.load()?.organization.policyRevision ?? 0 };
    } catch {
      return {
        ok: false,
        status: 503,
        reason: "binding_recovery_required",
        policyRevision: this.load()?.organization.policyRevision ?? 0,
        operationId,
      };
    }
  }

  /** Active membership is checked even for directory candidates and direct ID reads. */
  metadata(actor: PersonActor): NativeOrganization | null {
    const state = this.load();
    if (validPerson(actor) && state?.members[actor.personId]?.status === "active") return state.organization;
    if (state)
      this.audit(
        actor,
        "organization.metadata.read",
        { kind: "organization", organizationId: state.organization.id, id: state.organization.id },
        false,
        "membership_required",
        state.organization.policyRevision,
        crypto.randomUUID(),
      );
    return null;
  }
  /**
   * Whether a refusal may name its specific reason to this caller: only when the caller can
   * already see what was refused, by the rules the read routes use. Anyone else gets the
   * uniform `resource_denied`, so a reason never tells a caller something exists. Pure: it
   * writes no audit record (the refusal it qualifies was audited already).
   */
  refusalVisible(
    actor: PersonActor,
    scope: { workspaceId?: string; principalId?: string; executionId?: string; members?: boolean },
  ): boolean {
    const state = this.load();
    if (!state || !validPerson(actor) || state.members[actor.personId]?.status !== "active") return false;
    const execution = scope.executionId ? this.identityRow<AgentExecution>("executions", scope.executionId) : undefined;
    if (scope.executionId && !execution) return false;
    const workspaceId = scope.workspaceId ?? execution?.workspaceId;
    const principalId = scope.principalId ?? execution?.principalId;
    const organization: PolicyResource = {
      kind: "organization",
      organizationId: state.organization.id,
      id: state.organization.id,
    };
    if (workspaceId) {
      const resource: PolicyResource = { kind: "workspace", organizationId: state.organization.id, id: workspaceId };
      const context = this.context(state, actor, workspaceId, true);
      if (!state.workspaces[workspaceId] || decide(actor, "workspace.read", resource, context).decision !== "allow")
        return false;
      // A member's standing is named only to whoever may list the members.
      if (
        scope.members &&
        decide(actor, "workspace.member.manage", resource, this.context(state, actor, workspaceId)).decision !== "allow"
      )
        return false;
    } else if (
      scope.members &&
      decide(actor, "organization.member.manage", organization, this.context(state, actor)).decision !== "allow"
    )
      return false;
    if (principalId) {
      const principal = this.identityRow<AgentPrincipal>("principals", principalId);
      if (!principal || principal.organizationId !== state.organization.id) return false;
      // A run is seen as the roster shows it: in its own Workspace only. A bare agent is seen as
      // the agent catalog shows it: anywhere it holds a grant the caller may view agents in.
      const viewsAgentsIn = (w: string) =>
        decide(
          actor,
          "agent.view",
          { kind: "workspace", organizationId: state.organization.id, id: w },
          { ...this.context(state, actor, w, false, true), managedPolicy: true },
        ).decision === "allow" && !!this.grantFor(principal.id, w);
      const manages = managesPrincipal(state, actor.personId, principal);
      const sees = execution
        ? // A run is Workspace data: its manager sees it only as a member there, as the roster does.
          (manages && humanActions(state, actor.personId, execution.workspaceId).length > 0) ||
          viewsAgentsIn(execution.workspaceId)
        : manages || Object.keys(state.workspaces).some((w) => viewsAgentsIn(w));
      if (!sees) return false;
    }
    return true;
  }
  workspace(actor: PersonActor, id: string, metadataOnly = false): NativeWorkspace | null {
    const state = this.load();
    if (!state || !validPerson(actor)) return null;
    const resource: PolicyResource = { kind: "workspace", organizationId: state.organization.id, id };
    if (decide(actor, "workspace.read", resource, this.context(state, actor, id, metadataOnly)).decision !== "allow") {
      this.audit(
        actor,
        "workspace.read",
        resource,
        false,
        "workspace_denied",
        state.organization.policyRevision,
        crypto.randomUUID(),
      );
      return null;
    }
    return state.workspaces[id] ?? null;
  }
  /**
   * A page of the audit log for whoever manages the Organization, newest first, and only records
   * whose retention is not over. `decisions` leaves out routine records; `routine` has only those.
   */
  auditRecords(
    actor: PersonActor,
    { view = "all", before }: { view?: AuditView; before?: AuditPosition } = {},
  ): AdminAuditRecord[] | null {
    const state = this.load();
    if (
      !state ||
      !validPerson(actor) ||
      decide(
        actor,
        "organization.manage",
        { kind: "organization", organizationId: state.organization.id, id: state.organization.id },
        this.context(state, actor),
      ).decision !== "allow"
    )
      return null;
    const now = Date.now();
    const { routine, decisions } = AUDIT_KINDS;
    const { index, where, since } =
      view === "all"
        ? {
            index: "audit_by_time",
            where: `(${decisions.where} OR timestamp>=${now - routine.keptMs})`,
            since: now - decisions.keptMs,
          }
        : { ...AUDIT_KINDS[view], since: now - AUDIT_KINDS[view].keptMs };
    return this.ctx.storage.sql
      .exec<{ body: string; count: number; last_timestamp: number }>(
        `SELECT body,count,last_timestamp FROM audit INDEXED BY ${index}
         WHERE ${where} AND timestamp>=? AND (timestamp, id)<(?, ?) ORDER BY timestamp DESC, id DESC LIMIT ${AUDIT_PAGE}`,
        since,
        before?.timestamp ?? Number.MAX_SAFE_INTEGER,
        before?.id ?? "",
      )
      .toArray()
      .map((row) => ({
        ...(JSON.parse(row.body) as AdminAuditRecord),
        count: row.count,
        lastTimestamp: row.last_timestamp,
      }));
  }
  /** Bounded metadata catalogs; authority is rechecked on every page. */
  catalog(actor: PersonActor, kind: "workspaces" | "members" | "workspace-members", workspaceId?: string, after = "") {
    const state = this.load();
    if (!state || !validPerson(actor) || !this.metadata(actor)) return null;
    if (kind !== "workspaces") {
      const resource: PolicyResource = {
        kind: workspaceId ? "workspace" : "organization",
        organizationId: state.organization.id,
        id: workspaceId ?? state.organization.id,
      };
      if (
        decide(
          actor,
          workspaceId ? "workspace.member.manage" : "organization.member.manage",
          resource,
          this.context(state, actor, workspaceId),
        ).decision !== "allow"
      )
        return null;
    }
    const entries =
      kind === "workspaces"
        ? Object.entries(state.workspaces).filter(([id]) => this.workspace(actor, id, true) !== null)
        : kind === "members"
          ? Object.entries(state.members)
          : Object.entries(state.workspaceMembers[workspaceId ?? ""] ?? {});
    const page = entries
      .filter(([id]) => id > after)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, 51);
    return {
      items: page.slice(0, 50).map(([, value]) => value),
      next: page.length > 50 ? (page[49]?.[0] ?? null) : null,
      policyRevision: state.organization.policyRevision,
    };
  }
  /** Derived candidates can be stale; directory always rechecks metadata(). */
  async repairDirectory(): Promise<void> {
    const state = this.load();
    if (!state) return;
    const batch = this.ctx.storage.sql
      .exec<{ person: string; generation: string }>("SELECT person,generation FROM directory_outbox LIMIT 100")
      .toArray();
    const directory = this.env.IDENTITY_DIRECTORY.getByName("directory-v1");
    for (const invitation of Object.values(state.invitations)) {
      if (!invitation.acceptedAt && invitation.expiresAt > Date.now())
        await directory.routeInvitation(invitation.id, invitation.githubId, state.organization.id);
    }
    for (const { person, generation } of batch) {
      await directory.indexCandidate(person, state.organization.id);
      this.ctx.storage.sql.exec("DELETE FROM directory_outbox WHERE person=? AND generation=?", person, generation);
    }
  }
}
