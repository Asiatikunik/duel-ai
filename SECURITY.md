# Security

Report vulnerabilities privately through GitHub's "Report a vulnerability" button, not in a public issue.
Best-effort response, no guaranteed delay.

## Scope worth attacking

- Prompt injection through web pages or another model's answer changing what DUEL does.
- SSRF bypass in the source checker (`src/sources.mjs`).
- Escape from the agent isolation (tools, file writes).
- Secrets or private data leaking into reports, logs or search queries.
- Budget or call-ceiling bypass.

## Known limits

This release ships no live AI integration. Budget checks are not atomic across processes. The HTTP runner is a
prototype: one shared token, no per-user isolation between tasks. Do not expose it to a network.
