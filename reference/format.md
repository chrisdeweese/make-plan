# Plan format

A local plan is a folder named `plan/` at the root of a project.

```
plan/
  meta.json              brief, capabilities, milestones, review, threads, proposals and history
  workstreams/API.json   one file per workstream, named by its id
  decisions.json         choices for the owner
  activity.jsonl         one line per change. Written by the tool. Do not edit.
```

## Version and transfer

The current file format is **2**. An omitted `meta.formatVersion` means legacy v1. Existing files can be read without converting them first. A saved operation writes v2 metadata. If you see an unknown version, update Plan rather than changing the number. Back up old projects before editing them with a newer client.

Use `plan init` for a draft. A draft can be missing milestones or workstreams: these are gaps, not structural errors. Write the tickets first, then group them into milestones. A reviewable roadmap needs both milestones and workstreams. `plan validate` checks raw data. Errors break the plan; gaps identify missing detail. Terse input is normalized on read. Keep IDs and tool-managed fields intact.

Use the site, CLI or scoped MCP tools for changes. Do not edit live JSON or the append-only activity log behind a writer's back. Local writes use a writer lock and recovery journal. After an interruption, reopen the project with Plan before copying it. If recovery reports a conflict, stop writers and preserve the directory for inspection. Do not remove the journal or copy lock and temporary files into another project.

`plan export` prints a snapshot with `meta`, `workstreams` (an array), `decisions` and full `activity` (newest first). Entries include `at`, `by`, `ref` and `text`. `plan import snapshot.json` or `plan import -` creates a separate, non-running local project. A recent activity feed is not a full export. Keep backups private. Format version describes the schema, not the edit revision or the MCP version token.

The following individual files are excerpts. For a standalone example, see [Staging the first roadmap](#staging-the-first-roadmap).

## meta.json

```json
{
  "formatVersion": 2,
  "name": "Larder",
  "brief": {
    "who": "Home cooks",
    "problem": "Groceries expire before anyone uses them.",
    "outcome": "See what to eat first.",
    "constraints": "Works offline.",
    "excluded": "Meal planning."
  },
  "capabilities": [
    { "id": "track", "title": "Track groceries", "summary": "Sort pantry items by expiry.", "scope": "in" }
  ],
  "pitch": "A pantry tracker for home cooks: scan what you buy, see what you have, and get told what to use before it goes off.",
  "pillars": [
    { "title": "Works with no signal", "text": "Every screen works offline. Changes sync when the phone is back online." }
  ],
  "milestones": [
    {
      "id": "M1",
      "title": "Track",
      "goal": "Add, edit and use up items on one phone.",
      "exit": ["You add 20 items by hand in under 5 minutes.", "Everything works in airplane mode."]
    }
  ],
  "order": ["DATA", "UI", "OFF", "SYNC"]
}
```

| Field | Notes |
| --- | --- |
| `name` | Required. The project's name as it reads in a sentence. |
| `pitch` | 1 or 2 sentences: what is being built and for whom. |
| `brief` | Editable strings: `who`, `problem`, `outcome`, `constraints`, `excluded`. |
| `capabilities` | Array of `{id, title, summary, scope}`. Stable IDs link tickets to outcomes. Build = `in`, Later = `later`, Cut = `cut`. Discuss via a thread; it is not a scope value. |
| `pillars` | 3 to 5 of `{ title, text }`. |
| `milestones` | At least 1, in the order they are built. `id` is short (`M1`), `title` is 1 or 2 words, `goal` is one sentence, `exit` is 2 to 4 statements someone could test. |
| `order` | The order workstreams show in. A workstream file that is not listed still shows, after the listed ones. |
| `sizes` | Default: S, M, L, XL with standard meanings. Override the wording only if the project needs it. |
| `draft`, `archived` | A new draft is not approved. Archived projects must be restored before editing. |
| `approval`, `running` | Owner review `{approved, at}` is independent of work authorization. Missing `running` means false, even for older approved projects. |
| `concurrency` | Positive integer, default 3. Active work counts against this limit. |
| `threads`, `proposals`, `history` | Managed collections described below. Preserve legacy `notes` and `attention` too. |
| `revision`, `updatedAt` | Store-managed edit counter and timestamp. Never synthesize them in an agent proposal. |

Milestone `exit` contains strings. The matching `exitChecks` array records `{state,note}` at each index, initially untested. `signedAt` records owner sign-off, not the last ticket completion date. Changing exit evidence can invalidate sign-off.

## workstreams/&lt;ID&gt;.json

The file name is the id: 2 to 6 capital letters or digits, starting with a letter.

```json
{
  "id": "DATA",
  "title": "Data and storage",
  "summary": "The item model, local storage, the rules for expiry and the product lookup.",
  "tasks": [
    {
      "id": "DATA-02",
      "capability": "track",
      "title": "Expiry rules",
      "desc": "Sort items by days left. An item with no date sorts last. Pure functions, no storage.",
      "milestone": "M1",
      "size": "S",
      "deps": ["DATA-01"],
      "checks": [
        "Given 10 items with mixed dates, a unit test gets the expected order.",
        "An item with no expiry date never shows as expiring."
      ]
    }
  ]
}
```

| Task field | Notes |
| --- | --- |
| `id` | Required. The workstream's id, a dash and a number: `DATA-02`. Never reuse or renumber an id once the owner has seen it. |
| `title` | Required. A thing that exists when the task is done. |
| `desc` | What it does and where it stops. |
| `capability` | ID of the capability this ticket delivers. Old tickets may not have one. |
| `milestone` | A milestone id. May be unset in a new draft. With milestones present the default is the first. |
| `size` | `S`, `M`, `L` or `XL`. Default `M`. An `XL` task should be split. |
| `deps` | Ids of tasks that must be done first. Default none. No loops, and never a task in a later milestone. |
| `checks` | Statements that prove it is done. Each is a string. The tool turns each into `{ text, state }` and records results on it. |
| `scope` | `in` (default), `later` (parked) or `cut`. |
| `status` | `planned` (default), `doing`, `review`, `done` or `blocked`. A label alone does not prove completion. |
| `agent`, `leaseUntil`, `sessionUrl` | Claim holder, ISO expiration timestamp and optional session link. |
| `notes`, `updated` | Tool-managed notes and last update. |

Workstream fields `approved`, `notes` and `highestDeletedTaskNumber` are written by the tool. Keep the last field when copying a workstream. It reserves deleted task numbers even when the workstream becomes empty.

## decisions.json

An array.

```json
[
  {
    "id": "Q-01",
    "title": "How the app is built",
    "why": "Everything else stands on this. Changing it after M1 means rebuilding every screen.",
    "by": "M1",
    "ws": ["DATA", "UI", "OFF"],
    "options": [
      { "id": "pwa", "label": "An installable web app", "detail": "One codebase for every phone and no app store. Notifications on iPhone need the app added to the home screen." },
      { "id": "native", "label": "A native iPhone app", "detail": "The best camera and notifications. iPhone only, and each release goes through review." }
    ],
    "rec": "pwa",
    "reason": "The pillars are speed and offline use, and a web app delivers both with the least to maintain."
  }
]
```

| Field | Notes |
| --- | --- |
| `id` | Required. `Q-01`, `Q-02`, in the order they are needed. |
| `title` | Required. The choice, in a few words. |
| `why` | What a different answer changes. |
| `by` | The milestone that cannot start without the answer. |
| `ws` | Ids of the workstreams it affects. |
| `options` | 2 to 4 of `{ id, label, detail }`. Short ids. `detail` states what the option costs. Never use the id `other`: the site adds "Something else" itself. |
| `rec` | Required. The id of the option you recommend. |
| `reason` | Why that one, including what it gives up. |
| `answer` | Written by the site: `{ option, text, at }`. `option` is an option id, or `other` when the owner wrote their own. |

## Operations

Below, `plan` stands for `node /path/to/plan/cli.mjs`. Use `plan op '<json>'` for **one** trusted local operation or `plan op -` to read one object from stdin. Each line in an operation block is independent. IDs are examples: read the actual IDs before writing. `actor` identifies the author; most operations also accept `by`. In `decision.add`, `by` is the due milestone, not the author. Use `expectedRevision` when acting on a specific local revision. MCP has closed tool schemas and requires a fresh `version` for each write, not a raw operation.

### Project files and legacy operations

```jsonl
{ "op": "task.add", "ws": "UI", "title": "Search", "desc": "...", "milestone": "M2", "size": "S", "deps": ["UI-01"], "checks": ["..."] }
{ "op": "task.update", "id": "UI-05", "patch": { "title": "...", "desc": "...", "milestone": "M2", "size": "S", "scope": "later", "deps": [], "checks": ["..."] } }
{ "op": "task.delete", "id": "UI-05" }
{ "op": "ws.add", "id": "ADM", "title": "Admin", "summary": "..." }
{ "op": "ws.update", "id": "UI", "patch": { "title": "...", "summary": "...", "approved": true } }
{ "op": "check.set", "id": "UI-05", "index": 0, "state": "pass", "note": "Search test returned the one matching item." }
{ "op": "note.add", "ref": "plan", "text": "..." }
{ "op": "note.resolve", "ref": "UI-01", "index": 0, "reply": "what changed" }
{ "op": "note.delete", "ref": "UI", "index": 0 }
{ "op": "decision.add", "title": "...", "why": "...", "by": "M2", "ws": ["UI"], "options": [{ "id": "a", "label": "...", "detail": "..." }, { "id": "b", "label": "...", "detail": "..." }], "rec": "a", "reason": "..." }
{ "op": "decision.answer", "id": "Q-01", "option": "pwa", "text": "" }
{ "op": "decision.acceptAll" }
{ "op": "plan.update", "name": "Name", "pitch": "Pitch", "pillars": ["Title: detail"] }
{ "op": "plan.archive", "archived": true }
{ "op": "milestone.add", "title": "Launch", "goal": "...", "exit": ["..."] }
{ "op": "milestone.update", "id": "M1", "patch": { "title": "...", "goal": "...", "exit": ["..."] } }
{ "op": "plan.approve", "approved": true }
{ "op": "plan.approveAll" }
{ "op": "attention.raise", "text": "question for the owner", "ref": "UI-01" }
{ "op": "attention.clear", "index": 0 }
{ "op": "log", "text": "...", "ref": "UI-01" }
```

For a legacy note, `ref` is `plan`, a workstream id or a task id. `index` counts from 0 in operations; the CLI commands (`plan check`, `plan resolve`, `plan answered`) count from 1.

When editing checks, identical text can keep its previous result in order unless another change invalidates the work. One result can carry forward only once. Deleting a task removes it from every other task's needs.

### Staging the first roadmap

A fresh roadmap is a snapshot of the proposed work, not a dump of runtime state. This complete example can be piped to `plan roadmap -`. It also shows the `snapshot` argument for `plan_propose_roadmap`; provide the MCP `version` separately.

```json
{
  "meta": {
    "name": "Larder",
    "pitch": "Help home cooks see what to use first.",
    "brief": {"who":"Home cooks","problem":"Food goes to waste.","outcome":"Choose what to eat first.","constraints":"Use a phone.","excluded":"Meal planning."},
    "pillars": [{"title":"Fast entry","text":"Save a grocery with its use-by date in one step."}],
    "capabilities": [
      {"id":"track","title":"Track groceries","summary":"Show food due first.","scope":"in"}
    ],
    "milestones": [
      {"id":"M1","title":"First meal","goal":"Pick the next ingredient.","exit":["Add 2 items and see the one due first at the top."]}
    ]
  },
  "workstreams": [
    {"id":"UI","title":"Pantry","summary":"Add and sort food.","tasks":[
      {"id":"UI-01","title":"Food entry","desc":"Add a food with a use-by date.","capability":"track","milestone":"M1","checks":["A saved date survives a reload."]},
      {"id":"UI-02","title":"Expiry order","desc":"Show earlier dates first.","capability":"track","milestone":"M1","deps":["UI-01"],"checks":["Milk due today appears above eggs due tomorrow."]}
    ]}
  ],
  "decisions": []
}
```

`roadmap.propose` takes `{snapshot}`. Use it only when there are no existing milestones or workstreams. Include a name, pitch, nonempty milestones, workstreams with tickets and optional decisions. Supply plain check strings, not results. Do not include answers, approvals, claims, activity or history. The owner can review the staged roadmap without making it active. `roadmap.install` with `{snapshot}` is the direct owner path for an empty plan, not an agent tool.

### Scope, impact and history

```jsonl
{"op":"capability.add","title":"Find food","summary":"Search the pantry by name."}
{"op":"capability.scope","id":"track","scope":"later"}
{"op":"proposal.create","title":"Shorten the first release","changes":[{"op":"task.update","id":"UI-02","patch":{"scope":"later"}}]}
{"op":"plan.preview","proposalId":"PROPOSAL_ID"}
{"op":"proposal.accept","id":"PROPOSAL_ID"}
{"op":"proposal.reject","id":"PROPOSAL_ID"}
{"op":"plan.preview","title":"Defer sorting","changes":[{"op":"task.update","id":"UI-02","patch":{"scope":"later"}}]}
{"op":"plan.apply","title":"Defer sorting","changes":[{"op":"task.update","id":"UI-02","patch":{"scope":"later"}}]}
{"op":"plan.preview","restoreId":"HISTORY_ID"}
{"op":"history.restore","id":"HISTORY_ID"}
```

- A proposal holds `id`, `title`, `by`, `at` and either `changes` or `snapshot`. It does not put tickets into the live queue. The owner accepts or rejects by ID. Resolved entries record `state` and `resolvedAt`.
- `changes` is an ordered array of 1 to 500 scope operations: `plan.update`, `capability.add/scope`, `ws.add/update`, `milestone.add/update`, `task.add/update/delete` or `decision.add`. No assignments, status changes or approvals. Check IDs against the current project. Parking a capability can also defer dependents. Review the entire impact before applying.
- `plan.preview` simulates without saving. Inspect added, removed or edited tickets, affected milestones and reopened approval. `plan.apply` is the owner's direct batch edit. For an agent, use `proposal.create` instead. After a conflict, read and preview again.
- `meta.history` stores reverse scope changes, newest first: `{id,title,by,at,summary,streams,meta?,decisions?}`. `history.restore` restores the direction **immediately before** the named change, including undoing later scope changes. It preserves discussions and compatible work, not a byte-for-byte copy of the project. Expect review and re-verification. It does not revert source code. Back up the current plan first.

### Approval, execution and delivery

```jsonl
{"op":"plan.publish"}
{"op":"plan.approveAll"}
{"op":"plan.start"}
{"op":"plan.pause"}
{"op":"task.claim","id":"UI-01","agent":"pantry"}
{"op":"task.heartbeat","id":"UI-01","agent":"pantry"}
{"op":"task.release","id":"UI-01","agent":"pantry"}
{"op":"check.set","id":"UI-01","agent":"pantry","index":0,"state":"pass","note":"Reloaded 3 times. The saved date stayed the same."}
{"op":"task.update","id":"UI-01","agent":"pantry","patch":{"status":"done"}}
{"op":"milestone.check","id":"M1","index":0,"state":"pass","note":"Added eggs then milk. Milk due today appeared first."}
{"op":"milestone.signoff","id":"M1"}
```

1. `plan.publish` takes a draft into review. It does not publish files online. `plan.approveAll` keeps existing answers, accepts open recommendations and approves workstreams and the plan together. Approval and decision answers belong to the owner. Substantive scope or decision changes can reopen approval, stop work and invalidate evidence downstream.
2. Only the owner authorizes work with **`plan run`** (operation `plan.start`), not the CLI's `plan start` launcher. The plan must be valid, active, out of draft, approved with all workstreams approved and decisions answered. `plan.pause` clears `meta.running`. Neither action manages external processes.
3. A claim sets `doing` with a 30-minute lease. Use the same `agent` on reports and renew before expiry. `sessionUrl` is optional. Releasing active work returns it to `planned`. Expired claims require a fresh eligibility check. Only in-scope tickets with verified prerequisite chains and available capacity should start.
4. A verified ticket is `done` with at least one check and **all** checks `pass` with nonempty evidence in `note`. Results are `untested`, `pass` or `fail`. A historical `done` without proof cannot unlock work. Report what was actually observed, never copy example evidence.
5. Verify each milestone exit separately. Owner sign-off requires verified in-scope work and evidence for every exit. A changed requirement or failed check can invalidate prior results. Read the current state before continuing.

### Threads

```jsonl
{"op":"thread.add","ref":"UI-01","title":"Food entry","text":"Should a date be optional?","needsOwner":true}
{"op":"thread.reply","id":"THREAD_ID","text":"Allow undated items. Sort them last.","needsOwner":false}
{"op":"thread.ack","id":"THREAD_ID"}
{"op":"thread.resolve","id":"THREAD_ID"}
{"op":"thread.reopen","id":"THREAD_ID"}
```

Start with `ref` set to `plan`, a capability (`track`), milestone (`M1`), workstream (`UI`) or ticket (`UI-01`); use the returned **thread ID**, not the ref, for follow-ups. A thread stores `id`, `ref`, `title`, `messages` (`{text,by,at}`), `needsOwner` and optionally `sessionUrl`, `resolvedAt`, `ackAt` and `ackBy`. Only attach safe HTTP(S) links without credentials. An acknowledgment records receipt, not resolution. A new reply clears acknowledgment. Reopen a resolved thread before replying.

Threads also surface legacy notes, questions and decisions. A discussion about a decision does not replace its structured answer in `decisions.json`. Answer the decision before resolving it. Agents should acknowledge and report the result in the same thread; the owner retains control over decisions and scope.
