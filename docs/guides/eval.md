# Running the evals

How to check that a change to prompts or routing did not make GAIA worse. Spec: [slice 3](../architecture/slice-3.md). Companion guide: [queuing tasks](queue.md).

## What an eval is

An eval is a small pinned task in `evals/` (`clamp`, `parse-duration` and `slugify`). Each eval runs the GAIA flow in **dry-run mode**: nothing is pushed and no PR is opened. Its run records carry `kind: "eval"`, so the metrics report never counts them.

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
