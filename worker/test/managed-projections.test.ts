import { describe, expect, it } from "vitest";
import type { ChannelEvent, Person } from "../../shared/src/domain";
import { safePerson, safeSharedEvent, safeUpdate } from "../src/managed-projection";

describe("managed shared projection preparation", () => {
  it("constructs Persons by allowlist without copying account or future fields", () => {
    const source = {
      name: "alice",
      timeZone: "UTC",
      joinedAt: "now",
      account: "private-marker",
      future: "private-marker",
    };
    expect(safePerson(source as Person)).toEqual({ name: "alice", timeZone: "UTC", joinedAt: "now" });
  });
  it("constructs shared Update fields and actors without Capture or session metadata", () => {
    const event = {
      id: "event",
      seq: 1,
      at: "now",
      actor: { kind: "person", person: "alice", extra: "private-marker" },
      capture: "private-marker",
      turn: "private-marker",
      type: "update",
      payload: { text: "shared", extra: "private-marker" },
    };
    expect(safeSharedEvent(event as unknown as ChannelEvent)).toEqual({
      id: "event",
      seq: 1,
      at: "now",
      actor: { kind: "person", person: "alice" },
      type: "update",
      payload: { text: "shared" },
    });
  });
  for (const type of ["directive", "wake", "session.start", "approval.pending", "unknown"]) {
    it(`omits ${type} payloads by default`, () => {
      expect(
        safeSharedEvent({
          id: "event",
          seq: 1,
          at: "now",
          actor: { kind: "relay" },
          type,
          payload: { private: "private-marker" },
        } as unknown as ChannelEvent),
      ).toBeNull();
    });
  }
  // P1: an end marks the Claims of its agent (OD-30), and no shared reader of the history is told.
  for (const type of ["claim.stale", "claim.recovered"] as const) {
    it(`omits ${type}`, () => {
      const agentId = "alice/codex/session" as const;
      const event: ChannelEvent = {
        id: "event",
        seq: 1,
        at: "now",
        actor: { kind: "agent", agentId },
        capture: null,
        type,
        task: 7,
        payload: { holder: { kind: "agent", agentId } },
      };
      expect(safeSharedEvent(event)).toBeNull();
    });
  }
  it("omits directed Updates from the shared projection", () => {
    expect(
      safeSharedEvent({
        id: "event",
        seq: 1,
        at: "now",
        actor: { kind: "relay" },
        type: "update",
        payload: { text: "private-marker", to: ["alice/codex/session"] },
      } as unknown as ChannelEvent),
    ).toBeNull();
  });
  it("safeUpdate returns only the listed fields: addressees when there are any, the Task number only when asked", () => {
    const event = (payload: object) =>
      ({
        id: "event",
        seq: 1,
        at: "now",
        actor: { kind: "person", person: "private-marker" },
        capture: "private-marker",
        turn: "private-marker",
        type: "update",
        task: 7,
        payload: { extra: "private-marker", ...payload },
      }) as unknown as ChannelEvent;
    const to = ["alice/codex/session" as const];
    const author = { kind: "person" as const, personId: "person", login: "private-marker" };
    const shown = { id: "event", seq: 1, at: "now", actor: { kind: "person", personId: "person" }, type: "update" };
    expect(safeUpdate(event({ text: "shared", to }), author, true)).toEqual({
      ...shown,
      payload: { text: "shared", to },
      task: 7,
    });
    const agent = { kind: "agent" as const, agentId: "alice/codex/session" as const, extra: "private-marker" };
    const plain = safeUpdate(event({ text: "shared", to: [] }), agent, false);
    expect(plain).toEqual({
      ...shown,
      actor: { kind: "agent", agentId: "alice/codex/session" },
      payload: { text: "shared" },
    });
    // Nothing marks that there is a Task, or a list of nobody.
    expect(JSON.stringify(plain)).not.toMatch(/task|"to"|private-marker/);
    expect(safeUpdate({ ...event({ text: "shared" }), type: "directive" } as ChannelEvent, author, true)).toBeNull();
  });
});
