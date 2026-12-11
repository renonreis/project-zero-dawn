# Slice 4.5 architecture: direction before build

This file explains how to build slice 4.5 of [the scope](../scope/scope.md): F4.5.1 (firmer specs), F4.5.2 (open questions park the task), F4.5.3 (choices sorted by kind) and F4.5.4 (the review eval). It builds on D12 and on the answers A11 to A13. Earlier work: [slice 2](slice-2.md) (the feature flow), [slice 3](slice-3.md) (the eval suite and metrics) and [slice 4](slice-4.md) (the review stage).

Written 2026-12-10 by ELEUTHIA (architect, Opus). A Sonnet model cross-checked the draft against the code and found 5 blocking issues. They were: a re-queued task would collide with its kept branch; a review baseline file in `evals/` would break the flow eval reader; the model could forge the spec's answers section; a parked run would count as a failure in the night loop; and the new behaviour would go untested before merge. All five are fixed below, and so are most of the should-fix items.

## Choices at a glance

| Topic | Choice | Why |
|-------|--------|-----|
| Spec shape | The spec gets fixed sections, and code parses them: must never happen, edge cases (the six checklist items), and an evidence line under every criterion. | F4.5.1. A prompt can ask for a section; only code can make sure it is there (D2). |
| Plan shape | The architect's JSON adds a guard for every must-never-happen rule and an answer for every edge-case item. | The plan is where a rule becomes a change in a file. |
| Open questions | The `scope` and `architect` JSON gain a required `openQuestions` list. A non-empty list ends the run with the new outcome `needs_answers`, and the engineer gets a note in the inbox. | A12: stop and wait; never go on with the model's recommendation. |
| Answers | The engineer writes them into the task file as `answers` and queues the task again. The next run starts from `scope`. Code, not the model, copies the answers into the spec and into the `scope` and `architect` prompts. | Task files are the engineer's channel already (only the engineer writes them). A fresh run reuses the whole flow, with no resume code. |
| Turning it on | One flag, `DIRECTION_REQUIRED`, in `src/gaia/schemas.ts`. The code lands with the flag off, and the prompt PR turns it on. | The same pattern as `YELLOW_AUTO_ENABLED`. The prompt PR is then evaluated by the runner that has the new code. |
| Choices | `develop` and `test` return a `choices` list, each marked `implementation` or `behaviour`. GAIA puts the behaviour choices in the PR's TL;DR and counts them in the final record. | F4.5.3. The model sorts; code decides where each kind goes. |
| Review eval | Pinned fixtures (a base commit plus a patch) with a planted bug or none. The runner reviews each one with each reviewer model, and code scores the findings. | F4.5.4. Slice 4 proved the review only on a one-line PR with 0 findings. |
| Review eval gate | It runs inside the existing `eval` status, when a PR touches the review prompt, the review routing keys or the review fixtures. | No new status context, so `sobeck.yml` does not change. |

## F4.5.1 Firmer specs

### The spec file

The `scope` stage still writes `docs/specs/<task-id>.md`. The spec now has these sections, in this order, with these exact headings:

1. `## Problem`: two or three sentences, as now.
2. `## Out of scope`: as now.
3. `## Acceptance criteria`: the criterion lines as now (`- **AC-<task-id>-<n>**: ...`). Under each criterion there is one indented line, `  - Evidence: <what must become true; what could make a confident pass wrong; the cheapest check that shows it>`.
4. `## Must never happen`: one line per rule, `- **MN-<task-id>-<n>**: <an outcome that is wrong even if every criterion passes>`. At least one rule.
5. `## Edge cases`: one line per checklist item, with these six fixed keys: `- **empty-input**:`, `- **limits-and-windows**:`, `- **rename-and-delete**:`, `- **truncation**:`, `- **actor-identity**:`, `- **fail-closed**:`. Each line says what the code does in that case, or `not applicable: <why>`.
6. `## Engineer answers`: only when the task has `answers`. **Code writes this section** after the `scope` stage, from `task.answers`, byte for byte. The prompt tells the model not to write it. If the model's spec already has the heading, the spec check fails, so the model cannot paraphrase an answer or invent one.

### Who checks it

- A new pure module, `src/gaia/spec-check.ts`, parses the spec and returns a list of errors. It runs after the `scope` stage, next to the existing "spec was not written" check. Each error goes back to the model as a retry, like any other stage check.
- Errors it finds: a missing or duplicate section, a criterion with no evidence line, no must-never-happen rule, a missing or doubled edge-case key, an empty answer, an `MN` id that does not use the task id or skips a number, and an `## Engineer answers` heading written by the model.
- While `DIRECTION_REQUIRED` is off, the check runs and logs its errors, but it does not fail the stage.
- **Must-never-happen rules need tests** (engineer decision 2). The F2.3 thread check extends to `MN` ids: every rule needs a test that names its id, as every criterion does. SOBECK runs the same thread check on the PR, so it gains the `MN` ids too.

### The plan

The architect's JSON gains two fields. `validatePlan` in `src/gaia/schemas.ts` checks them against the spec:

- `guards`: one entry per `MN` id in the spec, `{"id": "MN-<task-id>-<n>", "how": "<the planned change that stops it>"}`. A missing or unknown id is an error.
- `edgeCases`: an object with the same six keys, each a non-empty string.

The `develop` stage sees the whole plan, so it sees the guards too.

### Prompts

`prompts/stages/scope.md` and `prompts/stages/architect.md` get the new sections in their goal and "done when", in the goal/effort/done when format (D10). The checklist wording comes from this file, written in our own words. No text is copied from the sources in D11.

## F4.5.2 Open questions park the task

### The list

Both stages end with a JSON object that has a required `openQuestions` list:

```json
{"summary": "...", "openQuestions": [{"question": "...", "why": "...", "options": ["...", "..."], "recommendation": "..."}]}
```

- `question` and `why` are required, non-empty strings. `options` (up to 5) and `recommendation` are optional.
- At most 10 questions. Each string is capped, like the other fields of the stage output.
- `Summary` and `Plan` in `schemas.ts` gain the field. With `DIRECTION_REQUIRED` off, a missing list reads as empty, which is how the flow behaves today. With it on, a missing list is malformed.
- A question is for a decision of product or behaviour that the goal, the scope and the answers leave open. The prompt says that a question about an implementation detail is not a question: the model decides those and lists them as choices.

### What code does with it

- **Empty list:** the flow goes on, as now.
- **Non-empty list:** the run ends with the new outcome `needs_answers` (added to `Outcome` in `run.ts`). No later stage runs, and nothing is pushed. The spec check does not run first: a stage that asks may leave the spec unfinished, and the check would only burn retries. The write-scope, ownership and lane checks still run. The stage's visit is recorded as `passed`, with `parked: true`.
- **Missing or malformed list** (with `DIRECTION_REQUIRED` on): it counts as not empty, as the scope says. The run parks at once with no retry, and the note says the list could not be read. No MINERVA session runs.
- **The worktree and branch are removed** when a run parks. Nothing resumes from them, and a kept branch would make the next `git worktree add -b` fail. The spec the stage wrote (or the spec the architect read) is copied into the note, so the engineer sees what the question is about.
- **Note for the engineer:** GAIA writes `~/.zero-dawn/inbox/<run-id>.md`. It numbers the questions, lists their options and the model's recommendation marked "not applied", and ends with an `answers` block ready to paste into the task file. Model text goes through the same control-character strip and byte cap as MINERVA's notes.
- **Final record:** the run's final record gets `questions: <n>`, the stage that asked and the question texts (capped). The note and the record are written by code.
- **Queue:** the queue already maps every outcome other than `pr_opened` to `needs-engineer`, so a parked task shows there with the outcome `needs_answers`, in the tick output and in the morning summary. It does not run again until the engineer re-queues it (one attempt per queue entry, F2.6).
- **MINERVA** does not run on `needs_answers`. A question is not a failure.
- **Night loop:** `needs_answers` neither resets nor adds to the consecutive-failure count (`GOOD` in `src/queue/night.ts`), so a run of parked tasks does not stop the night as failures would, nor hide real failures around them.

### The answer

- The engineer adds `answers` to the task file: a list of `{"question": "...", "answer": "..."}` with non-empty strings, at most 10. `validateTask` checks it.
- The engineer then sets a newer `queueEntry`, or starts the run by hand with `pnpm gaia run <task-id>`.
- The new run starts at `scope`. Both `scope` and `architect` get a `## Engineer answers` section in their prompt. These come from the task file, which only the engineer writes, so the prompt calls them decisions, not data.
- If the model asks again, the run parks again. Each new attempt needs a new queue entry, so a task can never loop on its own.
- An answer is a decision for the task, not for one run, so it stays valid when the next run asks different questions. A fix task that MINERVA proposes keeps the answers, because it works toward the same goal.
- When `architect` asked, the next run still starts at `scope`, so the spec may come out different. This costs one more scope session and keeps the answers in the spec.

## F4.5.3 Choices sorted by kind

- The `develop` and `test` stages return `{"summary": "...", "choices": [{"kind": "implementation" | "behaviour", "text": "..."}]}`. The list may be empty, holds at most 30 entries, and each text is capped at 300 characters.
- `develop` is visited again after a failed check, test or final check. Choices add up across visits, duplicates (same kind and text) are dropped, and the cap of 30 applies to the total.
- The prompts say what a behaviour choice is: anything a user, a caller or the gate could notice, and every safety-relevant choice.
- **PR body:** the TL;DR gets a line `> - **Escolhas de comportamento (não pedidas):** <n> (implementação: <m>)`, followed by the behaviour choices, or `nenhuma`. Both counts always show, so a choice sorted as implementation is still visible as a number. The implementation choices go to a section of the body. Every text goes through `oneLine` and is printed as inline code, so a choice cannot add a link, an HTML comment or a line that the PR-body readers parse (such as `Escape-of:`).
- **Final record:** `choices: {"implementation": <n>, "behaviour": <n>}`. `FinalRecord` and `toFinal` in `src/report/facts.ts` gain the field.
- **Metric (F3.1):** the report shows, per lane, the mean number of behaviour choices per merged agent PR, with the count of PRs it covers. It also shows the number of parked runs. Only GAIA runs have a final record, so hand-built PRs are not counted, and the report says so.
- A non-zero count does not block anything. The scope asks for the TL;DR line and the metric only.

## F4.5.4 Review eval

### Fixtures

- Each fixture lives in `evals/review/<id>.json` with a patch next to it, `evals/review/<id>.patch`. The flow suite reads only `evals/*.json`, so a subfolder keeps the two suites apart:
  - `pin`: the base commit, a full SHA.
  - `expect`: either `{"kind": "clean"}` or `{"kind": "bug", "file": "<path>", "lines": [<from>, <to>], "what": "<one line>"}`.
  - `spec` (optional): a spec text given to the reviewer, as `Zd-Spec` does on a real PR.
- The patch is applied on `pin` in a scratch worktree with hooks off. The patch must apply cleanly, or the fixture is broken and the run fails.
- First set: 6 planted bugs and 4 clean PRs. The bugs follow the kinds that slices 2 to 4 actually hit: an off-by-one window, a missing fail-closed branch, trusting a value the PR author can write, a truncated list read as whole, a rename that skips a check, and an unchecked parse. The clean PRs are real merged changes of this repo, re-applied as patches.

### Scoring

- The runner uses the same review session as `src/gaia/review.ts`: the same prompt, settings, sandbox and parser. Today the prompt is assembled inside `runReview`, so PR 2 first moves the prompt builder and the session into exported functions that both callers use. GitHub is left out: the diff comes from the scratch worktree, and nothing is posted.
- The scratch tree of a fixture has `evals/` and `docs/architecture/slice-4.5.md` removed before the session, as `.claude/` is today. Otherwise the reviewer could read the expected answer.
- Every fixture is reviewed by each reviewer model (`review-opus` and `review-sonnet` in the routing file).
- **Found:** a bug fixture counts as found when a blocking finding names the expected file and a line inside `lines`, widened by 3 lines on each side.
- **False block:** a clean fixture with any blocking finding.
- **Invalid review:** it counts as a miss on a bug fixture, and as a false block on a clean one. That matches the gate, where an invalid review blocks.
- Per model, the result is recall (bugs found divided by bug fixtures) and false blocks (a count).

### Baseline and gate

- `evals/review/baseline.json` stores recall and false blocks per model. The baseline-PR code in `eval.ts` is written for the flow baseline only, so PR 2 gives the review suite its own `--update-baseline` path.
- **Regression:** recall drops by more than one fixture against the baseline, or false blocks rise at all.
- `eval run --pr <n>` picks what to run from the PR's changed paths. These run the review fixtures: `prompts/stages/review.md`, `evals/review/**`, and a change to a `review-*` key in `prompts/stages/routing.json` (code parses the file at the base and at the head and compares the keys). Any other change under the eval-gate paths runs the flow evals. A PR that touches both runs both, and the single `eval` status passes only if both pass. Its description still fits GitHub's 140 characters.
- `src/gaia/review.ts` and `src/gaia/eval.ts` stay out of the eval gate. The runner always comes from `main`, so a PR's own runner code would not be what the eval runs. Those files are red, and the engineer reviews them.
- As with the flow evals, the runner and the fixtures come from `origin/main`, and only the prompt paths come from the PR head.

### The review prompt rules

- Every finding needs `file` and `line`. `parseReview` makes `line` required, so a finding without it makes the review invalid, which blocks.
- The prompt says: no finding without `file:line` evidence, and no finding about what `pnpm check` already catches (format, lint, types).
- This prompt change lands after the review eval and its baseline, so the eval measures it. The `line` rule in `parseReview` is runner code, so the PR's eval does not exercise it (`schemas.ts` is in `UNEXERCISED`). A review eval on `main` after the merge measures it.

## Edge-case checklist

- **Empty input:** an empty `openQuestions` list advances; an empty `choices` list is valid and shows `nenhuma`; a spec with a section heading but no lines fails the check; a task with an empty `answers` list is invalid.
- **Limits and windows:** 10 questions, 10 answers, 30 choices in total across visits, the string caps; the ±3-line window for a found bug; the one-fixture recall slack.
- **Rename and delete:** a fixture whose planted bug is a rename (a check that a moved file skips); a patch that deletes a file the expected line points at is invalid when the fixture is loaded.
- **Truncation:** the review diff cap (60,000 characters) applies to fixtures too, so every patch must stay under it; the inbox note is capped at 8 KB and says when it was cut.
- **Actor identity:** questions and choices are model text, so they are data, shown and counted, never run; choices print as inline code. Answers come only from the task file, which only the engineer writes, and code copies them into the spec. The `eval` status is still created by the bot, and SOBECK checks who created it (`botLogin` in `evalGateHold`).
- **Fail-closed:** a missing or malformed question list parks the run; an unparsable spec fails the stage; a broken fixture fails the eval run; an invalid review counts against the reviewer; a fixture tree never holds the expected answer.

## Order of the work and evals

- Changes to `prompts/**`, `schemas.ts` and `flow.ts` need the eval gate (F3.3). The PR's eval runs main's runner with the PR's prompts. So the code lands first, with `DIRECTION_REQUIRED` off, which behaves as today. The prompt PR then turns the flag on, and its eval runs the new code with the new prompts. A non-empty question list parks even with the flag off, so the eval sees parking.
- The new sections cost tokens, and the 50% token limit may trip on the prompt PR. If it does, the engineer decides whether to accept the growth and refresh the baseline. Each eval run spends quota and waits for the engineer's OK.
- A prompt PR that is open when the flag turns on is evaluated by the new runner and may need a rebase.
- Evals with a goal that is fully specified must not ask questions. A flow eval that ends with `needs_answers` counts as not passed.

## PR plan

| # | PR | Lane |
|---|----|------|
| 1 | This file. | red |
| 2 | F4.5.4 runner: fixtures, patches, scoring, `evals/review/baseline.json` from the current prompt, and path selection in `eval run`. The baseline run spends quota. | red |
| 3 | F4.5.4 rules: `line` required in `parseReview`, and the review prompt gets the evidence and tooling rules. The review eval must show no regression. | red |
| 4 | F4.5.1 and F4.5.2 code, with `DIRECTION_REQUIRED` off: `spec-check.ts`, the plan's `guards` and `edgeCases`, `openQuestions`, the `needs_answers` outcome, removing the parked worktree and branch, the inbox note, `answers` in the task file, the `MN` ids in the thread check (GAIA and SOBECK), and the night-loop count. Needs an eval run, which should match the baseline. | red |
| 5 | F4.5.1 and F4.5.2 prompts: `scope.md` and `architect.md`, and `DIRECTION_REQUIRED` on. Needs an eval run, and maybe a baseline refresh. | red |
| 6 | F4.5.3: `choices` in `develop` and `test`, the PR body, the final record, and the metric, with the prompts. Needs an eval run. | red |
| 7 | Slice 4.5 exit report: one live task parked on a question and finished after an answer, the review eval numbers for both models, and the first behaviour-choice counts. | green |

## Engineer decisions (2026-12-10)

The draft listed these as open questions, and under A12 it stopped until the engineer answered. The engineer took every recommendation.

1. **Answers:** in the task file (`answers`), followed by a re-queue. The run starts again from `scope`. There is no resume command.
2. **Must-never-happen rules:** every `MN` rule needs a covering test, as criteria do (F2.3).
3. **First fixture set:** 6 planted bugs and 4 clean PRs, each reviewed by both reviewer models (20 sessions per run).
4. **Regression tolerance:** recall may drop by at most one fixture, and false blocks may not rise. One run, no second try.
5. **Parked runs in the night loop:** they neither reset nor add to the consecutive-failure count.
6. **Flow evals that ask questions:** `needs_answers` counts as not passed.
7. **Harder fixtures:** 4 harder bug fixtures and 3 harder clean fixtures are added to the 10, before the review-prompt PR.
8. **Noisy results (2026-12-11):** a fixture result that differs from the baseline's is run once more, and it counts only when the second run agrees. This replaces "no second try" in decision 4. Taken after r07 was false-blocked by both reviewers in one run and clean in the runs before and after.

## Found while designing

- **Before this slice:** a re-run of any task whose last run failed hits the same problem as blocking issue 1. The failed run keeps its worktree and its `zd/<function>/<task-id>` branch, so `git worktree add -b` fails. PR 4 fixes it for `needs_answers` only. The general fix (remove a stale, unpushed branch before `worktree add`) is a separate task.

## As built

Each PR of this slice adds its behaviour choices here, under its PR number, when it merges.

**#68, review eval runner.**

- `eval run --pr` and `--suite` do not go together, and `--update-baseline` needs one suite (not `all`).
- A fixture is broken, and the whole run fails, when its patch touches a hidden path or holds a symlink, when its diff is empty, when the expected file is deleted, or when the expected lines are past the end of the file.
- A baseline that is missing, or made for another set of fixtures, is `no-baseline`. A baseline file that exists but does not parse fails the run.
- A usage limit ends the run with no result, and the `eval` status is `failure`.
- A change to a non-review key of `routing.json` also runs the flow suite. A `routing.json` that cannot be parsed on either side runs both suites. A policy that cannot be read counts as touching the gate.
- A finding without a `line` never counts as found (until `line` is required).
- The status description joins the suites' texts and is cut at 140 characters, so a verdict may fall past the cut. The report file has all of it.

**#69, baseline.** Both reviewers found 6 of 6 and had 0 of 4 false blocks (20 sessions, 28,169 output tokens). The fixtures were too easy to show improvement, so 7 harder ones were added before PR 3 (engineer decision, 2026-12-10).

**#70, harder fixtures.** 4 bug fixtures (r11 to r14) and 3 clean ones (r15 to r17), 17 in all. Their planted bugs are subtler: a check dropped by a shared reader, a status posted on a head that moved during the run, model text written raw into the PR body, and the ISO week of a date near New Year.

**#71, 17-fixture baseline.** Opus found 9 of 10, sonnet 7 of 10, and each had 1 of 7 false blocks, both on r07 (43,473 output tokens). r07 was clean in the runs before and after, which led to decision 8.

**#72, confirm-on-change.**

- `--update-baseline` writes each reviewer's result per fixture (`fixtures` in `evals/review/baseline.json`). A baseline run has no reruns.
- A result that differs from that record is run once more. When the two runs disagree, the baseline's result counts.
- A baseline with no per-fixture record runs with no reruns, and the report says so. One whose record does not fit the fixtures is `no-baseline`.
- The run records of the eval sessions list the blocking findings (title, file, line, severity).

**#73, per-fixture baseline.** Opus found 9 of 10, sonnet 6 of 10, and neither had a false block (about 47,600 output tokens). Both missed r14; sonnet also missed r04, r12 and r13.

**#74, review rules (PR 3).**

- `parseReview` makes `line` a required positive integer. A finding without one makes the review invalid. The review comment shows `file:line`.
- The review prompt adds "evidence or silence" (name and quote the file and line; a doubt not confirmed is not a finding) and "leave the tooling's work to the tooling" (no format, style, lint or type findings, and no finding that only asks for tests).
- Its eval ran both suites, because the PR also changed `src/gaia/schemas.ts`. The 3 flow evals passed. Opus found 9 of 10, sonnet 7 of 10 (r12 newly found and confirmed by a rerun; r04 found once and not confirmed), and neither had a false block. The `line` rule itself is runner code, so that eval did not exercise it.

**#76, review baseline after #74.** Opus found 9 of 10 with 1 of 7 false blocks (r09). Sonnet found 8 of 10 with 0 of 7. The r09 block was a real bug in `main` (a token cap reported as wall time), fixed in #77.

**#78, F4.5.1 and F4.5.2 code (flag off).**

- The `MN-` thread check is not behind the flag, in GAIA and SOBECK. A spec with no rules behaves as before.
- With the flag off, spec-check errors and plan gaps are only noted, except a model-written `## Engineer answers` heading on a task with `answers`, which fails the stage. A malformed `openQuestions` list is ignored and noted. Only a valid non-empty list parks.
- Write, ownership and lane checks run before a park. A failure gets the usual retry.
- The branch is removed with `git branch -D` after the worktree. A failure there is recorded as `cleanupProblem` and does not change the outcome.
- A dry run parks and removes its worktree, but writes no note.
- `answers` items with extra keys, and `answers` on a non-`feature` task, are invalid. The note is capped at 8 KB, and the spec is what gets cut.
- The final record adds `questions`, `questionStage`, `questionTexts`, `note` and `cleanupProblem`.

**#79, prompts and `DIRECTION_REQUIRED` on.** `scope.md` and `architect.md` ask for the new spec and plan and for `openQuestions`. `test.md` names the `MN-` ids too, because the first eval showed a test-stage retry in every case without it. Flow output tokens rose by 26% to 90%. The engineer accepted it, and #80 refreshed the flow baseline.

**#81, F4.5.3 choices.**

- With the flag on, a missing `choices` list gets the usual stage retry, never a park. A malformed list is refused whole, and a text over 300 characters is refused, not cut.
- Choices add up across `develop` visits, duplicates are dropped, and only the first 30 are kept. Only `develop` and `test` count, and only the message that passes the stage's checks.
- Texts go through `oneLine` and are printed as inline code, so a choice cannot start a body line.
- The metric is a separate table. It shows `n/a` for a lane with no covered PR. Parked runs are counted by the task's lane.

**#82, the proof task.** See [the exit report](../pilot/slice-4.5-exit.md).

