# Slice 3 exit report

Run on 2026-12-10 against the live `project-zero-dawn` repo. Everything below ran through the real commands: the eval suite, the metrics report, `promote`, `queue tick` and `night`.

## Result: every slice 3 check passes

| Check | Evidence |
|---|---|
| **F3.1** A report from the logs and GitHub, per lane and repo | `report metrics` covered the last 7 days: green had 2 agent PRs with a 100% first pass; red had 11; 16 older PRs came out as "unknown". Those predate the `sobeck-gate` marker on SOBECK's checks, so the report lists them instead of guessing. The report also says "no escapes labelled", because nothing in the logs counts as proof that nothing escaped. |
| **F3.2** Promotion rule; immediate demotion; edge tests | `promote --dry-run` against the live repo proposed nothing: both lanes are at N2, and no PR is 14 days old yet. SOBECK reports the effective levels on every verdict (`green N2, yellow N2`). The edge cases are in the tests: 19 or 20 PRs, 13 or 15 days, effective level + 1. |
| **F3.3** Pinned evals against a baseline; a gate on prompts and routing | Three evals ran the full flow in dry run. All 3 passed, using 4.5k–5.2k output tokens each, and the bot opened the first baseline PR (#44). From now on, any PR that touches `prompts/**` (the routing in `prompts/stages/routing.json` included) needs an `eval` status of `success`, posted by the bot. |
| **F2.6** Queue with a merge trigger | `guide-eval` depended on `guide-queue`. The queue ran `guide-queue`, which opened #45. When #45 merged, `guide-eval` became ready, ran, and opened #47. GitHub merged both PRs by itself (`github-actions`). The 5-minute tick rebased #45 safely after `main` moved. |
| **F3.4** Night loop, caps, morning summary | `night` ran each task one at a time, stopped with `no_ready_task`, and wrote `~/.zero-dawn/reports/morning-2026-12-10.md`. The summary lists the runs, the queue states, the open bot PRs and the tokens: 1,420 and 1,830 output tokens. |

## Problems the live runs found, and fixed

| Found | Fix |
|---|---|
| The queue started GAIA from the main checkout, which sat on an old branch, so the run failed at once. The one-attempt rule held it back for the engineer. | Runs now start from the queue's own checkout (#46). |
| The loop stopped while the next task waited about a minute for a green PR to auto-merge. | The loop now waits up to `night.maxIdleMinutes` (15) when the only blockers are green PRs. A red blocker never keeps it waiting (#46). |
| #44 merged and #45 fell behind `main`. Under the strict ruleset, a green PR that is behind never merges. | The tick now offers every open bot PR that is behind to the safe rebase (#46). |
| A test pinned an empty eval baseline, so `main`'s checks broke as soon as #44 merged. | The test now accepts either an empty baseline or one that covers the evals exactly (#46). |
| The first baseline PR could only pass with a baseline already in place. | The engineer merged #44 with the A9 bypass. That is expected once; later baselines go through the gate normally. |

## Known gaps

- **Branches left behind.** When GitHub merges a PR through auto-merge (enabled by SOBECK), the head branch is not deleted; SOBECK only deletes it after a merge it makes itself. `zd/apollo/guide-queue` and `zd/apollo/guide-eval` are still there. The fix: the tick deletes the `zd/*` branches of merged bot PRs.
- **The morning summary over-reports waiting PRs.** Its "waiting on the engineer" list includes green PRs that are about to auto-merge. The fix: classify each PR by its SOBECK verdict.
- **Escapes depend on labels.** This was the engineer's decision, and it is flagged to be revisited with better signals.
- **Unknown lanes.** PRs from before the `sobeck-gate` marker count as "unknown" in the metrics. They age out of the 14-day promotion window by themselves.
- **launchd is not installed yet.** The jobs exist only as files (`ops/launchd/`). The night loop has been proven by hand, and the engineer turns on the schedule by following `docs/runbook/night.md`.
