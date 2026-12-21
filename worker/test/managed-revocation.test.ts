import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PolicyInvalidations } from "../src/policy-invalidation";
import { LocalMutationPermits } from "../src/policy-permits";
import { bareChannel, legacyBinding } from "./managed-helpers";

describe("durable managed policy invalidation", () => {
  it("settles pending private reads and closes every managed socket with 4403", async () => {
    await runInDurableObject(env.CHANNEL.getByName(`cancel/${crypto.randomUUID()}`), (_object, state) => {
      const answers: unknown[] = [];
      const closes: number[] = [];
      const channel = bareChannel();
      Object.assign(channel, {
        ctx: {
          storage: state.storage,
          getWebSockets: () => [{ close: (code: number) => closes.push(code) }],
        },
        transcriptReads: new Map([["transcript", { answer: (value: unknown) => answers.push(value) }]]),
        terminalReads: new Map([["terminal", { answer: (value: unknown) => answers.push(value) }]]),
        historyReads: new Map([["history", { answer: (value: unknown) => answers.push(value) }]]),
      });
      channel.invalidateManagedPolicy("managed-workspace", 2);
      expect(answers).toEqual(["", "", null]);
      expect(closes).toEqual([4403]);
      expect(new LocalMutationPermits(state.storage.sql).revisionFloor("managed-workspace")).toBe(2);
    });
  });

  it("skips legacy invalidation synchronously before any storage or socket access", () => {
    // No ctx/storage/socket subsystem exists: touching any of them fails this test.
    expect(() => bareChannel(legacyBinding).invalidateManagedPolicy("managed-workspace", 2)).not.toThrow();
  });

  it("starts every recipient before waiting for a hung Channel and retains failed delivery", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName(crypto.randomUUID()), async (_object, state) => {
      const outbox = new PolicyInvalidations(state.storage.sql);
      outbox.enqueue("hung", "hung/repo", 2);
      outbox.enqueue("live", "live/repo", 2);
      const started: string[] = [];
      let reject!: (error: Error) => void;
      const delivery = outbox.deliver(async (row) => {
        started.push(row.workspace);
        if (row.workspace === "hung")
          await new Promise<void>((_resolve, fail) => {
            reject = fail;
          });
      }, Date.now() + 2000);
      await Promise.resolve();
      expect(started.sort()).toEqual(["hung", "live"]);
      reject(new Error("unavailable"));
      await delivery;
      expect(state.storage.sql.exec("SELECT workspace FROM policy_invalidations").toArray()).toEqual([
        { workspace: "hung" },
      ]);
      await outbox.deliver(async () => {}, Date.now() + 2000);
      expect(outbox.pending()).toBe(false);
    });
  });

  it("does not erase a newer revision with a delayed acknowledgment", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName(crypto.randomUUID()), async (_object, state) => {
      const outbox = new PolicyInvalidations(state.storage.sql);
      outbox.enqueue("workspace", "owner/repo", 2);
      await outbox.deliver(async () => {
        outbox.enqueue("workspace", "owner/repo", 3);
      }, Date.now() + 2000);
      expect(state.storage.sql.exec("SELECT revision FROM policy_invalidations").toArray()).toEqual([{ revision: 3 }]);
      await outbox.deliver(async () => {}, Date.now() + 2000);
      expect(outbox.pending()).toBe(false);
    });
  });

  it("does not start any send after the absolute deadline", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName(crypto.randomUUID()), async (_object, state) => {
      const outbox = new PolicyInvalidations(state.storage.sql);
      outbox.enqueue("workspace", "owner/repo", 2);
      let sends = 0;
      await outbox.deliver(async () => {
        sends++;
      }, Date.now());
      expect(sends).toBe(0);
      expect(outbox.pending()).toBe(true);
    });
  });

  it("persists coalesced invalidations only when the authority transaction commits", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName(crypto.randomUUID()), (_object, state) => {
      const outbox = new PolicyInvalidations(state.storage.sql);
      outbox.enqueue("workspace", "owner/repo", 2);
      expect(() =>
        state.storage.transactionSync(() => {
          outbox.enqueue("workspace", "owner/repo", 3);
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      expect(state.storage.sql.exec("SELECT revision FROM policy_invalidations").toArray()).toEqual([{ revision: 2 }]);
    });
  });

  it("ignores foreign Workspace invalidation and persists a monotonic matching revision floor", async () => {
    const channel = env.CHANNEL.getByName(`revocation/${crypto.randomUUID()}`);
    await runInDurableObject(channel, (object, state) => {
      Object.assign(object, {
        binding: { version: 1, generation: 1, workspace: "own", operation: "bind", state: "linked" },
      });
      object.invalidateManagedPolicy("foreign", 50);
      const permits = new LocalMutationPermits(state.storage.sql);
      expect(permits.revisionFloor("own")).toBe(0);
      object.invalidateManagedPolicy("own", 3);
      object.invalidateManagedPolicy("own", 2);
      expect(permits.revisionFloor("own")).toBe(3);
    });
  });
});
