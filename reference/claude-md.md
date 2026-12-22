# Project instructions for Claude, Codex and other agents

From the Plan checkout, run one command with Node.js 22+:

```sh
node cli.mjs install codex          # ~/.agents/skills/make-plan
node cli.mjs install claude         # ~/.claude/skills/make-plan
node cli.mjs install both
node cli.mjs install --dir DIR      # another client's skills root; creates DIR/make-plan
```

Restart your agent in the project you want to plan. Ask “Use make-plan to plan this project.” The skill includes its own local CLI and review site. No account, network, npm install or project registration is required for installation. Repeat the command from a newer checkout to update an unmodified install. If files conflict, back them up and move the old folder aside first.

Use the CLI shorthand in [the skill](../SKILL.md) from the target project root. For a new project, use `plan init` and discuss the brief and capabilities in chat. Stage the confirmed direction as a proposal with `plan roadmap -` (snapshot JSON on stdin). Only when review is ready, use `plan open` or `plan open --no-open` and share the printed URL. For existing plans start with `plan resume`. Do not open the site just to get status.

## Optional: connect one local plan with MCP instead

Use Node 22 or newer. Local stdio needs no server, Vercel account or package install. Choose one command, replacing the path to the Plan checkout:

```sh
node /absolute/path/to/mcp.mjs install-local claude "$PWD"
node /absolute/path/to/mcp.mjs install-local codex "$PWD"
node /absolute/path/to/mcp.mjs install-local json "$PWD"  # print mcpServers config for another client
node /absolute/path/to/mcp.mjs local "$PWD"               # direct stdio command
```

Restart the client after registration. Claude registers the server for this project; Codex adds a named server to user settings. For a hosted plan, use `node /absolute/path/to/mcp.mjs install claude PROJECT_ID https://HOST.vercel.app` (or `codex`). Do not update both copies: hosting does not sync local files.

## Copy into CLAUDE.md or AGENTS.md

Replace `DATA-01` with a task ID and `builder-1` with a name unique to the session.

```markdown
## The plan

Use the project's Plan MCP server. Call plan_read first. If the project is empty, submit a draft with plan_propose_roadmap. For subsequent scope changes, use plan_propose or a single plan_propose_* tool. Wait for owner acceptance. Never approve, start work, answer decisions, install a draft, or edit plan files directly.

Build only when approval.approved and running are true and the owner has then explicitly asked you to work in chat. Pick a ready task, inspect plan_detail for its checks and dependencies, then plan_claim it. Use the same agent name for plan_heartbeat, plan_check, plan_status and plan_release. Renew before leaseUntil. Stop if the owner pauses work or the claim expires.

Read again before each write and use the exact version just read. If it changed, review the latest plan before retrying. Never use a version returned by a write. Read plan_threads for questions; use plan_thread_add with needsOwner, plan_thread_reply or plan_thread_ack as appropriate.

MCP check indexes start at 0. Submit a pass only after running the check, with evidence in note. Use plan_milestone_check for exit criteria. Report done only when every check passes. Leave device or owner checks untested if you cannot run them. If blocked, say what you need.

Local CLI fallback (check numbers start at 1):

    plan next
    plan show DATA-01
    plan claim DATA-01 --agent builder-1
    plan heartbeat DATA-01 --agent builder-1
    plan check DATA-01 1 pass --agent builder-1 --note "what ran and what it showed"
    plan report DATA-01 done --agent builder-1

If handing off unfinished work, use plan release DATA-01 --agent builder-1. Ask for input with plan thread add DATA-01 "question" --needs-owner. Propose scope with plan propose "title" - and an array of proposed changes on stdin. Do not use plan op to bypass review.
```

## Owner review

Inspect `plan review` and `plan proposals ID` before `plan accept ID` or `plan reject ID`. Accepted scope is not authorization. Review decisions and workstreams in the dashboard, or intentionally use `plan approve --all` to accept open recommendations and approve all workstreams and the plan. `plan run` authorizes work; `plan pause` pauses it. After authorizing, explicitly ask your agent to work in the conversation. Owner-only commands are not MCP tools.
