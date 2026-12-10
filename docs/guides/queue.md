# Queuing tasks

How to queue a task so the night loop runs it. Spec: [slice 3](../architecture/slice-3.md). Install and stop steps: [night runbook](../runbook/night.md).

## Queue a task

Add these fields to a task file in `~/.zero-dawn/tasks/`:

```json
{
  "queue": true,
  "queueEntry": "2026-12-10T22:00:00Z",
  "dependsOn": ["other-task-id"],
  "dependsOnPr": [42]
}
```

- `queue`: `true` puts the task in the queue.
- `queueEntry`: a timestamp, required. A task gets **one attempt per entry**. To run it again, set a newer `queueEntry`.
- `dependsOn`: task ids. Each is met when the latest run of that task opened a PR that is merged into `main`.
- `dependsOnPr`: PR numbers you opened yourself.

A task file with a `status` field is a proposal and never runs.

## The five states

| State | Meaning |
|-------|---------|
| `waiting` | It names the PRs it waits on. If a red PR is listed, you are the blocker. |
| `ready` | Every dependency is met. |
| `blocked` | A dependency PR was closed without being merged. |
| `done` | The run opened a PR. |
| `needs-engineer` | Its one attempt ended any other way. Set a new `queueEntry` to queue it again. |

## Commands

Run them as `node src/queue/main.ts <command>`.

- `queue status` prints each task's state, with links to the PRs it waits on.
- `queue tick` runs every 5 minutes through `launchd`. It takes the lock, derives the states, rebases stacked PRs and writes `state.json`. It starts nothing and calls no model.
- `queue tick --now` does the same, then starts **one** ready task. Only you run this.
- `night` runs the loop under `caffeinate -i`, which stops idle sleep only. It starts ready tasks one at a time. It stops at the first of: a usage limit, the time cap, the run cap, the token cap, two failed runs in a row, or no ready task. Then it writes the morning summary. `launchd` starts it at 01:00.

Caps are optional and live in `~/.zero-dawn/config.json`. See the runbook for the defaults.

## Where things live

- State: `~/.zero-dawn/queue/state.json`
- Morning summary: `~/.zero-dawn/reports/morning-<date>.md`. It lists merged PRs, PRs waiting on you, the queue states, MINERVA inbox notes, runs, tokens used and the stop reason.
