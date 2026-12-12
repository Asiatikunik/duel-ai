# Orchestration modes

No mode contains an open-ended debate loop. Every mode has a nominal call count and a hard ceiling that counts
attempts, retries included.

```mermaid
flowchart TD
  subgraph simple
    a1[Model A] --> s1[Synthesis]
    b1[Model B] --> s1
  end
  subgraph verif
    a2[Researcher: atomic claims and sources] --> b2[Challenger: verdict per claim] --> r2[Report built by code]
  end
  subgraph normal
    a3[A] --> s3[Synthesis]
    b3[B] --> s3
    c3[Independent researcher] --> s3
  end
  subgraph complexe
    r1[3 independent answers] --> r4[3 anonymised critiques and scores] --> rk[Ranking computed by code] --> ar[Arbitration]
  end
```

| Mode | Use it for | Calls (nominal / ceiling) |
|---|---|---|
| `simple` | two perspectives on an open question | 3 / 5 |
| `verif` | checking one factual claim | 2 / 3 |
| `normal` | a wider view with independent documentation | 4 / 6 |
| `complexe` | a decision that deserves cross-examination | 7 / 9 |
| `quick` | factual question with claim-level traceability | ≤ 6 successful calls |
| `standard` | same, plus reconstruction, red team and fidelity audit | ≤ 12 |
| `deep` | a second confrontation cycle | ≤ 20 |

## Design choices worth knowing

- **A third model is never faked.** If no independent research model is available, `normal` and `complexe` refuse;
  `--degrade` runs them with a visible label. The same model is never substituted silently.
- **Anonymised ranking.** Participants do not score themselves; names are masked and order is shuffled per recipient.
- **A ranking is an opinion, not evidence.** It is shown with its spread and handed to the arbiter as a heuristic.
- **Disagreement is kept.** Unresolved points and limits are mandatory sections of the output.
- **Verification is measured.** If a model was asked to search and no search was counted, the report says so.
