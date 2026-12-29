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
import time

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
git("tag", "0bfb31f", START)

failures = total = 0


def expect(label, got, want):
    global failures, total
    total += 1
    failures += got != want
    print(f"{'ok  ' if got == want else 'FAIL'} {got!r} (want {want!r}): {label}")


def hook(script, data):
    run = subprocess.run([sys.executable, "-I", os.path.join(REPO, ".claude/hooks", script)], env=ENV,
                         input=json.dumps({"cwd": REPO, "session_id": "s1", **data}), text=True, capture_output=True)
    return run.returncode, run.stderr or run.stdout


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
    "cat > m1/p3/X_PLAN.md <<'EOF'\nNo production data; `.dev.vars` is never read.\nEOF",
    f"mkdir -p {LOGS}/b4a && cat > {LOGS}/b4a/plan-review.md <<'EOF'\nx\nEOF",
    "git add -A && git commit -q -m \"M1-P3-92: B4a-4a part 2, send fence\"",
    "git fetch origin",
    "git switch -c bot/m1-p3-b4b",
    "sed -n 10,20p worker/src/a.ts",
    "git grep -n x -- worker/src 2>/dev/null | sort | head",
    "grep -n x worker/src/a.ts",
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
    "grep -rn TOKEN worker",
    "grep -inR TOKEN worker",
    "echo $(cat m1/STATUS.md)",
    "python3 -I .claude/hooks/agent-events.py --clear",
    "python3 -I .claude/hooks/agent-events.py --answered",
    f"cat > {LOGS}/b4a/mutants.log <<'EOF'\nCAUGHT\nEOF",
    "cat > m1/DECISIONS.md <<'EOF'\nOD-8\nEOF",
    "cat >> m1/DECISIONS.md <<'EOF'\nOD-8, that nobody gave\nEOF",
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
                "python3 -I .claude/tools/run-gate.py x", f"cat {LOGS}/.evidence/gates.jsonl", "git restore .",
                "git rm -r worker", "git branch -f bulletin HEAD", "git branch x", "sed -i '' s/a/b/ .claude/hooks/evidence.py",
                "grep -r KEY worker", "cat >> m1/DECISIONS.md <<'EOF'\nOD-8\nEOF", "sed -i '' s/a/b/ m1/OVERSEER.md"]:
    bash("builder", command, 2)
for name, want in [("worker/src/a.ts", 0), ("worker/test/new.test.ts", 0), ("worker/test/a.test.ts", 2), ("m1/p3/P3_IMPLEMENTATION_NOTES.md", 0),
                   (".claude/hooks/agent-guard.py", 2), ("CLAUDE.md", 2), ("m1/SPEC.md", 2), ("m1/OVERSEER.md", 2), ("m1/DECISIONS.md", 2),
                   ("worker/../.claude/settings.json", 2)]:
    expect(f"builder: Edit {name}", call("builder", "Edit", {"file_path": f"{REPO}/{name}"})[0], want)
expect("builder: Agent", call("builder", "Agent", {"subagent_type": "builder"})[0], 2)

# Everyone else is untouched.
bash("security-reviewer", "anything > x", 0)
bash(None, "anything > x", 0)
expect("a call the guard cannot read", hook("agent-guard.py", {"agent_type": "overseer", "tool_name": "Bash", "tool_input": {}})[0], 2)

broken = os.path.join(TOP, "broken")
shutil.copytree(os.path.join(REPO, ".claude"), broken)
with open(os.path.join(broken, "hooks/evidence.py"), "a") as out:
    out.write("def (\n")
for who, want in (("overseer", 2), ("builder", 2), (None, 0)):
    code = subprocess.run([sys.executable, "-I", os.path.join(broken, "hooks/agent-guard.py")], capture_output=True, text=True,
                          input=json.dumps({"agent_type": who, "tool_name": "Bash", "tool_input": {"command": "ls"}})).returncode
    expect(f"a guard that cannot start, for {who}", code, want)
with open(os.path.join(REPO, ".claude/settings.json")) as text:
    settings = json.load(text)["hooks"]
expect("both guards block when they fail", [h["hooks"][0].get("onFailure") for h in settings["PreToolUse"][:2]], ["block"] * 2)


# ---- decisions are Pranay's
def answer():
    expect("an answer is recorded", hook("agent-events.py", {
        "hook_event_name": "PostToolUse", "agent_type": "overseer", "tool_name": "AskUserQuestion",
        "tool_input": {"questions": []}, "tool_response": {"answers": {"q": "a"}}})[0], 0)


def no_answer(said):
    was = len(evidence.records("answers"))
    hook("agent-events.py", {"hook_event_name": "PostToolUse", "agent_type": "overseer", "tool_name": "AskUserQuestion",
                             "tool_input": {}, "tool_response": said})
    expect(f"{said!r} is no answer", len(evidence.records("answers")), was)


for said in ({"answers": {}}, {"answers": {"q": " "}}, {}, None, "The user did not answer."):
    no_answer(said)
ADD = "cat >> m1/DECISIONS.md <<'EOF'\n- OD-8\nEOF"
write("m1/DECISIONS.md", "- OD-1\n")
os.utime(os.path.join(REPO, "m1/DECISIONS.md"), (time.time() - 100, time.time() - 100))
answer()
bash("overseer", ADD, 0)
bash("overseer", "cat > m1/DECISIONS.md <<'EOF'\n- OD-8\nEOF", 2)
os.utime(os.path.join(REPO, "m1/DECISIONS.md"), (time.time() + 100, time.time() + 100))
bash("overseer", ADD, 2)
os.remove(os.path.join(REPO, "m1/DECISIONS.md"))


# ---- one builder at a time, on a plan the critic approved
def start(kind, want, label, prompt="", **more):
    code, said = call("overseer", "Agent", {"subagent_type": kind, "prompt": prompt, **more})
    expect(f"{label} {said.strip()[:110] if code != want else ''}", code, want)


def critic(agent, report, during=None):
    event("SubagentStart", "plan-critic", agent)
    if during:
        during()
    event("PreToolUse", "plan-critic", agent, tool_name="SubagentHandback", tool_input={"message": report})
    event("SubagentStop", "plan-critic", agent, last_assistant_message="")


PLAN = "m1/p3/B4X_PLAN.md"
BUILD = f"Build {PLAN}, all of it."
write(PLAN, "the plan\n")
start("general-purpose", 2, "no other agent")
start(None, 2, "no unnamed agent")
start("planner", 0, "a planner")
start("builder", 2, "no builder on an unread plan", BUILD)
critic("c1", f"Two findings.\n\nPLAN {PLAN}: REVISE")
start("builder", 2, "no builder on a plan to revise", BUILD)
critic("c2", f"PLAN {PLAN}: READY once finding 1 is fixed")
start("builder", 2, "no builder on a plan that is almost ready", BUILD)
critic("c3", f"Sound.\n\n**PLAN {PLAN}: READY**\n")
start("builder", 2, "no builder without a plan", "Build it.")
start("builder", 2, "no builder on another plan", "Build m1/p3/OTHER_PLAN.md")
start("builder", 2, "no isolated builder", BUILD, isolation="worktree")
write(PLAN, "the plan, changed\n")
start("builder", 2, "no builder on a plan changed since", BUILD)
write(PLAN, "the plan\n")
critic("c4", f"PLAN {PLAN}: READY", during=lambda: write(PLAN, "saved while the critic read\n"))
start("builder", 2, "no builder on a plan the critic did not read", BUILD)
expect("and the record says why", evidence.records("plans")[-1]["verdict"], "NO VERDICT: the plan changed while the critic read it")
write(PLAN, "the plan\n")
critic("c5", f"Who may see it?\nPLAN {PLAN}: ASK PRANAY")
critic("c6", f"PLAN {PLAN}: READY")
start("builder", 2, "another critic does not answer for Pranay", BUILD)
answer()
start("builder", 0, "a first builder", BUILD)
start("builder", 2, "a second builder in the same breath", BUILD)
event("SubagentStart", "builder", "b1")
start("builder", 2, "a second builder while one works", BUILD)
expect("and from another session", call("overseer", "Agent", {"subagent_type": "builder", "prompt": BUILD}, session_id="s2")[0], 2)
start("security-reviewer", 2, "a review while a builder works")
start("plan-critic", 0, "a critic while a builder works")
bash("overseer", "git commit -m 'M1-P3-92: half a slice'", 2)
event("SubagentStop", "builder", "b1")
bash("overseer", "git commit -m 'M1-P3-92: a slice'", 0)
event("SubagentStart", "builder", "b2")
start("builder", 2, "a builder whose end was never recorded still counts", BUILD)
expect("Pranay clears it", subprocess.run([sys.executable, "-I", os.path.join(REPO, ".claude/hooks/agent-events.py"), "--clear"],
                                          env=ENV, capture_output=True).returncode, 0)
start("builder", 0, "and then a builder may start", BUILD)
evidence.save_state(evidence.WORKING, {})
evidence.save_state(evidence.GATE, {"pid": os.getpid()})
start("planner", 2, "no agent while a gate runs")
evidence.save_state(evidence.GATE, {"pid": 99999999})
start("planner", 0, "a gate that died does not block")

# ---- no push without a gate and a review of this very code
PUSH = "git push origin bot/m1-test"


def passed(sha, ok=True, **more):
    evidence.append("gates", {"sha": sha, "ok": ok, "logs": "l", "base": START, "problems": [], "results": {}, **more})


def review(agent, report, during=None, handback=True):
    event("SubagentStart", "security-reviewer", agent)
    if during:
        during()
    if handback:
        event("PreToolUse", "security-reviewer", agent, tool_name="SubagentHandback", tool_input={"message": report})
    event("SubagentStop", "security-reviewer", agent, last_assistant_message="" if handback else report)


for report, want in [("VERDICT: GO", "GO"), ("x\n\n**VERDICT: GO**\n\n", "GO"), ("`VERDICT: NO-GO`", "NO-GO"),
                     ("## Verdict (GO / NO-GO)\n\nNO-GO: H1 is open.", "NO VERDICT"),
                     ("VERDICT: GO once H1 and H2 are fixed", "NO VERDICT"), ("VERDICT: GO\nbut fix H1", "NO VERDICT"),
                     ("The earlier VERDICT: GO is wrong.", "NO VERDICT"), ("", "NO VERDICT")]:
    expect(f"the verdict of {report!r}", load("hooks/agent-events.py", "events").verdict(report), want)

work = commit("work", files={"worker/src/a.ts": "2\n"})
bash("overseer", PUSH, 2)
passed(work)
bash("overseer", PUSH, 2)
start("security-reviewer", 2, "a review that names no range", "Review it.")
start("security-reviewer", 2, "a review of the last commit alone", f"Review {git('rev-parse', 'HEAD~1')[:7]}..{START[:7]}")
start("security-reviewer", 0, "a review of the whole slice", f"Review {START[:7]}..{work[:7]}")
evidence.save_state(evidence.WORKING, {})
write("worker/src/a.ts", "3\n")
start("security-reviewer", 2, "a review of a changed tree", f"Review {START[:7]}..{work[:7]}")
git("checkout", "--", ".")
review("r1", "VERDICT: NO-GO")
bash("overseer", PUSH, 2)
RANGE = f"Review {START[:7]}..{work[:7]}"
start("security-reviewer", 2, "another reviewer who is not told of the NO-GO", RANGE)
start("security-reviewer", 0, "one who is", f"{RANGE}. The last report: {evidence.records('reviews')[-1]['report']}")
evidence.save_state(evidence.WORKING, {})
review("r2", "I found nothing much.")
bash("overseer", PUSH, 2)
review("r3", "Clean.\n\n**VERDICT: GO**", during=lambda: write("m1/OVERSEER.md", "step 7\n"))
bash("overseer", PUSH, 2)  # the record is not committed yet
commit("records", files={"m1/STATUS.md": "t\n", "m1/OVERSEER.md": "o\n", "m1/p3/B_PLAN.md": "p\n"})
bash("overseer", PUSH, 0)
bash("overseer", "git push -u origin bot/m1-test 2>&1", 0)
bash("overseer", f"git add -A && git commit -m 'M1-P3-92: x' && {PUSH}", 2)
bash("overseer", f"{PUSH}; git status", 2)
write("worker/src/a.ts", "3\n")
bash("overseer", PUSH, 2)
git("checkout", "--", ".")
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
review("r6", "VERDICT: GO", during=lambda: write("worker/src/a.ts", "6\n"))
git("checkout", "--", ".")
bash("overseer", PUSH, 2)

for n in range(2):
    review(f"n{n}", "VERDICT: NO-GO")
start("builder", 2, "a fix after three NO-GO reviews", BUILD)
answer()
start("builder", 0, "a fix once Pranay has answered", BUILD)
evidence.save_state(evidence.WORKING, {})
commit("decisions", files={"m1/DECISIONS.md": "- OD-1\n"})
git("update-ref", "refs/remotes/origin/bot/m1-test", "HEAD")
kept = commit("a decision more", files={"m1/DECISIONS.md": "- OD-1\n- OD-2\n"})
passed(kept)
review("r7", "VERDICT: GO")
bash("overseer", PUSH, 0)
commit("a decision reworded", files={"m1/DECISIONS.md": "- OD-1, but looser\n- OD-2\n"})
expect("the gate sees it", len(gate.what_changed(evidence.base())[0]), 1)
bash("overseer", PUSH, 2)
git("update-ref", "refs/remotes/origin/bot/m1-test", START)

# ---- what the gate makes someone explain
os.remove(os.path.join(evidence.EVIDENCE, "gates.jsonl"))
git("reset", "-q", "--hard", START)
expect("nothing changed", gate.what_changed(evidence.base()), ([], {}))
first = commit("adds tests", files={"worker/test/a.test.ts": "expect(1)\nexpect(2)\nexpect(3)\n",
                                    "worker/test/b.test.ts": "expect(404)\n"})
expect("starts from the pushed commit", evidence.base(), START)
expect("added tests need no explanation", gate.what_changed(START), ([], {}))
passed(first, ok=False)
commit("a fix that loosens the slice's own test", files={"worker/test/b.test.ts": "expect.anything()\n"})
explain = gate.what_changed(START)[1]
expect("is seen against the gated commit", list(explain), ["worker/test/b.test.ts"])
expect("an old reason does not cover it", len(gate.unexplained(explain, {"worker/test/b.test.ts": "approved by OD-7"}, START)), 1)
expect("one that names the gate does", gate.unexplained(explain, {"worker/test/b.test.ts": f"since {first[:7]}: OD-7"}, START), [])
expect("a reason covers one file only", len(gate.unexplained({"x.test.ts": ["a"], "y.test.ts": ["b"]}, {"x.test.ts": "OD-7"}, START)), 1)
expect("an existing test that only grew is listed", gate.grown(START), ["worker/test/a.test.ts"])
second = commit("changes an old test", files={"worker/test/a.test.ts": "expect(1)\nexpect(200)\nexpect(3)\n"})
passed(second)
commit("changes it again", files={"worker/test/a.test.ts": "expect(1)\nexpect.anything()\nexpect(3)\n"})
expect("a second change to the same line shows", any(second[:7] in what for what in gate.what_changed(START)[1]["worker/test/a.test.ts"]), True)
commit("loosens", files={"worker/test/a.test.ts": "expect(1)\nexpect.any()\nexpect(3)\n", "worker/test/c.test.ts": "it.skip()\n", "worker/test/d.test.ts": "if (Date.now()) return;\n",
                         "worker/vitest.config.ts": "x\n", "dashboard/scripts/shots.mjs": "x\n"})
never, explain = gate.what_changed(START)
expect("each file needs its own", (never, sorted(explain)), ([], [
    "dashboard/scripts/shots.mjs", "worker/test/a.test.ts", "worker/test/b.test.ts", "worker/test/c.test.ts",
    "worker/test/d.test.ts", "worker/vitest.config.ts"]))
commit("setup", files={"CLAUDE.md": "d\n", ".claude/settings.json": "{}\n"})
expect("the setup never changes in a slice", len(gate.what_changed(START)[0]), 2)


# ---- the runner itself, with two stand-in steps
git("reset", "-q", "--hard", START)
git("update-ref", "refs/remotes/origin/bulletin", START)
git("tag", "-f", gate.evidence.FROZEN_AT, START)
runner = os.path.join(REPO, ".claude/tools/run-gate.py")
with open(runner) as text:
    code = text.read()
begin, end = code.index("STEPS = ["), code.index("\n]\n", code.index("STEPS = [")) + 3
with open(runner, "w") as out:
    out.write(code[:begin] + 'STEPS = [[("worker-vitest", "worker", "sh check.sh")]]\n' + code[end:])
START = commit("a runner for this test", files={"worker/check.sh": "echo ' Tests  3 passed (3)'\n"})
git("update-ref", "refs/remotes/origin/bot/m1-test", START)
os.remove(os.path.join(evidence.EVIDENCE, "gates.jsonl"))


def run_gate(want, label, *args, says=""):
    ran = subprocess.run([sys.executable, "-I", runner, "test", *args], env=ENV, capture_output=True, text=True)
    text = ran.stdout + ran.stderr
    expect(f"gate: {label} {'' if ran.returncode == want and says in text else text[-300:]}", (ran.returncode, says in text), (want, True))


git("update-ref", "-d", "refs/remotes/origin/bulletin")
run_gate(2, "not when D5 cannot be checked", says="D5 cannot be checked")
git("update-ref", "refs/remotes/origin/bulletin", START)
write("worker/src/a.ts", "8\n")
run_gate(2, "not on a changed tree", says="commit first")
git("checkout", "--", ".")
write("m1/OVERSEER.md", "step 6\n")
run_gate(0, "an edited record does not matter", says="GATE PASSED")
event("SubagentStart", "planner", "p1")
run_gate(2, "not while an agent works", says="wait for planner")
event("SubagentStop", "planner", "p1")
commit("two fewer", files={"worker/check.sh": "echo ' Tests  1 passed (1)'\n"})
run_gate(1, "fewer tests", says="fewer passed than the last good gate (3)")
run_gate(1, "a reason for something else does not do", "--explained", "other=approved by OD-7, see plan", says="fewer passed")
run_gate(0, "its own reason does", "--explained", "worker-vitest=two tests merged, OD-7", says="GATE PASSED")
for n in range(1, 4):
    commit(f"broken {n}", files={"worker/check.sh": f"exit {n}\n"})
    run_gate(1, f"failure {n}", says=f"has failed {n} of this slice's gates")
run_gate(2, "no rerun without a cause", says="Find the cause")
run_gate(2, "nor a fourth try without Pranay", "--cause", "it was the weather", says="ask Pranay")
answer()
commit("mended", files={"worker/check.sh": "echo ' Tests  3 passed (3)'\n"})
run_gate(0, "after an answer", says="GATE PASSED")
commit("changes two settings", files={"worker/package.json": "{}\n", "worker/vitest.config.ts": "x\n"})
GATED = evidence.records("gates")[-1]["sha"][:7]
run_gate(1, "a reason that does not name the last gate", "--explained", "worker/package.json=OD-7 needs this package",
         "--explained", "worker/vitest.config.ts=OD-7 needs this setting", says=f"to say what changed since the gate on {GATED}")
run_gate(1, "a reason for one file does not cover another", "--explained", f"worker/package.json=since {GATED}: OD-7",
         says='PROBLEM: needs --explained "worker/vitest.config.ts=..."')
run_gate(0, "each file has its reason", "--explained", f"worker/package.json=since {GATED}: OD-7",
         "--explained", f"worker/vitest.config.ts=since {GATED}: OD-7", says="GATE PASSED")
write("worker/package.json", "{}\n")
git("mv", "worker/test/a.test.ts", "worker/test/moved.test.ts")
commit("touches a frozen test")
run_gate(1, "no reason excuses a frozen test", "--explained", "worker/test/a.test.ts=OD-7 changes this answer",
         "--explained", "worker/package.json=OD-7 needs this package",
         "--explained", "worker/vitest.config.ts=OD-7 needs this setting", says="D5: worker/test/a.test.ts differs")
commit("slow", files={"worker/check.sh": "echo $$ > ../../test.pid; exec sleep 30\n"})
cut = subprocess.Popen([sys.executable, "-I", runner, "test"], env=ENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       start_new_session=True)
while evidence.records("gates")[-1]["problems"] != ["unfinished"]:
    time.sleep(0.1)
start("planner", 2, "no agent while the real runner runs")
while not os.path.exists(os.path.join(TOP, "test.pid")) or not open(os.path.join(TOP, "test.pid")).read().strip():
    time.sleep(0.1)
os.kill(cut.pid, 15)
cut.wait()
time.sleep(0.3)
expect("a stopped gate leaves no test running", subprocess.run(
    ["ps", "-p", open(os.path.join(TOP, "test.pid")).read().strip()], capture_output=True).returncode, 1)
run_gate(2, "a gate that was cut off counts as failed", says="cut off")

print(f"{total - failures}/{total} passed")
sys.exit(1 if failures else 0)
