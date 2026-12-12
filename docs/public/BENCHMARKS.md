# Measurements and benchmarks

The real figures below come from private development runs with integrations **not shipped in this release** (ADR-10).

**Bottom line: there is no evidence yet that DUEL answers better than a single good model.** The measurements below
mostly show what orchestration costs.

## Research orchestrator against simpler setups (11 December 2026)

One public topic (the origin of Git), five reference facts.

| | A: one model | B: two models, independent | C: coordinated research |
|---|---|---|---|
| Reference facts proven | 5/5 | 5/5 | 5/5 |
| Claims | 6 | 12 | 31 |
| Sources / independent origins | 2 / 2 | 6 / 4 | 22 / 9 |
| Calls | 1 | 2 | 10 |
| New tokens observed | 59,650 | 151,095 | 568,617 |
| Duration | 33 s | 60 s | 598 s |

C gave **no better accuracy** for about 9.5 times the tokens and 18 times the time. It brought more sources and a
cross-review, and also two **false contradictions** declared by the reviewer (the prompt was then tightened; effect not
measured). C stopped on its wave limit and is marked partial. The topic is easy and probably known to the models.

A first series was discarded for B and C: a relative path made every call to one provider fail (bug since fixed).
It consumed 11 further calls.

Method: same measuring code for all three (`bench/recherche.mjs`). "Stated" means all patterns of a fact appear in one
claim; "proven" means that claim also has a quoted excerpt found on the page. Models observed: `claude-opus-5-5` and
`gpt-6.1-sol`, on subscriptions.

## Protocol runs

| Run | Calls | Wall time | Input tokens | Output | Web searches |
|---|---|---|---|---|---|
| `standard`, golf ball flight question, 25 Nov | 9 | ~538 s | 1,107,032 total, of which 343,021 new | 68,599 | 19 |
| `quick`, same question, 2 Dec | 5 | 421 s | 231,384 new | 35,049 | 18 |

One run each, different protocols: not comparable as a controlled experiment. In the `standard` run the
orchestrator's own prompts were only about 5% of input; the rest was context re-read on each tool turn.

The 2 December ranking had **each model ranking itself first**, a tie that carries no information with two participants.

## A measurement error we corrected

An early figure of 919,627 tokens was wrong twice: 72% were cache reads, and it omitted about 187,000 tokens used by
an auxiliary model. The measurement code now separates new, cache-read and cache-write tokens, and keeps unknown
values as `null`.

## The bench that has not been run

`bench/` holds 24 frozen questions in 6 categories, a weighted grid, and rules to avoid favouring DUEL: a same-budget
single-model baseline, blind judging by a model of another family or a human, 20% human re-check, and quality always
reported with cost and latency. Only the simulated runner has been executed; it produces no quality score.

In this release only the simulated runner exists.

```bash
node bench/cli.mjs --simulate
```

Before a real run: at least three repetitions per question and an independent judge. Its power would still be low.
