#!/usr/bin/env python3
"""Tests agent-guard.py, agent-events.py and the checks in tools/run-gate.py, in a throwaway repository
with its own evidence folder. The hooks only read each call; nothing here pushes or starts an agent.
Run: python3 -I .claude/hooks/test_agent_guard.py"""

import atexit
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TOP = os.path.realpath(tempfile.mkdtemp(prefix="guardtest-"))
atexit.register(shutil.rmtree, TOP, True)
REPO, LOGS = os.path.join(TOP, "repo"), os.path.join(TOP, "logs")
ENV = {**os.environ, "M1_LOGS_DIR": LOGS}
os.environ["M1_LOGS_DIR"] = LOGS
shutil.copytree(os.path.join(HERE, ".."), os.path.join(REPO, ".claude"), ignore=shutil.ignore_patterns("__pycache__"))


def git(*args):
    return subprocess.run(["git", "-C", REPO, "-c", "user.name=t", "-c", "user.email=t@t", *args], check=True,
                          capture_output=True, text=True).stdout.strip()


def write(name, text):
    path = os.path.join(REPO, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as out:
        out.write(text)


def commit(title, **files):
    for name, text in files.pop("files", {}).items():
        write(name, text)
    git("add", "-A")
    git("commit", "-q", "--allow-empty", "-m", title)
    return git("rev-parse", "HEAD")


git("init", "-q", "-b", "bot/m1-test")
START = commit("start", files={"worker/src/a.ts": "1\n", "worker/test/a.test.ts": "expect(1)\nexpect(2)\n",
                               "m1/STATUS.md": "s\n", "m1/SPEC.md": "s\n", "CLAUDE.md": "c\n"})
git("update-ref", "refs/remotes/origin/bot/m1-test", START)

failures = total = 0


def expect(label, got, want):
    global failures, total
    total += 1
    failures += got != want
    print(f"{'ok  ' if got == want else 'FAIL'} {got!r} (want {want!r}): {label}")


def hook(script, data):
    run = subprocess.run([sys.executable, "-I", os.path.join(REPO, ".claude/hooks", script)], env=ENV,
                         input=json.dumps({"cwd": REPO, "session_id": "s1", **data}), text=True, capture_output=True)
    return run.returncode, run.stderr


def call(who, tool, given, **more):
    return hook("agent-guard.py", {"agent_type": who, "tool_name": tool, "tool_input": given, **more})


def bash(who, command, want, **more):
    code, said = call(who, "Bash", {"command": command}, **more)
    expect(f"{who}: {command!r} {said.strip()[:90] if code != want else ''}", code, want)


def event(name, who, agent, **more):
    expect(f"{name} {who}", hook("agent-events.py", {"hook_event_name": name, "agent_type": who, "agent_id": agent, **more})[0], 0)


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(REPO, ".claude", path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


evidence, gate = load("hooks/evidence.py", "evidence"), load("tools/run-gate.py", "gate")

# ---- what each role may run
for command in [
    "git status --short && git log --oneline -5",
    "python3 -I .claude/tools/run-gate.py b4a-4a-2 --cause 'ran beside another suite'",
    "python3 -I .claude/hooks/test_agent_guard.py",
    "cd worker && npx vitest run test/managed-audit.test.ts 2>&1 | tail -20",
    "cat > m1/OVERSEER.md <<'EOF'\n# don't stop; `code` $(x) > y\nEOF",
    "cat >> m1/p3/P3_LOG.md <<'EOF'\n- line\nEOF",
    f"mkdir -p {LOGS}/b4a && cat > {LOGS}/b4a/plan-review.md <<'EOF'\nx\nEOF",
    "git add -A && git commit -q -m \"M1-P3-92: B4a-4a part 2, send fence\"",
    "git fetch origin",
    "git switch -c bot/m1-p3-b4b",
    "sed -n 10,20p worker/src/a.ts",
    "grep -rn x worker/src 2>/dev/null | sort | head",
]:
    bash("overseer", command, 0)
for command in [
    "echo x > worker/src/a.ts",
    "cat > worker/src/a.ts <<'EOF'\nx\nEOF",
    "cat > m1/SPEC.md <<'EOF'\nx\nEOF",
    "cat > CLAUDE.md <<'EOF'\nx\nEOF",
    "cat > .claude/settings.json <<'EOF'\n{}\nEOF",
    "cat > m1/../worker/src/a.md <<'EOF'\nx\nEOF",
    "cat > m1/x.ts <<'EOF'\nx\nEOF",
    f"echo '{{}}' >> {LOGS}/.evidence/gates.jsonl",
    f"cd {LOGS} && cd .evidence && echo x > gates.jsonl",
    "sed -i '' s/a/b/ worker/src/a.ts",
    "sed -n 'w worker/src/a.ts' m1/STATUS.md",
    "sed 's/a/b/w out' m1/STATUS.md",
    "sort -o worker/src/a.ts m1/STATUS.md",
    "tee worker/src/a.ts",
    "cp a b",
    "python3 -c 'print(1)'",
    "python3 -I scripts/x.py",
    "python3 -I - <<'EOF'\nopen('x','w')\nEOF",
    "bash -c 'echo x > y'",
    "M1_LOGS_DIR=/tmp/x python3 -I .claude/tools/run-gate.py a",
    "npx vitest run -u",
    "npx vitest run --config other.ts",
    "npm install",
    "npm test -- -u",
    "git commit --amend -m 'M1-P3-92: x'",
    "git commit -m 'no number'",
    "git commit -a -m 'M1-P3-92: x'",
    "cat m1/STATUS.md; bash <<'EOF'\necho x > worker/src/a.ts\nEOF",
    "git commit -m 'M1-P3-92: x\n\nCo-Authored-By: y'",
    "git commit -m 'M1-P3-92: x' -m 'Co-Authored-By: y'",
    "git -c user.name=x commit -m 'M1-P3-92: x'",
    "git merge origin/bulletin",
    "git checkout bulletin",
    "git switch bulletin",
    "git reset --hard HEAD~1",
    "git stash",
    "git update-ref refs/heads/bulletin HEAD",
    "git fetch origin +bot/m1-test:bulletin",
    "git push origin bulletin",
    "git push origin HEAD:bot/m1-other",
    "git push",
    "gh pr create",
    "npx wrangler deploy",
    "cat worker/.dev.vars",
    "echo $(cat m1/STATUS.md)",
]:
    bash("overseer", command, 2)
expect("overseer: Edit", call("overseer", "Edit", {"file_path": f"{REPO}/m1/STATUS.md"})[0], 2)
expect("overseer: Read .dev.vars", call("overseer", "Read", {"file_path": f"{REPO}/worker/.dev.vars"})[0], 2)
expect("overseer: Read code", call("overseer", "Read", {"file_path": f"{REPO}/worker/src/a.ts"})[0], 0)

for who in ("planner", "plan-critic"):
    bash(who, "git show HEAD:worker/src/a.ts | sed -n 1,5p", 0)
    bash(who, "cd worker && npx vitest run test/a.test.ts", 0)
    for command in ["echo x > m1/p3/PLAN.md", "git commit -m x", "npm run lint", "rm x", "sort -o x y", "npx vitest run -u"]:
        bash(who, command, 2)
    expect(f"{who}: Write", call(who, "Write", {"file_path": f"{REPO}/m1/p3/X_PLAN.md"})[0], 2)

for command in ["cd worker && npx vitest run test/a.test.ts", "npm run lint", "git diff --stat", "git apply x.patch",
                "npx wrangler dev --local", "for f in a b; do echo $f; done", "python3 -I x.py && sed -i '' s/a/b/ worker/src/a.ts"]:
    bash("builder", command, 0)
for command in ["git push origin bot/m1-test", "cd worker && git commit -am x", "git -C worker stash", "bash -c 'git commit -m x'",
                "git checkout -- .", "gh pr create", "npx wrangler secret put X", "npx vitest run -u", "cat worker/.dev.vars",
                "python3 -I .claude/tools/run-gate.py x", f"cat {LOGS}/.evidence/gates.jsonl"]:
    bash("builder", command, 2)
for name, want in [("worker/src/a.ts", 0), ("worker/test/new.test.ts", 0), ("m1/p3/P3_IMPLEMENTATION_NOTES.md", 0),
                   (".claude/hooks/agent-guard.py", 2), ("CLAUDE.md", 2), ("m1/SPEC.md", 2), ("m1/OVERSEER.md", 2),
                   ("worker/../.claude/settings.json", 2)]:
    expect(f"builder: Edit {name}", call("builder", "Edit", {"file_path": f"{REPO}/{name}"})[0], want)
expect("builder: Agent", call("builder", "Agent", {"subagent_type": "builder"})[0], 2)

# Everyone else is untouched.
bash("security-reviewer", "anything > x", 0)
bash(None, "anything > x", 0)
expect("a call the guard cannot read", hook("agent-guard.py", {"agent_type": "overseer", "tool_name": "Bash", "tool_input": {}})[0], 2)

# ---- one builder at a time
def start(kind, want, label, **more):
    expect(label, call("overseer", "Agent", {"subagent_type": kind, **more})[0], want)


start("general-purpose", 2, "no other agent")
start(None, 2, "no unnamed agent")
start("builder", 2, "no isolated builder", isolation="worktree")
start("planner", 0, "a planner")
start("builder", 0, "a first builder")
start("builder", 2, "a second builder in the same breath")
event("SubagentStart", "builder", "b1")
start("builder", 2, "a second builder while one works")
start("security-reviewer", 2, "a review while a builder works")
start("plan-critic", 0, "a critic while a builder works")
bash("overseer", "git commit -m 'M1-P3-92: half a slice'", 2)
event("SubagentStop", "builder", "b1")
start("security-reviewer", 0, "a review once the builder is done")
bash("overseer", "git commit -m 'M1-P3-92: a slice'", 0)

# ---- no push without a gate and a review of this very code
PUSH = "git push origin bot/m1-test"


def passed(sha, ok=True):
    evidence.append("gates", {"sha": sha, "ok": ok, "logs": "l", "results": {}})


def review(agent, report, during=None, handback=True):
    event("SubagentStart", "security-reviewer", agent)
    if during:
        during()
    if handback:
        event("PreToolUse", "security-reviewer", agent, tool_name="SubagentHandback", tool_input={"message": report})
    event("SubagentStop", "security-reviewer", agent, last_assistant_message="" if handback else report)


work = commit("work", files={"worker/src/a.ts": "2\n"})
bash("overseer", PUSH, 2)
passed(work)
bash("overseer", PUSH, 2)
review("r1", "Verdict: NO-GO. If fixed, the verdict: GO.")
bash("overseer", PUSH, 2)
review("r2", "I found nothing much.")
bash("overseer", PUSH, 2)
review("r3", "**Verdict: GO for pushing the feature branch.**")
bash("overseer", PUSH, 0)
bash("overseer", "git push -u origin bot/m1-test 2>&1 | tail -3", 0)
write("worker/src/a.ts", "3\n")
bash("overseer", PUSH, 2)
git("checkout", "--", ".")
commit("records", files={"m1/STATUS.md": "t\n", "m1/OVERSEER.md": "o\n", "m1/p3/B_PLAN.md": "p\n"})
bash("overseer", PUSH, 0)
commit("inventory", files={"m1/p3/P3_ROUTE_INVENTORY.md": "tests read this\n"})
bash("overseer", PUSH, 2)
fixed = commit("a fix after the review", files={"worker/src/a.ts": "4\n"})
passed(fixed)
bash("overseer", PUSH, 2)
review("r4", "VERDICT: GO", handback=False)
bash("overseer", PUSH, 0)
passed(fixed, ok=False)
bash("overseer", PUSH, 2)
passed(fixed)
review("r5", "VERDICT: GO", during=lambda: commit("moved", files={"worker/src/a.ts": "5\n"}))
passed(git("rev-parse", "HEAD"))
bash("overseer", PUSH, 2)

# ---- what the gate makes someone explain
git("reset", "-q", "--hard", START)
expect("nothing changed", gate.what_changed(gate.base()), ([], []))
commit("adds tests", files={"worker/test/a.test.ts": "expect(1)\nexpect(2)\nexpect(3)\n", "worker/test/b.test.ts": "it()\n"})
expect("starts from the pushed commit", gate.base(), START)
expect("added tests need no explanation", gate.what_changed(START), ([], []))
commit("loosens", files={"worker/test/a.test.ts": "expect(1)\nexpect.any()\nexpect(3)\n",
                         "worker/test/b.test.ts": "it.skip()\n", "worker/vitest.config.ts": "x\n"})
never, explain = gate.what_changed(START)
expect("a changed expectation, a skip and test settings", (never, len(explain)), ([], 3))
commit("setup", files={"CLAUDE.md": "d\n", ".claude/settings.json": "{}\n"})
expect("the setup never changes in a slice", len(gate.what_changed(START)[0]), 2)

print(f"{total - failures}/{total} passed")
sys.exit(1 if failures else 0)
