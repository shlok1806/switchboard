#!/usr/bin/env python3
"""PreToolUse hook: keeps each agent of the overseer workflow to its role. Any other session, and
the security-reviewer (which has its own hook), passes through.

- overseer: reads, runs the gate, commits, and pushes its own `bot/m1-*` branch once the gate and a
  security review cover that code (evidence.py). Writes only records in `m1/` and logs. Starts only
  its four agents: one builder at a time, on a plan that the plan-critic called ready, and a review
  only of the whole slice.
- planner, plan-critic: read only.
- builder: edits code and tests, but no frozen test, no agent setup, no spec. Never commits or pushes.

Exit 2 blocks the call and tells the agent why. A failure of this hook blocks too.
"""

import importlib.util
import json
import os
import re
import shlex
import sys
import time

sys.dont_write_bytecode = True  # a cache file would make the tree look changed
HERE = os.path.dirname(os.path.abspath(__file__))


GUARDED = ("overseer", "planner", "plan-critic", "builder")


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HERE, f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


try:
    DATA = json.load(sys.stdin)
    if DATA.get("agent_type") not in GUARDED:
        sys.exit(0)
    evidence, push, readonly = load("evidence"), load("block-main-push"), load("readonly-bash")
except Exception as error:  # any other exit code would let the call through
    print(f"Blocked: the agent guard could not start ({error!r}).", file=sys.stderr)
    sys.exit(2)
ROOT, LOGS, EVIDENCE = evidence.ROOT, evidence.LOGS, evidence.EVIDENCE
AGENTS = ("planner", "plan-critic", "builder", "security-reviewer")
SECRETS = re.compile(r"\.dev\.vars")


class Refused(Exception):
    pass


def refuse(reason: str) -> None:
    raise Refused(reason)


readonly.refuse = refuse


def inside(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + os.sep)


def place(path: str, cwd: str) -> str:
    return os.path.realpath(os.path.join(cwd, os.path.expanduser(path)))


# ---- shell -------------------------------------------------------------------------------------

SED_READ = re.compile(
    r"((\d+|\$|/[^/]*/)(,(\d+|\$|\+\d+|/[^/]*/))?)?\s*([pdq=]|s([/|#,])((?!\6).)*\6((?!\6).)*\6[gpI0-9]*)")


def no_wide_grep(words: list[str]) -> None:
    """A recursive grep also reads ignored files, `.dev.vars` among them."""
    if os.path.basename(words[0]) in ("grep", "egrep", "fgrep") and any(
            w in ("--recursive", "--dereference-recursive") or re.fullmatch(r"-[A-Za-z]*[rR][A-Za-z]*", w)
            for w in words[1:]):
        refuse("search folders with `git grep` or the Grep tool: a recursive `grep` also reads ignored files.")


def read_only(words: list[str]) -> None:
    """readonly-bash.py's allowlist, without the ways its commands can still write a file."""
    name = words[0]
    no_wide_grep(words)
    if name == "sed":
        scripts = [w for w in words[1:] if not w.startswith("-")][:1]
        if any(w.startswith("-") and w not in ("-n", "-E", "-r", "-e") for w in words[1:]) or not all(
                SED_READ.fullmatch(part.strip()) for s in scripts for part in s.split(";")):
            refuse("`sed` may only print or substitute on output.")
    if name == "sort" and any(w.startswith(("-o", "--o")) for w in words[1:]):
        refuse("`sort` may not write a file.")
    if name == "uniq" and len([w for w in words[1:] if not w.startswith("-")]) > 1:
        refuse("`uniq` may not write a file.")
    if name == "find" and any(w.startswith("-fprint") for w in words[1:]):
        refuse("`find` may only list.")
    if name == "rg" and any(w.startswith("--pre") for w in words[1:]):
        refuse("`rg` may not run commands.")
    if name == "npx" and any(re.match(r"-u|--update|--outputFile|--config|-c$|--root|-r$", w) for w in words[3:]):
        refuse("vitest may only run tests, with the package's own settings.")
    readonly.check(words)


def simple_commands(command: str, cwd: str, writable):
    """Yields (words, cwd) of each simple command. Checks every output file with `writable`."""
    text = push.strip_documents(command)
    if re.search(r"\$\(|`|<\(|>\(|<<", text):
        refuse("no command substitution, and here-documents only as `cat > file <<'EOF'`.")
    try:
        lexer = shlex.shlex(text.replace("\\\n", " "), posix=True, punctuation_chars=";&|<>\n")
        lexer.whitespace, lexer.whitespace_split, lexer.commenters = " \t\r", True, ""
        tokens = list(lexer)
    except ValueError:
        refuse("the command could not be parsed.")
    words: list[str] = []
    skip = False
    for i, token in enumerate(tokens):
        if skip:
            skip = False
            continue
        if not token or not set(token) <= set(";&|<>\n"):
            words.append(token)
            continue
        if "<" in token or ">" in token:
            target = tokens[i + 1] if i + 1 < len(tokens) else ""
            skip = True
            if token == ">&" and re.fullmatch(r"\d|-", target):
                pass
            elif ">" in token and target != "/dev/null":
                if re.search(r"[$*?]", target):
                    refuse("write the output file's name in full.")
                writable(place(target, cwd), token == ">>")
            if words and re.fullmatch(r"\d", words[-1]):
                words.pop()
            continue
        if words[:1] == ["cd"]:
            cwd = place(words[1] if len(words) > 1 else "~", cwd)
        elif words:
            yield words, cwd
        words = []
    if words and words[0] != "cd":
        yield words, cwd


def nothing_writable(path: str, append: bool) -> None:
    refuse("redirecting output to a file is not allowed.")


# ---- overseer ----------------------------------------------------------------------------------

def record_file(path: str, append: bool) -> None:
    if inside(path, EVIDENCE):
        refuse("only the gate and the review hook write the evidence folder.")
    if inside(path, LOGS):
        if os.path.basename(path) == "mutants.log":
            refuse("the builder writes mutants.log, from what it ran.")
        return
    m1 = os.path.join(ROOT, "m1")
    if path == os.path.join(m1, "DECISIONS.md"):
        if not append:
            refuse("m1/DECISIONS.md holds Pranay's decisions: only add to it, with `cat >> m1/DECISIONS.md <<'EOF'`.")
        if evidence.last_answer() < (os.path.getmtime(path) if os.path.exists(path) else 1):
            refuse("no answer from Pranay has been recorded since the last decision was added. Ask with "
                   "AskUserQuestion, also to confirm something they wrote in the chat. If they have answered and this "
                   "still refuses, Pranay runs `python3 -I .claude/hooks/agent-events.py --answered`.")
        return
    if inside(path, m1) and path.endswith(".md") and path != os.path.join(m1, "SPEC.md"):
        return
    refuse("the overseer writes only records (`m1/**/*.md`, except SPEC.md) and logs (`~/code/m1-logs/`). "
           "Code, tests and setup are the builder's or Pranay's.")


def overseer_git(args: list[str]) -> bool:
    """True when this git command was checked here. Otherwise it must be a read."""
    sub, rest = (args + [""])[0], args[1:]
    if sub in ("fetch", "ls-remote"):
        if any(":" in w or w.startswith(("--upload-pack", "-f", "--force")) for w in rest):
            refuse("`git fetch` may only update remote branches' copies.")
        return True
    if sub == "add":
        return True
    if sub == "commit":
        busy = evidence.working("builder", "security-reviewer")
        if busy:
            refuse(f"a {busy[0]} is still working in this tree; commit when it is done. {STUCK}")
        options = [w for w in rest if w != "-q"]
        if len(options) != 2 or options[0] != "-m":
            refuse("commit as `git commit -m \"M1-P<n>-<k>: <title>\"`, with no other options.")
        if not re.fullmatch(r"M1-P\d+-\d+: [^\n]+", options[1]):
            refuse("a commit message is one line, `M1-P<n>-<k>: <title>`, with no trailers.")
        return True
    if sub == "switch":
        if len(rest) == 2 and rest[0] == "-c" and re.fullmatch(r"bot/m1-[\w.-]+", rest[1]):
            return True
        refuse("the overseer only creates new `bot/m1-*` branches.")
    if sub == "push":
        branch = evidence.git("symbolic-ref", "--quiet", "--short", "HEAD") or ""
        names = [w for w in rest if w not in ("-u", "--set-upstream")]
        if not branch.startswith("bot/m1-") or names != ["origin", branch]:
            refuse(f"push only as `git push origin {branch if branch.startswith('bot/m1-') else 'bot/m1-...'}`, "
                   "from that branch.")
        if evidence.git("status", "--porcelain") != "":
            refuse("commit the slice's records first, and find out where any other uncommitted change comes from.")
        if evidence.lost_decisions(evidence.base()):
            refuse("m1/DECISIONS.md lost or changed a line in this slice. Only Pranay changes a decision: ask.")
        todo = evidence.missing("HEAD")
        if todo:
            refuse("not ready to push: " + "; ".join(todo) + ".")
        return True
    return False


def overseer_bash(command: str, cwd: str) -> None:
    if ".evidence" in push.strip_documents(command):
        refuse("commands may not name the evidence folder. Open a report there with Read.")
    commands = list(simple_commands(command, cwd, record_file))
    if len(commands) > 1 and any("git" in words and "push" in words for words, _ in commands):
        refuse("`git push` runs alone: it is checked before the command starts.")
    for words, _ in commands:
        words = words[1:] if words[0] == "rtk" and len(words) > 1 else words
        name = words[0]
        if re.fullmatch(r"[A-Za-z_]\w*=.*", name, re.S):
            refuse("no variable assignments in front of a command.")
        if name == "git":
            if len(words) > 1 and words[1] == "-c":
                refuse("no one-off git settings.")
            args = words[3:] if words[1:2] == ["-C"] else words[1:]
            if overseer_git(args):
                continue
        if name == "python3":
            if words[1:2] == ["-I"] and re.fullmatch(
                    r"(\./)?\.claude/(tools/run-gate|hooks/test_\w+)\.py", (words + ["", ""])[2]):
                continue
            refuse("Python runs only the gate and the hook tests.")
        if name == "npm":
            if words[1:] in (["test"], ["run", "lint"], ["run", "typecheck"], ["run", "build"], ["run", "shots"]):
                continue
            refuse("npm runs only the gate's scripts, without options.")
        if name == "mkdir":
            for w in words[1:]:
                if not w.startswith("-") and not (inside(place(w, cwd), LOGS) and not inside(place(w, cwd), EVIDENCE)):
                    refuse("the overseer makes folders only for logs.")
            continue
        if name in ("date", "sleep", "uptime"):
            continue
        read_only(words)


STUCK = f"If it is not running any more, Pranay clears the record with `{evidence.CLEAR}`."


def overseer_agent(given: dict) -> None:
    kind, prompt = given.get("subagent_type"), str(given.get("prompt", ""))
    if kind not in AGENTS:
        refuse(f"the overseer starts only {', '.join(AGENTS)}.")
    if given.get("isolation"):
        refuse("agents work in this worktree, without isolation.")
    if evidence.gate_running():
        refuse("a gate is running, and agents would slow its tests or change its code. Start this when it ends.")
    if kind == "builder":
        if evidence.working("builder", "security-reviewer"):
            refuse(f"a builder or a security review is under way: one builder at a time. {STUCK}")
        plans = sorted(set(re.findall(r"m1/p3/[\w.-]+_PLAN\.md", prompt)))
        if len(plans) != 1:
            refuse("name the one approved plan to build, as `m1/p3/<SLICE>_PLAN.md`, in the builder's prompt.")
        problem = evidence.plan_problem(plans[0])
        if problem:
            refuse(f"{problem}. Only an approved plan is built.")
        refused = evidence.refused_reviews(evidence.base())
        if refused >= 3:
            refuse(f"{refused} security reviews of this slice ended in NO-GO. That is a stop: ask Pranay.")
    if kind == "security-reviewer":
        if evidence.working("builder", "security-reviewer"):
            refuse(f"a builder or another security review is under way. {STUCK}")
        if evidence.dirty():
            refuse("commit first: a review covers commits, not a changed tree.")
        start, head = evidence.base(), evidence.git("rev-parse", "HEAD") or ""
        ranges = re.findall(r"\b([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})\b", prompt)
        if start != head and not any(start.startswith(a) and head.startswith(b) for a, b in ranges):
            refuse(f"a review covers the whole slice: name the range {start[:7]}..{head[:7]} in its prompt.")
        before = evidence.latest("reviews", "HEAD")
        if before and before["verdict"] == "NO-GO" and before["report"] not in prompt:
            refuse(f"the last review of this same code ended in NO-GO. Give the next reviewer its report, "
                   f"{before['report']}, and your evidence for each finding you reject.")
    if kind in ("builder", "security-reviewer"):
        with evidence.changing(evidence.WORKING) as everyone:  # until its start is recorded
            everyone[f"asked-{kind}"] = {"kind": kind, "since": time.time(), "asked": True}


# ---- builder -----------------------------------------------------------------------------------

BUILDER_GIT = {"push", "send-pack", "commit", "stash", "reset", "checkout", "switch", "merge", "rebase", "tag",
               "update-ref", "worktree", "cherry-pick", "revert", "am", "clean", "config", "pull", "fetch",
               "commit-tree", "symbolic-ref", "remote", "gc", "reflog", "restore", "rm", "read-tree"}


def builder_bash(command: str) -> None:
    if ".evidence" in command or "run-gate" in command:
        refuse("the overseer runs the gate and owns its evidence.")
    if re.search(r"(?<!~/)\.claude\b", push.strip_documents(command)):
        refuse("the agent setup is not the builder's. To read it, use Read.")
    if re.search(r"\b(DECISIONS|OVERSEER)\.md\b", push.strip_documents(command)):
        refuse("Pranay's decisions and the overseer's record are not the builder's. To read them, use Read.")
    try:
        parsed = list(push.segments(push.strip_documents(command)))
    except ValueError:
        refuse("the command could not be parsed; write files with Write or Edit.")
    for words in parsed:
        no_wide_grep(words)
        for i, word in enumerate(words):
            name, rest = os.path.basename(word), words[i + 1:]
            if name in push.SHELLS or name == "eval":
                for text in [" ".join(rest)] if name == "eval" else [w for w in rest if re.search(r"\s", w)]:
                    builder_bash(text)
            if name == "git":
                while rest and rest[0].startswith("-"):
                    rest = rest[2:] if rest[0] in push.GIT_OPTS_WITH_VALUE else rest[1:]
                if rest and rest[0] in BUILDER_GIT:
                    refuse(f"the builder does not run `git {rest[0]}`; it leaves its work uncommitted for the overseer.")
                if rest[:1] == ["branch"] and any(not w.startswith("-") or w in readonly.GIT_BRANCH_WRITE for w in rest[1:]):
                    refuse("the builder may only list branches.")
            elif name == "gh" and i == 0:
                refuse("the builder does not use GitHub.")
            elif re.fullmatch(r"wrangler(@.*)?", name) and rest and rest[0] not in ("dev", "types", "--version"):
                refuse("the builder runs only `wrangler dev` and `wrangler types`.")
            elif name == "vitest" and any(w in ("-u", "--update") for w in rest):
                refuse("no snapshot updates: an expectation may not change to pass.")


def builder_file(path: str, cwd: str) -> None:
    full = place(path, cwd)
    if inside(full, EVIDENCE):
        refuse("the overseer owns the gate's evidence.")
    if not inside(full, ROOT):
        return
    name = os.path.relpath(full, ROOT)
    if name.startswith(".claude" + os.sep) or name in ("CLAUDE.md", "AGENTS.md", "m1/SPEC.md", "m1/OVERSEER.md",
                                                                "m1/DECISIONS.md"):
        refuse(f"`{name}` belongs to Pranay or the overseer.")
    if name in evidence.frozen_tests():
        refuse(f"`{name}` is frozen (D5). If it conflicts with the plan, stop and report it.")


# ---- all ---------------------------------------------------------------------------------------

def guard(data: dict) -> None:
    kind, tool, given = data.get("agent_type"), data.get("tool_name"), data.get("tool_input") or {}
    cwd = data.get("cwd") or ROOT
    asked = [push.strip_documents(str(given.get("command", "")))]
    if any(SECRETS.search(text) for text in asked + [str(given.get(k, "")) for k in ("file_path", "path", "glob")]):
        refuse("no agent reads `.dev.vars`.")
    edits = tool in ("Edit", "Write", "NotebookEdit", "MultiEdit")
    if kind == "overseer":
        if edits:
            refuse("the overseer never edits files; it writes records with `cat > m1/... <<'EOF'`.")
        if tool in ("Agent", "Task"):
            overseer_agent(given)
        if tool == "Bash":
            overseer_bash(given["command"], cwd)
    elif kind == "builder":
        if tool in ("Agent", "Task"):
            refuse("the builder starts no agents.")
        if edits:
            builder_file(given.get("file_path") or given.get("notebook_path") or "", cwd)
        if tool == "Bash":
            builder_bash(given["command"])
    else:
        if edits or tool in ("Agent", "Task"):
            refuse("this agent only reads.")
        if tool == "Bash":
            for words, _ in simple_commands(given["command"], cwd, nothing_writable):
                read_only(words[1:] if words[0] == "rtk" and len(words) > 1 else words)


def main() -> None:
    try:
        guard(DATA)
    except Refused as reason:
        print(f"Blocked: {reason}", file=sys.stderr)
        sys.exit(2)
    except Exception as error:  # any other exit code would let the call through
        print(f"Blocked: the agent guard failed ({error!r}).", file=sys.stderr)
        sys.exit(2)
    sys.exit(0)


if __name__ == "__main__":
    main()
