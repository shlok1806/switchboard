#!/usr/bin/env python3
"""PreToolUse hook (Bash): refuse any `git push` that could update `main`.

Blocks an explicit main refspec (main, :main, src:main, +main, refs/heads/main, HEAD while on
main), --all and --mirror, and a push with no refspec while the current branch is main or
tracks main. Exit 2 blocks the call and shows stderr to Claude; exit 0 lets it through.
Fails closed: if the command cannot be read, a push that mentions main is blocked.
"""

import json
import os
import re
import shlex
import subprocess
import sys

PROTECTED = "main"


def block(reason: str) -> None:
    print(f"Blocked: {reason} Pushing to `{PROTECTED}` is never allowed in this repo; "
          "push the feature branch instead.", file=sys.stderr)
    sys.exit(2)


def git(cwd: str, *args: str) -> str:
    try:
        out = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=5)
        return out.stdout.strip() if out.returncode == 0 else ""
    except Exception:
        return ""


def branch_name(ref: str) -> str:
    ref = ref.lstrip("+")
    for prefix in ("refs/heads/", "refs/remotes/origin/"):
        if ref.startswith(prefix):
            return ref[len(prefix):]
    return ref


def segments(command: str):
    """Split a shell command into simple commands at ; && || | and newlines (quotes respected)."""
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|")
    lexer.whitespace_split = True
    current: list[str] = []
    for token in lexer:
        if token and set(token) <= set(";&|"):
            if current:
                yield current
            current = []
        else:
            current.append(token)
    if current:
        yield current


GIT_OPTS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace"}
PUSH_OPTS_WITH_VALUE = {"--repo", "--receive-pack", "--exec", "-o", "--push-option", "--signed"}


def check_push(args: list[str], cwd: str) -> None:
    positional: list[str] = []
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("--all", "--mirror", "--branches"):
            block(f"`git push {a}` would include `{PROTECTED}`.")
        if a in PUSH_OPTS_WITH_VALUE:
            i += 2
            continue
        if a.startswith("-"):
            i += 1
            continue
        positional.append(a)
        i += 1
    current = git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD")
    refspecs = positional[1:]
    if not refspecs:
        upstream = git(cwd, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
        if current == PROTECTED or upstream.split("/", 1)[-1] == PROTECTED:
            block(f"a bare `git push` from branch `{current or '?'}` (tracking `{upstream or 'none'}`) "
                  f"would update `{PROTECTED}`.")
        return
    for spec in refspecs:
        src, _, dst = spec.lstrip("+").partition(":")
        target = dst if dst else src
        if target in ("HEAD", "@"):
            target = current
        if branch_name(target) == PROTECTED:
            block(f"refspec `{spec}` targets `{PROTECTED}`.")


def main() -> None:
    try:
        data = json.load(sys.stdin)
        command = data.get("tool_input", {}).get("command", "")
        cwd = data.get("cwd") or os.getcwd()
    except Exception:
        block("the hook could not read the command.")
    if not isinstance(command, str) or "push" not in command:
        sys.exit(0)
    try:
        parsed = list(segments(command))
    except ValueError:
        if re.search(r"\bpush\b", command) and re.search(rf"\b{PROTECTED}\b", command):
            block("the command could not be parsed and mentions a push to main.")
        sys.exit(0)
    for words in parsed:
        if words[:1] == ["cd"] and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
            continue
        for start, word in enumerate(words):
            if os.path.basename(word) != "git":
                continue
            j, here = start + 1, cwd
            while j < len(words) and words[j].startswith("-"):
                opt = words[j]
                if opt in GIT_OPTS_WITH_VALUE and j + 1 < len(words):
                    if opt == "-C":
                        here = os.path.join(here, os.path.expanduser(words[j + 1]))
                    j += 2
                else:
                    j += 1
            if j < len(words) and words[j] == "push":
                check_push(words[j + 1:], here)
    sys.exit(0)


if __name__ == "__main__":
    main()
