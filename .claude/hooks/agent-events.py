#!/usr/bin/env python3
"""Hook (SubagentStart, SubagentStop, PreToolUse:SubagentHandback, PostToolUse:AskUserQuestion). It
records which agents are at work, what each security-reviewer and plan-critic concluded about which
code or plan, and when Pranay answered a question, so that agent-guard.py need not take the
overseer's word for it. It never blocks anything: what it fails to record is missing, and what is
missing stops a push or a build.

If an agent died without its end being recorded, Pranay clears the list of agents at work with
  python3 -I .claude/hooks/agent-events.py --clear"""

import importlib.util
import json
import os
import re
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("evidence", os.path.join(HERE, "evidence.py"))
evidence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evidence)

LAST_LINE = {
    "security-reviewer": "End your report with a last line that is exactly `VERDICT: GO` or `VERDICT: NO-GO`, with "
                         "nothing after it. NO-GO if any finding must be fixed before this code is pushed. A hook reads "
                         "that line; anything else counts as no verdict.",
    "plan-critic": "End your report with a last line that is exactly `PLAN <path>: READY`, `PLAN <path>: REVISE` or "
                   "`PLAN <path>: ASK PRANAY`, with the plan's path from the repository root, such as "
                   "`m1/p3/B4A4B_PLAN.md`, and nothing after it. A hook reads that line; anything else counts as no verdict.",
}


def last_line(report: str) -> str:
    kept = [line.replace("**", "").replace("`", "").strip(" \t*_#") for line in report.splitlines() if line.strip()]
    return kept[-1] if kept else ""


def verdict(report: str) -> str:
    found = re.fullmatch(r"VERDICT: (GO|NO-GO)", last_line(report))
    return found.group(1) if found else "NO VERDICT"


def plan_verdict(report: str) -> tuple[str, str]:
    found = re.fullmatch(r"PLAN (m1/p3/[\w.-]+_PLAN\.md): (READY|REVISE|ASK PRANAY)", last_line(report))
    return (found.group(1), found.group(2)) if found else ("", "NO VERDICT")


def finished(kind: str, agent: str, mine: dict, report: str) -> None:
    folder = os.path.join(evidence.EVIDENCE, "reports")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{kind}-{re.sub(r'[^A-Za-z0-9-]', '', agent)}.md")
    with open(path, "w") as out:
        out.write(report)
    if kind == "security-reviewer":
        result = verdict(report)
        if not mine.get("sha") or mine.get("dirty") or evidence.dirty() or not evidence.same_code(mine["sha"], "HEAD"):
            result = "NO VERDICT: code was uncommitted or changed during the review"
        evidence.append("reviews", {"sha": mine.get("sha"), "verdict": result, "report": path})
    else:
        plan, result = plan_verdict(report)
        evidence.append("plans", {"plan": plan, "verdict": result, "digest": evidence.digest(plan) if plan else None,
                                  "report": path})


def main() -> None:
    if sys.argv[1:] == ["--clear"]:
        evidence.save_state(evidence.WORKING, {})
        print("No agent is recorded as working in this tree any more.")
        return
    data = json.load(sys.stdin)
    event, kind, agent = data.get("hook_event_name"), data.get("agent_type"), data.get("agent_id")
    if event == "PostToolUse" and data.get("tool_name") == "AskUserQuestion" and kind == "overseer" and not agent:
        evidence.append("answers", {"asked": data.get("tool_input"), "answered": data.get("tool_response")})
        return
    if not agent or kind not in ("planner", "plan-critic", "builder", "security-reviewer"):
        return
    with evidence.changing(evidence.WORKING) as everyone:
        mine = everyone.get(agent, {"kind": kind, "since": 0})
        if event == "SubagentStart":
            everyone.pop(f"asked-{kind}", None)
            everyone[agent] = {"kind": kind, "since": evidence.time.time(), "sha": evidence.git("rev-parse", "HEAD"),
                               "dirty": bool(evidence.dirty())}
        elif event == "PreToolUse":
            everyone[agent] = {**mine, "report": str(data.get("tool_input", {}).get("message", ""))}
        elif event == "SubagentStop":
            everyone.pop(agent, None)
    if event == "SubagentStart" and kind in LAST_LINE:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": LAST_LINE[kind]}}))
    if event == "SubagentStop" and kind in LAST_LINE:
        finished(kind, agent, mine, mine.get("report") or data.get("last_assistant_message") or "")


if __name__ == "__main__":
    main()
