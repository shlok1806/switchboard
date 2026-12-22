#!/usr/bin/env python3
"""PreToolUse hook (Bash) for read-only subagents: allow only commands that read.

An allowlist, so anything unrecognised is refused. No redirection to files, no command
substitution, and git only with read subcommands. `npx vitest run` is allowed so a reviewer
can run targeted tests; it writes only test caches and Miniflare state, never sources.
Exit 2 blocks the call and tells the subagent why.
"""

import json
import re
import shlex
import sys

READ_COMMANDS = {
    "cat", "head", "tail", "wc", "ls", "grep", "rg", "find", "sed", "awk", "sort", "uniq",
    "cut", "tr", "diff", "comm", "nl", "file", "stat", "pwd", "echo", "printf", "true",
    "basename", "dirname", "realpath", "jq", "column", "rtk",
}
GIT_READ = {
    "show", "diff", "log", "status", "blame", "ls-files", "ls-tree", "rev-parse", "cat-file",
    "grep", "merge-base", "branch", "describe", "shortlog", "rev-list", "range-diff", "name-rev",
}
GIT_BRANCH_WRITE = {"-d", "-D", "-m", "-M", "-c", "-C", "--delete", "--move", "--copy", "-u",
                    "--set-upstream-to", "--unset-upstream", "-f", "--force", "--edit-description"}


def refuse(reason: str) -> None:
    print(f"Blocked (read-only reviewer): {reason}", file=sys.stderr)
    sys.exit(2)


def check(words: list[str]) -> None:
    while words and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", words[0]):
        words = words[1:]  # leading VAR=value assignments
    if not words:
        return
    if words[0] == "cd":
        return
    if words[0] == "rtk":
        words = words[1:] or ["true"]
    name = words[0]
    if name == "git":
        rest = words[1:]
        while rest and rest[0] in ("-C", "-c", "--no-pager"):
            rest = rest[2:] if rest[0] in ("-C", "-c") else rest[1:]
        sub = rest[0] if rest else ""
        if sub not in GIT_READ:
            refuse(f"`git {sub}` is not a read-only git command.")
        if sub == "branch" and any(w.split("=")[0] in GIT_BRANCH_WRITE for w in rest[1:]):
            refuse("`git branch` may only list branches.")
        if any(w.startswith("--output") for w in rest):
            refuse("git output to a file is not allowed.")
        return
    if name == "npx":
        if words[1:3] == ["vitest", "run"]:
            return
        refuse("only `npx vitest run` is allowed through npx.")
    if name == "sed" and any(w == "-i" or w.startswith("-i") or w.startswith("--in-place") for w in words[1:]):
        refuse("`sed -i` edits files.")
    if name == "find" and any(w in ("-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fls")
                              for w in words[1:]):
        refuse("`find` may only list.")
    if name == "awk" and any("system" in w or ">" in w for w in words[1:]):
        refuse("`awk` may not run commands or write files.")
    if name not in READ_COMMANDS:
        refuse(f"`{name}` is not on the read-only allowlist.")


def main() -> None:
    try:
        command = json.load(sys.stdin)["tool_input"]["command"]
    except Exception:
        refuse("could not read the command.")
    if re.search(r"\$\(|`|<\(|>\(", command):
        refuse("command substitution is not allowed.")
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|<>")
        lexer.whitespace_split = True
        tokens = list(lexer)
    except ValueError:
        refuse("the command could not be parsed.")
    words: list[str] = []
    for i, token in enumerate(tokens):
        if token and set(token) <= set(";&|<>"):
            if ">" in token:
                # Only discarding stderr (2>/dev/null, 2>&1) is allowed.
                target = tokens[i + 1] if i + 1 < len(tokens) else ""
                if target not in ("/dev/null", "1", "&1") and not (token == ">&" and target == "1"):
                    refuse("redirecting output to a file is not allowed.")
                continue
            check(words)
            words = []
        elif words or not (i > 0 and ">" in tokens[i - 1]):
            words.append(token)
    check(words)
    sys.exit(0)


if __name__ == "__main__":
    main()
