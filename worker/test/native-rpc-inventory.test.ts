// Every public Organization and IdentityDirectory method is a Durable Object RPC entry point,
// callable by any holder of a stub. Each must be classified in the P3 inventory; a new one
// fails here until it is. (`private` is compile-time only; `#` methods are off RPC.)
import { describe, expect, it } from "vitest";
import inventory from "../../m1/p3/P3_ROUTE_INVENTORY.md?raw";
import directory from "../src/identity-directory.ts?raw";
import organization from "../src/organization.ts?raw";

function rpcMethods(source: string, className: string) {
  const start = source.indexOf(`export class ${className} `);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start);
  const end = body.search(/\n}\n/);
  return [
    ...new Set(
      [...body.slice(0, end).matchAll(/^ {2}(?:override )?(?:async )?([a-zA-Z]\w*)\(/gm)]
        .map((m) => m[1] as string)
        .filter((name) => name !== "constructor"),
    ),
  ].sort();
}

const rows = (prefix: string) =>
  inventory
    .split("\n")
    .filter((line) => new RegExp(`^\\| ${prefix}\\d+ \\|`).test(line))
    .join("\n");

describe("native RPC inventory", () => {
  it.each([
    ["Organization", organization, "O"],
    ["IdentityDirectory", directory, "D"],
  ])("names every public %s method in a classified row", (className, source, prefix) => {
    const methods = rpcMethods(source, className);
    expect(methods.length).toBeGreaterThan(5);
    const classified = rows(prefix);
    expect(methods.filter((m) => !classified.includes(`\`${m}\``))).toEqual([]);
  });

  it("classifies the P4 native read routes", () => {
    const native = rows("N");
    expect(native).toContain("`/workspaces/:w/roster`");
    expect(native).toContain("`/organizations/:org/invitations`");
  });
});
