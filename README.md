# DUEL

A local orchestrator where several AI models answer, challenge and check each other, and **deterministic code decides**:
call ceilings, schemas, anonymisation, ranking, source checks, budgets and resumption are never delegated to a model.

> **v0.1.0-alpha — experimental prototype.** This release runs **in simulation only**: it ships no live AI integration.
> And no measurement so far shows that orchestration gives better answers than a single model.

## Try it

Node.js 22 or later. No `npm install`, no account, no API key, no network.

```bash
npm test               # offline test suite: fails if a test tries to leave the machine
npm run demo           # simulated participants: cross-critique, ranking, arbitration
npm run demo:research  # research orchestrator on a fictitious corpus
```

The models are fakes: the demo shows the machinery and its artefacts, **not answer quality**.
Details: [Getting started](docs/public/GETTING-STARTED.md).

## What is simulated, what ran for real, what is future

| | State |
|---|---|
| Engine, modes, research orchestrator, ranking, budgets, resume | **in this release**, exercised with simulated models |
| `quick` / `standard` protocols, one research benchmark | **ran for real** during private development, with integrations **not shipped here** |
| `simple`, `verif`, `normal`, `complexe` modes | **never run with real models** |
| Bring-your-own-key provider adapters | **future** ([ADR-11](docs/public/DECISIONS.md)) |

Full table: [Feature status](docs/public/FEATURE-STATUS.md).

## The measurement that matters

On the one controlled comparison (a single easy public topic), coordinated research found the same 5 reference facts as
one model, for about 9.5 times the tokens and 18 times the time. [Method and limits](docs/public/BENCHMARKS.md).

## Orchestration modes

| Mode | Idea | Nominal calls |
|---|---|---|
| `simple` | two independent answers, then a synthesis | 3 |
| `verif` | one participant researches a claim, another challenges it | 2 |
| `normal` | adds an independent third research participant | 4 |
| `complexe` | anonymised cross-critique, ranking, arbitration | 7 |
| `quick` / `standard` / `deep` | claim registry, source verification, red team | ≤ 6 / 12 / 20 |
| research (off by default) | coordinator, missions, evidence registry | bounded by profile |

`verif` and `complexe` are the French identifiers for *verify* and *complex*. See [Orchestration](docs/public/ORCHESTRATION.md).

## Architecture

```mermaid
flowchart LR
  U[User] --> CLI[CLI]
  CLI --> ENG[Engine: bounded calls, schema checks, resume]
  ENG --> BUD[Budget check before every call]
  ENG --> AD{Adapter interface}
  AD --> SIM[Simulated models]
  AD --> REL[Manual copy/paste relay]
  AD -.-> LIVE[Live providers: not shipped]
  ENG --> LOG[(Append-only journal and usage ledger)]
  ENG --> REP[Report and JSON artefacts, built by code]
```

## Documentation

[Architecture](docs/public/ARCHITECTURE.md) · [Decisions](docs/public/DECISIONS.md) ·
[Cost, safety and provider terms](docs/public/GOVERNANCE-FINOPS.md) · [Roadmap](docs/public/ROADMAP.md) ·
[Case study](docs/public/CASE-STUDY.md) · [Changelog](CHANGELOG.md)

CLI messages, prompts and code comments are largely in French.

## Origin and acknowledgments

The concept of [LLM Council](https://github.com/karpathy/llm-council) by Andrej Karpathy was an initial inspiration. DUEL
was then developed around its own goals and constraints, and some LLM Council features were later studied to complete it.
DUEL is not a fork of LLM Council. No code was copied
([details](docs/public/GOVERNANCE-FINOPS.md#third-party-components)).

## Contributing, security, license

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [Apache License 2.0](LICENSE), see [NOTICE](NOTICE).

Not affiliated with or endorsed by Anthropic, OpenAI or Perplexity.
