import { SESSION_COOKIE } from "../../shared/src/index";
import type { AuditView, OrganizationCommand } from "../../shared/src/m1";
import { channelRepo, devMode, readCookie, readNativeActor, sessionSecret } from "./auth";
import { handleExecutionApi, isExecutionPath } from "./execution-api";
import { AUDIT_PAGE, AUDIT_VIEWS, canonical } from "./organization";
import { workspaceParent } from "./policy";
import { authorityRequest } from "./policy-permits";
import { signPayload, tokenHash, verifyPayload } from "./session";

/** The longest place a cursor may name: an audit record's ID names its Channel, permit and outcome. */
const MAX_CURSOR_POSITION = 1000;

/** Native administration only. No Channel content or P2/P3 action is exposed here. */
export async function handleWorkspaceApi(request: Request, url: URL, env: Env): Promise<Response> {
  if (isExecutionPath(url.pathname)) return handleExecutionApi(request, url, env);
  const requestId = crypto.randomUUID();
  const reply = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  const error = (status: number, reason: string, policyRevision = 0, operationId?: string) =>
    reply(
      {
        error: { code: status === 404 || status === 403 ? "RESOURCE_DENIED" : "REQUEST_FAILED", reason },
        policyRevision,
        requestId,
        ...(operationId ? { operationId } : {}),
      },
      status,
    );
  try {
    const actor = await authorityRequest(() => readNativeActor(request, url, env));
    if (!actor) return error(401, "native_authentication_required");
    const directory = env.IDENTITY_DIRECTORY.getByName("directory-v1");
    const secret = sessionSecret(env, devMode(env, url));
    if (!secret) return error(503, "authority_unavailable");
    const scope = `${actor.personId}:${url.pathname}`;
    let after = "";
    const rawCursor = url.searchParams.get("cursor");
    if (rawCursor) {
      if (rawCursor.length > 2048) return error(400, "invalid_cursor");
      const cursor = await verifyPayload(secret, rawCursor);
      if (
        cursor?.kind !== "m1-cursor" ||
        cursor.scope !== scope ||
        typeof cursor.after !== "string" ||
        cursor.after.length > MAX_CURSOR_POSITION ||
        typeof cursor.exp !== "number" ||
        cursor.exp * 1000 <= Date.now()
      )
        return error(400, "invalid_cursor");
      after = cursor.after;
    }
    const page = async (items: unknown[], next: string | null, policyRevision = 0) =>
      reply({
        items,
        cursor: next
          ? await signPayload(secret, {
              kind: "m1-cursor",
              scope,
              after: next,
              exp: Math.floor(Date.now() / 1000) + 600,
            })
          : null,
        policyRevision,
        requestId,
      });
    if (url.pathname === "/api/m1") return error(404, "resource_denied");
    let parts: string[];
    try {
      parts = url.pathname.slice("/api/m1/".length).split("/").map(decodeURIComponent);
    } catch {
      return error(400, "invalid_path");
    }
    const [collection, id, sub, target] = parts;
    if (parts.length > 4) return error(404, "resource_denied");
    const write = request.method !== "GET";
    const rawKey = request.headers.get("Idempotency-Key") ?? "";
    const key = await tokenHash(canonical([url.pathname, rawKey]));
    if (write && (!rawKey.trim() || rawKey.length > 128)) return error(400, "idempotency_key_required");
    let body: Record<string, unknown> = {};
    if (write) {
      const raw = await request.text();
      if (raw.length > 16_384) return error(400, "invalid_body");
      if (raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return error(400, "invalid_body");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error(400, "invalid_body");
        body = parsed as Record<string, unknown>;
      }
    }
    let expectedRevision: number | undefined;
    if (request.method === "PATCH" || request.method === "DELETE") {
      const match = /^(?:"([0-9]+)"|([0-9]+))$/.exec(request.headers.get("If-Match") ?? "");
      expectedRevision = match ? Number(match[1] ?? match[2]) : undefined;
      if (expectedRevision === undefined || !Number.isSafeInteger(expectedRevision))
        return error(400, "revision_required");
    }
    if (collection === "organizations" && !id) {
      if (request.method === "GET") {
        const result = await directory.organizations(actor, after);
        // P4: the caller's own Person ID, so the Dashboard can name them as an agent's sponsor.
        const listed = (await (await page(result.organizations, result.next)).json()) as Record<string, unknown>;
        return reply({ ...listed, you: { personId: actor.personId } });
      }
      if (
        request.method === "POST" &&
        typeof body.name === "string" &&
        Object.keys(body).every((k) => ["name", "actor"].includes(k))
      ) {
        const result = await directory.createOrganization(actor, body.name, key, requestId);
        return result.ok
          ? reply({ ...result, requestId }, 201)
          : error(result.status, result.reason, result.policyRevision);
      }
      return error(400, "invalid_request");
    }
    if (collection === "operations" && id && !sub && request.method === "GET") {
      const parent = workspaceParent(id);
      if (!parent) return error(404, "resource_denied");
      using value = await env.ORGANIZATION.getByName(parent).bindingOperation(actor, id);
      return value ? reply({ value, requestId }) : error(404, "resource_denied");
    }
    let organizationId =
      collection === "organizations" && id && /^[0-9a-f-]{36}$/.test(id)
        ? id
        : collection === "workspaces" && id
          ? workspaceParent(id)
          : null;
    if (collection === "invitations" && id && sub === "accept" && request.method === "POST" && !target)
      organizationId = await directory.invitationOrganization(actor, id);
    if (!organizationId) return error(404, "resource_denied");
    const org = env.ORGANIZATION.getByName(organizationId);
    using metadata = await authorityRequest(async () => await org.metadata(actor));
    // A refusal's own reason, for a caller who can already see what was refused (owner ruling,
    // Dec 21, 2026); anyone else gets the uniform resource_denied.
    const refused = async (result: { status: number; reason: string; policyRevision?: number }) => {
      if (result.status !== 403 || result.reason === "resource_denied") {
        const denied = result.status === 403 || result.status === 404;
        return error(
          result.status,
          denied ? "resource_denied" : result.reason,
          denied ? 0 : (result.policyRevision ?? 0),
        );
      }
      const visible =
        collection !== "invitations" &&
        (await org.refusalVisible(actor, {
          ...(collection === "workspaces" ? { workspaceId: id } : {}),
          members: sub === "members",
        }));
      return visible ? error(403, result.reason, result.policyRevision ?? 0) : error(403, "resource_denied", 0);
    };
    if (!metadata && collection !== "invitations") return error(404, "resource_denied");
    const revision = metadata?.policyRevision ?? 0;
    if (collection === "workspaces" && sub === "channel" && !target && ["POST", "DELETE"].includes(request.method)) {
      if (
        typeof body.repo !== "string" ||
        !channelRepo(env, body.repo) ||
        Object.keys(body).some((k) => !["repo", "operationId", "acknowledgeLegacyAccess"].includes(k)) ||
        (body.operationId !== undefined && typeof body.operationId !== "string")
      )
        return error(400, "invalid_binding");
      const authorization = request.headers.get("Authorization");
      const token = authorization ? authorization.slice(7).trim() : readCookie(request, SESSION_COOKIE);
      const session = token ? await verifyPayload(secret, token) : null;
      if (typeof session?.login !== "string") return error(401, "native_authentication_required");
      using result = await org.coordinateBinding({
        actor,
        login: session.login,
        workspaceId: id ?? "",
        repo: channelRepo(env, body.repo) ?? "",
        mode: request.method === "DELETE" ? "unbind" : "bind",
        key,
        requestId,
        operationId: body.operationId as string | undefined,
        expectedRevision,
        acknowledgeLegacyAccess: body.acknowledgeLegacyAccess === true,
      });
      return result.ok
        ? reply({ ...result, requestId })
        : error(result.status, result.reason, result.policyRevision, result.operationId);
    }

    if (
      collection === "workspaces" &&
      id &&
      sub === "consents" &&
      ((request.method === "POST" && !target) || (request.method === "DELETE" && target))
    ) {
      const result = await authorityRequest(
        async () =>
          await org.mutateConsent({
            actor,
            workspaceId: id,
            id: target,
            body,
            key,
            requestId,
            remove: request.method === "DELETE",
            expectedRevision,
          }),
      );
      return result.ok ? reply({ ...result, requestId }) : error(result.status, result.reason, result.policyRevision);
    }

    if (collection === "workspaces" && id && sub === "permissions" && !target && request.method === "GET") {
      if (url.searchParams.has("actor")) return error(403, "self_permissions_only");
      const result = await authorityRequest(async () => await org.permissions(actor, id));
      return result.ok ? reply({ ...result, requestId }) : error(result.status, result.reason, result.policyRevision);
    }

    if (request.method === "GET") {
      if (target) return error(404, "resource_denied");
      if (collection === "organizations" && !sub)
        return reply({ value: metadata, policyRevision: revision, requestId });
      if (collection === "workspaces" && !sub) {
        const value = await org.workspace(actor, id ?? "", true);
        return value ? reply({ value, policyRevision: revision, requestId }) : error(404, "resource_denied");
      }
      if (sub === "audit" && collection === "organizations") {
        // The cursors of the older oldest-first log (`<time>:<id>`) fail here too.
        const position = /^before:(\d{1,15}):(.+)$/s.exec(after);
        if (after && !position?.[2]) return error(400, "invalid_cursor");
        const views = url.searchParams.getAll("view");
        const view = (views[0] ?? "all") as AuditView;
        if (views.length > 1 || !AUDIT_VIEWS.includes(view)) return error(400, "invalid_view");
        const records = await org.auditRecords(actor, {
          view,
          ...(position?.[2] ? { before: { timestamp: Number(position[1]), id: position[2] } } : {}),
        });
        if (!records) return error(404, "resource_denied");
        const last = records.length === AUDIT_PAGE ? records.at(-1) : undefined;
        const response = await page(records, last ? `before:${last.timestamp}:${last.id}` : null, revision);
        // P4: names for the People in the records, once the Organization has authorized the read.
        const ids = records.flatMap((r) => [
          ...(r.actor.kind === "person" ? [r.actor.personId] : []),
          ...(r.target?.kind === "person" ? [r.target.id] : []),
        ]);
        return reply({
          ...((await response.json()) as Record<string, unknown>),
          profiles: await directory.profiles(ids),
        });
      }
      // P4 read-only management views; the Organization authorizes, the directory only names.
      if (collection === "workspaces" && sub === "roster") {
        using roster = await org.workspaceRoster(actor, id ?? "");
        if (!roster) return error(404, "resource_denied");
        const value = JSON.parse(JSON.stringify(roster)) as {
          people: { personId: string }[] | null;
          agents:
            | {
                manages: boolean;
                executions: { ownerPersonId: string }[];
                principal: { sponsor: { kind: string; id: string } };
              }[]
            | null;
          you: { personId: string };
        };
        const ids = [
          value.you.personId,
          ...(value.people ?? []).map((p) => p.personId),
          ...(value.agents ?? []).flatMap((a) => [
            // Run owners are named to agent viewers (owner ruling Q1). A sponsor is named only to
            // whoever may list this Workspace's People or manages the agent.
            ...(a.principal.sponsor.kind === "person" && (value.people !== null || a.manages)
              ? [a.principal.sponsor.id]
              : []),
            ...a.executions.map((e) => e.ownerPersonId),
          ]),
        ];
        return reply({ value, profiles: await directory.profiles(ids), policyRevision: revision, requestId });
      }
      if (collection === "organizations" && sub === "invitations") {
        using result = await org.invitationCatalog(actor);
        return result
          ? reply({ items: result.items, policyRevision: result.policyRevision, requestId })
          : error(404, "resource_denied");
      }
      if (sub === "members" || (sub === "workspaces" && collection === "organizations")) {
        const result = await org.catalog(
          actor,
          sub === "workspaces" ? "workspaces" : collection === "workspaces" ? "workspace-members" : "members",
          collection === "workspaces" ? id : undefined,
          after,
        );
        if (!result) return error(404, "resource_denied");
        if (sub !== "members") return page(result.items, result.next, result.policyRevision);
        const response = await page(result.items, result.next, result.policyRevision);
        const body = (await response.json()) as Record<string, unknown>;
        const ids = result.items.flatMap((m) => ("personId" in m ? [m.personId] : []));
        return reply({ ...body, profiles: await directory.profiles(ids) });
      }
      return error(404, "resource_denied");
    }
    if (request.method === "PATCH" && !sub && body.ceiling !== undefined) {
      if (Object.keys(body).some((k) => k !== "ceiling")) return error(400, "invalid_body");
      const result = await org.mutateIdentity({
        actor,
        key,
        requestId,
        expectedRevision,
        command: {
          kind: "identity.policy",
          ...(collection === "workspaces" ? { workspaceId: id } : {}),
          actions: body.ceiling as string[],
        },
        requestFingerprint: await tokenHash(canonical([request.method, url.pathname, body, expectedRevision])),
      });
      return result.ok ? reply({ ...result, requestId }) : refused(result);
    }
    // Construct commands from an explicit field allowlist; never accept actor/command from the body.
    let command: unknown;
    let fields: string[] = [];
    if (request.method === "PATCH" && !sub) {
      if (!Object.keys(body).some((k) => ["name", "description", "status"].includes(k)))
        return error(400, "invalid_body");
      const currentWorkspace = collection === "workspaces" ? await org.workspace(actor, id ?? "", true) : null;
      if (collection === "workspaces" && !currentWorkspace) return error(404, "resource_denied");
      fields = collection === "organizations" ? ["name"] : ["name", "description", "status"];
      command =
        collection === "organizations"
          ? { kind: "organization.rename", name: body.name }
          : {
              kind: "workspace.update",
              workspaceId: id,
              name: body.name ?? currentWorkspace?.name,
              description: body.description ?? currentWorkspace?.description,
              status: body.status ?? currentWorkspace?.status,
            };
    } else if (collection === "organizations" && sub === "workspaces" && !target && request.method === "POST") {
      fields = ["name", "description", "acceptManager"];
      command = {
        kind: "workspace.create",
        name: body.name,
        description: body.description ?? "",
        acceptManager: body.acceptManager,
      };
    } else if (collection === "invitations" && sub === "accept" && !target && request.method === "POST") {
      command = { kind: "invitation.accept", invitationId: id };
    } else if (sub === "members" && !target && request.method === "POST") {
      if (collection === "organizations" || body.githubId !== undefined) {
        fields = ["githubId", "organizationRole", "workspaceRole"];
        if (typeof body.githubId !== "string") return error(400, "invalid_body");
        command = {
          kind: "invitation.create",
          githubId: body.githubId,
          organizationRole: body.organizationRole,
          ...(collection === "workspaces" ? { workspaceId: id, workspaceRole: body.workspaceRole } : {}),
        };
      } else {
        fields = ["personId", "role", "reason"];
        command = {
          kind: "workspace.member",
          workspaceId: id,
          personId: body.personId,
          role: body.role,
          status: "active",
          reason: body.reason,
        };
        // S1 membership commands require a revision even for an explicit grant.
        const revisionHeader = request.headers.get("If-Match")?.replace(/^"|"$/g, "");
        expectedRevision = revisionHeader && /^\d+$/.test(revisionHeader) ? Number(revisionHeader) : undefined;
      }
    } else if (sub === "members" && target && ["PATCH", "DELETE"].includes(request.method)) {
      fields = ["role", "reason"];
      const members =
        request.method === "DELETE" && body.role === undefined
          ? await org.catalog(
              actor,
              collection === "organizations" ? "members" : "workspace-members",
              collection === "workspaces" ? id : undefined,
              target.slice(0, -1),
            )
          : null;
      const existingRole = members?.items.find((member) => "personId" in member && member.personId === target);
      command = {
        kind: collection === "organizations" ? "organization.member" : "workspace.member",
        ...(collection === "workspaces" ? { workspaceId: id, reason: body.reason } : {}),
        personId: target,
        role: body.role ?? (existingRole && "role" in existingRole ? existingRole.role : undefined),
        status: request.method === "DELETE" ? "revoked" : "active",
      };
    }
    if (!command) return error(404, "resource_denied");
    if (Object.keys(body).some((k) => !fields.includes(k) && k !== "actor")) return error(400, "invalid_body");
    const result = await org.mutate({
      actor,
      command: command as OrganizationCommand,
      key,
      requestId,
      expectedRevision,
      requestFingerprint: await tokenHash(
        canonical([
          request.method,
          url.pathname,
          Object.fromEntries(Object.entries(body).filter(([k]) => k !== "actor")),
          expectedRevision,
        ]),
      ),
    });
    if (!result.ok) return refused(result);
    await org.repairDirectory();
    return reply({ ...result, requestId });
  } catch {
    return error(503, "authority_unavailable");
  }
}
