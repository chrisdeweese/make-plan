# Optional private hosting

Skip this for [local use](../README.md). This adapter stores projects in private Vercel Blob storage. It is for a trusted group, **not a public multi-tenant service**. It has no application accounts or per-project access controls.

## Set up a private deployment

1. Use a dedicated Vercel project with the repository's `vercel.json`, `public/` and `api/`. The hosted adapter requires the locked dependencies (`npm ci`).
2. Before putting any data in it, require Vercel Authentication for **all deployments**, including production and previews. If your account cannot protect every deployment, stay local. Confirm with a signed-out browser that both the dashboard and API require authentication. A `noindex` header is not access control.
3. Connect a dedicated **private** Blob store using OIDC and `BLOB_STORE_ID`. Keep production and preview credentials separate. The adapter uses separate production and preview namespaces, not a separate security boundary for each preview. Do not run untrusted preview code with sensitive storage access.
4. Check creation, editing and export with a throwaway plan before importing real work. Protect credentials and backup files outside the repository.

## Connect a client

Use a Vercel CLI available to the bridge and sign in with `vercel login` for the protected deployment. Use your own HTTPS `*.vercel.app` origin, not a dashboard path. Run these examples from the project root, setting `PLAN` to the absolute path of the Plan checkout. If the project already exists on the dashboard, skip import and use its ID instead.

```sh
PLAN=/absolute/path/to/plan
ORIGIN=https://your-deployment.vercel.app
node "$PLAN/cli.mjs" validate
# Optional, one-time upload of this project's plan/ and activity. Prints a new project ID.
node "$PLAN/mcp.mjs" import ./plan "$ORIGIN"
```

Choose **one** of the following with the actual project ID:

```sh
node "$PLAN/mcp.mjs" install codex PROJECT_ID "$ORIGIN"
node "$PLAN/mcp.mjs" install claude PROJECT_ID "$ORIGIN"
# For any other stdio client, configure this as its server command:
node "$PLAN/mcp.mjs" serve PROJECT_ID "$ORIGIN"
```

Restart the client and call `plan_read` to verify the project. Registration exposes one project to that server. It does not limit the powers of a process holding deployment credentials. The bridge can use `vercel curl`, which may create an automation bypass, or a provisioned `VERCEL_AUTOMATION_BYPASS_SECRET`. Never paste a secret into instructions, shared configuration or plan files. Revoke unused access under Deployment Protection.

## Data and recovery

- Import creates a new project. There is no background sync with local files. Choose a single source of truth and point every agent at it. Do not keep reporting to the local copy after switching to hosted mode.
- Writes validate a private copy and conditionally publish a snapshot through the catalog. On HTTP 409, read again, compare changes and revise the proposal. A timeout is not proof of failure. Check first to avoid duplicates.
- Older activity can move into separate immutable segments. The core snapshot (including scope history, proposals and recent activity) still has a 3 MB limit. Keep segments with the versions that reference them. Deployment request and response limits may also constrain large transfers. An overview or recent activity response is not a backup. Keep full exports before large changes and verify any recovery in a separate project. Archiving hides data; it does not delete it or guarantee retention of older snapshots.
