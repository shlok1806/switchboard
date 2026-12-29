"""What the overseer's checks left behind, and whether it covers a commit. Used by agent-guard.py,
agent-events.py and tools/run-gate.py. Only those scripts write the evidence folder: agent-guard.py
refuses the overseer and the builder any command that names it."""

import contextlib
import fcntl
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import time

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
LOGS = os.path.realpath(os.path.expanduser(os.environ.get("M1_LOGS_DIR", "~/code/m1-logs")))
EVIDENCE = os.path.join(LOGS, ".evidence")
# Records of a slice. A commit that changes only these needs no new gate or review, and editing
# them does not disturb a gate or a review that is running.
RECORDS = ("m1/STATUS.md", "m1/OVERSEER.md", "m1/DECISIONS.md", "m1/p3/P3_LOG.md",
           "m1/p3/P3_IMPLEMENTATION_NOTES.md", "m1/p3/*_PLAN.md")
FROZEN_AT = "0bfb31f"
R16 = "worker/test/managed-registration.test.ts"


def git(*args: str) -> str | None:
    out = subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True, timeout=60)
    return out.stdout.rstrip("\n") if out.returncode == 0 else None


def lines(*args: str) -> list[str]:
    out = git(*args)
    if out is None:  # an error must not look like "nothing found"
        raise RuntimeError(f"git {' '.join(args[:4])} failed")
    return [line for line in out.splitlines() if line]


def is_record(name: str) -> bool:
    return any(fnmatch.fnmatch(name, r) for r in RECORDS)


def dirty() -> list[str]:
    """Uncommitted files, records aside."""
    return [f for f in (line[3:] for line in lines("status", "--porcelain", "-uall", "--no-renames"))
            if not is_record(f)]


def frozen_tests() -> list[str]:
    return [f for f in lines("ls-tree", "-r", "--name-only", FROZEN_AT, "worker/test", "cli", "dashboard")
            if re.search(r"\.test\.|/test/", f) and f != R16]


def base() -> str:
    """The pushed commit that the unpushed ones start from: where the slice begins."""
    unpushed = lines("rev-list", "HEAD", "--not", "--remotes=origin")
    return git("rev-parse", f"{unpushed[-1]}^" if unpushed else "HEAD") or ""


def same_code(a: str, b: str) -> bool:
    """Whether two commits differ only in the slice's records."""
    out = git("diff", "--name-only", "--no-renames", a, b)
    return out is not None and all(is_record(f) for f in out.splitlines() if f)


def append(kind: str, record: dict) -> None:
    os.makedirs(EVIDENCE, exist_ok=True)
    with open(os.path.join(EVIDENCE, f"{kind}.jsonl"), "a") as out:
        out.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "at": time.time(), **record}) + "\n")


def records(kind: str) -> list[dict]:
    try:
        with open(os.path.join(EVIDENCE, f"{kind}.jsonl")) as text:
            return [json.loads(line) for line in text if line.strip()]
    except FileNotFoundError:
        return []


def latest(kind: str, commit: str) -> dict | None:
    """The last record about the code at `commit`: a later failure outweighs an earlier success."""
    return next((r for r in reversed(records(kind)) if r.get("sha") and same_code(r["sha"], commit)), None)


def last_answer() -> float:
    return max((r["at"] for r in records("answers")), default=0)


def refused_reviews(start: str) -> int:
    """How many reviews of this slice ended in NO-GO since Pranay last answered a question."""
    return sum(r.get("base") == start and r["verdict"] == "NO-GO" and r["at"] > last_answer() for r in records("reviews"))


def lost_decisions(start: str) -> bool:
    return any(entry.split("\t")[1] != "0" for entry in lines("diff", "--numstat", start, "HEAD", "--", "m1/DECISIONS.md"))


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
        todo.append(f"its last security review ended with {review['verdict']} (open {review['report']} with Read)")
    return todo


# ---- plans -------------------------------------------------------------------------------------

def digest(plan: str) -> str | None:
    try:
        with open(os.path.join(ROOT, plan), "rb") as text:
            return hashlib.sha256(text.read()).hexdigest()
    except OSError:
        return None


def plans() -> dict[str, str | None]:
    folder = os.path.join(ROOT, "m1", "p3")
    names = [f"m1/p3/{n}" for n in (os.listdir(folder) if os.path.isdir(folder) else []) if n.endswith("_PLAN.md")]
    return {name: digest(name) for name in names}


def plan_problem(plan: str) -> str | None:
    """Why a builder may not start on this plan yet."""
    verdicts = [r for r in records("plans") if r.get("plan") == plan]
    last = verdicts[-1] if verdicts else None
    if any(r["verdict"] == "ASK PRANAY" and r["at"] > last_answer() for r in verdicts):
        return f"a plan-critic said to ask Pranay about {plan}, and no answer has been recorded since"
    if not last:
        return f"no plan-critic has finished on {plan}"
    if last["verdict"] != "READY":
        return f"the last plan-critic ended with {last['verdict']} on {plan}"
    if last["digest"] != digest(plan):
        return f"{plan} changed after the plan-critic called it ready"
    return None


# ---- who is working ----------------------------------------------------------------------------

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


@contextlib.contextmanager
def changing(name: str):
    """Reads a state, lets the caller change it and saves it, one process at a time."""
    os.makedirs(EVIDENCE, exist_ok=True)
    with open(os.path.join(EVIDENCE, f"{name}.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        value = state(name)
        yield value
        save_state(name, value)


WORKING = f"working-{os.path.basename(ROOT)}"
GATE = f"gate-{os.path.basename(ROOT)}"
CLEAR = "python3 -I .claude/hooks/agent-events.py --clear"


def working(*kinds: str) -> list[str]:
    """Agents at work in this tree, from any session. One that only reads is forgotten after two
    hours, should its end have gone unrecorded. A builder never is: only Pranay can say it is gone."""
    now = time.time()
    return sorted({a["kind"] for a in state(WORKING).values() if a["kind"] in kinds
                   and now - a["since"] < (60 if a.get("asked") else 7200 if a["kind"] != "builder" else float("inf"))})


def gate_running() -> bool:
    try:
        os.kill(int(state(GATE)["pid"]), 0)
        return True
    except (KeyError, ValueError, ProcessLookupError):
        return False
    except PermissionError:
        return True
