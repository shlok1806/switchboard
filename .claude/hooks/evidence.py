"""What the overseer's checks left behind, and whether it covers a commit. Used by agent-guard.py,
agent-events.py and tools/run-gate.py. Only those scripts write the evidence folder: agent-guard.py
refuses the overseer and the builder any command that names it."""

import fnmatch
import json
import os
import subprocess
import time

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
LOGS = os.path.realpath(os.path.expanduser(os.environ.get("M1_LOGS_DIR", "~/code/m1-logs")))
EVIDENCE = os.path.join(LOGS, ".evidence")
# Records of a slice. A commit that changes only these needs no new gate or review.
RECORDS = ("m1/STATUS.md", "m1/OVERSEER.md", "m1/p3/P3_LOG.md", "m1/p3/P3_IMPLEMENTATION_NOTES.md", "m1/p3/*_PLAN.md")
FROZEN_AT = "0bfb31f"
R16 = "worker/test/managed-registration.test.ts"


def git(*args: str) -> str | None:
    out = subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True, timeout=60)
    return out.stdout.strip() if out.returncode == 0 else None


def lines(*args: str) -> list[str]:
    return [line for line in (git(*args) or "").splitlines() if line]


def frozen_tests() -> list[str]:
    import re
    return [f for f in lines("ls-tree", "-r", "--name-only", FROZEN_AT, "worker/test", "cli", "dashboard")
            if re.search(r"\.test\.|/test/", f) and f != R16]


def same_code(a: str, b: str) -> bool:
    """Whether two commits differ only in the slice's records."""
    out = git("diff", "--name-only", "--no-renames", a, b)
    return out is not None and all(any(fnmatch.fnmatch(f, r) for r in RECORDS) for f in out.splitlines() if f)


def append(kind: str, record: dict) -> None:
    os.makedirs(EVIDENCE, exist_ok=True)
    with open(os.path.join(EVIDENCE, f"{kind}.jsonl"), "a") as out:
        out.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), **record}) + "\n")


def records(kind: str) -> list[dict]:
    try:
        with open(os.path.join(EVIDENCE, f"{kind}.jsonl")) as text:
            return [json.loads(line) for line in text if line.strip()]
    except FileNotFoundError:
        return []


def latest(kind: str, commit: str) -> dict | None:
    """The last record about the code at `commit`: a later failure outweighs an earlier success."""
    return next((r for r in reversed(records(kind)) if r.get("sha") and same_code(r["sha"], commit)), None)


def missing(commit: str) -> list[str]:
    """What still has to happen before `commit` may be pushed."""
    gate, review, todo = latest("gates", commit), latest("reviews", commit), []
    if not gate:
        todo.append("no gate has run on this code")
    elif not gate["ok"]:
        todo.append(f"its last gate failed ({gate['logs']})")
    if not review:
        todo.append("no security-reviewer has finished on this code")
    elif review["verdict"] != "GO":
        todo.append(f"its last security review ended with {review['verdict']} ({review['report']})")
    return todo


def state(name: str) -> dict:
    try:
        with open(os.path.join(EVIDENCE, f"{name}.json")) as text:
            return json.load(text)
    except (FileNotFoundError, ValueError):
        return {}


def save_state(name: str, value: dict) -> None:
    os.makedirs(EVIDENCE, exist_ok=True)
    path = os.path.join(EVIDENCE, f"{name}.json")
    with open(path + ".new", "w") as out:
        json.dump(value, out)
    os.replace(path + ".new", path)
