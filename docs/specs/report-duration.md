# Spec: report duration

## Problem

The run report needs to show a run's wall time in a form a person reads at a glance, but today it has no shared way to turn milliseconds into text. This task adds `src/report/duration.ts` with a pure function `formatDuration(ms: number): string` that prints hours, minutes and seconds (for example `3725000` → `"1h 2m 5s"`, `65000` → `"1m 5s"`). Its behaviour for sub-second, leftover-millisecond, zero-unit and invalid inputs follows the engineer's answers.

## Out of scope

- Wiring `formatDuration` into the report or any other caller; this task adds the function and its tests only.
- Units larger than hours (days, weeks) and units smaller than seconds (milliseconds); hours grow without bound.
- Localisation, pluralisation or long unit names ("1 hour").
- Finite inputs above `Number.MAX_SAFE_INTEGER`; no criterion covers their output.
- Any dependency, and any syntax that `node file.ts` cannot run (only erasable TypeScript, `.ts` import paths).

## Acceptance criteria

- **AC-report-duration-1**: `formatDuration` exported from `src/report/duration.ts` returns `"1h 2m 5s"` for `3725000`, `"1m 5s"` for `65000`, and `"5s"` for `5000`.
  - Evidence: the format the goal states must hold for each largest-unit case; a test with only one example could pass on a hard-coded string or miss a leading-unit bug; the cheapest check is a `node --test` case asserting these three exact strings.
- **AC-report-duration-2**: `formatDuration(0)` returns `"0s"`, and `formatDuration(1)`, `formatDuration(500)` and `formatDuration(999)` each return `"<1s"`, while `formatDuration(1000)` returns `"1s"`.
  - Evidence: zero and sub-second values must differ as the engineer decided; a pass could hide an off-by-one at the 999/1000 edge or `0` falling into `"<1s"`; the cheapest check is a test asserting all five exact values.
- **AC-report-duration-3**: leftover milliseconds are floored: `formatDuration(65999)` returns `"1m 5s"`, `formatDuration(1999)` returns `"1s"`, and `formatDuration(3599999)` returns `"59m 59s"`.
  - Evidence: rounding must never carry a unit up; a pass on round inputs alone would miss `Math.round`; the cheapest check is a test asserting these three exact strings, which differ under rounding.
- **AC-report-duration-4**: every unit after the first non-zero one is shown: `formatDuration(3605000)` returns `"1h 0m 5s"`, `formatDuration(3600000)` returns `"1h 0m 0s"`, `formatDuration(60000)` returns `"1m 0s"`, and `formatDuration(90000000)` returns `"25h 0m 0s"`.
  - Evidence: zero middle and trailing units must appear and hours must not wrap into days; a pass could hide dropped zeros or a `% 24`; the cheapest check is a test asserting these four exact strings.
- **AC-report-duration-5**: for each input in `-1`, `-1000`, `NaN`, `Infinity` and `-Infinity`, `formatDuration` returns `"n/a"` and does not throw.
  - Evidence: invalid input must yield the fixed string; a pass could hide a throw caught by a loose test, or `"NaNh NaNm NaNs"`; the cheapest check is a test calling each input inside `assert.doesNotThrow` and asserting `"n/a"`.
- **AC-report-duration-6**: `src/report/duration.ts` imports nothing, and `node src/report/duration.ts` exits with code 0.
  - Evidence: the file must be pure and runnable with plain Node; a pass under `tsc` alone could hide non-erasable syntax or an import; the cheapest check is a test that reads the file, asserts no `import` statement, and spawns `node` on it, asserting exit code 0.

## Must never happen

- **MN-report-duration-1**: `formatDuration` throws, for any `number` input.
- **MN-report-duration-2**: `formatDuration` returns a string that contains `NaN`, `Infinity`, `-` or `.` (a raw or fractional value leaking into the report).
- **MN-report-duration-3**: `formatDuration` shows more time than the input holds (for example a rounded-up second, minute or hour).

## Edge cases

- **empty-input**: `0` ms returns `"0s"`; the function takes a number, so there is no empty list, string or file.
- **limits-and-windows**: `0` → `"0s"`; `1` to `999` → `"<1s"`; `1000` → `"1s"`; `59999` → `"59s"`; `60000` → `"1m 0s"`; `3599999` → `"59m 59s"`; `3600000` → `"1h 0m 0s"`; hours have no upper cap (`90000000` → `"25h 0m 0s"`); fractional ms are floored like any leftover.
- **rename-and-delete**: not applicable: the function reads no file or field; it takes a single number.
- **truncation**: leftover milliseconds below a whole second are dropped by flooring, by the engineer's decision; the output never claims more time than the input, and `"<1s"` marks a non-zero value that floors to zero seconds.
- **actor-identity**: not applicable: the input is a number from the caller's own run log, and the function trusts no author; any number, valid or not, gets a defined output.
- **fail-closed**: a negative, `NaN`, `Infinity` or `-Infinity` input returns `"n/a"`; the function never throws.

## Engineer answers

The engineer wrote these answers in the task file. They are decisions for this task.

### Answer 1

Question: What does formatDuration print for a duration under one second, including 0 ms?

Answer: "0s" for exactly 0 ms, and "<1s" for 1 to 999 ms.

### Answer 2

Question: What happens to the leftover milliseconds above whole seconds, for example 65999 ms?

Answer: Round down (floor): 65999 ms prints "1m 5s".

### Answer 3

Question: Are zero units shown when a bigger unit is present, for example 3605000 ms and 3600000 ms?

Answer: Show every unit after the first non-zero one: "1h 0m 5s" and "1h 0m 0s".

### Answer 4

Question: What does formatDuration do with a negative, NaN or infinite input?

Answer: Return the fixed string "n/a"; never throw.
