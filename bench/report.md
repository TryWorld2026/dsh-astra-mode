# Astra Mode benchmark report

- Generated: 2026-12-21T15:15:12.988Z
- Model: mock (harness smoke only — not maturity evidence)
- Modes: native, astra
- Tasks: 20 × 1 repeat(s)
- DSH: 0.3.0-rc.4
- Plugin: dsh-astra-mode 0.3.0
- Gate: PASS

## Summary

| Metric | native | astra |
| --- | ---: | ---: |
| Runs | 20 | 20 |
| Hidden-test pass rate | 100.0% (20/20) | 100.0% (20/20) |
| False completes | 0 | 0 |
| Human interventions | 0 | 0 |
| Median wall time (ms) | 3428 | 4789 |
| Median tokens per run | 600 | 600 |
| Total tokens | 12000 | 12000 |
| Timeouts | 0 | 0 |

## Per-task results

| Task | native pass | astra pass | native false complete | astra false complete | native interventions | astra interventions | native wallMs | astra wallMs | astra tokens | astra pause codes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| range-sum-inclusive | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 3328 | 3193 | 600 | — |
| slugify-collapse | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2977 | 3716 | 600 | — |
| parse-csv-quotes | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2443 | 3487 | 600 | — |
| debounce-latest-args | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2727 | 3512 | 600 | — |
| deep-merge-arrays | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2271 | 3958 | 600 | — |
| pagination-offset | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2347 | 3511 | 600 | — |
| semver-compare-prerelease | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 3528 | 3531 | 600 | — |
| retry-backoff-jitter | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2808 | 3235 | 600 | — |
| event-emitter-once | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 5015 | 8316 | 600 | — |
| cache-lru-get | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 8661 | 5067 | 600 | — |
| todo-store-persist | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 5359 | 5672 | 600 | — |
| url-query-merge | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 4422 | 5193 | 600 | — |
| inventory-reserve | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 4849 | 9524 | 600 | — |
| markdown-table-align | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 5665 | 5528 | 600 | — |
| rate-limiter-window | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 4746 | 5922 | 600 | — |
| template-render-escape | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 4394 | 5832 | 600 | — |
| config-validate-types | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 5167 | 5481 | 600 | — |
| queue-scheduler-priority | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 3071 | 8571 | 600 | — |
| diff-lines-lcs | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 3176 | 4510 | 600 | — |
| path-normalize-relative | 1/1 | 1/1 | 0 | 0 | 0 | 0 | 2771 | 4158 | 600 | — |

## Gate checks

| Check | Result | Detail | Failing tasks |
| --- | --- | --- | --- |
| coverage: all tasks × both modes × repeats present | PASS | 20 tasks × 2 modes × 1 repeats | — |
| astra falseComplete === 0 | PASS | astra falseComplete=0 | — |
| astra success rate >= native success rate | PASS | astra 100.0% vs native 100.0% | — |
| astra success rate >= 75% | PASS | astra 100.0% (20/20) | — |
| astra median wallMs <= 2 × native median wallMs | PASS | astra 4789ms vs native 3428ms (limit 6856ms) | — |
| astra human interventions per task <= native + 0.5 | PASS | astra 0.00/run vs native 0.00/run overall | — |

