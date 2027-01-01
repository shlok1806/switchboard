// The saved sign-in when its file is damaged. It holds the Person's session, and what
// readConfig throws is printed by every command and, for a Host's Agent, kept in the Host's log.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfig } from "../src/config";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "switchboard.js");
const SENTENCE = "The saved sign-in is not valid JSON. Run `switchboard login --url <channel url>` again.";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "config-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const save = (text: string) => writeFileSync(join(dir, "config.json"), text);

/** Damaged files, each with text that Node would quote: at the start, in the middle and at the end. */
const DAMAGED = ["hidden-words", '{"session":hidden-words}', '{"session":"v1.a"hidden-words', '{"session":"hidden'];

describe("a saved sign-in that is not valid JSON", () => {
  it("is refused with one fixed sentence that holds nothing of the file", async () => {
    for (const text of DAMAGED) {
      save(text);
      const error = (await readConfig({ SWITCHBOARD_CONFIG_DIR: dir }).catch((e: unknown) => e)) as Error;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(SENTENCE);
      expect(error.cause).toBeUndefined();
    }
  });

  it("is all that a command and a Host's start print, with the exit codes they had", () => {
    save(DAMAGED[0] as string);
    const env = { PATH: process.env.PATH, HOME: dir, SWITCHBOARD_CONFIG_DIR: dir };
    const run = (args: string[], extra: Record<string, string> = {}) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
        cwd: dir,
        env: { ...env, ...extra },
        encoding: "utf8",
      });
      return { status, stdout, stderr };
    };
    const said = { stdout: "", stderr: `switchboard: ${SENTENCE}\n` };
    expect(run(["whoami"])).toEqual({ status: 1, ...said });
    expect(run(["run", "claude"])).toEqual({ status: 1, ...said });
    expect(run(["run", "claude"], { SWITCHBOARD_HOST: "studio", SWITCHBOARD_SPAWN: "sp_1" })).toEqual({
      status: 85,
      ...said,
    });
  });
});
