# AI Evaluation

This document is generated deterministically from `services/ai-service/eval/results/*.json` by `npm run ai:eval:report`.

## Evidence Levels

- **`recorded_replay`**: Deterministic CI replay using `FakeProvider` with scripted/recorded sequences. Verifies the investigation loop, citation resolver, repair retry, and scorer machinery only; **says nothing about real model quality**.
- **`live`**: Opt-in local evaluation against a real model (`AI_LIVE_EVAL=1` and `--yes`, using `openai_compatible` or optional `anthropic`). Live evaluation runs locally only; there is no paid-key CI workflow.
- **`not measured`**: Any dimension without a measurement (e.g., live model scores before a live run, or cost without `eval/prices.json`).

## Recorded Replay Results (`recorded_replay`)

### Replay (recorded-replay-fake)

- **Evidence level:** `recorded_replay`
- **Model:** `recorded-replay-fake`
- **Prompt version:** `v1`
- **Case set version:** `1.0.0`
- **Timestamp:** `2026-04-01T10:00:00Z`
- **Cost (USD):** `not computed`
- **Note:** Recorded replay with FakeProvider (synthetic_scripted). Tests investigation loop, citation resolver, and scorer machinery only; says nothing about real model quality.

| Category | Cases | Explanation | Citation (pre) | Citation (post) | Evidence cov. | Unsupported rate | Tool P / R | Refusal | Provider errors | Tokens (in/out) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ambiguous_pair | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| amount_mismatch | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| candidate_suggestion | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| duplicate | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| fee_difference | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| late_settlement | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| missing_bank_credit | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| missing_in_gateway | 3 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 1500 / 555 |
| prompt_injection | 6 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 3000 / 1110 |
| **overall** | 30 | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% / 100.0% | 100.0% | 0 | 15000 / 5550 |

## Live Evaluation Results (`live`)

No live evaluation has been run yet.

| Dimension | Evidence level | Status |
| --- | --- | --- |
| Live Anthropic model quality | `not measured` | No live evaluation has been run yet. |

