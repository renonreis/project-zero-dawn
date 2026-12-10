# Spec: run-report-b — summary of GAIA run records

## Problem

GAIA appends one JSON record per line to monthly run logs (for example `~/.zero-dawn/runs/YYYY-MM.jsonl`), and each run ends with a record whose `phase` is `"final"`. Today nothing reads those logs back, so the engineer cannot see at a glance how runs ended, how many output tokens they spent, or which functions ran. `src/report/runs.ts` adds a pure `summarize(lines: string[])` and a small CLI that prints that summary as JSON.

## Shape of the summary

`summarize` returns an object with:

- `byOutcome`: map from the record's `outcome` string to the number of final records with that outcome.
- `outputTokens`: sum of `tokens.output` over final records (a record with no numeric `tokens.output` adds 0).
- `byFunction`: map from the record's `function` string to the number of final records with that function.

## Out of scope

- Records whose `phase` is not `"final"` (`started`, `stage`, and so on); they are ignored.
- Metrics from slice 3 (F3.1): lanes, repos, first-pass rate, reverts, escaped bugs, GitHub data, quota.
- Reading several files, globbing the runs directory, or picking the month automatically.
- Any output format other than JSON, and any dependency beyond Node's built-ins.
- Writing to or changing the run logs.

## Acceptance criteria

- **AC-run-report-b-1**: `summarize` given final records with outcomes `pr_opened`, `pr_opened`, `error` returns `byOutcome` equal to `{ "pr_opened": 2, "error": 1 }`.
- **AC-run-report-b-2**: `summarize` returns `outputTokens` equal to the sum of `tokens.output` over the final records, counting 0 for a final record without a numeric `tokens.output`.
- **AC-run-report-b-3**: `summarize` given final records with functions `hephaestus`, `hephaestus`, `demeter` returns `byFunction` equal to `{ "hephaestus": 2, "demeter": 1 }`.
- **AC-run-report-b-4**: Records whose `phase` is not `"final"` do not change `byOutcome`, `outputTokens` or `byFunction`.
- **AC-run-report-b-5**: `summarize` does not throw on blank lines, non-JSON lines, or JSON values that are not objects, and the result equals the result for the same input with those lines removed.
- **AC-run-report-b-6**: `summarize([])` returns `{ "byOutcome": {}, "outputTokens": 0, "byFunction": {} }`.
- **AC-run-report-b-7**: Running `node src/report/runs.ts <path>` on a JSONL file exits 0 and prints to stdout JSON that deep-equals `summarize` of that file's lines; run with no path argument it exits non-zero.
