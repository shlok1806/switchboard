import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PolicyInvalidations } from "../src/policy-invalidation";
import { acknowledgesPolicyInvalidation, POLICY_INVALIDATION_PATH } from "../src/policy-invalidation-protocol";
import { LocalMutationPermits } from "../src/policy-permits";
import { nativeFetch, nativeIdentity } from "./m1-helpers";

describe("internal managed invalidation fetch", () => {
  it("does not expose the internal denial protocol through either public Worker path", async () => {
    const { token } = await nativeIdentity("904", "invalidator");
    for (const path of [POLICY_INVALIDATION_PATH, `/r/owner/repo${POLICY_INVALIDATION_PATH}`]) {
      const response = await nativeFetch(path, token, {
        method: "POST",
        body: JSON.stringify({ workspace: "own", channel: "owner/repo", revision: 50 }),
      });
      expect(response.status).toBe(404);
    }
  });
  async function fixture() {
    const repo = `invalidation/${crypto.randomUUID()}`;
    const stub = env.CHANNEL.getByName(repo);
    await runInDurableObject(stub, (object) => {
      Object.assign(object, {
        binding: { version: 1, state: "linked", workspace: "own", generation: 3, operation: "link" },
      });
    });
    return { repo, stub };
  }

  function request(body: unknown, method = "POST") {
    return new Request(`https://channel${POLICY_INVALIDATION_PATH}`, {
      method,
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
  }

  it("acknowledges only the persisted matching Workspace fence with its binding generation", async () => {
    const { repo, stub } = await fixture();
    const row = { workspace: "own", channel: repo, revision: 4 };
    const response = await stub.fetch(request(row));
    expect(response.status).toBe(200);
    const acknowledgment = await response.json();
    expect(acknowledgment).toEqual({ workspace: "own", revision: 4, generation: 3 });
    expect(acknowledgesPolicyInvalidation(acknowledgment, row)).toBe(true);
    const older = await stub.fetch(request({ ...row, revision: 2 }));
    expect(await older.json()).toEqual(acknowledgment);
    await runInDurableObject(stub, (_object, state) => {
      expect(new LocalMutationPermits(state.storage.sql).revisionFloor("own")).toBe(4);
    });
  });

  it.each(["foreign_workspace", "foreign_channel", "actor", "invalid_revision", "method"])(
    "rejects %s without installing a floor or closing sockets",
    async (failure) => {
      const { repo, stub } = await fixture();
      const row = {
        workspace: failure === "foreign_workspace" ? "foreign" : "own",
        channel: failure === "foreign_channel" ? "foreign/repo" : repo,
        revision: failure === "invalid_revision" ? -1 : 50,
        ...(failure === "actor" ? { actor: { kind: "person", personId: "forged" } } : {}),
      };
      const response = await stub.fetch(request(row, failure === "method" ? "GET" : "POST"));
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("forged");
      await runInDurableObject(stub, (_object, state) => {
        expect(new LocalMutationPermits(state.storage.sql).revisionFloor("own")).toBe(0);
      });
    },
  );

  it("refuses an aborted invalidation before changing authority", async () => {
    const { repo, stub } = await fixture();
    await runInDurableObject(stub, async (object, state) => {
      const controller = new AbortController();
      controller.abort();
      const response = await object.fetch(
        new Request(request({ workspace: "own", channel: repo, revision: 8 }), { signal: controller.signal }),
      );
      expect(response.status).toBe(404);
      expect(new LocalMutationPermits(state.storage.sql).revisionFloor("own")).toBe(0);
    });
  });

  it("aborts in-flight delivery at the common deadline and retains retry evidence", async () => {
    await runInDurableObject(env.ORGANIZATION.getByName(crypto.randomUUID()), async (_object, state) => {
      const outbox = new PolicyInvalidations(state.storage.sql);
      outbox.enqueue("own", "own/repo", 2);
      let signal: AbortSignal | undefined;
      await outbox.deliver(async (_row, abort) => {
        signal = abort;
        await new Promise<never>((_resolve, reject) => {
          abort.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }, Date.now() + 20);
      expect(signal?.aborted).toBe(true);
      expect(outbox.pending()).toBe(true);
    });
  });

  it.each([
    null,
    {},
    { workspace: "foreign", revision: 4, generation: 3 },
    { workspace: "own", revision: 1, generation: 3 },
    { workspace: "own", revision: 4, generation: -1 },
  ])("does not mistake an unrelated or incomplete response for a fencing acknowledgment: %j", (value) => {
    expect(acknowledgesPolicyInvalidation(value, { workspace: "own", channel: "own/repo", revision: 4 })).toBe(false);
  });
});
