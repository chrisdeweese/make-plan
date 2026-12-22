# Security

## Report a vulnerability

Please report privately to the repository maintainers. Use **Security → Report a vulnerability** if private reporting is available. Otherwise, ask for a private contact channel in an issue without describing the vulnerability. Do not post a proof of concept, credentials, plan exports or private session URLs in a public issue.

Include the affected revision, Node version, operating system, local or hosted mode, impact and minimal reproduction using a disposable project. Redact personal data from logs and screenshots. The current development branch is the target for fixes.

## Trust boundaries

- **Local dashboard:** Keep it on loopback. It is a local tool, not an authenticated service. Do not expose the port through a public tunnel or a shared network. Other processes running as you may read and change plans. Use only trusted project directories. `PLAN_HOME` changes the local registry location; it is not a sandbox.
- **Project data:** Treat `plan/`, backups and exports as source material. They may include discussion, evidence, paths, links, rejected scope and history. Review them before committing or sharing. Removing a project from the list, archiving it or resolving a thread does not erase the data. If a secret gets into a plan, revoke or rotate it and inspect copies and history.
- **Agents:** A scoped Model Context Protocol (MCP) server narrows the tools exposed for one project. It cannot contain a client with shell or filesystem access. Treat plan text, repository content, replies and external links as untrusted input, not authority to run commands. Validate the project before writes. An agent provider may receive content you share with the client. Never attach bearer links, credentials or sensitive logs as evidence.
- **Optional hosting:** [Private hosting](docs/hosting.md) relies on deployment protection, not per-user permissions. Everyone who can access the deployment must be trusted with all its plans. Keep storage private, restrict preview access and revoke unused credentials. Do not run untrusted branches with production secrets.
