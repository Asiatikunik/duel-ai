# Changelog

## v0.1.0-alpha (not yet released)

First public snapshot of an experimental prototype.

### Included

- Orchestration engine, modes and research orchestrator, **runnable in simulation only**.
- Offline test suite and demos; no dependencies.

### Not included

- Live AI integrations (Claude Code, Codex, Perplexity, local Ollama/SearXNG). See ADR-10.

### Fixed before release (found by an independent review)

- A forbidden tool event on a final line without a newline was not detected by stream monitoring.
- A corrupted usage ledger line was silently ignored, leaving the budget open. Budget checks now refuse the call.
- The offline test suite attempted outbound web requests. Fixtures are fixed and a network guard fails the suite.
- An unknown cost was reserved at the next agent's bound. Each attempt now keeps its own bound.
- An impossible or incomplete timestamp dropped a measurement out of budgets and quotas. Calls are now refused.

### Known limits

See [Feature status](docs/public/FEATURE-STATUS.md). No result shows that orchestration beats a single model.
