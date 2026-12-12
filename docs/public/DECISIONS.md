# Architecture decision records

Short records of decisions visible in the code. Status "accepted" means in force; "proposed" awaits an independent review.

## ADR-01 — Deterministic orchestrator, models as workers (accepted)
**Context.** An LLM-driven controller can loop, spend without limit or obey injected text.
**Decision.** Code owns the call graph, ceilings, identifiers, scores and report.
**Alternatives.** Agent framework with a model as planner; free-form multi-agent chat.
**Consequence.** Predictable and testable; less adaptive.

## ADR-02 — Drive official CLIs on the user's subscription, no API key (private use only; see ADR-10)
**Context.** The project requires zero marginal spend.
**Decision.** Spawn the unmodified CLIs; strip API keys from their environment.
**Alternatives.** Provider APIs; a multi-model gateway.
**Consequence.** No invoice, but dependence on CLI flags, quotas and provider terms that may change.
API-key authentication should be offered as an option.

## ADR-03 — No dependencies, files as the database (accepted)
**Decision.** Node standard library only; append-only JSON lines per run.
**Alternatives.** SQLite, an orchestration framework.
**Consequence.** Easy to audit and reproduce. Cross-process budget atomicity is missing; the unmerged hardening branch
answers it with the built-in SQLite module.

## ADR-04 — Anonymise, exclude self-scores, rank in code (accepted)
**Decision.** Masked and shuffled contributions; weighted mean compared with Borda count.
**Alternatives.** Let a judge model rank; majority vote.
**Consequence.** Less self-preference, not none: style leaks and the arbiter is also a participant.

## ADR-05 — Refuse rather than silently substitute a missing model (accepted)
**Decision.** `normal` and `complexe` require an independent third model, or an explicit `--degrade`.
**Consequence.** More refusals; no false sense of diversity.

## ADR-06 — Agreement is not evidence (accepted)
**Decision.** An unsourced claim is capped even if every model agrees; excerpts are looked up by code.
**Alternatives.** Confidence voting; trusting declared model confidence.
**Consequence.** Scores are conservative and uncalibrated.

## ADR-07 — Bounded work, no automatic debate loops (accepted)
**Decision.** Fixed step count, two ceilings (successful calls and attempts), pause and resume on quota.
**Consequence.** Cost is bounded in advance; some runs end partial.

## ADR-08 — Unknown usage is `null`, never zero (accepted)
**Context.** Providers report tokens and costs differently.
**Decision.** Keep unknowns explicit; indicative cost is never presented as an invoice.

## ADR-09 — Research: the model proposes missions, code decides (proposed)
**Decision.** A gatekeeper checks limits, novelty and secrets before any mission; a human approves the plan.
**Alternative.** Autonomous agent spawning sub-agents.
**Consequence.** Useful proposals can be rejected. Disabled by default.

## ADR-10 — The public release ships no live AI integration (accepted)
**Context.** The development version spawns official CLIs on a personal subscription and strips API keys from their
environment (ADR-02). Provider pages do not establish that distributing this is allowed (see
[provider terms](GOVERNANCE-FINOPS.md#provider-terms)). The local-model adapter was never run for quality, and the
Perplexity adapters were never called.
**Decision.** Exclude all of them. Unavailable agents fail closed, without spawning or connecting.
**Alternatives.** Ship with a warning, moving the risk to users; ship disabled by configuration, one flag away.
**Consequence.** Anyone can reproduce the demo, nobody can get a real answer. Real-run figures are not reproducible.

## ADR-11 — Bring your own key for future live adapters (proposed, not implemented)
**Context.** Both vendors point developers and automation to API keys.
**Decision.** A future live adapter uses a key the user supplies through an environment variable, billed to the user.
DUEL never stores it, logs it or proxies it, and never offers a subscription login.
- The key is passed only to the adapter of its own provider, never to other child processes.
- A keyed agent is `api_payant`: the existing budget rules apply (configured budget and per-call bound, or refusal).
- Each adapter ships disabled, with the date and URL of the terms it was checked against.
- Binaries stay unmodified and their authentication methods are not restricted.
**Alternatives.** Keep subscription CLIs (not established); implement OpenAI's plan-usage sign-in (would make DUEL
handle OAuth tokens); a hosted gateway (DUEL would intermediate usage).
**Consequence.** Running for real will cost money. No refactoring is done until an adapter is actually written.

## ADR-12 — Apache License 2.0 (accepted)
**Context.** Reuse should be easy, with an explicit patent grant.
**Alternatives.** MIT (no patent grant); AGPL-3.0 (discourages reuse).
**Consequence.** NOTICE names Duy DANG as copyright holder, to the extent that rights can be licensed.
