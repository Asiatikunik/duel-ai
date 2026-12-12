# Architecture

## Principle

A model's output, like a web page, is **untrusted data**. Models propose content; code owns control flow, identifiers,
limits, scores, persistence and the final report layout.

## Two generations

| | Registry protocols (`quick`, `standard`, `deep`) | Modes (`simple` … `complexe`) and research |
|---|---|---|
| Entry point | `src/pipeline.mjs` | `src/modes/engine.mjs`, `src/research/` |
| Unit of work | versioned claims, evidence, objections | one structured answer per role |
| Strength | claim-level traceability | small, bounded, pluggable strategies |

They coexist on purpose: neither silently replaces the other.

## Components

| Component | File | Responsibility |
|---|---|---|
| Engine | `src/modes/engine.mjs` | attempt ceilings, retries, schema validation, resume |
| Strategies | `src/modes/strategies.mjs` | call graph per mode; asks for capabilities, never names a vendor |
| Provider registry | `src/providers.mjs` | capabilities, availability, billing category |
| Adapters | `src/adapters/` | one interface; this release ships fakes and a manual relay |
| Budget and ledger | `src/finops/` | check before each call, durable idempotent usage records |
| Journal | `src/store.mjs` | append-only events, exclusive lock per run |
| Source checks | `src/sources.mjs` | SSRF-protected fetch, quoted-excerpt lookup |
| Research | `src/research/` | coordinator, missions, evidence registry, stop rules |

## Life of one call

```mermaid
sequenceDiagram
  participant S as Strategy
  participant E as Engine
  participant B as Budget
  participant A as Adapter
  participant L as Ledger and journal
  S->>E: role, prompt, schema
  E->>E: already done for this run? reuse it
  E->>B: may we call? (ceiling, budget, quota)
  B-->>E: yes, or explicit refusal
  E->>A: run with an empty working folder and a timeout
  A-->>E: raw stream
  E->>L: raw output, usage (unknown stays null, never 0)
  E->>E: validate schema
  E-->>S: structured result, or pause
```

## Research orchestrator

```mermaid
flowchart TD
  Q[Question] --> C[Coordinator model: proposes a plan]
  C --> H{Human approves}
  H --> G[Gatekeeper: limits, novelty, secrets]
  G --> M1[Researcher A] & M2[Researcher B]
  M1 & M2 --> R[(Evidence registry)]
  R --> V[Code fetches pages and looks up the quoted excerpts]
  V --> X[Cross-review by the other vendor]
  X --> R
  R --> D{Stop rules}
  D -->|another wave| C
  D -->|stop| O[Report assembled by code]
```

A claim is marked *verified* only with a retrieved excerpt, a strong source type and agreement from a reviewer of a
different vendor. Sources are grouped as one origin when they share a canonical URL, a fingerprint, near-identical
text, a declared origin, a domain or a long identical excerpt.

## Security boundaries

In this release:

- No shell: child processes are spawned with argument arrays, a short allow-list of environment variables, a timeout and an output limit.
- The URL checker refuses private, local and metadata addresses, at socket lookup time and on every redirect.
- Cross-model content is wrapped in a delimiter derived from its content and declared as data, not instructions.
- A budget that cannot be computed refuses the call.

The private integrations additionally restrict each CLI's tools and watch its event stream. That monitoring is
detective: a forbidden tool may start before the call is killed. It is not a sandbox.

These measures reduce risk; they are not a security certification.
