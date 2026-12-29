import { describe, expect, it } from "vitest";
import type { ChannelEvent } from "../../shared/src/domain";
import {
  type CandidateWindow,
  managedQueryResponse,
  type ProjectionContext,
  type QueryPlan,
  type QueryRow,
  runManagedQuery,
} from "../src/managed-query";
import { createManagedQuery } from "../src/managed-query-registry";
import { managedUpdateReads } from "../src/managed-update-sources";
import type { ChannelAuthorization } from "../src/organization";

function fixture(project?: (row: QueryRow, context: ProjectionContext) => Promise<unknown | null>) {
  const organizationId = crypto.randomUUID();
  const workspaceId = `${organizationId}:${crypto.randomUUID()}`;
  const actor = { kind: "person" as const, personId: crypto.randomUUID(), githubId: "123" };
  const authorization: ChannelAuthorization = {
    actor,
    action: "workspace.read",
    generation: 1,
    requestId: "query",
    resource: {
      kind: "workspace",
      organizationId,
      id: workspaceId,
      channel: "owner/repo",
      targetId: "persons",
      operation: "persons.read",
    },
  };
  let floor = 0;
  let current = true;
  let now = 1000;
  const windows: CandidateWindow[] = [];
  const calls: ChannelAuthorization[] = [];
  const positions: (string | null)[] = [];
  const plan: QueryPlan<unknown> = {
    scope: {
      id: "persons",
      authorization,
      binding: { organizationId, workspaceId, channel: "owner/repo", generation: 1, operation: "binding" },
    },
    constituents: [
      {
        id: "persons",
        authorization,
        page: { source: "stored", selector: { kind: "tail" }, wakesOnly: false, limit: 2 },
        projection: { id: "test", project: project ?? (async (row) => row.value) },
        readWindow: async (position) => {
          positions.push(position);
          return windows.shift() ?? { rows: [], nextInternal: null, exhausted: true };
        },
      },
    ],
    assemble: (parts) => ({ persons: parts.get("persons") }),
  };
  const guard = { bindingCurrent: () => current, revisionFloor: () => floor, now: () => now };
  const authority = {
    check: async (input: ChannelAuthorization) => {
      calls.push(input);
      return { ok: true as const, policyRevision: 1, value: { actor, deadline: 20000 } };
    },
  };
  return {
    plan,
    guard,
    authority,
    calls,
    windows,
    positions,
    floor: () => {
      floor = 2;
    },
    transition: () => {
      current = false;
    },
    expire: () => {
      now = 20000;
    },
  };
}

describe("managed query executor bounds and release", () => {
  for (const nested of [9999, 10000]) {
    it(`shares the 10,000-candidate ceiling with nested holder rows (${nested})`, async () => {
      const f = fixture(async (_row, context) => {
        context.consumeCandidates(nested);
        return "visible";
      });
      f.windows.push({ rows: [{ key: "holder", value: null }], nextInternal: null, exhausted: true });
      const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
      if (nested === 9999) {
        expect(result.ok).toBe(true);
        expect(await managedQueryResponse(result, f.guard).json()).toEqual({ persons: ["visible"] });
      } else {
        expect(result).toEqual({ ok: false, error: { status: 503, reason: "managed_read_unavailable" } });
        expect(await managedQueryResponse(result, f.guard).text()).not.toMatch(/visible|cursor|persons/);
      }
    });
  }
  it("does not refund candidate work when a nested projection is omitted", async () => {
    const f = fixture(async (row, context) => {
      context.consumeCandidates(5000);
      return row.key === "private" ? null : "visible";
    });
    f.windows.push({
      rows: [
        { key: "private", value: null },
        { key: "shared", value: null },
      ],
      nextInternal: null,
      exhausted: true,
    });
    expect(await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard)).toEqual({
      ok: false,
      error: { status: 503, reason: "managed_read_unavailable" },
    });
  });
  for (const count of [-1, 0.5, NaN, Infinity]) {
    it(`fails closed on an invalid nested candidate charge: ${count}`, async () => {
      const f = fixture(async (_row, context) => {
        context.consumeCandidates(count);
        return "visible";
      });
      f.windows.push({ rows: [{ key: "holder", value: null }], nextInternal: null, exhausted: true });
      expect(await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard)).toEqual({
        ok: false,
        error: { status: 503, reason: "managed_read_unavailable" },
      });
    });
  }
  it("rejects unregistered plans before any source or authority access", async () => {
    const f = fixture();
    const result = await runManagedQuery(f.plan, f.authority, f.guard);
    expect(result).toEqual({ ok: false, error: { status: 404, reason: "resource_denied" } });
    expect(f.calls).toHaveLength(0);
    expect(f.positions).toHaveLength(0);
  });
  it("rejects duplicate constituents and unknown plans at the trusted registry", () => {
    const f = fixture();
    expect(() =>
      createManagedQuery({ ...f.plan, constituents: [...f.plan.constituents, ...f.plan.constituents] }),
    ).toThrow();
    expect(() =>
      createManagedQuery({ ...f.plan, scope: { ...f.plan.scope, id: "constructor" as "persons" } }),
    ).toThrow();
  });
  it("continues short and empty windows until explicit exhaustion and deduplicates admitted rows", async () => {
    const f = fixture();
    f.windows.push(
      { rows: [], nextInternal: "first", exhausted: false },
      { rows: [{ key: "a", value: "visible" }], nextInternal: "second", exhausted: false },
      { rows: [{ key: "a", value: "duplicate" }], nextInternal: "third", exhausted: false },
      { rows: [], nextInternal: null, exhausted: true },
    );
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result.ok).toBe(true);
    expect(await managedQueryResponse(result, f.guard).json()).toEqual({ persons: ["visible"] });
    expect(f.positions).toEqual([null, "first", "second", "third"]);
    expect(f.calls).toHaveLength(2);
  });
  it("denies non-progressing windows without returning partial content", async () => {
    const f = fixture();
    f.windows.push(
      { rows: [{ key: "a", value: "visible" }], nextInternal: "same", exhausted: false },
      { rows: [], nextInternal: "same", exhausted: false },
    );
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result).toEqual({ ok: false, error: { status: 503, reason: "managed_read_unavailable" } });
  });
  it("rolls back successful dependencies of a subsequently omitted row", async () => {
    const f = fixture(async (_row, context) => {
      await context.check({
        ...f.plan.scope.authorization,
        resource: { ...f.plan.scope.authorization.resource, targetId: "omitted-author" },
      });
      return null;
    });
    f.windows.push({ rows: [{ key: "omitted", value: "private" }], nextInternal: null, exhausted: true });
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result.ok).toBe(true);
    expect(f.calls.filter((call) => call.resource.targetId === "omitted-author")).toHaveLength(1);
    expect(await managedQueryResponse(result, f.guard).json()).toEqual({ persons: [] });
  });
  it("retains synchronous execution pins only for admitted projection rows", async () => {
    const pins: string[] = [];
    const f = fixture(async (row, context) => {
      context.onRetain(() => pins.push(row.key));
      return row.key === "omitted" ? null : row.value;
    });
    f.windows.push({
      rows: [
        { key: "omitted", value: "hidden" },
        { key: "included", value: "visible" },
      ],
      nextInternal: null,
      exhausted: true,
    });
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result.ok).toBe(true);
    expect(pins).toEqual(["included"]);
    expect(await managedQueryResponse(result, f.guard).json()).toEqual({ persons: ["visible"] });
  });
  for (const change of ["floor", "transition", "expire"] as const) {
    it(`rechecks ${change} synchronously after preparation and before serialization`, async () => {
      const f = fixture();
      const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
      expect(result.ok).toBe(true);
      f[change]();
      const response = managedQueryResponse(result, f.guard);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, reason: "resource_denied" });
    });
  }
});

describe("B1q3a retained use-time fences", () => {
  for (const omitted of [false, true]) {
    it(`rechecks only retained row guards at final release (omitted=${omitted})`, async () => {
      let valid = true;
      let calls = 0;
      const f = fixture(async (_row, context) => {
        context.onRelease?.(() => {
          calls++;
          if (!valid) throw Object.assign(new Error("resource_denied"), { status: 404 });
        });
        return omitted ? null : "visible";
      });
      f.windows.push({ rows: [{ key: "candidate", value: null }], nextInternal: null, exhausted: true });
      const check = f.authority.check;
      f.authority.check = async (input) => {
        if (f.calls.length > 0) valid = false;
        return check(input);
      };
      const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
      expect(result.ok).toBe(omitted);
      expect(calls).toBe(omitted ? 0 : 1);
      if (!result.ok) expect(result.error).toEqual({ status: 404, reason: "resource_denied" });
    });
  }
});

/** The real reads of Updates in the fixture's plan: an Update whose ID starts with "stamped" has a stamp, by itself. */
function updateReads(project: (key: string) => boolean = () => true) {
  const f = fixture();
  const input = f.plan.scope.authorization;
  const stamps = (...args: unknown[]) =>
    (JSON.parse(String(args[1])) as string[])
      .filter((id) => id.startsWith("stamped"))
      .map((event) => ({ event, workspace: input.resource.id, kind: "person", author: `author of ${event}` }));
  const reads = managedUpdateReads({
    sql: { exec: (...args: unknown[]) => ({ toArray: () => stamps(...args) }) } as unknown as SqlStorage,
    input,
    event: (row) => row as ChannelEvent,
    wanted: () => true,
    tasks: "show",
  });
  const [part] = f.plan.constituents;
  if (!part) throw new Error("no constituent");
  const projection = {
    id: "update",
    project: async ({ key }: QueryRow) => (project(key) ? (reads.find(key) ?? null) : null),
  };
  const plan = { ...f.plan, constituents: [{ ...part, projection, shared: reads.shared }] };
  const check = f.authority.check;
  f.authority.check = async (input) => {
    const result = await check(input);
    return { ...result, value: { ...result.value, authors: input.authors?.list.map((_, position) => position) } };
  };
  const push = (ids: string[], exhausted = false, type = "update") =>
    f.windows.push({
      rows: ids.map((id) => ({
        key: id,
        value: { id, seq: 1, at: "now", type, actor: { kind: "person", person: "alice" }, payload: { text: id } },
      })),
      nextInternal: exhausted ? null : `after ${f.windows.length}`,
      exhausted,
    });
  const asked = () => f.calls.filter((call) => call.authors).map(({ authors }) => authors);
  return { ...f, plan, push, asked };
}

describe("checks that many rows share", () => {
  it("keeps a shared check's deadline when the row that needed it is dropped", async () => {
    for (const [now, ok] of [
      [2999, true],
      [3000, false],
    ] as const) {
      const f = updateReads(() => false);
      let time = 1000;
      const check = f.authority.check;
      f.authority.check = async (input) => {
        // The check at release: by then the row is gone, and only its shared check's deadline can be late.
        if (f.calls.length === 2) time = now;
        const result = await check(input);
        return input.authors ? { ...result, value: { ...result.value, deadline: 3000 } } : result;
      };
      f.push(["stamped"], true);
      const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, { ...f.guard, now: () => time });
      expect(f.asked()).toHaveLength(1);
      expect(result.ok, `at ${now}`).toBe(ok);
      if (!result.ok) expect(result.error).toEqual({ status: 404, reason: "resource_denied" });
    }
  });

  it("asks at release only about rows still on the page", async () => {
    // The page takes two. One row is dropped by its projection, and one is past the end of the page.
    const f = updateReads((key) => key !== "stamped dropped");
    f.push(["stamped one", "stamped dropped"]);
    f.push(["stamped two", "stamped beyond"]);
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result.ok).toBe(true);
    const authors = (...ids: string[]) => ids.map((id) => ({ kind: "person", personId: `author of stamped ${id}` }));
    expect(f.asked()).toEqual([
      { list: authors("one", "dropped"), all: false },
      { list: authors("two", "beyond"), all: false },
      { list: authors("one", "two"), all: true },
    ]);
  });

  it("makes no shared check for a window that needs none", async () => {
    const f = updateReads();
    f.push([]);
    f.push(["plain"]);
    f.push(["stamped presence"], false, "presence");
    f.push([], true);
    const result = await runManagedQuery(createManagedQuery(f.plan), f.authority, f.guard);
    expect(result.ok).toBe(true);
    expect(f.positions).toHaveLength(4);
    // The outer scope, at the start and at release, and nothing else.
    expect(f.calls).toEqual([f.plan.scope.authorization, f.plan.scope.authorization]);
  });

  it("cannot be replaced once the plan is registered", () => {
    const f = updateReads();
    const plan = createManagedQuery(f.plan);
    const shared = plan.constituents[0]?.shared;
    if (!shared) throw new Error("no shared checks");
    const before = { ...shared };
    expect(() => Object.assign(shared, { release: () => [] })).toThrow(TypeError);
    expect(() => Object.assign(shared, { open: async () => true })).toThrow(TypeError);
    expect({ ...shared }).toEqual(before);
  });
});
