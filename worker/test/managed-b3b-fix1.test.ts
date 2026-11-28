import { describe, expect, it } from "vitest";
import { managedOperationRoute } from "../src/managed-channel";

describe("B3b Host facade inventory additions", () => {
  it.each([
    ["GET", "/api/hosts", "host.list"],
    ["POST", "/api/agents/spawn", "host.spawn.reserve"],
    ["GET", "/api/spawn-reservations/reservation-id", "host.spawn.status"],
    ["GET", "/api/spawn-reservations/reservation-id/descriptor", "host.spawn.descriptor"],
    ["DELETE", "/api/spawn-reservations/reservation-id", "host.spawn.cancel"],
  ])("resolves %s %s to %s", (method, path, id) => {
    expect(managedOperationRoute(method, path)?.id).toBe(id);
  });
});
