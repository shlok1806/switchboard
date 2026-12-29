#!/usr/bin/env python3
"""PreToolUse hook: keeps each agent of the overseer workflow to its role. Any other session, and
the security-reviewer (which has its own hook), passes through.

- overseer: reads, runs the gate, commits, and pushes its own `bot/m1-*` branch once the gate and a
  security review cover that code (evidence.py). Writes only records in `m1/` and logs. Starts only
  its four agents, and one builder at a time.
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


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HERE, f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


evidence, push, readonly = load("evidence"), load("block-main-push"), load("readonly-bash")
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


def read_only(words: list[str]) -> None:
    """readonly-bash.py's allowlist, without the ways its commands can still write a file."""
    name = words[0]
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
                writable(place(target, cwd))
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


def nothing_writable(path: str) -> None:
    refuse("redirecting output to a file is not allowed.")


# ---- overseer ----------------------------------------------------------------------------------

def record_file(path: str) -> None:
    if inside(path, EVIDENCE):
        refuse("only the gate and the review hook write the evidence folder.")
    if inside(path, LOGS):
        return
    m1 = os.path.join(ROOT, "m1")
    if inside(path, m1) and path.endswith(".md") and path != os.path.join(m1, "SPEC.md"):
        return
    refuse("the overseer writes only records (`m1/**/*.md`, except SPEC.md) and logs (`~/code/m1-logs/`). "
           "Code, tests and setup are the builder's or Pranay's.")


def builder_running(session: str) -> bool:
    now = evidence.state("builder")
    return now.get("session") == session and (bool(now.get("ids")) or time.time() - now.get("asked", 0) < 60)


def overseer_git(args: list[str], session: str) -> bool:
    """True when this git command was checked here. Otherwise it must be a read."""
    sub, rest = (args + [""])[0], args[1:]
    if sub in ("fetch", "ls-remote"):
        if any(":" in w or w.startswith(("--upload-pack", "-f", "--force")) for w in rest):
            refuse("`git fetch` may only update remote branches' copies.")
        return True
    if sub == "add":
        return True
    if sub == "commit":
        if builder_running(session):
            refuse("a builder is still working in this tree; commit when it is done.")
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
            refuse("commit or explain the uncommitted changes before pushing.")
        todo = evidence.missing("HEAD")
        if todo:
            refuse("not ready to push: " + "; ".join(todo) + ".")
        return True
    return False


def overseer_bash(command: str, cwd: str, session: str) -> None:
    if ".evidence" in push.strip_documents(command):
        refuse("the evidence folder is written and read by the hooks and the gate only.")
    for words, _ in simple_commands(command, cwd, record_file):
        words = words[1:] if words[0] == "rtk" and len(words) > 1 else words
        name = words[0]
        if re.fullmatch(r"[A-Za-z_]\w*=.*", name, re.S):
            refuse("no variable assignments in front of a command.")
        if name == "git":
            if len(words) > 1 and words[1] == "-c":
                refuse("no one-off git settings.")
            args = words[3:] if words[1:2] == ["-C"] else words[1:]
            if overseer_git(args, session):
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


def overseer_agent(given: dict, session: str) -> None:
    kind = given.get("subagent_type")
    if kind not in AGENTS:
        refuse(f"the overseer starts only {', '.join(AGENTS)}.")
    if given.get("isolation"):
        refuse("agents work in this worktree, without isolation.")
    if kind in ("builder", "security-reviewer") and builder_running(session):
        refuse("a builder is already working. One builder at a time, and no review of a moving tree.")
    if kind == "builder":
        evidence.save_state("builder", {"session": session, "ids": [], "asked": time.time()})


# ---- builder -----------------------------------------------------------------------------------

BUILDER_GIT = {"push", "send-pack", "commit", "stash", "reset", "checkout", "switch", "merge", "rebase", "tag",
               "update-ref", "worktree", "cherry-pick", "revert", "am", "clean", "config", "pull", "fetch",
               "commit-tree", "symbolic-ref", "remote", "gc", "reflog"}


def builder_bash(command: str) -> None:
    if ".evidence" in command or "run-gate" in command:
        refuse("the overseer runs the gate and owns its evidence.")
    try:
        parsed = list(push.segments(push.strip_documents(command)))
    except ValueError:
        refuse("the command could not be parsed; write files with Write or Edit.")
    for words in parsed:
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
    if name.startswith(".claude" + os.sep) or name in ("CLAUDE.md", "AGENTS.md", "m1/SPEC.md", "m1/OVERSEER.md"):
        refuse(f"`{name}` belongs to Pranay or the overseer.")
    if name in evidence.frozen_tests():
        refuse(f"`{name}` is frozen (D5). If it conflicts with the plan, stop and report it.")


# ---- all ---------------------------------------------------------------------------------------

def guard(data: dict) -> None:
    kind, tool, given = data.get("agent_type"), data.get("tool_name"), data.get("tool_input") or {}
    cwd, session = data.get("cwd") or ROOT, data.get("session_id") or ""
    if kind not in ("overseer", "planner", "plan-critic", "builder"):
        return
    asked = " ".join(str(given.get(k, "")) for k in ("command", "file_path", "path", "glob"))
    if SECRETS.search(push.strip_documents(asked)):
        refuse("no agent reads `.dev.vars`.")
    edits = tool in ("Edit", "Write", "NotebookEdit", "MultiEdit")
    if kind == "overseer":
        if edits:
            refuse("the overseer never edits files; it writes records with `cat > m1/... <<'EOF'`.")
        if tool in ("Agent", "Task"):
            overseer_agent(given, session)
        if tool == "Bash":
            overseer_bash(given["command"], cwd, session)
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
        guard(json.load(sys.stdin))
    except Refused as reason:
        print(f"Blocked: {reason}", file=sys.stderr)
        sys.exit(2)
    except Exception as error:  # any other exit code would let the call through
        print(f"Blocked: the agent guard failed ({error!r}).", file=sys.stderr)
        sys.exit(2)
    sys.exit(0)


if __name__ == "__main__":
    main()
