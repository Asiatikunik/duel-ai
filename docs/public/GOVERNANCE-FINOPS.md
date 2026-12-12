# Governance and FinOps

## Spending rules enforced by code

- A paid API agent is refused unless a daily or monthly budget **and** a per-call upper bound are configured.
- A paid agent is never selected automatically; it must be allowed or named.
- An unreadable, truncated or inconsistent ledger refuses paid and quota-limited calls until a human repairs or
  archives `finops/mesures.jsonl`. A missing file counts as no spending yet.
- A real measurement must carry a full UTC timestamp with a possible calendar date; otherwise the ledger counts as
  inconsistent.
- A paid call whose final cost is unknown stays counted at the bound in force for **that** attempt. If an older entry
  has no recorded bound, paid calls are refused for the period it falls in (day, month).
- A budget or bound that is not a non-negative number refuses the call.
- Every mode has an attempt ceiling; retries count.
- A provider quota refusal pauses the run; resuming never repeats a completed step.

Limits: the check is not atomic across processes; a call interrupted before being recorded is not counted; a local
bound does not cap the provider's invoice; a measurement dated in the future with a valid timestamp is not counted
in today's totals.
Subscription use has no marginal price here but consumes finite quotas; it is not converted into money.

## Human checkpoints

- Registry protocols and research: the brief or plan is shown, approved and frozen with a SHA-256 fingerprint.
- The one-step commands (`ask`, `recherche`) refuse to start without `--reel` (real) or `--simulate`.
- Simulation and real calls are never mixed within one run.
- New capabilities ship disabled.

## Review practice

Cross-reviews between AI vendors and adversarial reviews by sub-agents were used; findings were fixed with tests where
possible. A review by a model of the same vendor as the author is recorded as **not independent**.

## Provider terms

Read on 12 December 2026 on official pages. This is not legal advice, and terms change.

How the private integrations work: they spawn the official, unmodified `claude -p` and `codex exec` binaries, which
use the login already set up by the user. DUEL offers no login and never reads, stores or forwards a credential. It
does remove API-key variables from the child environment, so that the CLIs use the subscription.

- **Anthropic** ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). An end user may sign in
  to the unmodified binary with their own subscription. Developers building products should use API keys, may not route
  requests through plan credentials for users, and products running Claude Code may not restrict its built-in
  authentication methods. The page does not say how an open-source local orchestrator is classified.
- **OpenAI** ([authentication](https://learn.chatgpt.com/docs/auth?surface=cli)). API keys are recommended for
  programmatic workflows. A separate
  [open-source program](https://developers.openai.com/siwc/token-sharing-open-source) lets apps request ChatGPT plan
  usage through their own OAuth sign-in; it does not address tools that spawn `codex exec` with an existing login.
  The [terms for individuals](https://openai.com/policies/row-terms-of-use/) restrict programmatic extraction of output.

Because compliance of a distributed subscription-based integration is **not established**, none is shipped (ADR-10).

## Third-party components

DUEL has no dependencies and ships no third-party code, apart from the text of the Apache License. To run it you need
Node.js and Git, under their own licenses.

The concept of [LLM Council](https://github.com/karpathy/llm-council) by Andrej Karpathy was an initial inspiration. DUEL
was then developed around its own goals and constraints, and some LLM Council features were later studied to complete it.
DUEL is not a fork of LLM Council. The LLM Council repository declared no license when checked on 3 December
and again on 12 December 2026 (commit `92e1fccb1bdcf1bab7221aa9ed90f9dc72529131`). No code was copied; the protocol is
re-implemented independently in DUEL and in the bench.
