#!/usr/bin/env python3
"""PreToolUse hook (Bash): refuse what only Pranay may do.

Blocks, for every session and subagent in this repo:
- any `git push` that could update `main` or `bulletin`: by refspec, from one of those branches,
  from a branch that tracks one, or with --all, --mirror, --branches or a wildcard;
- force pushes (--force, --force-with-lease, -f, +refspec) and deleting a remote branch;
- merging a pull request (`gh pr merge`, or a merge through the GitHub API);
- deploying the Worker (`wrangler deploy` and its variants, `npm run deploy`).

Exit 2 blocks the call and shows stderr to Claude; exit 0 lets it through. Fails closed: a push
whose target cannot be read is blocked. It guards against mistakes, not against someone who sets
out to hide a command from it.
"""

import json
import os
import re
import shlex
import subprocess
import sys

PROTECTED = ("main", "bulletin")
SHELLS = {"sh", "bash", "zsh", "dash", "ksh"}


class Blocked(Exception):
    pass


def block(reason: str) -> None:
    raise Blocked(reason)


def git(cwd: str, *args: str) -> str:
    try:
        out = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=5)
        return out.stdout.strip() if out.returncode == 0 else ""
    except Exception:
        return ""


def branch_name(ref: str) -> str:
    ref = ref.lstrip("+")
    for prefix in ("refs/heads/", "refs/remotes/origin/", "heads/"):
        if ref.startswith(prefix):
            return ref[len(prefix):]
    return ref


def strip_documents(command: str) -> str:
    """Drop the text of a here-document that `cat` or `tee` only reads as data. One fed to
    anything else, such as a shell, stays and is checked like the rest."""
    lines, out, i = command.split("\n"), [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        tag = re.search(r"<<\s*(['\"])([A-Za-z0-9_]+)\1", line)
        if not tag or "|" in line or not re.search(r"(^|&&|;)\s*(cat|tee)\b[^&;]*$", line[:tag.start()]):
            continue
        end = next((n for n in range(i, len(lines)) if lines[n] == tag.group(2)), None)
        if end is None:
            continue
        out[-1] = line.replace(tag.group(0), "")
        i = end + 1
    return "\n".join(out)


def segments(command: str):
    """Split a shell command into simple commands at ; && || | ( ) ` and newlines (quotes respected)."""
    marks = ";&|()`\n"
    lexer = shlex.shlex(command.replace("\\\n", " "), posix=True, punctuation_chars=marks)
    lexer.whitespace, lexer.whitespace_split, lexer.commenters = " \t\r", True, ""
    current: list[str] = []
    for token in lexer:
        if token and set(token) <= set(marks):
            if current:
                yield current
            current = []
        else:
            current.append(token)
    if current:
        yield current


GIT_OPTS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace"}
PUSH_OPTS_WITH_VALUE = {"--repo", "--receive-pack", "--exec", "-o", "--push-option"}
# Git accepts any unambiguous start of a long option.
WIDE = {"--al": "--all", "--mi": "--mirror", "--br": "--branches"}


def short_flag(arg: str, letter: str) -> bool:
    return re.fullmatch(r"-[A-Za-z]+", arg) is not None and not arg.startswith("-o") and letter in arg


def check_push(args: list[str], cwd: str) -> None:
    positional: list[str] = []
    i = 0
    while i < len(args):
        a = args[i]
        for start, full in WIDE.items():
            if a.startswith(start):
                block(f"`git push {full}` would include `main` and `bulletin`.")
        if a.startswith("--fo") or short_flag(a, "f"):
            block("force pushes are never allowed.")
        if a.startswith(("--de", "--pru")) or short_flag(a, "d"):
            block("deleting a remote branch is never allowed.")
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
        tracked = upstream.split("/", 1)[-1]
        if current in PROTECTED or tracked in PROTECTED:
            block(f"a bare `git push` from branch `{current or '?'}` (tracking `{upstream or 'none'}`) "
                  f"would update `{tracked if tracked in PROTECTED else current}`.")
        if git(cwd, "config", "push.default") == "matching" or git(cwd, "config", "--get-all", "remote.origin.push"):
            block("this repository's push settings could include other branches; name the branch.")
        return
    for spec in refspecs:
        if spec.startswith("+"):
            block(f"refspec `{spec}` is a force push.")
        if re.search(r"[$*]", spec):
            block(f"cannot tell which branch `{spec}` updates; write its name.")
        src, colon, dst = spec.partition(":")
        if colon and not src and dst:
            block(f"refspec `{spec}` deletes a remote branch.")
        target = dst if dst else src
        if target in ("HEAD", "@"):
            target = current
        if branch_name(target) in PROTECTED:
            block(f"refspec `{spec}` updates `{branch_name(target)}`, which only Pranay may push.")


def check_gh(rest: list[str]) -> None:
    plain = [w for w in rest if not w.startswith("-")]
    if "pr" in plain and "merge" in plain[plain.index("pr"):]:
        block("only Pranay merges pull requests.")
    if "api" in plain:
        text = " ".join(rest)
        if re.search(r"/merges?\b|/merge-upstream|mergePullRequest|PullRequestAutoMerge|mergeBranch|enqueuePullRequest", text):
            block("only Pranay merges, through the GitHub API too.")
        writes = re.search(r"(^| )(-X|--method|-f|-F|--field|--raw-field|--input)", text)
        if writes and re.search(r"git/refs|updateRefs?\b|createCommitOnBranch", text):
            block("changing a branch through the GitHub API is a push.")


def check(command: str, cwd: str, depth: int = 0) -> None:
    if depth > 5:
        block("the command is nested too deeply to check.")
    try:
        parsed = list(segments(strip_documents(command)))
    except ValueError:
        if re.search(r"\bpush\b", command) and re.search(
                r"\b(main|bulletin)\b|\s-\w*f|--force|--mirror|--all|\+\w|\$", command):
            block("the command could not be parsed and mentions a push; write it more simply.")
        if re.search(r"\bwrangler\S*\s.*\bdeploy\b|\bgh\b.*\bmerge\b", command, re.S):
            block("the command could not be parsed and mentions a deploy or a merge; write it more simply.")
        return
    for words in parsed:
        if words[:1] == ["cd"] and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
            continue
        for start, word in enumerate(words):
            name, rest = os.path.basename(word), words[start + 1:]
            if name == "eval":
                check(" ".join(rest), cwd, depth + 1)
            elif name in SHELLS:
                for text in rest:
                    if re.search(r"\s", text):
                        check(text, cwd, depth + 1)
            for inner in re.findall(r"\$\((.*?)\)|`(.*?)`", word, re.S):
                check(inner[0] or inner[1], cwd, depth + 1)
            if name == "git":
                j, here = 0, cwd
                while j < len(rest) and rest[j].startswith("-"):
                    if rest[j] in GIT_OPTS_WITH_VALUE and j + 1 < len(rest):
                        if rest[j] == "-C":
                            here = os.path.join(here, os.path.expanduser(rest[j + 1]))
                        j += 2
                    else:
                        j += 1
                if j < len(rest) and rest[j] in ("push", "send-pack"):
                    if "xargs" in [os.path.basename(w) for w in words[:start]]:
                        block("cannot tell what `xargs git push` updates.")
                    check_push(rest[j + 1:], here)
            elif name == "gh":
                check_gh(rest)
            elif name == "curl" and re.search(r"api\.github\.com\S*/merge", " ".join(rest)):
                block("only Pranay merges, through the GitHub API too.")
            elif re.fullmatch(r"wrangler(@.*)?", name):
                if any(w in ("deploy", "publish", "rollback") for w in rest):
                    block("only Pranay deploys.")
            elif name in ("npm", "pnpm", "yarn", "bun") and "deploy" in rest:
                block("only Pranay deploys.")


def main() -> None:
    try:
        try:
            data = json.load(sys.stdin)
            command, cwd = data["tool_input"]["command"], data.get("cwd") or os.getcwd()
            assert isinstance(command, str)
        except Exception:
            block("the hook could not read the command.")
        check(command, cwd)
    except Blocked as reason:
        print(f"Blocked: {reason} In this repo Claude pushes only feature branches (`bot/m1-*`), without "
              "force, and never merges a pull request or deploys.", file=sys.stderr)
        sys.exit(2)
    except Exception as error:  # any other exit code would let the command run
        print(f"Blocked: the push hook failed ({error!r}).", file=sys.stderr)
        sys.exit(2)
    sys.exit(0)


if __name__ == "__main__":
    main()
