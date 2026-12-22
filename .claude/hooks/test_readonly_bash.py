#!/usr/bin/env python3
"""Tests readonly-bash.py by feeding it commands; nothing is run. python3 -I .claude/hooks/test_readonly_bash.py"""

import json
import os
import subprocess
import sys

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "readonly-bash.py")
ALLOW = [
    "git show --stat 8db6062",
    "git -C worker diff HEAD~1 -- src/channel.ts",
    "git --no-pager log --oneline -5",
    "git show 87b2600:worker/src/channel.ts | sed -n 100,200p",
    "grep -rn refusalVisible worker/src 2>/dev/null | head",
    "cd worker && npx vitest run test/m1-p4-roster.test.ts 2>&1 | tail -20",
    "rtk git diff 0bfb31f -- worker/test",
    "find worker/test -name '*.test.ts' | wc -l",
    "git branch -a",
]
BLOCK = [
    "git checkout main",
    "git commit -am x",
    "git push origin bot/m1-p3-b4a",
    "git stash",
    "git reset --hard",
    "git branch -D bulletin",
    "echo x > worker/src/channel.ts",
    "cat a >> b",
    "sed -i '' s/a/b/ worker/src/policy.ts",
    "find . -name '*.ts' -delete",
    "find . -exec rm {} \\;",
    "rm -rf worker",
    "npm install",
    "npx wrangler deploy",
    "python3 -c 'open(\"x\",\"w\")'",
    "cat $(echo /etc/passwd)",
    "ls && touch x",
    "git diff --output=patch.txt",
    "awk 'BEGIN{system(\"rm x\")}'",
    "tee out.txt",
]
failures = 0
for command, want in [(c, 0) for c in ALLOW] + [(c, 2) for c in BLOCK]:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    got = subprocess.run([sys.executable, "-I", HOOK], input=payload, text=True, capture_output=True).returncode
    ok = got == want
    failures += not ok
    print(f"{'ok  ' if ok else 'FAIL'} exit {got} (want {want}): {command}")
print(f"{len(ALLOW) + len(BLOCK) - failures}/{len(ALLOW) + len(BLOCK)} passed")
sys.exit(1 if failures else 0)
