# Contributing to Plan

Start with the [demo](README.md) and a small, observable problem. Use a disposable project. Do not include private plans, paths, tokens, agent session links or unredacted exports in an issue or pull request. Report security problems [privately](SECURITY.md).

## Run the checks

Use Node.js 22 or newer, npm and Chrome or chrome-headless-shell. The local app runs from source. Development tests also exercise the optional hosted adapter, so install its locked dependencies from this checkout:

```sh
npm ci
npm run check
```

`npm test` runs Node tests. `npm run site:test` runs the browser suite. Check that Chrome actually ran: a skipped browser suite is **not** a pass. If detection fails, set `PLAN_CHROME` to the absolute executable path. Set `SHOTS` to a scratch directory to inspect the browser captures. For performance work, run `npm run bench` and describe your environment and workload.

## Change one behavior at a time

- Reproduce the issue in a test before fixing it. Use a temporary `PLAN_HOME` **before** importing `lib/projects.mjs` and a temporary copy of `example/`. Never edit the bundled example or a real project during tests. Use the in-memory hosted fixture, not live credentials.
- Preserve the local, dependency-free CLI and stdio path. Keep hosted SDK imports out of local startup. Route changes through the shared store rather than writing plan files from the UI or a client.
- Keep old plans readable. If you change the format or an operation, update [the reference](reference/format.md) and test both an older plan and a new draft. Check invalid input, racing changes and recovery as well as success. Prove that previews, rejected proposals and failed writes leave active scope intact.
- Test the same authorization and evidence rules in the site, CLI and MCP where applicable. Keep owner actions out of agent tools. Do not give a client a generic operation passthrough.
- For interface work, check the result at phone and desktop widths, in light and dark themes, with keyboard navigation. Show the outcome, the next action and any blocker before technical detail. Use existing components and design tokens.

Describe the behavior before and after, note migration or privacy implications, and include commands run, results and anything not tested. For visual changes include redacted captures. CI checks changes only; it does not publish a package or deploy the app.
