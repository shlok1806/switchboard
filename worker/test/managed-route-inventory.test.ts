import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CHANNEL_ROUTE_MATCHERS, ROUTES } from "../src/index";
import { managedReadRoute, managedWriteRoute } from "../src/managed-channel";
import { nativeFetch } from "./m1-helpers";
import { bareChannel, invoke, legacyBinding, managedAuthorityFixture } from "./managed-helpers";

// Independent list of legacy content/control RPCs. Test bodies have no storage,
// adapters, actor or external-service fixtures: denying must precede all of them.
const ACTOR_FREE_RPCS = [
  "listTasks",
  "getTask",
  "createTask",
  "claimTask",
  "releaseTask",
  "completeStep",
  "recordBranch",
  "finishTask",
  "takeoverTask",
  "recordToolCall",
  "listAgents",
  "registerAgent",
  "agentSummary",
  "listAccounts",
  "sendDirective",
  "setAgentRole",
  "renameAgent",
  "setAgentModel",
  "setAgentApproval",
  "denyAgentApproval",
  "setProxyMode",
  "join",
  "postUpdate",
  "writeNote",
  "listSkills",
  "readSkill",
  "publishSkill",
  "uploadSkillFiles",
  "readSkillFiles",
  "listArtifacts",
  "readArtifact",
  "artifactPage",
  "publishArtifact",
  "deleteArtifact",
  "briefPages",
  "readBriefPage",
  "writeBriefPage",
  "librarianFeed",
  "moveLibrarianCursor",
  "askBrief",
  "langfuseProject",
  "setLangfuseProject",
  "removeLangfuseProject",
  "askChannel",
  "startMcpGrant",
  "rotateMcpGrant",
  "readMemory",
  "history",
  "latestEvents",
  "latestEventsOfAgent",
  "latestEventsOfTask",
  "eventsById",
  "wakesAfter",
  "listPersons",
  "touchedFiles",
  "listHosts",
  "registerHost",
  "setHostAllow",
  "removeHost",
  "spawnAgent",
  "stopAgent",
  "controlAgent",
];

describe("managed RPC bypass closure", () => {
  it.each(ACTOR_FREE_RPCS)("denies actor-free %s before accessing a subsystem", async (name) => {
    const channel = bareChannel();
    await expect(Promise.resolve().then(() => invoke(channel, name))).rejects.toThrow(
      /managed_actor_required|Managed Channel access is closed/,
    );
  });
  it("keeps streams mutations MCP unknown HTTP routes and malformed private targets closed in the read facade", () => {
    for (const path of ["/api/stream", "/api/agents/a/transcript", "/mcp", "/api/new-route"])
      expect(managedReadRoute("GET", path)).toBeNull();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(managedReadRoute(method, "/api/tasks")).toBeNull();
    expect(managedReadRoute("GET", "/api/memory")).toEqual({
      action: "channel.history.read",
      targetId: "memory",
      operation: "memory.read",
    });
    expect(managedReadRoute("GET", "/api/tasks/1")?.action).toBe("task.read");
    expect(managedReadRoute("GET", "/api/tasks/0")).toBeNull();
    expect(managedReadRoute("GET", "/api/tasks/1/extra")).toBeNull();
  });
  it("enumerates every actual router family with explicit managed admission or default denial", () => {
    // PARTIAL S2a inventory: HTTP matcher families only. Native/integration/frame
    // exhaustiveness belongs to S2b. null is an explicit default-deny expectation.
    type Example = [method: string, path: string, action: string | null];
    const target = "/api/agents/alice%2Fcodex%2Fs";
    const examples: Record<keyof typeof CHANNEL_ROUTE_MATCHERS, Example[]> = {
      tasks: [
        ["GET", "/api/tasks", "task.read"],
        ["POST", "/api/tasks", "task.update"],
        ["GET", "/api/tasks/1", "task.read"],
      ],
      agents: [
        ["GET", "/api/agents", "agent.view"],
        ["POST", "/api/agents", "agent.execution.start"],
        ["POST", `${target}/heartbeat`, "channel.update.write"],
        ["POST", `${target}/end`, "channel.update.write"],
        ["GET", `${target}/summary`, "agent.view"],
        ["GET", `${target}/transcript`, "agent.private_transcript.read"],
        ["GET", `${target}/terminal`, "agent.private_screen.read"],
        ["GET", `${target}/touched-files`, "agent.private_transcript.read"],
        ["POST", `${target}/proxy-mode`, "channel.update.write"],
        ["POST", `${target}/nickname`, "channel.update.write"],
        ["POST", `${target}/model`, "channel.update.write"],
        ["POST", `${target}/approval`, "channel.update.write"],
        ["POST", `${target}/approval/deny`, "channel.update.write"],
        ["PUT", `${target}/role`, "agent.grant.manage"],
        ["DELETE", `${target}/role`, "agent.grant.manage"],
      ],
      claims: [
        ["POST", "/api/tasks/1/claim", "task.claim"],
        ["POST", "/api/tasks/1/release", "task.claim"],
        ["POST", "/api/tasks/1/steps/0/complete", "task.update"],
        ["POST", "/api/tool-calls", "channel.update.write"],
      ],
      branches: [
        ["POST", "/api/tasks/1/branch", "task.update"],
        ["POST", "/api/tasks/1/finish", "task.update"],
      ],
      takeover: [["POST", "/api/tasks/1/takeover", "task.update"]],
      hosts: [
        ["GET", "/api/spawn-reservations/reservation", "workspace.read"],
        ["GET", "/api/spawn-reservations/reservation/descriptor", "workspace.read"],
        ["DELETE", "/api/spawn-reservations/reservation", "workspace.read"],
        ["GET", "/api/hosts", "workspace.read"],
        ["POST", "/api/hosts", null],
        ["POST", "/api/hosts/local/allow", null],
        ["DELETE", "/api/hosts/local", null],
        ["POST", "/api/agents/spawn", "agent.execution.start"],
        ["POST", `${target}/stop`, null],
        ["POST", `${target}/pause`, null],
        ["POST", `${target}/resume`, null],
      ],
      skills: [
        ["GET", "/api/skills", "channel.update.read"],
        ["GET", "/api/skills/guide", "channel.update.read"],
        ["POST", "/api/skills/guide", "channel.update.write"],
        ["POST", "/api/skill-files", "channel.update.write"],
        ["POST", "/api/skill-files/read", "channel.update.read"],
      ],
      brief: [
        ["GET", "/api/brief", "channel.update.read"],
        ["GET", "/api/brief/guide", "channel.update.read"],
        ["PUT", "/api/brief/guide", "channel.update.write"],
      ],
      artifacts: [
        ["GET", "/api/artifacts", "channel.update.read"],
        ["GET", "/api/artifacts/guide", "channel.update.read"],
        ["GET", "/api/artifacts/guide/page", "channel.update.read"],
        ["DELETE", "/api/artifacts/guide", "channel.update.write"],
        ["PUT", "/api/artifacts/guide", "channel.update.write"],
      ],
      librarian: [
        ["GET", "/api/librarian", "channel.history.read"],
        ["PUT", "/api/librarian", "channel.update.write"],
        ["GET", "/api/github", "task.read"],
      ],
      settings: [
        ["GET", "/api/settings/langfuse", "workspace.manage"],
        ["PUT", "/api/settings/langfuse", "workspace.manage"],
        ["DELETE", "/api/settings/langfuse", "workspace.manage"],
      ],
    };
    const fixed: Example[] = [
      ["POST", "/api/join", "workspace.read"],
      ["GET", "/api/events", "channel.history.read"],
      ["GET", "/api/persons", "workspace.read"],
      ["GET", "/api/relay", "workspace.read"],
      ["POST", "/api/updates", "channel.update.write"],
      ["GET", "/api/stream", null],
      ["POST", "/api/directives", "agent.directive.send"],
      ["POST", "/api/memory", "channel.update.write"],
      ["GET", "/api/memory", "channel.history.read"],
    ];
    expect(fixed.map(([method, path]) => `${method} ${path}`).sort()).toEqual([...ROUTES].sort());
    expect(Object.keys(examples).sort()).toEqual(Object.keys(CHANNEL_ROUTE_MATCHERS).sort());
    const assertAdmission = ([method, path, action]: Example) => {
      const admission = managedReadRoute(method, path) ?? managedWriteRoute(method, path);
      expect(admission?.action ?? null, `${method} ${path}`).toBe(action);
    };
    for (const [family, matcher] of Object.entries(CHANNEL_ROUTE_MATCHERS)) {
      for (const example of examples[family as keyof typeof examples]) {
        const [method, path] = example;
        expect(matcher(method, path), `${family}: ${method} ${path}`).toBeTruthy();
        assertAdmission(example);
      }
    }
    for (const example of fixed) assertAdmission(example);
    // D1 is an internal DO lifecycle exception, never actor-free HTTP admission.
    expect(managedWriteRoute("POST", "/api/agents/alice%2Fcodex%2Fs/heartbeat")?.action).toBe("channel.update.write");
    expect(managedWriteRoute("POST", "/api/agents/alice%2Fcodex%2Fs/end")?.action).toBe("channel.update.write");
  });
  it("admits implemented reads only on linked bindings and leaves unopened families denied", async () => {
    const f = await managedAuthorityFixture();
    const channel = env.CHANNEL.getByName(f.repo);
    const paths: [string, string][] = [
      ["GET", "/api/memory"],
      ["POST", "/api/memory"],
      ["POST", "/api/skill-files/read"],
      ["POST", "/api/skill-files"],
      ["POST", "/api/skills/guide"],
      ["PUT", "/api/artifacts/guide"],
      ["PUT", "/api/brief/guide"],
      ["GET", "/api/librarian"],
      ["PUT", "/api/librarian"],
      ["GET", "/api/settings/langfuse"],
      ["GET", "/api/hosts"],
      ["POST", "/api/agents/spawn"],
      ["POST", "/api/tasks"],
      ["POST", "/api/tool-calls"],
      ["GET", "/api/events"],
      ["GET", "/api/persons"],
      ["GET", "/api/stream"],
      ["POST", "/api/agents/alice%2Fcodex%2Fs/end"],
    ];
    for (const binding of [
      { version: 1, state: "linked" },
      { version: 1, state: "pending" },
      { version: 2, state: "linked" },
    ]) {
      await runInDurableObject(channel, (object) => {
        Object.assign(object, {
          binding: { ...binding, generation: 1, workspace: f.workspaceId, operation: "binding" },
        });
      });
      for (const [method, path] of paths) {
        const response = await nativeFetch(`/r/${f.repo}${path}`, f.token, { method });
        const persons = binding.state === "linked" && binding.version === 1 && path === "/api/persons";
        const history = binding.state === "linked" && binding.version === 1 && path === "/api/events";
        const librarian =
          binding.state === "linked" && binding.version === 1 && method === "GET" && path === "/api/librarian";
        const memory = binding.state === "linked" && binding.version === 1 && path === "/api/memory";
        const skillFiles =
          binding.state === "linked" &&
          binding.version === 1 &&
          ["/api/skill-files/read", "/api/skill-files", "/api/skills/guide"].includes(path);
        const brief = binding.state === "linked" && binding.version === 1 && path === "/api/brief/guide";
        const taskCreate =
          binding.state === "linked" && binding.version === 1 && method === "POST" && path === "/api/tasks";
        const artifact = binding.state === "linked" && binding.version === 1 && path === "/api/artifacts/guide";
        const spawn = binding.state === "linked" && binding.version === 1 && path === "/api/agents/spawn";
        const hosts = binding.state === "linked" && binding.version === 1 && path === "/api/hosts";
        const settings = binding.state === "linked" && binding.version === 1 && path === "/api/settings/langfuse";
        expect(response.status, `${binding.state}/${binding.version}: ${method} ${path}`).toBe(
          settings
            ? 503
            : persons || history || librarian || hosts
              ? 200
              : memory
                ? method === "GET"
                  ? 200
                  : 403
                : brief
                  ? 403
                  : skillFiles || artifact || taskCreate || spawn
                    ? 400
                    : 404,
        );
        expect(await response.json()).toEqual(
          settings
            ? { ok: false, reason: "authority_unavailable" }
            : hosts
              ? { hosts: [] }
              : persons
                ? {
                    persons: [f.actor.personId, f.recipient.personId]
                      .sort((a, b) => a.localeCompare(b))
                      .map((personId) => ({ personId })),
                  }
                : history
                  ? { events: [], cursor: 0 }
                  : librarian
                    ? {
                        cursor: null,
                        through: 0,
                        more: false,
                        changes: [],
                        quiet: [],
                        quietStarted: [],
                        quietEnded: [],
                        brief: { pages: 0, writesToday: 0, perDay: 40, librarianToday: 0, librarianPerDay: 30 },
                      }
                    : memory
                      ? method === "GET"
                        ? { notes: [] }
                        : { ok: false, reason: "memory_requires_agent" }
                      : brief
                        ? { ok: false, reason: "brief_requires_agent" }
                        : artifact
                          ? { ok: false, reason: "invalid_artifact" }
                          : skillFiles
                            ? {
                                ok: false,
                                reason:
                                  path === "/api/skills/guide" ? "invalid_skill_manifest" : "invalid_skill_chunks",
                              }
                            : spawn
                              ? { ok: false, reason: "invalid_spawn" }
                              : taskCreate
                                ? { ok: false, reason: "invalid_task" }
                                : { ok: false, reason: "resource_denied" },
        );
      }
    }
  });
  it("preserves synchronous unlinked dispatch for unopened content families", () => {
    const channel = bareChannel(legacyBinding);
    const value = { legacy: true };
    Object.assign(channel, {
      memory: { read: () => value },
      skills: { readChunks: () => value },
      brief: { pages: () => value },
      artifacts: { list: () => value },
    });
    // No storage, authority or async subsystem exists in this fixture.
    for (const [name, args] of [
      ["readMemory", [{}]],
      ["readSkillFiles", [[]]],
      ["briefPages", []],
      ["listArtifacts", []],
    ] as [string, unknown[]][])
      expect(invoke(channel, name, ...args)).toBe(value);
  });
  it("actual managed HTTP routes cannot bypass decide after Workspace membership removal", async () => {
    const f = await managedAuthorityFixture();
    const channel = env.CHANNEL.getByName(f.repo);
    await runInDurableObject(channel, (object, state) => {
      const binding = { version: 1, generation: 1, workspace: f.workspaceId, operation: "binding", state: "linked" };
      Object.assign(object, { binding });
      state.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS m1_agent_executions (agent TEXT PRIMARY KEY, organizationId TEXT NOT NULL, executionId TEXT NOT NULL, active INTEGER NOT NULL)",
      );
      state.storage.sql.exec(
        "INSERT INTO m1_agent_executions VALUES(?,?,?,1)",
        f.targetId,
        f.organizationId,
        f.executionId,
      );
    });
    await runInDurableObject(f.org, (_object, state) => {
      const aggregate = JSON.parse(
        state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one().body,
      );
      delete aggregate.workspaceMembers[f.workspaceId][f.actor.personId];
      state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
    });
    const target = encodeURIComponent(f.targetId);
    const samples: [string, string, Record<string, unknown>][] = [
      ["GET", "/api/tasks", {}],
      ["GET", "/api/tasks/1", {}],
      ["GET", "/api/relay", {}],
      ["GET", "/api/agents", {}],
      ["GET", `/api/agents/${target}/summary`, {}],
      ["GET", `/api/agents/${target}/transcript`, {}],
      ["GET", `/api/agents/${target}/terminal`, {}],
      ["POST", "/api/updates", { text: "must not append" }],
      ["POST", "/api/directives", { to: f.targetId, text: "must not enqueue" }],
      ["POST", "/api/tasks/1/claim", {}],
      ["POST", "/api/tasks/1/release", {}],
      ["POST", "/api/tasks/1/branch", { branch: "task/1-test" }],
      ["POST", "/api/tasks/1/finish", {}],
      ["POST", "/api/tasks/1/takeover", { to: { kind: "person", person: "alice" } }],
      ["POST", "/api/tasks/1/steps/0/complete", {}],
    ];
    for (const [method, path, body] of samples) {
      const response = await nativeFetch(`/r/${f.repo}${path}`, f.token, {
        method,
        ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.text()).not.toContain("must not");
    }
    const denials = await runInDurableObject(f.org, (_object, state) =>
      state.storage.sql
        .exec<{ body: string }>("SELECT body FROM audit WHERE json_extract(body, '$.decision')='deny'")
        .toArray(),
    );
    expect(denials.length).toBeGreaterThan(0);
  });
});
