# Feature status (v0.1.0-alpha)

## In this release: exercised with simulated models

| Feature | Note |
|---|---|
| Engine: ceilings, retries, schema checks, resume, journal | offline tests |
| `quick`, `standard`, `deep` protocols | offline tests |
| `simple`, `verif`, `normal`, `complexe` modes | offline tests |
| Research orchestrator | offline tests; disabled by default |
| Source checker (SSRF protection, excerpt lookup) | offline tests with injected network |
| Budget and usage ledger | offline tests; no paid call was ever made |
| Manual copy/paste relay | offline tests |
| HTTP runner and Telegram bridge | prototypes; never exposed, no real token |

## Ran for real during private development (integrations not shipped)

| What | Evidence |
|---|---|
| `standard` protocol | runs on 25 November 2026 |
| `quick` protocol | one run on 2 December 2026 |
| Isolation checks of one coding CLI | two canary calls, one prompt each, one version |
| Research orchestrator | one public topic, 11 December 2026 |

The raw logs are not published (session identifiers and third-party web content), so **you cannot re-verify these
figures from this repository**. They showed that the mechanisms worked, not that answers were better.

## Never run with real models

The four `simple` … `complexe` modes. The 24-question comparative bench.

## Future

- Bring-your-own-key provider adapters (ADR-11).
- Budget reservations that are atomic across processes.
- Human-judged multi-topic benchmark.

## Known limitations

- Budget checks are atomic within one process, **not across concurrent processes**.
- A call interrupted before it is recorded is not counted; a provider may bill more than the declared per-call bound.
- Anonymisation is a lexical filter; writing style can still reveal the author.
- The arbiter and synthesiser is also a participant by default, so self-preference is reduced, not removed.
- Research: rewritten copies of one news wire can count as independent sources; source type is declared by the model.
- The 0–100 solidity indices are rule-based and **not calibrated**; they are not probabilities.
- No graphical interface. PDF and JavaScript-rendered pages are not read.
