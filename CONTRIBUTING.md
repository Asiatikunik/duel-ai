# Contributing

The project is experimental and maintained on a best-effort basis. Please open an issue before a large change.

## Rules

- `npm test` must pass. Tests never call a model. `tests/garde-reseau.mjs` makes a test process fail when Node code tries
  to reach another machine (loopback stays allowed). It is a safety net, not an operating-system sandbox.
- No new runtime dependency without a written reason.
- Model output and web content are untrusted: keep control flow in code.
- New capabilities are disabled by default and state what has and has not been validated.
- Never commit runs, raw agent streams, credentials or personal data.
- Real-model results must give the date, models, number of runs and limits.

## Before pushing

```bash
npm test
node outils/audit-historique.mjs     # secrets and personal data, across all history
```

The audit prints categories and locations, never values.

## Adding a provider

Read ADR-10 and ADR-11 first: a live adapter needs a user-supplied API key, the URL and date of the terms checked, and
budget enforcement. Write it in `src/adapters/`, register it in `index.mjs`, keep it disabled, test it with a fake.

## Licensing of contributions

Contributions are accepted under the Apache License 2.0 (section 5 of the license). Only submit work you have the right
to license.
