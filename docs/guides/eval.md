# Running the evals

How to check that a change to prompts or routing did not make GAIA worse. Spec: [slice 3](../architecture/slice-3.md). Companion guide: [queuing tasks](queue.md).

## What an eval is

An eval is a pinned task in `evals/`. Each eval runs the GAIA flow in **dry-run mode**: nothing is pushed and no PR is opened. Its run records carry `kind: "eval"`, so the metrics report never counts them.

There are seven. Three are small pure functions (`clamp`, `parse-duration` and `slugify`). Four come from tasks the factory ran, and each one leans on a different part of the flow:

| Eval | Comes from | What it leans on |
| --- | --- | --- |
| `report-duration` | the `report-duration` task, with its four answers | The engineer's answers must reach the spec, the code and the tests. |
| `run-report` | the `run-report` task | A module plus a CLI: malformed lines, an unreadable file and the exit codes. |
| `lane-of` | the `test-glob-edges` task | Two planned files built on the policy code that is already there, which fails closed. |
| `diff-stat` | the `test-diff-edges` task | A parser where a content line can look like a file header. |

## How an eval is written

- **Green, and in the sandbox folder.** Every eval is a green `feature` flow task that writes its code under `src/evals-sandbox/`. A flow task needs at least one planned file under `src/`, so a task that only wrote docs or tests becomes a small feature on the same code.
- **The pin is older than the eval.** `pin` is a commit on `main` from before the eval file existed. For an eval replayed from a real task, it is also from before that task merged. So the worktree never holds the eval's own checks, or the answer.
- **`doneWhen` is the hidden check.** The stages see the goal, never `doneWhen`. The goal states each behaviour, and `doneWhen` asserts it with a short `node -e` script that runs in the sandbox after the document stage. A flow that loses a detail between stages fails there, and the failure goes back to the develop stage as a retry.
- **Leave no decision open.** A stage that finds an open decision stops the run with `needs_answers`, and a dry run counts that as a fail. State the decision in the goal, or give it in `answers`. Say what is out of scope too, such as input that is cut or malformed.
- **Ask for no docs in the goal.** Every stage reads the whole goal, and the test stage runs before the document stage. A goal that asks for a README line or a guide gets a criterion that no stage can meet in time: the develop and test stages try to write the doc and are refused, or a test looks for a doc that is not there yet.

One round of the flow suite is seven flow runs.

## The baseline

`evals/baseline.json` records, for each eval, pass or fail, retries and output tokens. A run is compared against it. The baseline is red code: only you change it, through a red PR.

The baseline starts empty. Until the first baseline PR merges, every gated PR gets `eval: failure`. This is deliberate, and it fails closed.

## Commands

Run them as `node src/gaia/main.ts eval run ...` (or `pnpm gaia eval run ...`).

- `eval run` runs the evals on `main` and compares them with the baseline.
- `eval run --pr <n>` runs the evals against PR `<n>`. The runner, `evals/` and the baseline come from `main`. From the PR head, only `prompts/**` (routing is data in `prompts/stages/routing.json`), `src/gaia/flow.ts` and `src/gaia/schemas.ts` are taken. The PR's code is never executed. If the PR changes `flow.ts` or `schemas.ts`, the status description says those changes were not exercised.
- `eval run --update-baseline` writes a new baseline from the run. Do this only on purpose, then open a red PR with the new `evals/baseline.json`.

The command exits non-zero on a regression or an error. `--update-baseline` alone does not fail on a regression.

## Regression rules

An eval regresses when any of these holds against the baseline:

- a pass turns into a fail;
- its retries grow by more than 1;
- its output tokens grow by more than 50%.

One regression makes the whole run a failure.

An eval that stopped on the usage limit is `no-result`. It measured the quota and not the prompts, so it is not a regression. It is not a pass either: the run still fails. Run it again after the back-off.

## How the eval status gates PRs

The paths that need an eval are listed under `evalGate` in `policy/risk.json`. They cover prompts and routing.

- When a PR touches those paths, SOBECK requires a commit status `eval` = `success`. It must sit on the **head SHA** and must be **created by the bot login**.
- `eval run --pr <n>` posts that status, and only after a run with no regression on the current head.
- A new push changes the head SHA, so the old status no longer counts. Run it again.
- There is no relay workflow. If the status arrives after your approval, re-approve to make SOBECK check again.

Gated PRs are yellow or red, so they always wait for you. The eval status is one more condition on top of that. It is not a replacement for your review.
