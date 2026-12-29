#!/usr/bin/env python3
"""Runs a slice's whole gate on the current commit and records the result. The overseer cannot push
code that this has not passed on (.claude/hooks/agent-guard.py).

  python3 -I .claude/tools/run-gate.py <slice> [--explained "<file or step>=<reason>"]... [--cause "<cause>"]

It runs every command of the gate in CLAUDE.md, the hook tests and the D5 check, and it compares
HEAD with the commit the slice started from and with every commit of the slice that was gated
before. Whatever the tests say, it fails when the slice
- changes the agent setup, CLAUDE.md or m1/SPEC.md (never allowed here), or
- removes or changes a line of a test, skips one, changes test settings or the screenshot script, or
  leaves fewer tests than the last good gate, unless each such file or step has its own --explained.
  A reason for something that changed since the last gate on other code names that gate's commit, so
  that an old reason never covers a new change. Lines added to an existing test are listed, to be read.
After a failure on the same code, a new run needs --cause: a test that fails once has a cause.
Once a step has failed three gates of a slice, no gate runs until Pranay has answered a question.
"""

import argparse
import importlib.util
import json
import os
import re
import signal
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
SETTINGS = re.compile(r"(^|/)(vite(st)?\.config\.|tsconfig[^/]*\.json$|biome\.jsonc?$|package(-lock)?\.json$|wrangler\.)|^dashboard/scripts/")
WEAKER = re.compile(r"\.(skip|only|todo|fails|skipIf|runIf)\b|\b(test|hook)Timeout\b|\bretry\s*:|\bx(it|describe)\(|\breturn;")
SKIPPED = {"worker-vitest": 2}  # the opt-in live tests
STARTED: list[subprocess.Popen] = []

# Steps run one after the other; the commands of one step run together. The Dashboard's tests wait
# one second for a view to load, so they run alone: beside another suite they fail on load time. The
# screenshots run alone too: the CLI's tests start a Worker, which rebuilds the Dashboard's files.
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
    [("dashboard-shots", "dashboard", "npm run shots")],
    [("cli-test", "cli", "npm test")],
]


def flagged(start: str) -> tuple[list[str], dict[str, list[str]]]:
    """What changed from `start` to HEAD that is never allowed, and what needs explaining, by file."""
    never, explain, name = [], {}, ""
    for entry in lines("diff", "--numstat", "--no-renames", start, "HEAD"):
        _, removed, name = entry.split("\t")
        if SETUP.search(name):
            never.append(f"{name} may not change in a slice")
        elif TEST.search(name) and removed != "0":
            explain.setdefault(name, []).append(f"{removed} test lines removed or changed")
        elif SETTINGS.search(name):
            explain.setdefault(name, []).append("settings, dependencies or the screenshot script changed")
    for line in lines("diff", "--no-renames", "-U0", start, "HEAD"):
        if line.startswith("+++ "):
            name = line[6:]
        elif line.startswith("+") and TEST.search(name) and WEAKER.search(line):
            explain.setdefault(name, []).append(line[1:].strip()[:100])
    return never, explain


def what_changed(start: str) -> tuple[list[str], dict[str, list[str]]]:
    """Since the slice started, and since each of its commits that was gated: a test written in this
    slice and loosened in a later fix shows up only against those."""
    never, explain = flagged(start)
    for sha in dict.fromkeys(r["sha"] for r in evidence.records("gates") if r.get("base") == start):
        if git("cat-file", "-e", f"{sha}^{{commit}}") is None:
            continue
        for name, found in flagged(sha)[1].items():
            explain.setdefault(name, []).extend(f"{what}, since the gate on {sha[:7]}" for what in found)
    if evidence.lost_decisions(start):
        never.append("m1/DECISIONS.md lost or changed a line; only Pranay changes a decision")
    return never, explain


def unexplained(explain: dict[str, list[str]], reasons: dict[str, str], start: str) -> list[str]:
    gated = [r["sha"] for r in evidence.records("gates") if r.get("base") == start and not evidence.same_code(r["sha"], "HEAD")]
    problems = []
    for name, found in explain.items():
        unnamed = [sha[:7] for sha in gated[-1:] if any(w.endswith(f"since the gate on {sha[:7]}") for w in found)
                   and sha[:7] not in reasons.get(name, "")]
        if name not in reasons:
            problems.append(f"needs --explained \"{name}=...\": {'; '.join(found)}")
        elif unnamed:
            problems.append(f"needs --explained \"{name}=...\" to say what changed since the gate on "
                            f"{', '.join(unnamed)}: {'; '.join(found)}")
    return problems


def grown(start: str) -> list[str]:
    """Tests from before the slice that only gained lines: allowed, and worth reading."""
    old = set(lines("ls-tree", "-r", "--name-only", start))
    return [name for added, removed, name in (e.split("\t") for e in lines("diff", "--numstat", "--no-renames", start, "HEAD"))
            if TEST.search(name) and name in old and removed == "0"]


def failures(start: str) -> dict[str, list[float]]:
    """When each step failed a finished gate of this slice."""
    found: dict[str, list[float]] = {}
    for record in evidence.records("gates"):
        if record.get("base") == start:
            for name, result in record["results"].items():
                if result["exit"] != 0:
                    found.setdefault(name, []).append(record.get("at", 0))
    return found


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
    ask.add_argument("--explained", action="append", default=[], metavar="FILE=REASON")
    ask.add_argument("--cause", default="")
    given = ask.parse_args()
    if not re.fullmatch(r"\w[\w.-]*", given.slice):
        ask.error("the slice is a plain name, such as b4a-4a-2")
    reasons = {}
    for entry in given.explained:
        name, _, reason = entry.partition("=")
        if len(reason.strip()) < 15:
            ask.error("--explained is <file or step>=<reason>, once for each file or step")
        reasons[name.strip()] = reason.strip()
    sha, branch = git("rev-parse", "HEAD"), git("symbolic-ref", "--quiet", "--short", "HEAD") or ""
    if not branch.startswith("bot/m1-"):
        ask.error("the gate runs on a `bot/m1-*` branch")
    if evidence.dirty():
        ask.error("commit first: the gate vouches for a commit, not for a changed tree")
    if git("rev-parse", "--verify", "--quiet", "origin/bulletin") is None or not evidence.frozen_tests():
        ask.error("D5 cannot be checked: run `git fetch origin` first")
    if evidence.gate_running():
        ask.error("a gate is already running in this tree")
    busy = evidence.working("planner", "plan-critic", "builder", "security-reviewer")
    if busy:
        ask.error(f"wait for {', '.join(busy)}: agents change the tree or slow the tests. If none is running, "
                  f"Pranay clears the record with `{evidence.CLEAR}`")
    start = evidence.base()
    before = evidence.latest("gates", sha)
    only_reasons = before and all(p.startswith("needs --explained") for p in before["problems"])
    if before and not before["ok"] and not only_reasons and not given.cause:
        ask.error(f"this code failed its last gate, or that gate was cut off ({before['logs']}). Find the cause, then "
                  "fix it, or run again with --cause if you have shown that the code is not at fault")
    answered = evidence.last_answer()
    for name, times in failures(start).items():
        if len(times) >= 3 and answered < times[-1]:
            ask.error(f"{name} has failed {len(times)} gates of this slice. That is a stop: ask Pranay")
    logs = os.path.join(evidence.LOGS, given.slice, f"gate-{time.strftime('%m%d-%H%M%S')}-{sha[:7]}-{os.getpid()}")
    os.makedirs(logs)
    record = {"sha": sha, "branch": branch, "slice": given.slice, "ok": False, "base": start, "logs": logs,
              "problems": ["unfinished"], "explained": reasons, "cause": given.cause, "results": {}}
    evidence.append("gates", record)  # stands if this run is cut off
    evidence.save_state(evidence.GATE, {"pid": os.getpid()})
    for stop in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(stop, lambda *_: sys.exit(1))
    try:
        return run(record, reasons)
    finally:
        for process in STARTED:  # a gate that is stopped leaves no tests running behind it
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
        evidence.save_state(evidence.GATE, {})


def run(record: dict, reasons: dict[str, str]) -> int:
    sha, logs, problems, results = record["sha"], record["logs"], [], {}
    never, explain = what_changed(record["base"])
    problems += never
    problems += unexplained(explain, reasons, record["base"])
    frozen = lines("diff", "--name-only", "--no-renames", "origin/bulletin", "HEAD", "--", *evidence.frozen_tests())
    problems += [f"D5: {name} differs from bulletin" for name in frozen]

    for step in STEPS:
        running = []
        for name, folder, command in step:
            out = open(os.path.join(logs, f"{name}.log"), "w")
            STARTED.append(subprocess.Popen(command.split(), cwd=os.path.join(ROOT, folder), stdin=subprocess.DEVNULL,
                                            stdout=out, stderr=out, start_new_session=True))
            running.append((name, STARTED[-1], time.time()))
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
            if results.get(name, {}).get(kind, 0) < was.get(kind, 0) and name not in reasons:
                problems.append(f"needs --explained \"{name}=...\": fewer {kind} than the last good gate ({was[kind]})")
    if evidence.dirty() or not evidence.same_code(sha, "HEAD"):
        problems.append("the code changed while the gate ran")

    record = {**record, "ok": not problems, "problems": problems, "explain": explain, "results": results}
    evidence.append("gates", record)
    with open(os.path.join(logs, "result.json"), "w") as out:
        json.dump(record, out, indent=2)
    print(f"D5: {len(evidence.frozen_tests())} frozen files, {len(frozen)} differ")
    for name, found in explain.items():
        print(f"changed: {name}: {'; '.join(found)} | explained: {reasons.get(name, 'NO')}")
    for name in grown(record["base"]):
        print(f"added to an existing test, read it: {name}")
    for problem in problems:
        print(f"PROBLEM: {problem}")
    for name, times in failures(record["base"]).items():
        if results.get(name, {}).get("exit"):
            print(f"ATTEMPTS: {name} has failed {len(times)} of this slice's gates; three is a stop")
    print(f"{'GATE PASSED' if not problems else 'GATE FAILED'} on {sha[:7]}, logs in {logs}")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
