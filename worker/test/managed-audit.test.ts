// B4a-4a part 1: the audit log once frames and heartbeats fill it. Routine records are kept for 14
// days and everything else for 90, each permit and alarm cleans up behind itself, and the log is
// read newest first with the decisions apart. The Organization, its policy and the API are real;
// only a record's age, and the number of records where a test needs hundreds, are written to SQL.
import { reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AdminAuditRecord, AuditView } from "../../shared/src/m1";
import { managedOutcome, outcomeAuditId } from "../src/managed-outcomes";
import { AUDIT_VIEWS } from "../src/organization";
import type { MutationPermit } from "../src/policy-permits";
import { signPayload } from "../src/session";
import type { LeaseSubject } from "../src/stream-lease";
import { M1_SECRET, nativeFetch, nativeIdentity } from "./m1-helpers";
import { command, type Fixture, subscribed } from "./managed-stream-cases";

beforeEach(reset);

const DAY = 86_400_000;
const ROUTINE = ["frame.hook", "frame.proxy", "agent.heartbeat"];
type Row = { id: string; timestamp: number; body: string };

const inOrg = <T>(f: Fixture, work: (state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(f.org, (_object, state) => work(state));
const audit = (f: Fixture) =>
  inOrg(f, (state) =>
    state.storage.sql
      .exec<Row>("SELECT id, timestamp, body FROM audit ORDER BY timestamp DESC, id DESC")
      .toArray()
      .map((row) => ({ ...(JSON.parse(row.body) as AdminAuditRecord), id: row.id, timestamp: row.timestamp })),
  );
const count = (f: Fixture, where = "1") =>
  inOrg(f, (state) => state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM audit WHERE ${where}`).one().n);
/** Ages what is there now, the record's own copy of its time included. */
const age = (f: Fixture, days: number) =>
  inOrg(f, (state) => {
    const at = Date.now() - days * DAY;
    state.storage.sql.exec("UPDATE audit SET timestamp=?, body=json_set(body, '$.timestamp', ?)", at, at);
  });
/** `n` records like a frame's or an admin's, `at(i)` old, with IDs as an outcome has them. */
const fill = (f: Fixture, name: string, n: number, operation: string | null, at: (i: number) => number) =>
  inOrg(f, (state) => {
    for (let i = 0; i < n; i++) {
      const id = JSON.stringify([
        "channel-outcome",
        f.repo,
        "managed_outcome_outbox",
        `${name}-${String(i).padStart(4, "0")}-${crypto.randomUUID()}`,
        "committed",
      ]);
      const record = {
        id,
        timestamp: at(i),
        requestId: `${name}-${i}`,
        actor: { kind: "person", personId: f.actor.personId },
        action: operation === null ? "workspace.member" : "channel.update.write",
        resource: {
          kind: "workspace",
          organizationId: f.organizationId,
          id: f.workspaceId,
          ...(operation === null ? {} : { channel: f.repo, targetId: f.executionId, operation }),
        },
        decision: "allow",
        outcome: "committed",
        reason: "channel_outcome:committed",
        policyRevision: 1,
      };
      state.storage.sql.exec(
        "INSERT INTO audit VALUES(?,?,?,NULL,1,?)",
        id,
        record.timestamp,
        JSON.stringify(record),
        record.timestamp,
      );
    }
  });

const resource = (f: Fixture, operation: string, targetId: string = f.executionId) => ({
  kind: "workspace" as const,
  organizationId: f.organizationId,
  id: f.workspaceId,
  channel: f.repo,
  targetId,
  operation,
});
async function subjectOf(f: Fixture): Promise<LeaseSubject> {
  const lease = await f.org.issueChannelLease({
    actor: { token: f.credential },
    action: "channel.subscribe",
    resource: resource(f, "stream.subscribe", "stream"),
    generation: 1,
    requestId: "lease",
  });
  if (!lease.ok) throw new Error(`no lease: ${lease.reason}`);
  return lease.subject;
}
/** The two ways to a permit: a frame's and a managed write's (here, a heartbeat). */
async function framePermit(f: Fixture): Promise<MutationPermit> {
  const issued = await f.org.issueStreamPermit({
    subject: await subjectOf(f),
    action: "channel.update.write",
    resource: resource(f, "frame.hook"),
    generation: 1,
    requestId: crypto.randomUUID(),
  });
  if (!issued.ok) throw new Error(`no permit: ${issued.reason}`);
  return issued.value;
}
async function heartbeatPermit(f: Fixture): Promise<MutationPermit> {
  const issued = await f.org.issueMutationPermit({
    actor: { token: f.credential },
    action: "channel.update.write",
    resource: resource(f, "agent.heartbeat", f.targetId),
    generation: 1,
    requestId: crypto.randomUUID(),
  });
  if (!issued.ok) throw new Error(`no permit: ${issued.reason}`);
  return issued.value;
}
/** What the Channel says came of a permit, exported as it does it. */
async function outcomeOf(f: Fixture, permit: MutationPermit, result: string): Promise<string> {
  const outcome = managedOutcome("managed_outcome_outbox", permit.id, { ...permit, outcome: result, at: Date.now() });
  if (!outcome) throw new Error("no outcome");
  const id = outcomeAuditId(outcome);
  expect(await f.org.recordChannelOutcomes([outcome])).toEqual([id]);
  return id;
}

type Page = { items: AdminAuditRecord[]; cursor: string | null };
const path = (f: Fixture) => `/api/m1/organizations/${f.organizationId}/audit`;
async function page(f: Fixture, query: Record<string, string> = {}): Promise<Page> {
  const response = await nativeFetch(`${path(f)}?${new URLSearchParams(query)}`, f.token);
  expect(response.status).toBe(200);
  return (await response.json()) as Page;
}
/** Every page of `view`, as "Load older" reads them. */
async function pages(f: Fixture, view?: AuditView): Promise<AdminAuditRecord[][]> {
  const read: AdminAuditRecord[][] = [];
  let cursor: string | null = null;
  do {
    const next: Page = await page(f, { ...(view ? { view } : {}), ...(cursor ? { cursor } : {}) });
    read.push(next.items);
    cursor = next.cursor;
  } while (cursor && read.length < 20);
  return read;
}
const ids = (records: { id: string }[]) => records.map((record) => record.id);

describe("reading the audit log", () => {
  it("goes from the newest record to the oldest, over pages that end on an outcome's ID", async () => {
    const f = await subscribed();
    const now = Date.now();
    await fill(f, "frame", 250, "frame.hook", (i) => now - 1000 * i);
    const read = await pages(f);
    expect(read.map((items) => items.length).slice(0, 2)).toEqual([100, 100]);
    expect(read[0]?.at(-1)?.id).toMatch(/^\["channel-outcome",/);
    // Longer than any UUID, and than what cursors held before.
    expect(read[0]?.at(-1)?.id.length).toBeGreaterThan(100);
    expect(ids(read.flat())).toEqual(ids(await audit(f)));
  });

  it("neither repeats nor skips records of the same moment", async () => {
    const f = await subscribed();
    const at = Date.now() - 1000;
    await fill(f, "same", 230, "frame.hook", () => at);
    const read = ids((await pages(f, "routine")).flat());
    expect(read).toHaveLength(230);
    expect(new Set(read).size).toBe(230);
    expect(read).toEqual([...read].sort().reverse());
  });

  it("keeps its place while new records arrive", async () => {
    const f = await subscribed();
    const now = Date.now();
    await fill(f, "old", 150, "frame.hook", (i) => now - 1000 * (i + 1));
    const first = await page(f, { view: "routine" });
    await fill(f, "new", 30, "frame.hook", () => now);
    const second = await page(f, { view: "routine", cursor: first.cursor ?? "" });
    expect([...first.items, ...second.items].map((record) => record.requestId)).toEqual(
      Array.from({ length: 150 }, (_, i) => `old-${i}`),
    );
  });

  it("shows admin decisions first in their own view, however many frames came after them", async () => {
    const f = await subscribed();
    await command(f, { kind: "identity.policy", actions: ["workspace.read"] });
    const before = (await audit(f)).filter((record) => !ROUTINE.includes(record.resource.operation ?? ""));
    const now = Date.now();
    for (const operation of ROUTINE) await fill(f, operation, 120, operation, (i) => now + i);
    const [first = []] = await pages(f);
    expect(first.every((record) => ROUTINE.includes(record.resource.operation ?? ""))).toBe(true);
    expect(ids((await pages(f, "decisions")).flat())).toEqual(ids(before));
    const routine = (await pages(f, "routine")).flat();
    expect(routine).toHaveLength(360);
    expect(new Set(routine.map((record) => record.resource.operation))).toEqual(new Set(ROUTINE));
    // `all` is what no view means.
    expect(await pages(f, "all")).toEqual(await pages(f));
  });

  it("answers 404 to a member who is no admin, in every view, and 400 to a bad view or cursor", async () => {
    const f = await subscribed();
    const bob = await nativeIdentity("902", "bob");
    await inOrg(f, (state) => {
      const row = state.storage.sql.exec<{ body: string }>("SELECT body FROM aggregate WHERE id=1").one();
      const aggregate = JSON.parse(row.body);
      aggregate.members[bob.actor.personId] = {
        ...aggregate.members[f.recipient.personId],
        personId: bob.actor.personId,
      };
      state.storage.sql.exec("UPDATE aggregate SET body=? WHERE id=1", JSON.stringify(aggregate));
    });
    expect((await nativeFetch(`/api/m1/organizations/${f.organizationId}`, bob.token)).status).toBe(200);
    for (const view of AUDIT_VIEWS) {
      expect((await nativeFetch(`${path(f)}?view=${view}`, bob.token)).status, view).toBe(404);
      expect((await nativeFetch(`${path(f)}?view=${view}`, f.token)).status, view).toBe(200);
      expect(await f.org.auditRecords(bob.actor, { view }), view).toBeNull();
    }

    const refused = async (query: string) => {
      const response = await nativeFetch(`${path(f)}?${query}`, f.token);
      return [response.status, ((await response.json()) as { error?: { reason: string } }).error?.reason];
    };
    for (const view of ["", "admin", "Routine", "toString", "all&view=routine"])
      expect(await refused(`view=${view}`), view).toEqual([400, "invalid_view"]);
    const sign = (after: string, scope = `${f.actor.personId}:${path(f)}`) =>
      signPayload(M1_SECRET, { kind: "m1-cursor", scope, after, exp: Math.floor(Date.now() / 1000) + 600 });
    // The control: this is how a good one is signed.
    expect((await nativeFetch(`${path(f)}?cursor=${await sign(`before:${Date.now()}:x`)}`, f.token)).status).toBe(200);
    for (const [label, cursor] of [
      ["unsigned", "junk"],
      ["the older log's", await sign(`${Date.now()}:${crypto.randomUUID()}`)],
      ["no ID", await sign(`before:${Date.now()}:`)],
      ["no time", await sign("before::x")],
      ["another page's", await sign(`before:${Date.now()}:x`, `${f.actor.personId}:/api/m1/organizations`)],
      ["too long", await sign(`before:${Date.now()}:${"x".repeat(1000)}`)],
    ] as const)
      expect(await refused(`cursor=${encodeURIComponent(cursor)}`), label).toEqual([400, "invalid_cursor"]);
  });
});

describe("how long audit records are kept", () => {
  /** One record of every kind that must stay 90 days, made by the real operations. */
  async function decisions(f: Fixture): Promise<Map<string, string>> {
    const kinds = new Map<string, string>();
    const seen = new Set(ids(await audit(f)));
    const note = async (kind: string, work: () => Promise<unknown>) => {
      await work();
      const added = (await audit(f)).filter((record) => !seen.has(record.id));
      for (const { id } of added) {
        seen.add(id);
        kinds.set(id, kind);
      }
      expect(added.length, kind).toBeGreaterThan(0);
    };
    const org = async (label: string, c: Parameters<Fixture["org"]["mutate"]>[0]["command"]) =>
      f.org.mutate({
        actor: f.actor,
        command: c,
        key: label,
        requestId: label,
        expectedRevision: (await f.org.metadata(f.actor))?.policyRevision,
      });
    const agent = { principalId: f.principalId, workspaceId: f.workspaceId };
    const member = { kind: "workspace.member", workspaceId: f.workspaceId, personId: f.recipient.personId } as const;
    const put = { kind: "grant.put", ...agent, constraints: {}, expiresAt: Date.now() + 600_000 } as const;

    const frame = await framePermit(f);
    const heartbeat = await heartbeatPermit(f);
    // Their permits are routine; what follows is not.
    for (const { id } of await audit(f)) seen.add(id);
    await note("a frame the Channel denied", () => outcomeOf(f, frame, "local_restriction_denied"));
    await note("a heartbeat the Channel denied", () => outcomeOf(f, heartbeat, "local_restriction_denied"));
    await note("a denial", () => org("denied", { kind: "organization.rename", name: "" }));
    await note("a denied read", () => f.org.workspace({ ...f.actor, personId: crypto.randomUUID() }, f.workspaceId));
    await note("a grant", () => command(f, { ...put, actions: ["workspace.read", "channel.update.write"] }));
    await note("a membership", () => org("member", { ...member, role: "viewer", status: "active", reason: "less" }));
    await note("a removed member", () =>
      org("removed", { ...member, role: "viewer", status: "revoked", reason: "left" }),
    );
    await note("an ordinary write", () =>
      f.org.issueMutationPermit({
        actor: f.actor,
        action: "channel.update.write",
        resource: resource(f, "update.post", "updates"),
        generation: 1,
        requestId: "update",
      }),
    );
    await note("a revoked execution", () => command(f, { kind: "execution.revoke", executionId: f.executionId }));
    await note("a revoked grant", () => command(f, { kind: "grant.revoke", ...agent }));
    return kinds;
  }
  /** Runs every path that cleans up, more often than there are records to clean. */
  const cleanAll = (f: Fixture) =>
    runInDurableObject(f.org, async (object) => {
      for (let i = 0; i < 3; i++) await (object as unknown as { alarm(): Promise<void> }).alarm();
      const issue = object as unknown as Fixture["org"];
      for (let i = 0; i < 3; i++) {
        await issue.issueMutationPermit({
          actor: f.actor,
          action: "channel.update.write",
          resource: resource(f, "update.post", "updates"),
          generation: 1,
          requestId: `clean-${i}`,
        });
      }
    });

  it("keeps and lists every decision, denial, grant, membership and revocation for 90 days", async () => {
    const f = await subscribed();
    const kinds = await decisions(f);
    const routine = await fill(f, "routine", 5, "frame.hook", () => Date.now()).then(() => count(f));
    expect(routine).toBeGreaterThan(kinds.size);

    // Past the routine retention, and still a day short of their own.
    for (const days of [15, 89]) {
      await age(f, days);
      await cleanAll(f);
      const kept = new Set(ids(await audit(f)));
      const listed = new Set(ids((await pages(f, "decisions")).flat()));
      const all = new Set(ids((await pages(f, "all")).flat()));
      const inRoutine = new Set(ids((await pages(f, "routine")).flat()));
      for (const [id, kind] of kinds) {
        expect(kept.has(id), `${kind} stored after ${days} days`).toBe(true);
        expect(listed.has(id), `${kind} among the decisions after ${days} days`).toBe(true);
        expect(all.has(id), `${kind} among all after ${days} days`).toBe(true);
        expect(inRoutine.has(id), `${kind} among the routine records`).toBe(false);
      }
      expect((await audit(f)).filter((record) => record.requestId.startsWith("routine-"))).toEqual([]);
    }

    await age(f, 91);
    expect((await pages(f)).flat()).toEqual([]);
    await cleanAll(f);
    const left = new Set(ids(await audit(f)));
    expect([...kinds].filter(([id]) => left.has(id))).toEqual([]);
  });

  it("treats a record it cannot place as a decision", async () => {
    const f = await subscribed();
    const at = Date.now() - 15 * DAY;
    const odd = [
      {},
      { decision: "allow" },
      { decision: "allow", action: "channel.update.write", resource: {} },
      { decision: "allow", action: "channel.update.write", resource: { operation: "frame.hooks" } },
      { decision: "allow", action: "agent.grant.manage", resource: { operation: "agent.heartbeat" } },
      { decision: null, action: "channel.update.write", resource: { operation: "frame.hook" } },
      { action: "channel.update.write", resource: { operation: "frame.hook" } },
    ];
    await inOrg(f, (state) => {
      odd.forEach((body, i) => {
        const record = { actor: { kind: "unknown" }, ...body, id: `odd-${i}`, timestamp: at };
        state.storage.sql.exec("INSERT INTO audit VALUES(?,?,?,NULL,1,?)", `odd-${i}`, at, JSON.stringify(record), at);
      });
    });
    await cleanAll(f);
    expect(await count(f, "id LIKE 'odd-%'")).toBe(odd.length);
    const listed = ids((await f.org.auditRecords(f.actor, { view: "decisions" })) ?? []);
    expect(listed.filter((id) => id.startsWith("odd-"))).toHaveLength(odd.length);
  });

  it("keeps routine records for 14 days, and no longer shows one that is waiting to be cleaned", async () => {
    const f = await subscribed();
    const now = Date.now();
    for (const operation of ROUTINE) {
      await fill(f, `kept-${operation}`, 1, operation, () => now - 14 * DAY + 60_000);
      await fill(f, `over-${operation}`, 1, operation, () => now - 14 * DAY - 1);
    }
    const shown = async (view: AuditView) =>
      ((await f.org.auditRecords(f.actor, { view })) ?? [])
        .map((record) => record.requestId)
        .filter((id) => /^(kept|over)-/.test(id))
        .sort();
    const kept = ROUTINE.map((operation) => `kept-${operation}-0`).sort();
    expect(await count(f, "json_extract(body,'$.requestId') LIKE 'over-%'")).toBe(3);
    expect(await shown("routine")).toEqual(kept);
    expect(await shown("all")).toEqual(kept);
    expect(await shown("decisions")).toEqual([]);
    await cleanAll(f);
    expect(await count(f, "json_extract(body,'$.requestId') LIKE 'over-%'")).toBe(0);
    expect(await shown("routine")).toEqual(kept);
  });
});

describe("cleaning up", () => {
  const OLD = "json_extract(body,'$.requestId') LIKE 'old-%'";
  it.each([
    ["a frame's permit", framePermit],
    ["a managed write's permit", heartbeatPermit],
  ])("%s removes a hundred expired records, the oldest first, and none that are not", async (_label, permit) => {
    const f = await subscribed();
    const now = Date.now();
    await fill(f, "old", 230, "frame.hook", (i) => now - 15 * DAY - i * 1000);
    await fill(f, "recent", 5, "frame.hook", () => now - 13 * DAY);
    await permit(f);
    expect(await count(f, OLD)).toBe(130);
    const left = (await audit(f)).filter((record) => record.requestId.startsWith("old-"));
    expect(left.map((record) => record.requestId)).toEqual(Array.from({ length: 130 }, (_, i) => `old-${i}`));
    await permit(f);
    await permit(f);
    expect(await count(f, OLD)).toBe(0);
    expect(await count(f, "json_extract(body,'$.requestId') LIKE 'recent-%'")).toBe(5);
  });

  it("removes both kinds within the same hundred", async () => {
    const f = await subscribed();
    await fill(f, "old-routine", 60, "agent.heartbeat", () => Date.now() - 15 * DAY);
    await fill(f, "old-decision", 60, null, () => Date.now() - 91 * DAY);
    await framePermit(f);
    expect(await count(f, OLD)).toBe(20);
    await framePermit(f);
    expect(await count(f, OLD)).toBe(0);
  });

  it("gains on more expired records than there are permits", async () => {
    const f = await subscribed();
    await fill(f, "old", 400, "frame.hook", () => Date.now() - 15 * DAY);
    const before = await count(f);
    for (let i = 0; i < 4; i++) await outcomeOf(f, await framePermit(f), "committed");
    // Two new records for each hundred removed.
    expect(await count(f)).toBe(before - 400 + 8);
  });

  it("wakes again in a minute while expired records remain, and then once a day", async () => {
    const f = await subscribed();
    await fill(f, "old", 1300, "frame.hook", () => Date.now() - 15 * DAY);
    const run = () =>
      runInDurableObject(f.org, async (object, state) => {
        // Nothing else may ask for the shorter wait.
        state.storage.sql.exec("DELETE FROM directory_outbox");
        state.storage.sql.exec("DROP TABLE IF EXISTS policy_invalidations");
        const start = Date.now();
        await (object as unknown as { alarm(): Promise<void> }).alarm();
        return ((await state.storage.getAlarm()) ?? 0) - start;
      });
    const first = await run();
    expect(await count(f, OLD)).toBe(200);
    expect(first).toBeGreaterThan(55_000);
    expect(first).toBeLessThan(65_000);
    const second = await run();
    expect(await count(f, OLD)).toBe(0);
    expect(second).toBeGreaterThan(DAY - 5_000);
  });
});
