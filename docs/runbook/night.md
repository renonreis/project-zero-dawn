# Night runbook (queue and night loop)

This explains the F2.6 task queue and the F3.4 night loop. The spec is in `docs/architecture/slice-3.md`. Nothing here installs itself: the engineer installs the two `launchd` jobs by hand.

## Queue a task

A task file in `~/.zero-dawn/tasks/` joins the queue with three extra fields:

```json
{
  "queue": true,
  "queueEntry": "2026-12-10T22:00:00Z",
  "dependsOn": ["other-task-id"],
  "dependsOnPr": [42]
}
```

- `queueEntry` is required. A task gets **one attempt per entry**. To run it again, set a newer `queueEntry`.
- `dependsOn` is satisfied when the latest run of that task opened a PR that is merged. `dependsOnPr` names PRs you opened.
- A task file with a `status` field is a proposal and never runs.

## Commands

- `node src/queue/main.ts status` prints each task's state with links to the PRs it waits on.
- `node src/queue/main.ts tick` takes the lock, derives the states, rebases stacked PRs and writes `~/.zero-dawn/queue/state.json`. It starts nothing and calls no model.
- `node src/queue/main.ts tick --now` does the same and then starts **one** ready task. Only the engineer runs this.
- `node src/queue/main.ts night` runs the loop under `caffeinate -i` (idle sleep only). It stops at the first of: a usage limit, the time cap, the run cap, the token cap, two failed runs in a row, or no ready task. Then it writes `~/.zero-dawn/reports/morning-<date>.md`.

### Reviews and evals of open PRs

When the loop has no ready task left (or stops on failed runs), it reads the open bot PRs again, after the safe rebase, and runs two kinds of work under the same caps:

1. **Review.** For each PR that SOBECK calls yellow and that lacks a bot-created `review/*` status for any required reviewer on its head: `gaia review --pr <n>`. There is no `--again`, so a head that already has a status is never reviewed twice by the loop.
2. **Eval.** For each bot PR that touches `evalGate` paths and has no bot-created `eval` status on its head: `gaia eval run --pr <n>`. Evals run after the reviews.

Each one counts as a run and its output tokens count toward the caps. The loop stops this step at the first usage-limit signal, a back-off, or a spent cap. A loop that already stopped on a cap or a usage limit does none of it. A PR that cannot be read, or that has no SOBECK verdict yet, is skipped and listed in the summary. If main's policy cannot be read, no eval is planned.

The 5-minute tick never does any of this: it calls no model.

The morning summary has a section, "Reviews and evals of open PRs", with each PR, the kind, the outcome and the tokens.

States: `waiting` (names what it waits on; a red PR means you are the blocker), `ready`, `blocked` (a dependency PR was closed unmerged), `done`, `needs-engineer` (its one attempt did not open a PR).

## Caps

`~/.zero-dawn/config.json` is optional. Defaults:

```json
{ "night": { "maxHours": 5, "maxRuns": 6, "maxOutputTokens": 400000, "maxConsecutiveFailures": 2 } }
```

A file that is not valid refuses to run the night loop.

## Install the jobs

The plists in `ops/launchd/` use two placeholders: `__REPO__` (this checkout) and `__HOME__` (your home directory).

```sh
mkdir -p ~/.zero-dawn/logs ~/Library/LaunchAgents
for name in dev.zerodawn.queue-tick dev.zerodawn.night; do
  sed -e "s|__REPO__|$PWD|g" -e "s|__HOME__|$HOME|g" "ops/launchd/$name.plist" \
    > ~/Library/LaunchAgents/$name.plist
  launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/$name.plist
done
```

`launchd` has a short `PATH`. The plists set `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`. Edit it if `node`, `gh`, `pnpm` or `claude` live elsewhere.

The tick runs every 5 minutes. The night loop starts at 01:00. The Mac must be awake and logged in: `caffeinate` does not stop lid-close or low-power sleep.

## Stop them

```sh
for name in dev.zerodawn.queue-tick dev.zerodawn.night; do
  launchctl bootout "gui/$(id -u)/$name"
  rm ~/Library/LaunchAgents/$name.plist
done
```

To stop a loop that is running now, `bootout` the night job and end its process. To stop the queue from starting anything, remove `queue: true` from the task files, or write a future time in `~/.zero-dawn/backoff-until`.

A leftover `~/.zero-dawn/queue.lock` is taken over after 6 hours or when its process is gone.

## Safe rebase

When a dependency PR merges, the tick rebases the PR stacked on it, but only if the bot opened it, it has no review, its head is a `zd/*` branch of this repo and its base is `main`. It rebases in a scratch worktree with hooks off, installs nothing, aborts on any conflict, and pushes with `--force-with-lease` on the head it saw. A PR with a review is never rebased: it shows as `needs-engineer-rebase`.
