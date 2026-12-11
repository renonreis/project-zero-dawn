# GAIA runbook

GAIA v0 runs one task from spec to PR. Only the engineer writes task files and starts a run by hand. The night loop starts queued tasks on its own, within its caps (A4); see the [night runbook](night.md).

## Write a task file

Put one JSON file at `~/.zero-dawn/tasks/<task-id>.json`. It lives outside the repo because `doneWhen` holds shell commands that GAIA runs. The file name must match the id you pass to `pnpm gaia run`.

```json
{
  "id": "docs-runbook-gaia",
  "function": "apollo",
  "lane": "green",
  "spec": "docs/scope/scope.md",
  "model": "claude-sonnet-5-5",
  "goal": "Write docs/runbook/gaia.md ...",
  "effort": "Medium. Only docs/runbook/gaia.md.",
  "doneWhen": [
    { "label": "runbook exists", "run": "test -s docs/runbook/gaia.md" },
    { "label": "repo checks pass", "run": "pnpm check && pnpm test" }
  ],
  "context": ["src/gaia/task.ts"],
  "caps": { "turns": 40, "wallMinutes": 20, "outputTokens": 200000, "retries": 2 }
}
```

### Fields

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits and dashes. Starts with a letter or digit. At most 61 characters. The branch is `zd/<function>/<id>`. |
| `function` | yes | One of `demeter`, `poseidon`, `eleuthia`, `hephaestus`, `hades`, `artemis`, `apollo`, `aether`, `minerva`. |
| `lane` | yes | `green`, `yellow` or `red`. The highest lane the change may reach. |
| `spec` | yes | A path or URL with no spaces. It goes into the `Zd-Spec` trailer. |
| `model` | yes | A `claude-*` id: `claude-` followed by lowercase letters, digits, dots or dashes. |
| `goal` | yes | Non-empty text. |
| `effort` | yes | Non-empty text. |
| `doneWhen` | yes | A non-empty list of `{ "label", "run" }`. Both must be non-empty. Each `run` is a shell command. |
| `context` | no | Repo-relative file paths, read from the worktree and put in the prompt. No absolute paths and no `..`. Default: none. |
| `caps` | no | See below. Any key you leave out takes its default. |
| `answers` | no | `feature` flow only. 1 to 10 of `{ "question", "answer" }`, both non-empty, nothing else. Your answers to the questions of a parked run (`needs_answers`). The run copies them into the spec and tells `scope` and `architect`. They stay valid for later runs of the task. |

### Caps

| Cap | Default | Allowed |
| --- | --- | --- |
| `turns` | 40 | integer, 1 to 200 |
| `wallMinutes` | 20 | integer, 1 to 120 |
| `outputTokens` | 200000 | integer, 1 to 1000000 |
| `retries` | 2 | integer, 0 to 5 |

`retries` is how many times GAIA resumes the model session after a failed `doneWhen`. The other caps apply to the whole run.

The prompt has three sections: Goal, Effort, and Done when (each `doneWhen` item as a checkbox with its command), then the `context` files. The model is told to edit files only. GAIA commits, pushes and opens the PR.

## Start a run

From your checkout:

```sh
pnpm gaia run <task-id>
```

Exit code 0 means `pr_opened`. Exit code 1 means any other outcome. Exit code 2 means the task file is missing or invalid (the errors are printed) and nothing ran.

A run does these steps in order:

1. Stops with `usage_limit` if a back-off is active.
2. Refreshes the pinned control copy of `origin/main` at `~/.zero-dawn/control`. Hooks, policy, settings and sandbox all run from it.
3. Creates a worktree on `zd/<function>/<id>` from `origin/main`, in a `zd-runs` folder next to your checkout, and installs dependencies.
4. Runs the model in the worktree.
5. Checks the lane of the diff against the control copy's `policy/risk.json`.
6. Runs each `doneWhen` command in a sandbox with a scrubbed environment.
7. Commits, pushes and opens the PR as the bot, with the labels `lane:<lane>` and `zd:<function>`.
8. If the PR is yellow (the lane of its changed files under main's policy), reviews it in the same run, within what is left of the run's caps. The review never changes the outcome: `pr_opened` stays, and the final record has a `review` field that says what happened. A dry run (eval) never does this step.

## Review a PR

```sh
pnpm gaia review --pr <n> [--again]
```

This runs the cross-model review (F4.1) of an open PR on `main`. The contrasting model of each commit's author reads the diff and answers with findings. GAIA posts one commit status per reviewer on the head SHA (`review/opus`, `review/sonnet`) as the bot, and one PR comment with the findings. Any `high` finding blocks, and so does a review that is missing or invalid.

- A reviewer that already has a bot status on the head SHA is skipped. `--again` runs it once more and rewrites the comment. Only you start `--again`: each attempt costs quota and shows in the metrics.
- Right after a push, GitHub can show the new head before it can be fetched. The review then waits 5 seconds and reads the PR once more. If the head still differs, it stops and posts nothing: run it again a little later.
- If the caller's budget runs out mid-review (a GAIA run or the night loop), no status is posted, so the next night reviews the PR again. A review that hits its own caps posts `failure`.
- A PR with a symlink is not reviewed; the status is `failure`.
- A usage limit posts no status, so a later review can still run. Any other incomplete review posts `failure`.
- If the PR head moves during the review, nothing is posted. Run it again.
- Exit code 0 means every reviewer passed. Anything else is 1, and 2 is a usage error.

The night loop runs the same command for yellow PRs that lack a status (see `night.md`).

## Run the evals

```sh
pnpm gaia eval run [--pr <n> | --suite flow|review|all] [--update-baseline]
```

Two suites share the `eval` status. Only you start a run: each one spends quota.

- **Flow suite** (`evals/*.json`): the feature flow as a dry run, compared with `evals/baseline.json`.
- **Review suite** (F4.5.4, `evals/review/`): each fixture is a pinned commit plus a patch, with one planted bug or none. Both reviewers (`review-opus`, `review-sonnet` in the routing file) review every fixture (34 sessions with the 17 fixtures), with the same prompt, settings and parser as a real review. Code scores them: a bug is found when a blocking finding names the expected file and a line within 3 of the expected lines; any blocking finding on a clean fixture is a false block; an invalid or incomplete review counts as a miss, or as a false block on a clean fixture. A regression is a recall drop of more than one fixture, or any rise in false blocks. A baseline that is missing, or made for another set of fixtures, fails as `no-baseline`. The baseline also records each reviewer's result per fixture (`fixtures` in `evals/review/baseline.json`, written by `--update-baseline`). A result that differs from that record is run once more, and it counts only when the second run agrees with the first; otherwise the baseline's result counts. So one noisy session cannot move the verdict. A baseline with no per-fixture record has no reruns, and the report says so; one whose record does not fit the fixtures is `no-baseline`. The report shows the first result, the rerun and the counted result. The run records of the sessions list the blocking findings (title, file, line, severity), to tell noise from a real issue.
- With `--pr`, the suites come from the paths the PR changes: the review suite when it changes `prompts/stages/review.md`, `evals/review/**` or a `review-*` key of `prompts/stages/routing.json`; the flow suite when any other changed path is under `evalGate`; both if both apply (one `eval` status, `success` only if both pass). When neither applies, the flow suite runs, as before. `--pr` and `--suite` do not go together.
- Without `--pr`, `--suite` picks the suite (default `flow`). `--update-baseline` needs one suite and opens a red PR as `artemis` that replaces that suite's baseline file; review the numbers before you merge it.
- Fixtures, patches and baselines always come from `origin/main`. The scratch tree of a fixture has `evals/`, the slice 4.5 architecture doc and the instruction files removed before the reviewer starts. A broken fixture (a patch that does not apply, a diff over 60,000 characters, an expected file that is not in the diff) or a usage limit ends the run with no result, and the `eval` status is `failure`.
- Fixture sessions are logged as `kind: "eval"` (`phase: "review-fixture"`), never as reviews.

## Resolve a held yellow PR

A yellow PR is held until a code owner approves it or it clears by itself. Today yellow is at level 2 in `policy/levels.json`, so it is always held: read the SOBECK check and the review comment, then approve the current head if you agree. An approval clears it even when a review has a blocking finding, so read the findings first.

After the level reaches 3, a yellow PR clears alone only when every required `review/*` status and the `eval` status (if the PR touches `evalGate` paths) are `success` and made by the bot. If one is missing, run `pnpm gaia review --pr <n>` (or `pnpm gaia eval run --pr <n>`). If one is `failure`, fix the PR, or approve the head. A push makes new statuses necessary, because they belong to a head SHA.

## Outcomes

| Outcome | Meaning | What to do |
| --- | --- | --- |
| `pr_opened` | All `doneWhen` checks passed. The branch is pushed and the PR is open. The worktree is removed. | Review the PR. Red paths need a human review. |
| `done_when_failed` | A check still failed after `retries` resumes. The detail lists the failing labels. | Open the kept worktree. Fix the task, the checks or the spec, then run again. |
| `lane_exceeded` | The diff is in a higher lane than the task's `lane`. Nothing from the worktree ran. The detail holds the reason from the policy. In the feature flow, the run also stops here when the architect's plan names a file above the lane, before develop starts; the detail then begins with "the plan needs a file above the task's lane". | Check the diff, or the planned file in the detail. Raise `lane` only if the change belongs there (red needs a human review), or narrow the goal. |
| `cap_reached` | A cap was hit: wall time, output tokens or turns (the detail says which). The model was stopped. | Narrow the goal, or raise the cap within its limit. |
| `usage_limit` | The model reported a usage limit, or a back-off was already active. GAIA wrote a back-off. | Wait, or clear the back-off (below). |
| `no_changes` | The model finished with an empty diff against `origin/main`. | Check that the goal asks for a change and that `context` points at the right files. |
| `needs_answers` | A `scope` or `architect` stage asked a question, so the run stopped before any push (F4.5.2). The worktree and branch are removed. The note `~/.zero-dawn/inbox/<run-id>.md` has the questions, their options, the model's recommendation (not applied), the spec so far and an `answers` block to paste. | Write the answers into the task file's `answers`, then set a newer `queueEntry` or run `pnpm gaia run <id>`. The run starts again from `scope`. The night loop does not count it as a failure. |
| `error` | Something failed in GAIA itself (git, `pnpm install`, a push, `gh pr create`, an unreadable `context` file). The detail has the message. | Read the detail in the log, fix the cause, run again. |

### Choices (F4.5.3)

`develop` and `test` end with `{"summary", "choices": [{"kind": "implementation" | "behaviour", "text"}]}`: at most 30, each text at most 300 characters, `[]` when none. A missing or malformed list is the usual stage retry (not a park, because a choice is not a question). Choices add up over the run, and a repeat of the same kind and text is dropped. The PR body's TL;DR has a line `Escolhas de comportamento (não pedidas): <n> (implementação: <m>)` followed by the behaviour choices, or `nenhuma`; the implementation choices are in a section of the body. Each text is cut to one line and printed as inline code, so it cannot add a link, a comment or a line that other tools read. The final record has `choices: {"implementation", "behaviour"}`. A count never blocks anything; `report metrics` shows the mean per merged PR.

Worktrees are removed after `pr_opened` and `needs_answers`. For every other outcome the worktree stays so you can inspect it. Its path is in the final log record. The next run of the same task renames that run's branch to `<branch>-<old run's time>` (or `<branch>-<short commit>` when no worktree holds it), so the old worktree stays as it was. It does this only when the branch is not on origin. A branch that is on origin, or an origin that cannot be read, stops the run before anything changes. Delete old worktrees with `git worktree remove <path>` and their branches with `git branch -D <name>` when you are done.

## Logs

All logs are in `~/.zero-dawn/runs/`.

- `YYYY-MM.jsonl`: one JSON record per line. Each run writes a `started` record, then a `final` record (even after an error). The final record has `runId`, `function`, `task`, `lane`, `model`, `controlSha`, `tokens`, `toolCalls`, `turns`, `durationMs`, `retries`, `hookDenials`, `outcome`, `detail`, `pr` and `worktree`. A run that reviewed its own yellow PR also has `review`, and the review's output tokens are part of `tokens`. Each review attempt writes its own record with `kind: "review"` and no `phase`.
- `<runId>.denials.jsonl`: the tool calls the hooks denied in that run. They are copied into `hookDenials` in the final record.

The run id is the start time with `:` and `.` changed to `-`, then `-<task-id>`. GAIA also prints one line, `gaia: <outcome>: <detail> <pr url>`, to the terminal.

Show the last record:

```sh
tail -n 1 ~/.zero-dawn/runs/$(date -u +%Y-%m).jsonl
```

## Clear a back-off

On `usage_limit` GAIA writes a time one hour ahead to `~/.zero-dawn/backoff-until`. While that time is in the future, every run stops at once with `usage_limit`. A time in the past, or a file that does not hold a date, does not block.

To wait it out, read the file for the time. To start sooner, delete the file `~/.zero-dawn/backoff-until` yourself.

Do this only after the usage limit has really reset. If it has not, the next run hits the limit and writes the back-off again.
