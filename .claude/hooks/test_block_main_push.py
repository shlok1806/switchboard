#!/usr/bin/env python3
"""Tests block-main-push.py without pushing anything: it feeds the hook the JSON Claude Code
sends, inside a throwaway local repository whose branches and upstreams are set up by hand.
Nothing is fetched or pushed. Run: python3 -I .claude/hooks/test_block_main_push.py"""

import atexit
import json
import os
import shutil
import subprocess
import sys
import tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "block-main-push.py")


def sh(cwd, *args):
    subprocess.run(args, cwd=cwd, check=True, capture_output=True)


def repo(branch: str, upstream: str | None) -> str:
    d = tempfile.mkdtemp(prefix="hooktest-")
    atexit.register(shutil.rmtree, d, True)
    sh(d, "git", "init", "-q", "-b", "main")
    sh(d, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x")
    # A local stand-in for origin's refs, so upstream tracking resolves without any network.
    sh(d, "git", "update-ref", "refs/remotes/origin/main", "HEAD")
    sh(d, "git", "update-ref", "refs/remotes/origin/feature", "HEAD")
    sh(d, "git", "config", "remote.origin.url", "/nonexistent")
    sh(d, "git", "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
    if branch != "main":
        sh(d, "git", "checkout", "-q", "-b", branch)
    if upstream:
        sh(d, "git", "branch", "-q", f"--set-upstream-to=origin/{upstream}")
    return d


def run(command: str, cwd: str) -> int:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}, "cwd": cwd})
    return subprocess.run([sys.executable, "-I", HOOK], input=payload, text=True, capture_output=True).returncode


feature = repo("feature", "feature")
on_main = repo("main", "main")
tracks_main = repo("feature", "main")

CASES = [
    # (command, cwd, expected exit code)
    ("git push origin main", feature, 2),
    ("git push origin HEAD:main", feature, 2),
    ("git push origin feature:refs/heads/main", feature, 2),
    ("git push --force origin +main", feature, 2),
    ("git push origin :main", feature, 2),
    ("git push -u origin main", feature, 2),
    ("git push --all origin", feature, 2),
    ("git push --mirror origin", feature, 2),
    ("cd /tmp && git -C " + feature + " push origin main", feature, 2),
    ("rtk git push origin main", feature, 2),
    ("npm test && git push origin 'main'", feature, 2),
    ("git push origin HEAD", on_main, 2),
    ("git push", on_main, 2),
    ("git push origin", on_main, 2),
    ("git push", tracks_main, 2),
    ("git push origin bot/m1-p3-b4a", feature, 0),
    ("git push origin feature", feature, 0),
    ("git push origin HEAD", feature, 0),
    ("git push", feature, 0),
    ("git push origin bulletin", feature, 0),
    ("git push origin maintenance", feature, 0),
    ("git log --oneline main", feature, 0),
    ("git fetch origin main", feature, 0),
    ("echo 'git push is documented'", feature, 0),
]

failures = []
for command, cwd, expected in CASES:
    got = run(command, cwd)
    label = "ok  " if got == expected else "FAIL"
    print(f"{label} exit {got} (want {expected}): {command}")
    if got != expected:
        failures.append(command)
print(f"{len(CASES) - len(failures)}/{len(CASES)} passed")
sys.exit(1 if failures else 0)
