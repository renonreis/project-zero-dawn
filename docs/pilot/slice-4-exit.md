# Slice 4 exit report

Run on 2026-12-10 against the live `project-zero-dawn` repo. The proof PR was #60. It is a one-line change to `prompts/stages/document.md`, opened by the bot as `aether`, which makes it yellow.

## Result: F4.1 to F4.3 pass; F4.4 stays open by decision

| Check | Evidence |
|---|---|
| **F4.1** A cross-model review with findings in a fixed schema | The commit was written by Opus, so SOBECK required `review/sonnet`. `pnpm gaia review --pr 60` ran a read-only Sonnet session. The finding came back valid, with 0 findings, and the bot posted `review/sonnet` = `success` and one comment. The session used 180 to 330 output tokens per run. |
| **F4.2** Yellow merges only with valid reviews, the eval and N3; a missing review blocks | Before any review, the verdict said `review/sonnet: no status on the head commit`. At N2 with every review and eval in place, it still said `yellow at N2 (file level): needs approval`. A code owner's approval then gave `yellow: cleared`, and the PR merged. |
| **F4.2** The gate re-runs on its own | Every `review/*` and `eval` status started SOBECK through the `status` trigger (#58), with no human action. #60 got 8 verdicts, all on its head SHA. |
| **F4.3** New dependencies and public APIs raise the lane | Covered by tests in `test/sobeck/triggers.test.ts`. In this repo, `package.json` is red and `publicApi` is empty, so there was nothing to trigger live. Slice 5 is where it matters. |
| **F4.4** Yellow reaches N3 through the promotion engine | **Open.** The engineer decided on 2026-12-10 that F4.4 waits for 20 mature yellow agent PRs and that slice 5 may start first. The engine has the yellow 2→3 move, and `YELLOW_AUTO_ENABLED` is on. |

## Problems the live runs found, and fixed

| Found | Fix |
|---|---|
| The eval gate held #60 twice. The cause was an old weakness in the flow, not the prompt change. Sometimes the `test` stage left a test file unformatted, so `pnpm check` failed. The retry then went to `develop`, which may not touch tests, so the task ran out of retries. It hit `clamp` once and `parse-duration` once. Before this, it passed by luck. | GAIA formats the code files a stage wrote before the stage commits (#61). |
| #61 formatted the files on disk, but the commit took the index. The next stage then saw the formatting as its own change, the ownership rule asked for a revert, and `slugify` failed. The unit test used a fake `exec`, which records calls but has no index. | The formatted files are staged again before the commit (#62). It was checked end to end in a real worktree. Changes to GAIA's git or file handling now get that probe before the PR. |
| A review started right after a push read the old head. It stopped with "PR moved while it was read" and posted `failure`. That is fail-closed, but the failure also went on `review/opus`, which #60 did not need. | Running the review again once GitHub showed the new head passed. See the known gaps. |

## Cost

- **Reviews:** 4 runs on #60. Two reached the model, with under 400 output tokens each.
- **Evals:** 4 runs on #60, about 13k to 17k output tokens each. Only the last run had both fixes and passed 3 of 3.

## Known gaps

- **Failures on reviewers that were not needed.** When the review runner fails before it knows the required set, it posts `failure` on every review context. SOBECK ignores contexts that are not required, so this is harmless, but it adds noise. The fix: post only on the required contexts, or on none when they are unknown.
- **Few yellow PRs here.** The `feature` flow's architect plans only files under `src/`, and `src/` is never yellow in this repo. Today only single-task runs make yellow PRs, so F4.4 will take a while.
- **The review sandbox is untested against an attack.** The read denials outside the scratch tree are configured and the session has no tokens, but no live test has tried to read outside it yet.
- **launchd is still not installed.** The night loop's new review and eval step has been tested only with fakes. It first runs live when the engineer turns on the schedule, or runs `night` by hand.
