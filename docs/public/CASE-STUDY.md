# Case study: orchestrating several AI models without trusting any of them

## The problem

Asking one model gives a fluent answer with no way to see what was checked. Asking a second one gives two opinions and
no method to arbitrate. The goal: ask once, get a documented, traceable answer, at no marginal cost.

## Hypotheses, and what happened to them

| Hypothesis | Status |
|---|---|
| Independent answers plus confrontation expose errors | Mechanism works; benefit **not measured** |
| Code-verified sources are more reliable than model agreement | Excerpt lookup works; calibration **not done** |
| Coordinated research beats a single model | **Not supported** on the only topic tried |
| Subscriptions are enough, no API budget | Held technically; **not a basis for distribution** (ADR-10) |

## What was tried

1. A first proof of concept inside another project (October 2026).
2. A registry protocol: claims, evidence, objections, red team, audit (November).
3. A cross-review by the other vendor's model, which produced numbered findings, then fixes.
4. Usage measurement rebuilt after the first token figure proved wrong.
5. Four bounded modes with a shared engine (early December).
6. A research orchestrator with an evidence registry (11 December).

## Decisions

See [Architecture decision records](DECISIONS.md). The most consequential: code decides, models propose; refuse rather
than fake diversity; unknown is not zero; new features ship disabled.

## Trade-offs observed

| Axis | Observation |
|---|---|
| Cost | Tool-using agents dominate tokens; orchestration prompts were about 5% in the measured run |
| Quality | More sources and visible disagreement; no proven accuracy gain |
| Latency | Minutes, against about half a minute for a single model |
| Reliability | Strict schemas and ceilings cause pauses instead of silent degradation |

## Results actually measured

See [Benchmarks](BENCHMARKS.md): a handful of real runs and one controlled comparison that did not favour orchestration.
The public test suite is offline and simulated.

## What an independent review found

Before release, a review by another vendor's agent reproduced two defects that the existing tests missed: a forbidden
tool event on a last line without a newline went unnoticed, and a corrupted ledger line left the budget open. Both now
have regression tests that failed before the fix. A second pass on the release candidate found three more gaps: the
"offline" suite tried to reach a web server, an unknown cost was reserved at the next agent's bound, and an impossible
date silently left the budget totals. A large passing suite says nothing about the inputs nobody thought of.

## Who did what

DUEL is a personal experimental project led by Duy DANG and developed primarily using AI coding agents, including Anthropic's Claude Code and OpenAI's Codex.

### Human contributions — Project Lead & Maintainer

- Defined the product vision, objectives and operational constraints.
- Prioritized features and commissioned development tasks.
- Set requirements for AI governance, cost control and operational safety.
- Organized independent cross-reviews between AI coding agents.
- Coordinated defect remediation and release readiness reviews.
- Made decisions regarding project scope, licensing and publication.

### AI coding agent contributions

- Technical architecture proposals and implementation.
- Code generation and automated testing.
- Technical documentation.
- Security and quality reviews.
- Defect identification and remediation.

The project lead does not claim to have personally written the source code. DUEL also serves as an experiment in human-led, AI-assisted software delivery, with explicit human decision-making and independent technical review gates.

## What I would do differently

Run the cheapest real validation before building the next layer. Four modes exist with no real run, while the oldest
protocols are the only ones exercised.
