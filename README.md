# Plan

Plan your project in the coding agent you already use. Review the roadmap, answer questions and see verified progress in a local browser. The project keeps the plan, so a new session can pick up where the last one stopped.

## Install once

Use **Node.js 22 or newer**. From the downloaded Plan folder, run **one** command:

```sh
node cli.mjs install codex    # Codex
node cli.mjs install claude   # Claude Code
node cli.mjs install both     # Both clients
```

This copies the self-contained **make-plan** skill and local server into the selected skills folder. It does not install a global command, call an AI provider, edit an existing project or require npm, a Plan account or a server subscription. Your agent's usual usage and data policies still apply. Other clients that read skill folders and can run Node can use `node cli.mjs install --dir /path/to/skills`. Rerun the same command to update. The installer refuses to overwrite a modified or unrelated skill. To uninstall, remove only the generated make-plan folder at the path printed during installation. Your project files stay put.

## Start with your agent

**Reopen the agent in your project folder**, not in the Plan download. For a new idea, use an empty project folder. Try this:

> Use the make-plan skill. I want a one-tap log so my family knows who walked the dog and when. Ask one question at a time. Confirm the first version with me, then open the roadmap. Don't build yet.

For example: start on one shared phone, with no accounts or sync. First, save the walker and time and test a reload. Next, undo an accidental tap without losing the previous entry. The agent writes the proposal and opens its local address. If a browser can't open, use the URL the agent prints **on that same machine**.

1. **Review the proposal.** Expand a milestone to see its tasks and checks. **Use this roadmap** saves the draft. To change it instead, decline and tell your agent what to revise.
2. **Approve the plan.** Review the milestones and any recommended decisions. Approval does not authorize work.
3. **Allow work** when you're ready. **Copy work prompt** and paste it into your agent. Permission does not start a process. Only a current task claim shows as work in progress; it isn't proof a process is still alive.
4. **Verify.** Open a task in **Plan** to read evidence. Try the milestone result yourself before signing off. Ask a question in **Threads** and tell your agent to read it. A new message doesn't wake an idle client. **Pause** prevents new claims; tell active agents to stop separately.

In another session, in the same folder:

> Use make-plan to resume this project. Read my replies, show me what changed and open the plan. Wait for my go-ahead.

The project stores its history in `plan/`. If the site stopped or you restarted the computer, ask your agent to reopen it. No browser wizard, separate model, or MCP registration is required.

## Try the interface without an agent

Run `node cli.mjs demo` from the download. Its sample project uses **simulated** activity in a separate directory. Stop this foreground preview with Ctrl+C. For an existing plan, run `node /path/to/plan/cli.mjs open` inside the project. It starts a background server on loopback, or reuses a matching one, and prints its address. Save the printed stop command for a newly started server.

## Optional MCP bridge

A client with no project shell can instead use [the scoped bridge](reference/claude-md.md). Give it [the skill](SKILL.md) as instructions. Initialize the plan in the project first. Use only one source of truth: local files or a hosted project, never parallel copies.

## CLI quick reference

Below, `plan` means `node /path/to/plan/cli.mjs`. Use `plan help` for all flags. Run project commands inside a project or add `--project ID` for a registered project.

```text
plan open                           Open an existing project in the background
plan resume                         Inspect current claims, questions and next work
plan launch                         Open or initialize the current project in foreground
plan demo                           Open a populated example
plan init [name]                    Create or register a plan without serving it
plan serve [--port N]               Serve registered projects
plan projects                       Show local IDs and paths
plan remove ID                      Forget a project without deleting its files
plan validate                       Check structure and flag missing details
plan review                         Read decisions, edits and build authorization
plan threads [REF]                  Read discussions (also: plan thread list [REF])
plan thread add REF "Question" --needs-owner
plan thread reply ID "Answer" --by you
plan thread ack ID                  Acknowledge a reply
plan thread resolve ID              Owner: close a thread (or use plan thread reopen ID)
plan roadmap -                      Stage a roadmap snapshot from standard input
plan propose "Title" -              Stage a JSON array of changes from standard input
plan proposals [ID]                 List proposals or inspect one
plan accept ID                      Owner: apply a proposal (or use plan reject ID)
plan answer Q-01 OPTION             Owner: choose an option (optional --note TEXT)
plan approve --all                  Owner: accept open recommendations and approve scope
plan run                            Owner: authorize work on the approved plan
plan pause                          Owner: pause work
plan signoff M1                     Owner: sign off a verified milestone
plan next [--ms M1]                 See eligible tickets
plan show DATA-01                   Inspect a ticket and its checks
plan export > snapshot.json         Save the full plan, including activity
plan import snapshot.json           Import into a new project without overwriting one
```

Use `plan approve` without `--all` to approve just the plan. Resolve outstanding decisions and workstream approvals before starting. **`plan start` is an alias for `launch`, not `run`.** For an agent's claim, heartbeat, release and evidence loop, see [SKILL.md](SKILL.md).

## Where the data lives

The project owns its [JSON files and activity log](reference/format.md) in `plan/`. The demo and locally imported copies live under the registry home, separate from your working project. You can version them with the project after reviewing sensitive content. The local registry in `~/.plan/projects.json` remembers project locations. Set `PLAN_HOME` to use a different registry. Back up the project files, not just the registry. Keep the site on loopback.

[Optional private hosting](docs/hosting.md) is separate from local use. Importing a plan does not turn on sync.

[Contributing and tests](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
