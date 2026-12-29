#!/usr/bin/env python3
"""Hook (SubagentStart, SubagentStop, PreToolUse:SubagentHandback): records which builder is
running, and what each security-reviewer reviewed and concluded, so that agent-guard.py need not
take the overseer's word for it. It never blocks anything."""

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


def verdict(report: str) -> str:
    found = {re.sub(r"[^A-Z]", "", v.upper()) for v in re.findall(r"verdict[\W_]*(no[- ]?go|go)\b", report, re.I)}
    return "NO-GO" if "NOGO" in found else "GO" if found else "NO VERDICT"


def main() -> None:
    data = json.load(sys.stdin)
    event, kind, agent = data.get("hook_event_name"), data.get("agent_type"), data.get("agent_id")
    if not agent:
        return
    if kind == "builder" and event in ("SubagentStart", "SubagentStop"):
        now = evidence.state("builder")
        ids = set(now.get("ids", [])) if now.get("session") == data.get("session_id") else set()
        ids = ids | {agent} if event == "SubagentStart" else ids - {agent}
        evidence.save_state("builder", {"session": data.get("session_id"), "ids": sorted(ids), "asked": 0})
    if kind == "security-reviewer":
        running = evidence.state("reviewing")
        mine = running.get(agent, {})
        if event == "SubagentStart":
            mine = {"sha": evidence.git("rev-parse", "HEAD"), "dirty": bool(evidence.git("status", "--porcelain"))}
        elif event == "PreToolUse":
            mine["report"] = str(data.get("tool_input", {}).get("message", ""))
        elif event == "SubagentStop":
            report = mine.get("report") or data.get("last_assistant_message") or ""
            ended = evidence.git("rev-parse", "HEAD")
            os.makedirs(os.path.join(evidence.EVIDENCE, "reviews"), exist_ok=True)
            path = os.path.join(evidence.EVIDENCE, "reviews", f"{re.sub(r'[^A-Za-z0-9-]', '', agent)}.md")
            with open(path, "w") as out:
                out.write(report)
            result = verdict(report)
            if not mine.get("sha") or mine.get("dirty") or not evidence.same_code(mine["sha"], ended or ""):
                result = "NO VERDICT: the code was uncommitted or changed during the review"
            evidence.append("reviews", {"sha": mine.get("sha"), "verdict": result, "report": path, "agent": agent})
        running[agent] = mine
        evidence.save_state("reviewing", running)


if __name__ == "__main__":
    main()
