# Working on Plan

This file is for agents changing Plan itself. To plan another project, follow [SKILL.md](SKILL.md). Read [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md) before making changes. Do not assume any particular checkout location, installed skill, global CLI, account or deployment.

- Keep `node cli.mjs demo` and local stdio MCP usable with Node 22+ alone. Isolate hosted dependencies and private configuration. Never add a real project, token or private URL to fixtures or documentation.
- Treat `lib/store.mjs` as the shared operation boundary for local files and hosted snapshots. Use shared execution rules. Test a new operation and document its fields in [reference/format.md](reference/format.md). Keep reads compatible with terse and older JSON. Validate raw input before trusting normalized defaults.
- Do not conflate accepting scope, approving a plan, authorizing work or signing off a milestone. Agent proposals must not change active scope. Verify dependency chains, evidence and leases at the write boundary, not only in the UI.
- Keep Now, Plan and Threads focused on owner decisions. Use the bundled design tokens and components. Prefer sentence case, specific outcomes and errors with a next step. Keep secondary controls out of the primary path.
- Use temporary copies of `example/` and point `PLAN_HOME` at a temporary directory before importing the registry. Never exercise a test against real projects, hosted services or client registrations.
- Run `npm ci` for development dependencies, then `npm run check` with Chrome present. Confirm the browser suite ran and inspect narrow and wide screens after UI changes. Report failures and skipped coverage explicitly.
