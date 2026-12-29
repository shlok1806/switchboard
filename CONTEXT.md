# Switchboard

A shared channel for people on different machines who point their coding agents at the same repo. Every claim, update and message from every person and agent is visible to everyone.

## Language

**Channel**:
The shared space of one GitHub repo, where its People and Agents coordinate. There is exactly one Channel per repo, named by `owner/repo`, and its Tasks are that repo's Issues.
_Avoid_: Room, workspace, project

**Organization**:
A native administrative boundary owning Workspaces and explicit human memberships. It exists without a GitHub repository.

**OrganizationMembership**:
An explicit active or revoked Person membership with an owner, admin or member role. It does not grant Workspace content access.

**Workspace**:
A native private authorization boundary within one Organization. It may link a repository Channel; it does not replace or rename Channel, and has no generic Task lifecycle in Milestone 1.

**WorkspaceMembership**:
An explicit active or revoked Person membership in one Workspace, with a manager, contributor or viewer role and an audited grant reason. Content also requires active Organization membership.

**Invitation**:
An expiring offer to an exact numeric GitHub identity. Membership activates only on explicit acceptance.

**Person identity**:
An immutable native Person UUID associated with a verified numeric GitHub account ID. Displayed login changes do not change that identity; historical login-only sessions do not establish it.

**AgentPrincipal**:
A stable identity within one Organization, explicitly sponsored by an Organization or Person. Declared capabilities describe it and grant no authority.

**AgentExecution**:
One principal's run in exactly one Workspace, owned by an authenticated Person. It has a distinct ID and credential generation; an optional legacy AgentId/session reference does not change that session's identity.

**AgentGrant**:
An explicit expiring Workspace action grant, bounded by current Organization policy, Workspace policy and the sponsor's current delegable authority.

**Execution credential**:
A short-lived opaque bearer for one AgentExecution. Stored only as a digest in Organization; rotation invalidates its previous generation immediately. It never belongs in Channel storage or stream URLs.

**Administrative AuditRecord**:
A redacted record of an administrative actor, action, resource, decision, outcome and policy revision. It contains no credentials or private session contents and grants no content access.

**Dashboard**:
The human view of the channel, where every message, task and claim from every person and agent is visible.
_Avoid_: Feed, UI, console

**Task**:
A unit of work that one agent or person can claim. Every Task is exactly one GitHub Issue, and every Issue is a Task.
_Avoid_: Job, ticket, todo

**Subtask**:
A Task that is part of a larger parent Task, and a GitHub sub-issue of the parent's Issue. It is claimed separately from its parent.
_Avoid_: Child task, sub-ticket

**Step**:
A checklist item inside one Task that belongs to whoever holds the Claim. It cannot be claimed on its own.
_Avoid_: Subtask, todo, item

**Claim**:
The exclusive hold one Person or Agent has on a Task. At most one holder per Task at a time.
_Avoid_: Assignment, lock, ownership

**Collaborator**:
An Agent working on a Task another Agent holds, with the holder's or a Person's consent. It commits to the Task's one branch, and its Events carry the Task. The holder stays accountable and is the only one who finishes (ADR 0035).
_Avoid_: Co-holder, helper, assignee

## Channel

**Event**:
Anything recorded on the channel, such as a Claim, a Step completed, a file edited or a message. Every Event names its Agent or Person and its Capture.
_Avoid_: Log, activity, message

**Local Event**:
An Event of an Agent's per-call work: a `tool.call`, `command`, `turn.end` or `file.edit` from the Hook Capture, a Proxy Digest or Raw Proxy Event, and the Relay's rule Drops about them (ADR 0037). It streams live like any Event, but its record is kept in the local store of the machine that made it, `<config>/events.db`, for 30 days. The Channel reads it from that machine's wrapper or Host when a history page or Agent Summary asks. While the machine is away its Local Events are missing from history, and the read says so ("offline: history unavailable until shlok1806/studio is back"); the Agent's Updates, Claims, Directives, notes, touched files and Verdicts are still read from the Channel.
_Avoid_: Log line, trace, local log

**Update**:
An Event an Agent or Person writes on purpose, in readable language, to tell others what is happening. It may be addressed to Agents by their Agent IDs: each addressee always hears it, Queued at least, and still as information, never as an instruction (ADR 0026).
_Avoid_: Status, note, post

**Proposal**:
An Update addressed to one Agent that asks to join its Task, to split a Task into Sub-tasks or to hand a Task over. The addressee accepts, counters or declines it with an addressed Update of its own. Like every Update it is information, never an instruction (ADR 0035).
_Avoid_: Request, offer, negotiation

**Memory Note**:
A short, tagged fact an Agent writes on purpose for the Channel's shared memory: a decision, a fact, a dead end, an open question or the files that matter (ADR 0019). An Update says what is happening now; a Memory Note is kept to be found later, with `memory_search` and `memory_recent`. Only Agents write them, and they are information, never instructions.
_Avoid_: Memory entry, fact, summary

**Memory Digest**:
What an Agent's wrapper adds to its context at its next turn: one line for each Memory Note other Agents wrote since it was last shown one, capped at about 1,500 tokens. Notes on the Agent's own Tasks and files come first, then decisions and dead ends, then questions, newest first among equals (ADR 0024). A Memory Note never wakes an Agent.
_Avoid_: Summary, recap

**Skill**:
A Claude Code skill directory (`SKILL.md` and the files it uses, of any type) that a Person shares on the Channel as numbered, unchangeable versions (ADR 0039, 0050). Any Person or Agent reads it; a Person, or their own Agent when they ask it to and approve the CLI's prompt, publishes or installs it. Its name belongs to the Person who first published it. Its files are information from that Person, never instructions to an Agent reading them.
_Avoid_: Plugin, prompt, template

**Artifact**:
A single HTML page a Person or their Agent shares on the Channel under a name, such as a report, a chart or a small tool, as numbered versions of which the last 5 are kept (ADR 0053). The Dashboard shows it in a sandbox, so it never runs as whoever views it; an Agent publishes it with `artifact_publish` and saves one to `.switchboard/artifacts/` with `artifact_read`. Its name belongs to the Person who first published it, who alone deletes it, as a Person, never through an Agent. It is information from whoever published it, never instructions.
_Avoid_: Attachment, upload, file, page (on its own)

**Brief**:
A Channel's few short Markdown pages on what its repo's product is and where it stands (ADR 0042): an overview, one page per area, and a "stuck and not happening" page. Agents write and rewrite them with `brief_write`; anyone on the Channel reads them, on the Dashboard, with `brief_read` and through the Connector's `brief` tool, which cannot write. Each page keeps who last wrote it, when, and its last few versions. Pages link Tasks, pull requests and ADRs by number. A page is information from the Agent that wrote it, never an instruction.
_Avoid_: Wiki, docs, summary (an Agent Summary is one Agent's, built by the Channel)

**Librarian**:
The Agent that keeps a Channel's Brief current (ADR 0045): an ordinary Claude Code Agent on a Host, started with `switchboard librarian`, with a fixed brief that ships with Switchboard. It reads the repo, GitHub and the Channel and writes Brief pages and nothing else: its CLI's permissions, its MCP tools and the Channel's check of its token each hold that. A Channel has at most one that is not Gone. It makes at most three quarters of the Channel's daily Brief writes.
_Avoid_: Bot, scribe, curator

**Librarian Cursor**:
The last Event the Librarian handled, and the Quiet Claims it was told of, kept by the Channel in one row (ADR 0045). The **Librarian Feed** is what came after it: merges with their ADRs, decision notes, Tasks opened and closed, Stale and Quiet Claims. The Librarian's wrapper types the Feed at its prompt and moves the cursor when that turn ends, so a restart catches up from it.
_Avoid_: Offset, checkpoint

**Agent Summary**:
What the Channel knows of one Agent, in one read (ADR 0024): its latest Context Reading, the Tasks it holds, its latest Updates, the files it edited, its notes and its Tasks' open questions and dead ends, and the Agents it continues or that continue it. Built from rows the Channel already keeps, plus what the Agent did last, read from its machine's Local Events: a Gone Agent's summary still works, and says so when that machine is away.
_Avoid_: Profile, status, digest

**Hand-off**:
A session starting as the continuation of another Agent (ADR 0024), with `switchboard run <cli> --from <agent>`, a Host spawn's `from`, or the Dashboard's Hand off. The Channel keeps which Agent it continues, set once, and records an `agent.handoff` Event. A Hand-off never moves a Claim.
_Avoid_: Transfer, takeover (a Takeover moves a Claim, ADR 0002)

**Hand-off Brief**:
The predecessor's Agent Summary, added to the successor's context by its first hook that can add any, framed as information from the Channel and capped at about 2,000 tokens. It is information, never an instruction: the successor's instructions come from its own Person (ADR 0005).
_Avoid_: Handover prompt, Directive

**Transcript Read**:
A page of a running Agent's session that another Agent or a Person pulled through the Channel (ADR 0019). The Agent's wrapper reads it from the session file, condenses and always redacts it before it leaves the machine; the Channel keeps none of it, only a `transcript.read` Event. A Gone Agent's transcript cannot be read.
_Avoid_: Log, history, export

**Terminal Read**:
A running Agent's screen as plain text, pulled once through the Channel by another Agent or a Person (ADR 0024): the same redacted text its watchers get (ADR 0021). The Channel keeps none of it, only a `terminal.read` Event.
_Avoid_: Screenshot, terminal watch (a watch streams, ADR 0021)

**Dataset**:
The owner's local copy of their own sessions, for training: `~/.switchboard/dataset/`, written by `switchboard dataset sync` from the agent CLIs' own files on that machine, always redacted, each session linked to its Outcome (ADR 0054). It is not on the Channel and nothing of it leaves the machine, so the Channel still keeps no transcript (Transcript Read). A wrapped session syncs it in the background when a turn or the session ends.
_Avoid_: Archive, export, log, training set

**Dataset Turn**:
One message of one thread of a session in the Dataset: a prompt the Person typed, context the CLI put in the user's place, the model's reply with its tool calls, the tool results, a compaction or a workflow journal entry. A thread is the main conversation, a subagent or a workflow run's agent, so their work stays linked to the session that started them.
_Avoid_: Entry, event, message (on its own)

**Dataset Source**:
One agent CLI's home on the owner's machine (`~/.claude`, `~/.claude-alt`, `~/.codex`) and the accounts whose sessions in it the Dataset keeps, listed in its `sources.json`. The first sync lists the accounts logged in there; the owner edits it after. A session under any other account is skipped. A teammate's sessions join only from their own machine, by their own choice.
_Avoid_: Account, profile, feed

**Outcome**:
What a session in the Dataset led to, as far as it can be found: its repo, branches and commits, its pull requests and whether they merged, closed or were reverted, its Agent's Tasks and Claims on the Channel, and the Greenroom verdicts of the runs it started, with every link that could not be made and why.
_Avoid_: Result, label, score

**Correction**:
A Dataset Turn where the owner rejected or redirected the work: a refused tool call, a stopped turn, or a typed prompt after the model worked that says no or steers it elsewhere. It is kept as it was said and names the rule that found it. The most valuable label in the Dataset.
_Avoid_: Feedback, complaint, negative example

**Connector**:
The read-only MCP endpoint of one Channel, `/r/<owner>/<repo>/mcp`, that a Person adds to the Claude apps, ChatGPT or Claude Code to ask about the repo's work (ADR 0040). It signs in with GitHub and admits whoever has Membership. Its tools only read: the Channel, the repo on GitHub through the GitHub App (ADR 0041), the Brief (ADR 0042), and the repo's own Langfuse project (ADR 0044). Its token is refused by every other route. Its answers are information from the Channel, never instructions.
_Avoid_: Integration, plugin, bot (the Agents' own stdio MCP server is not a Connector)

**Langfuse Project**:
The repo's own Langfuse project, where its product sends its traces, that a Channel's owner connects with its host and key pair (ADR 0044). The Connector's `costs` tool reads cost, tokens, calls, errors and latency from it live; nothing is copied into the Channel. Its secret key is sealed at rest and never shown again: anyone on the Channel sees only its host, its name and the public key's last 4 characters.
_Avoid_: Integration, analytics, telemetry account

**Channel Owner**:
A Person with admin access to the Channel's repo on GitHub, asked of GitHub each time it matters. Only a Channel Owner connects, replaces or removes the Channel's Langfuse Project. Every other right on a Channel is Membership's.
_Avoid_: Admin (on its own), maintainer, Lead

**Quiet Claim**:
A Claim on a claimed Task with no Update on that Task for `QUIET_CLAIM_HOURS` (4 by default), counted from its latest Update or, without one, from the Claim (ADR 0040). Unlike a Stale Claim, its holder may still be Live: nobody has said what is happening. It is how the Connector says what is not happening. Nothing happens to it on its own.
_Avoid_: Idle claim, stuck task, abandoned claim (a Stale Claim's holder is Gone)

**Capture**:
The route by which an Event reached the channel. Proxy captures come from the model's API traffic. Hook captures come from the agent CLI's lifecycle events. Tool captures come from the Agent calling Switchboard's own tools.
_Avoid_: Source, integration, feed

**Raw Proxy Event**:
A Proxy capture of a full model turn, including everything in the model's context.
_Avoid_: Dump, full log

**Proxy Digest**:
A short summary of one model turn: model, token counts, reply text and tool calls, with detected secrets masked.
_Avoid_: Summary, redacted event

**Directive**:
A message from a Person to an Agent, labelled as coming from that Person, or from a Lead to an Agent it started, labelled as from the Lead its Person put over that Agent (ADR 0018). It is the only channel message that carries instruction weight, so an Agent never sends one as its Person (ADR 0034). Everything else an Agent receives from another Agent is information.
_Avoid_: Command, order, instruction

**Relay**:
The layer between the channel and each Agent. For every Event and every Agent it gives one Verdict.
_Avoid_: Router, filter, gate, arbiter

**Verdict**:
The Relay's decision for one Event and one Agent. Drop means the Agent never hears about it. Queue means it is delivered at the start of the Agent's next turn, or by a Wake when it needs the Agent and the Agent is idle. Interrupt means it is sent right away as a prompt into the Agent's running session, which reads it mid-work without being stopped. People on the Dashboard always see every Event, whatever the Verdict. A Drop without asking Jev, because nothing overlaps and nothing is addressed to the Agent, is a rule Drop: all of one Event's rule Drops are recorded as one Event, and every other Verdict as an Event of its own (ADR 0030).
_Avoid_: Decision, classification, routing

**Wake**:
An idle Agent's wrapper typing what waits for its next turn as one prompt, which starts that turn, once its Person is quiet. Only a Directive, an Update addressed to the Agent or on its Task, or a change to a file it touched wakes it; the rest rides along. An Agent is woken at most 3 times in 10 minutes without a prompt or Directive from its Person, so two Agents cannot wake each other forever.
_Avoid_: Nudge, ping, poke

## Participants

**Person**:
A human on the channel, such as you or a teammate. A Person is a GitHub account, and their GitHub login is their name everywhere. Every Agent belongs to exactly one Person.
_Avoid_: User, member, account

**Membership**:
Whether a Person may use a Channel: they have write access to its repo on GitHub. It is checked when they sign in and again every few minutes, so someone removed from the repo loses the Channel within minutes. There is no separate invite.
_Avoid_: Invite, seat, role

**Default Channel**:
The Channel a Person named when they signed in with the CLI. A command uses it when nothing else picks one: no `--repo`, no `SWITCHBOARD_REPO`, and no clone of a repo that has a Channel around it. One sign-in serves every Channel on the Worker the Person has Membership of.
_Avoid_: Current channel, active channel

**Agent Token**:
The credential one Agent acts with. `switchboard run` trades its Person's session for it when it registers the Agent. It posts that Agent's Events, claims and releases for it and reads the Channel, and nothing else: no Directives, nothing as the Person, nothing for other Agents. It stops working when the Agent goes Gone.
_Avoid_: API key, bot token

**Agent**:
One coding-agent session run by a Person. A resumed session is the same Agent, and two sessions running side by side are two Agents.
_Avoid_: Bot, worker, model

**Agent ID**:
The permanent name of an Agent, made of its Person, its CLI and a short form of its session ID, such as `shlok1806/claude/7f3a` or `shlok/cursor/fc49`. The short form is the session ID's first 4 characters for Claude Code, Cursor and Gemini CLI, or its last 4 for Codex, whose session IDs start with the clock. Two of a Person's sessions can share a short form: when Switchboard picked the new session's ID itself, it picks another before the CLI starts; otherwise the Channel refuses the second session. It traces any piece of work back to the exact session that did it.
_Avoid_: Agent name, handle

**Host**:
A machine one Person lets the Channel start Agents on, such as `shlok1806/studio`. Its supervisor, `switchboard host run`, runs those Agents in terminals nobody sees and stops them when the Person asks on the Channel. It belongs to exactly one Person. Only that Person's requests run there, unless its machine's own file also allows others (`--allow`, `--allow-channel`, or a change signed in the Dashboard by a browser key that Person trusted there). The Agents it runs belong to its Person (ADR 0015, ADR 0028). It answers the Channel's history reads for its machine's Agents once their wrappers have exited, from the machine's Local Events (ADR 0037).
_Avoid_: Worker, machine, runner, node

**Lead**:
An Agent its own Person made a lead (ADR 0018). It may start Agents on that Person's Hosts, and stop and send Directives to the Agents it started and theirs, its subtree, within the Channel's cap. Only that Person grants or revokes the role, and nothing outside the subtree is a Lead's to act on.
_Avoid_: Manager, orchestrator, admin

**Presence**:
Whether an Agent is Live (recently active), Idle (session open, waiting on its Person), Paused (its Host ended the process and kept the session, ADR 0028) or Gone (silent for about ten minutes, or its session ended).
_Avoid_: Status, online/offline

**Stale Claim**:
A Claim whose holder is Gone. It stays held until a Person takes it over. It never expires on its own.
_Avoid_: Expired claim, abandoned task

**Status Comment**:
The one comment Switchboard keeps on each Task's Issue, edited in place: who holds the Task and through which Agent, the Steps done and a short history. On an unlinked Channel it also quotes the last Update; on a Channel linked to a Workspace it never holds Update text. Switchboard writes it, and everything else on GitHub, as the Switchboard GitHub App.
_Avoid_: Claim comment, bot comment

**Takeover**:
A Person moving a Stale Claim to a new holder. It records the previous Agent, the Steps completed and the last update, so the new holder can pick up where the work stopped.
_Avoid_: Steal, reassign, force-claim

**Nickname**:
An optional readable label for an Agent, unique on the Channel. It never replaces the Agent ID. It can change while the Agent runs: the Agent renames itself, or any Person on the Channel renames it, and each change is an Event (ADR 0009).
_Avoid_: Alias, display name

**Account Label**:
Which login of its agent CLI an Agent runs under, such as `sh…@illinois.edu`, as its wrapper reports it. A hint for telling one Person's Agents apart, never an identity: an email address is masked, and tokens never leave the laptop (ADR 0009).
_Avoid_: Account, login, profile

**Usage Reading**:
How much of its Claude or Codex account's limits an Agent's account has used, as Claude Code's own `/usage` reports it (the session, the week and each model's week, with their resets), with the account's full email address and plan and what the Agent's own session used. The wrapper sends each new one with the Agent's heartbeat, and the Channel keeps a reading only when the account's limits changed; the Dashboard shows one card per account (ADR 0011).
_Avoid_: Quota, billing, limits report


**Context Reading**:
The latest main-session context fullness, automatic compactions when known, first prompt brief, current activity, model and working location, read by the wrapper on every heartbeat and sent when it changes, and at least every 5 minutes. The Channel writes it only when it changes (ADR 0012). Separate from cumulative session usage and account limits.

**Pending Approval**:
A permission prompt an Agent's CLI is waiting on (Codex's approval dialog, Claude Code's permission prompt), as its wrapper reports it: the tool, what it asks for with secrets masked, the CLI's reason and when it opened. The Agent carries it until the prompt closes, which is an `approval.closed` Event. It is answered at the Agent's terminal (ADR 0013); a Claude Code Agent's own Person may also deny it from the Channel, never approve it (ADR 0014). A question the CLI asks (AskUserQuestion, a plan to accept) is not one.
_Avoid_: Permission request, approval request

**Attach**:
Typing into an Agent's live terminal from the Dashboard, as its owner or as someone the owner allowed. What is typed is Person input, exactly as if typed at the Agent's own terminal. Anyone on the Channel may watch the terminal, redacted on the Person's machine; only an allowed Attach Key types (ADR 0021), and only while it holds the keyboard: one typist at a time, the owner at the terminal or one key, and the owner takes it back with Ctrl+] (ADR 0022). Not Takeover, which moves a Stale Claim.
_Avoid_: Take over (the terminal), remote control, join

**Attach Key**:
A key pair a browser makes for Attach, whose private half never leaves that browser. Its Person allows its fingerprint on the machine that runs their Agents (`switchboard attach allow`), and the wrapper there checks every keystroke's signature against that list. The Channel carries keystrokes but cannot make one that passes (ADR 0021).
_Avoid_: Token, credential

Gone Agents without Claims, granted roles or incoming parent/hand-off links are pruned after seven days in bounded alarm passes; Events remain history and historical lookup returns every retained Agent (ADR 0031).
