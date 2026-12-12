# Getting started

## Requirements

- Node.js 22 or later. No `npm install`: there are no dependencies.
- Git (run metadata records the commit).

## Offline demo

```bash
npm test
npm run demo             # "complexe" mode, degraded: no independent third model
npm run demo:research    # research orchestrator on a fictitious corpus
```

`npm run demo` prints the path of the report. Next to it, `artefacts/` holds the anonymisation map, critiques,
scores, Borda and weighted rankings, contradictions, the arbitration trace and usage figures.

Two things to expect:

- The report is marked **SIMULATION** and its text is placeholder output from fake models.
- It is also marked **degraded**: `normal` and `complexe` refuse to run without a third model that is independent of
  the first two. `--degrade` runs them anyway and labels the result. This refusal is intentional.

Other modes:

```bash
node duel.mjs ask --mode=simple --question="Is a binary search tree always balanced?" --simulate
node duel.mjs ask --mode=verif  --question="The Eiffel Tower is 330 metres tall." --simulate
```

Runs go to `runs/<id>/` (git-ignored). Set `DUEL_RUNS` and `DUEL_FINOPS_DIR` to **absolute** paths to move them.

## Without `--simulate`

This release ships no live integration. Model agents report themselves unavailable, and nothing is spawned or sent.
The research feature is also disabled by default (`v4.recherche.enabled` in `config.json`).

## Optional accounting module

Two tests exercise an external usage-accounting module that is not part of this repository; they are skipped without it.
