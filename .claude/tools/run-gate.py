#!/usr/bin/env python3
"""Runs a slice's whole gate on the current commit and records the result. The overseer cannot push
code that this has not passed on (.claude/hooks/agent-guard.py).

  python3 -I .claude/tools/run-gate.py <slice> [--explained "<why, and who approved it>"] [--cause "<cause>"]

It runs every command of the gate in CLAUDE.md, the hook tests and the D5 check, and it compares
the unpushed commits with what they started from. It fails, whatever the tests say, when they
- change the agent setup, CLAUDE.md or m1/SPEC.md (never allowed here), or
- remove or change a line of a test, skip one, change a test's settings, or leave fewer tests than
  the last gate that passed, unless --explained says why and which decision allows it.
After a failure on the same code, a new run needs --cause: a test that fails once has a cause.
"""

import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("evidence", os.path.join(HERE, "..", "hooks", "evidence.py"))
evidence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evidence)
ROOT, git, lines = evidence.ROOT, evidence.git, evidence.lines

SETUP = re.compile(r"^(\.claude/|CLAUDE\.md$|AGENTS\.md$|m1/SPEC\.md$)")
TEST = re.compile(r"\.test\.|/test/")
SETTINGS = re.compile(r"(^|/)(vite(st)?\.config\.|tsconfig[^/]*\.json$|biome\.jsonc?$|package(-lock)?\.json$|wrangler\.)")
WEAKER = re.compile(r"\.(skip|only|todo|fails|skipIf|runIf)\b|\b(test|hook)Timeout\b|\bretry\s*:|\bx(it|describe)\(")
SKIPPED = {"worker-vitest": 2}  # the opt-in live tests

# Steps run one after the other; the commands of one step run together. The Dashboard's tests wait
# one second for a view to load, so they run alone: beside another suite they fail on load time.
STEPS = [
    [("worker-lint", "worker", "npm run lint"), ("worker-typecheck", "worker", "npm run typecheck"),
     ("cli-lint", "cli", "npm run lint"), ("cli-typecheck", "cli", "npm run typecheck"),
     ("dashboard-lint", "dashboard", "npm run lint"), ("dashboard-typecheck", "dashboard", "npm run typecheck"),
     ("hook-push", ".", "python3 -I .claude/hooks/test_block_main_push.py"),
     ("hook-readonly", ".", "python3 -I .claude/hooks/test_readonly_bash.py"),
     ("hook-agents", ".", "python3 -I .claude/hooks/test_agent_guard.py")],
    [("dashboard-test", "dashboard", "npm test")],
    [("worker-vitest", "worker", "npx vitest run")],
    [("dashboard-build", "dashboard", "npm run build")],
    [("cli-test", "cli", "npm test"), ("dashboard-shots", "dashboard", "npm run shots")],
]


def base() -> str:
    """The pushed commit that the unpushed ones start from."""
    unpushed = lines("rev-list", "HEAD", "--not", "--remotes=origin")
    return git("rev-parse", f"{unpushed[-1]}^") if unpushed else git("rev-parse", "HEAD")


def what_changed(start: str) -> tuple[list[str], list[str]]:
    never, explain = [], []
    for entry in lines("diff", "--numstat", "--no-renames", start, "HEAD"):
        _, removed, name = entry.split("\t")
        if SETUP.search(name):
            never.append(f"{name} may not change in a slice")
        elif TEST.search(name) and removed != "0":
            explain.append(f"{name}: {removed} test lines removed or changed")
        elif SETTINGS.search(name):
            explain.append(f"{name}: settings or dependencies changed")
    name = ""
    for line in (git("diff", "--no-renames", "-U0", start, "HEAD") or "").splitlines():
        if line.startswith("+++ "):
            name = line[6:]
        elif line.startswith("+") and TEST.search(name) and WEAKER.search(line):
            explain.append(f"{name}: {line[1:].strip()[:100]}")
    return never, explain


def counts(log: str) -> dict[str, int]:
    with open(log, errors="replace") as text:
        plain = re.sub(r"\x1b\[[0-9;]*m", "", text.read())
    last = (re.findall(r"^ *Tests +(.*)$", plain, re.M) or [""])[-1]
    found = {kind: int(n) for n, kind in re.findall(r"(\d+) (passed|failed|skipped|todo)", last)}
    shots = re.findall(r"^(\d+) screenshots in", plain, re.M)
    return found or ({"screenshots": int(shots[-1])} if shots else {})


def main() -> int:
    ask = argparse.ArgumentParser()
    ask.add_argument("slice")
    ask.add_argument("--explained", default="")
    ask.add_argument("--cause", default="")
    given = ask.parse_args()
    if not re.fullmatch(r"[\w.-]+", given.slice) or given.slice.startswith("."):
        ask.error("the slice is a plain name, such as b4a-4a-2")
    sha, branch = git("rev-parse", "HEAD"), git("symbolic-ref", "--quiet", "--short", "HEAD") or ""
    if not branch.startswith("bot/m1-"):
        ask.error("the gate runs on a `bot/m1-*` branch")
    if git("status", "--porcelain") != "":
        ask.error("commit first: the gate vouches for a commit, not for a changed tree")
    before = evidence.latest("gates", sha)
    if before and not before["ok"] and not given.cause:
        ask.error(f"this code failed its last gate ({before['logs']}). Find the cause, then fix it, or run "
                  "again with --cause if the code is not at fault")
    logs = os.path.join(evidence.LOGS, given.slice, f"gate-{time.strftime('%m%d-%H%M%S')}-{sha[:7]}")
    os.makedirs(logs)

    start, problems, results = base(), [], {}
    never, explain = what_changed(start)
    problems += never
    if explain and not given.explained:
        problems += [f"needs --explained: {entry}" for entry in explain]
    frozen = lines("diff", "--name-only", "--no-renames", "origin/bulletin", "HEAD", "--", *evidence.frozen_tests())
    problems += [f"D5: {name} differs from bulletin" for name in frozen]

    for step in STEPS:
        running = []
        for name, folder, command in step:
            out = open(os.path.join(logs, f"{name}.log"), "w")
            running.append((name, subprocess.Popen(command.split(), cwd=os.path.join(ROOT, folder),
                                                   stdin=subprocess.DEVNULL, stdout=out, stderr=out), time.time()))
        for name, process, began in running:
            code = process.wait()
            results[name] = {"exit": code, "seconds": round(time.time() - began),
                             **counts(os.path.join(logs, f"{name}.log"))}
            print(f"{name}: {json.dumps(results[name])}", flush=True)
            if code != 0:
                problems.append(f"{name} exited {code}")
            if results[name].get("skipped", 0) > SKIPPED.get(name, 0) or results[name].get("todo"):
                problems.append(f"{name} skipped more tests than allowed")

    good = next((r for r in reversed(evidence.records("gates")) if r["ok"]), None)
    for name, was in (good or {"results": {}})["results"].items():
        for kind in ("passed", "screenshots"):
            if results.get(name, {}).get(kind, 0) < was.get(kind, 0) and not given.explained:
                problems.append(f"needs --explained: {name} has fewer {kind} than the last good gate ({was[kind]})")
    if git("rev-parse", "HEAD") != sha or git("status", "--porcelain") != "":
        problems.append("the tree changed while the gate ran")

    record = {"sha": sha, "branch": branch, "slice": given.slice, "ok": not problems, "base": start, "logs": logs,
              "problems": problems, "explain": explain, "explained": given.explained, "cause": given.cause,
              "results": results}
    evidence.append("gates", record)
    with open(os.path.join(logs, "result.json"), "w") as out:
        json.dump(record, out, indent=2)
    print(f"D5: {len(evidence.frozen_tests())} frozen files, {len(frozen)} differ")
    for entry in explain:
        print(f"changed: {entry}")
    for problem in problems:
        print(f"PROBLEM: {problem}")
    print(f"{'GATE PASSED' if not problems else 'GATE FAILED'} on {sha[:7]}, logs in {logs}")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
