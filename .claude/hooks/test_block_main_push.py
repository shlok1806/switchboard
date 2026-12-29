#!/usr/bin/env python3
"""Tests block-main-push.py without pushing, merging or deploying anything: it feeds the hook the
JSON Claude Code sends, inside a throwaway local repository whose branches and upstreams are set up
by hand. The hook only reads the command; nothing here runs it.
Run: python3 -I .claude/hooks/test_block_main_push.py"""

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
    for name in ("main", "bulletin", "feature"):
        sh(d, "git", "update-ref", f"refs/remotes/origin/{name}", "HEAD")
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
on_bulletin = repo("bulletin", "bulletin")
tracks_bulletin = repo("feature", "bulletin")
matching = repo("feature", "feature")
sh(matching, "git", "config", "push.default", "matching")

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
    ("git push --signed origin main", feature, 2),
    ("echo a#b; git push origin main", feature, 2),
    ("bash <<'EOF'\ngit push origin main\nEOF", feature, 2),
    # bulletin: only Pranay pushes it.
    ("git push origin bulletin", feature, 2),
    ("git push origin HEAD:bulletin", feature, 2),
    ("git push origin bot/m1-p3-b4a:refs/heads/bulletin", feature, 2),
    ("git push origin HEAD:heads/bulletin", feature, 2),
    ("git push origin bot/m1-p3-b4a bulletin", feature, 2),
    ("git push", on_bulletin, 2),
    ("git push origin HEAD", on_bulletin, 2),
    ("git push", tracks_bulletin, 2),
    ("git push", matching, 2),
    ("git push origin 'refs/heads/*:refs/heads/*'", feature, 2),
    ("git push origin $BRANCH", feature, 2),
    ("echo bulletin | xargs git push origin", feature, 2),
    ("bash -c 'git push origin bulletin'", feature, 2),
    ("eval git push origin bulletin", feature, 2),
    ("echo $(git push origin bulletin)", feature, 2),
    ("echo \"$(git push origin bulletin)\"", feature, 2),
    ("echo one\ngit push origin bulletin", feature, 2),
    ("echo don't; git push origin bulletin", feature, 2),
    # Force pushes and deletions, on any branch.
    ("git push --force origin bot/m1-p3-b4a", feature, 2),
    ("git push -f origin bot/m1-p3-b4a", feature, 2),
    ("git push -uf origin bot/m1-p3-b4a", feature, 2),
    ("git push --force-with-lease origin bot/m1-p3-b4a", feature, 2),
    ("git push --force-with-lease=x:y origin bot/m1-p3-b4a", feature, 2),
    ("git push origin +bot/m1-p3-b4a", feature, 2),
    ("git push --forc origin bot/m1-p3-b4a", feature, 2),
    ("git push --delete origin bot/m1-p3-b4a", feature, 2),
    ("git push origin :bot/m1-p3-b4a", feature, 2),
    # Pull request merges.
    ("gh pr merge 12 --squash", feature, 2),
    ("gh -R shlok1806/switchboard pr merge 12", feature, 2),
    ("gh pr merge --auto 12", feature, 2),
    ("gh api -X PUT repos/o/r/pulls/12/merge", feature, 2),
    ("gh api repos/o/r/merges -f base=bulletin -f head=x", feature, 2),
    ("gh api graphql -f query='mutation { mergePullRequest(input: {}) { x } }'", feature, 2),
    ("gh api -X PATCH repos/o/r/git/refs/heads/bulletin -f sha=x", feature, 2),
    # Deploys.
    ("npx wrangler deploy", feature, 2),
    ("cd worker && npx wrangler@latest deploy --env production", feature, 2),
    ("wrangler versions deploy", feature, 2),
    ("npm run deploy", feature, 2),
    ("npm --prefix worker run deploy", feature, 2),
    ("CI=1 npx wrangler publish", feature, 2),
    # And what stays open.
    ("git push origin bot/m1-p3-b4a", feature, 0),
    ("git push -u origin bot/m1-p3-b4b", feature, 0),
    ("git push origin bot/m1-p3-b4a 2>&1 | tail -3", feature, 0),
    ("git push origin bot/m1-p3-b4a\necho main", feature, 0),
    ("git push origin feature", feature, 0),
    ("git push origin HEAD", feature, 0),
    ("git push", feature, 0),
    ("git push origin maintenance", feature, 0),
    ("git push origin bulletin-notes", feature, 0),
    ("git log --oneline main", feature, 0),
    ("git fetch origin main", feature, 0),
    ("git merge-base HEAD origin/bulletin", feature, 0),
    ("echo 'git push is documented'", feature, 0),
    ("git commit -m 'M1-P3-91: the hook blocks git push origin bulletin'", feature, 0),
    ("cat > m1/x.md <<'EOF'\nDon't run git push origin main or npx wrangler deploy\nEOF", feature, 0),
    ("npx wrangler dev --local", feature, 0),
    ("npx wrangler deployments list", feature, 0),
    ("gh pr view 12", feature, 0),
    ("gh api repos/o/r/pulls/12", feature, 0),
]

failures = []
for command, cwd, expected in CASES:
    got = run(command, cwd)
    label = "ok  " if got == expected else "FAIL"
    print(f"{label} exit {got} (want {expected}): {command!r}")
    if got != expected:
        failures.append(command)
print(f"{len(CASES) - len(failures)}/{len(CASES)} passed")
sys.exit(1 if failures else 0)
