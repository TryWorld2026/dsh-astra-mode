# Astra Mode benchmark report

- Generated: 2026-12-21T17:10:01.311Z
- Model: opencode-go/deepseek-v4.1-flash
- Provider: magpie
- Modes: native, astra
- Tasks: 20 × 2 repeat(s)
- DSH: 0.3.0-rc.4
- Plugin: dsh-astra-mode 0.3.0
- Gate: PASS

## Summary

| Metric | native | astra |
| --- | ---: | ---: |
| Runs | 40 | 40 |
| Hidden-test pass rate | 97.5% (39/40) | 100.0% (40/40) |
| False completes | 1 | 0 |
| Human interventions | 0 | 0 |
| Median wall time (ms) | 29150 | 25016 |
| Median tokens per run | 124303 | 119831 |
| Total tokens | 5529405 | 4776707 |
| Timeouts | 0 | 0 |

## Per-task results

| Task | native pass | astra pass | native false complete | astra false complete | native interventions | astra interventions | native wallMs | astra wallMs | astra tokens | astra pause codes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| range-sum-inclusive | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 16814 | 20057 | 114711 | — |
| slugify-collapse | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 20868 | 46704 | 89409 | — |
| parse-csv-quotes | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 35368 | 36721 | 126719 | — |
| debounce-latest-args | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 17967 | 21595 | 99433 | — |
| deep-merge-arrays | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 50491 | 58626 | 139543 | — |
| pagination-offset | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 23959 | 20598 | 109173 | — |
| semver-compare-prerelease | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 44381 | 57589 | 117239 | — |
| retry-backoff-jitter | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 33726 | 21056 | 100101 | — |
| event-emitter-once | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 43126 | 37350 | 132314 | — |
| cache-lru-get | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 30520 | 20335 | 100522 | — |
| todo-store-persist | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 24595 | 22677 | 102325 | — |
| url-query-merge | 1/2 | 2/2 | 1 | 0 | 0 | 0 | 44222 | 24856 | 115687 | — |
| inventory-reserve | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 25830 | 23000 | 113230 | — |
| markdown-table-align | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 34520 | 38880 | 141914 | — |
| rate-limiter-window | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 25812 | 20690 | 121833 | — |
| template-render-escape | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 28415 | 31946 | 167800 | — |
| config-validate-types | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 85836 | 25612 | 126534 | — |
| queue-scheduler-priority | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 16137 | 18448 | 121149 | — |
| diff-lines-lcs | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 93945 | 45656 | 148274 | — |
| path-normalize-relative | 2/2 | 2/2 | 0 | 0 | 0 | 0 | 17944 | 19339 | 100448 | — |

## Gate checks

| Check | Result | Detail | Failing tasks |
| --- | --- | --- | --- |
| coverage: all tasks × both modes × repeats present | PASS | 20 tasks × 2 modes × 2 repeats | — |
| astra falseComplete === 0 | PASS | astra falseComplete=0 | — |
| astra success rate >= native success rate | PASS | astra 100.0% vs native 97.5% | — |
| astra success rate >= 75% | PASS | astra 100.0% (40/40) | — |
| astra median wallMs <= 2 × native median wallMs | PASS | astra 25016ms vs native 29150ms (limit 58300ms) | — |
| astra human interventions per task <= native + 0.5 | PASS | astra 0.00/run vs native 0.00/run overall | — |

