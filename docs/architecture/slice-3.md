# Slice 3 architecture: measure and run unattended

This file explains how to build slice 3 of [the scope](../scope/scope.md). It covers F2.6 (the task queue) together with F3.1 to F3.4, because the night loop runs tasks from that queue. Earlier work: [slice 1](slice-1.md), [slice 2](slice-2.md), and the exit reports in `docs/pilot/`.

Written 2026-12-10 by ELEUTHIA (architect, Opus). A Sonnet model cross-checked the draft and found 4 blocking issues, 5 should-fix issues and 1 nit. All of them are applied below.

## Choices at a glance

| Topic | Choice | Why |
|-------|--------|-----|
| What is red | PR 1 is policy only. It makes `src/report/**`, `src/queue/**`, `evals/**` and `policy/levels.json` red before any of their code exists. | Code that decides promotions must never be green, not even in the PR that adds it. |
| Levels | `policy/levels.json` (red) holds the level per lane for each repo. SOBECK reads it for green and yellow alike. | A promotion is a visible, versioned change that the engineer merges (A6). |
| Demotion | SOBECK computes it on every verdict. A read error means N1. | "Drops the lane one level at once" (A6), and it fails closed. |
| Promotion | The pure rule lives in red code. The bot opens a red PR that sets the level to effective level + 1, with the evidence. | Only the engineer can raise autonomy. |
| Queue | `dependsOn` and `dependsOnPr`. Each queue entry gets one attempt, and any outcome other than `pr_opened` stops the task for the engineer. | No retry loop can spend quota unattended. |
| Who starts tasks | Only `gaia night`, or `gaia queue tick --now` run by the engineer. The 5-minute tick only marks tasks ready and rebases. | A4: unattended quota use happens only in the night window. |
| Evals | The runner and baseline come from `main`. Only the PR's prompts and routing are under test. A bot-posted `eval` status on the head SHA is checked by SOBECK. | The gate cannot be fed its own baseline. |

## Lanes and levels

The scope's ladder applies per lane (A6):
- **green** auto-merges at N2;
- **yellow** auto-merges at N3, and only once slice 4's review gate exists;
- **red** never automates (D7);
- N4 is a per-repo backlog level (slice 6).

So in slice 3 the only legal moves are **green 1 ↔ 2** and **yellow 1 ↔ 2**. The promotion engine proposes only green 1 → 2 and yellow 1 → 2. Raising yellow to 3 is out of scope until slice 4.

`policy/levels.json`:

```json
{ "version": 1, "repos": { "renonreis/project-zero-dawn": { "green": 2, "yellow": 2 } } }
```

A value outside the legal range, or an unreadable file, counts as N1.

## F3.2 Effective level and demotion (SOBECK)

The **effective level** is `max(1, fileLevel − demotions)`. SOBECK computes it from the **base branch** on every verdict.

`demotions` counts the reverts and escapes in that lane since the last commit on `main` that changed `policy/levels.json`:

- **Revert.**
  - A commit on `main` whose body has `This reverts commit <sha>`, mapped to its PR with `GET /commits/{sha}/pulls`.
  - Or a PR that a code owner labelled `reverted`, for fix-forwards and rebased SHAs.
- **Escape.** A PR that a code owner labelled `escaped-bug` and whose body says `Escape-of: #<n>`.
- **Main break.** A strong signal that needs no label. A commit on `main` breaks it when its newest `checks` push run concluded `failure` and its first parent's newest run concluded `success`. The newest run of a SHA is the one with the latest `created_at`, then the highest `run_attempt`, and it counts only when completed.
  - SOBECK reads every commit on the base branch since the window start. It reads the runs in bulk, from `GET /actions/workflows/checks.yml/runs?branch=<base>&event=push&created=>=<window start - 1 day>`, a few paginated calls for the whole window (the extra day gives the first commit its parent's run). Then it maps a breaking commit to its merged PR with `GET /commits/{sha}/pulls`. It counts only when that PR's author is the bot. The lane comes from the `sobeck-gate` verdict on that PR's head SHA, as for reverts.
  - **Skipped, not failed.** A commit whose `checks` run is missing or not completed (the next verdict sees it). A commit whose parent has no completed run: nothing can be attributed, so the verdict logs a reason.
  - **Fail closed.** Any request failure, more than `MAX_MAIN_COMMITS = 1000` commits in the window, ten full pages of runs (the list may be cut), a 403 or 404 from the runs endpoint ("cannot read Actions runs (needs actions: read)"), a breaking bot commit that maps to no merged PR, or an unknown lane.
  - A PR counts once, even if it also has a revert. The reason reads `main-break #<n> (<lane>)`, and `src/report` counts it as a revert.
- **Who applied a label.** This is read from the issue-events API.
  - A label counts if a code owner ever applied it.
  - A removal counts only if a code owner made it, so the bot cannot unlabel its way up.

**Fail closed.** Any read error, truncated list or unmapped revert gives an effective level of **N1**, with the reason in the verdict.

**Effect.**
- Green below N2 is held and needs approval.
- Yellow is held below N3, which in slice 3 means always.
- When the night loop or `report metrics` sees a lane drop, it turns off auto-merge on the open bot PRs in that lane.

**Branch cleanup.** When SOBECK merges a green PR itself, it deletes the head branch. API merges do not trigger GitHub's auto-delete.

## F3.1 Metrics from logs

- **Agent PRs.** Merged PRs whose author is the bot and whose commits pass the SOBECK trailer check. Branch names alone do not count.
- **Inputs.** `~/.zero-dawn/runs/*.jsonl` and read-only GitHub data. Records with `kind: "eval"` are excluded.
- **Report.** `pnpm report metrics [--days N]` prints JSON and writes `~/.zero-dawn/reports/metrics-<date>.md`. Per repo and lane, it shows:
  - agent PRs merged;
  - first-pass rate;
  - retries per run;
  - reverts;
  - escapes;
  - output tokens per merged PR;
  - estimated quota use: total tokens plus the count of usage-limit stops.

  The Pro plan exposes no quota number, and the report says that its quota figure is an estimate.
- **Missing labels.** With no `escaped-bug` labels in the window, the report prints "no escapes labelled in N days". This is a prompt for the engineer, not proof that nothing escaped.
- **Protected logs.** The metrics trust the JSONL logs because model sessions cannot write them: the sandbox and the hooks deny `~/.zero-dawn`. A test pins that rule.
- **Stage blame.** It comes with this PR: a failed final gate is recorded against the stage whose gate ran, such as `document`, not against the stage the edge returns to.

## F3.2 Promotion rule

`src/report/promotion.ts` holds a pure rule. Its thresholds are **20** and **14**, kept as constants in red code. A lane qualifies when:
- it has at least 20 agent PRs merged at its effective level since the last change to `policy/levels.json`;
- every one of those PRs was merged **at least 14 days ago**;
- none of them has a revert or an escape.

`pnpm report promote` evaluates the rule. When a lane qualifies, the bot opens **a red PR** that sets that lane to **effective level + 1**. The PR body holds:
- the file level and the effective level;
- the list of PRs, with their task ids and diff stats.

The engineer can see there whether 20 small PRs are enough. No other code writes `policy/levels.json`.

The tests cover these edges:
- 19 PRs against 20 PRs;
- a PR merged 13 days ago against 15 days ago;
- a revert on day 13 against day 15;
- an escape outside the window;
- after a demotion, the promotion writes effective + 1 and never jumps two steps;
- a read error gives N1.

## F2.6 Task queue

**Fields.** A queued task (`queue: true`) has:
- `dependsOn: [task-id]`, satisfied when the latest final record of that task has a `pr` that was merged into `main`;
- `dependsOnPr: [number]`, for PRs the engineer opened;
- `queueEntry`, a timestamp.

**States.** Code derives one of these:

| State | Meaning |
|-------|---------|
| `waiting` | It names the PRs it waits on. A waiting red PR means the engineer is the blocker. |
| `ready` | Every dependency is met. |
| `blocked` | A dependency PR was closed without being merged. |
| `done` | The run opened a PR. |
| `needs-engineer` | Its one attempt ended any other way. Re-queuing it needs a new `queueEntry`. |

**`pnpm gaia queue tick`.** It runs every 5 minutes through `launchd`. It never calls a model. It:
1. takes a lock (a PID plus a timestamp, stale after 6 hours);
2. derives each task's state;
3. rebases stacked PRs (below);
4. **starts nothing**, unless `--now` is given, which only the engineer uses.

**`pnpm gaia queue status`.** It prints the states, and the morning summary includes them. This is the contract for "the engineer is told what it waits on".

**Rebase of stacked PRs (safe mode).** The tick rebases only PRs that meet all of these:
- the author is the bot;
- no review exists;
- the base was a dependency that just merged.

It rebases in a scratch worktree, with `-c core.hooksPath=/dev/null`, and runs no install and no scripts. It aborts on any conflict. It pushes as the bot with `--force-with-lease=<branch>:<expected old head>`. The push re-triggers `checks`, and SOBECK judges the new head.

A PR that already has a review is never rebased automatically, because a rebase drops an approval. It is listed for the engineer instead.

## F3.4 Night loop and morning summary

**`pnpm gaia night`.** `launchd` starts it at 01:00 by default. It runs `caffeinate -i`, which prevents idle sleep only: it does not stop lid-close or low-power sleep. It starts ready tasks **one at a time** and stops on the first of these:
- a usage-limit signal (A4);
- 5 hours of wall time;
- `night.maxRuns` runs (default 6);
- `night.maxOutputTokens` output tokens (default 400k);
- **2 runs in a row** that end in neither `pr_opened` nor `no_changes`. This also covers a usage limit the detector misses.
- no ready task left.

**Morning summary.** `~/.zero-dawn/reports/morning-<date>.md` lists:
- the PRs merged by `github-actions` since the loop started;
- the PRs that wait on the engineer, with links;
- the queue states;
- the MINERVA inbox notes;
- the runs and their outcomes;
- tokens used and any stop reason.

The default caps live in `~/.zero-dawn/config.json`, which the engineer owns and which sits outside the repo.

## F3.3 Eval suite

**`evals/` (red).** It holds the pinned tasks (three at first, seven since four came from real tasks; see the [eval guide](../guides/eval.md)) and `baseline.json`. The baseline records, for each eval, pass or fail, retries and output tokens. Only the engineer runs `--update-baseline`, through a red PR.

**`pnpm eval run --pr <n>`.** It works like this:
- The eval runner, `evals/` and the baseline come from the **main control copy**.
- The code under test comes from the PR head, but only `prompts/**`, `src/gaia/flow.ts` and `src/gaia/schemas.ts`. GAIA checks them out in a scratch worktree with hooks off.
- Each eval runs the flow in **dry-run mode**: no push and no PR. Its records carry `kind: "eval"`.
- A **regression** is any of these:
  - a pass turns into a fail;
  - retries grow by more than 1;
  - output tokens grow by more than 50%.

**Gate.**
- The path list lives in `policy/risk.json` under a new `evalGate` key. The PR changes the policy file, so it is red.
- When a PR touches those paths, SOBECK requires a commit status `eval` = `success`. That status must sit **on the head SHA** and must be **created by the bot login**.
- GAIA posts the status only after a run with no regression on that head.
- A small relay workflow on the `status` event (permissions `{}`) makes SOBECK re-run when the status arrives.

**As built (2026-12-10).**
- **No relay workflow.** The bot cannot push `.github/workflows`. Every gated PR is yellow or red, so the engineer's approval re-runs SOBECK, and SOBECK checks the `eval` status at that point. If the eval status arrives after the approval, re-request the check by re-approving.
- **Model routing is data.** It lives in `prompts/stages/routing.json`, validated strictly and loaded from the control copy. For a PR, the eval candidate takes `prompts/**` from the PR head, so routing and prompt changes are really exercised.
- **PR code is not executed.** The runner never runs the PR's `flow.ts` or `schemas.ts` in the process that can reach the bot key. When a PR changes them, the status description says that those changes were not exercised.
- **First baseline.** `evals/baseline.json` starts empty. Until the first baseline PR merges, every gated PR gets `eval: failure`, which fails closed.

**App permission.** Posting statuses needs the GitHub App to gain **Commit statuses: write**. That is a bot-permission change, which the engineer makes in the App settings.

**Known limit.** The status is exactly as trustworthy as GAIA's code and the bot key on the Mac. Model sessions never hold the token.

## PR plan

| # | PR | Lane |
|---|----|------|
| 1 | Policy only. Red paths `src/report/**`, `src/queue/**` and `evals/**`; `policy/levels.json`; CODEOWNERS regenerated. | red |
| 2 | SOBECK: effective level for green and yellow, computed demotion that fails closed, branch cleanup after its own merges. | red |
| 3 | F3.1 metrics, stage blame, and the F3.2 promotion rule with `promote`. | red |
| 4 | F2.6 queue (states, tick, lock, safe rebase, status) and F3.4 night loop with the morning summary and `launchd` plists. The engineer installs the plists. | red |
| 5 | F3.3 eval suite: dry-run flow, runner, `eval` status, relay workflow, `evalGate`. Before this PR, the engineer adds the App permission. | red |
| 6 | Slice 3 exit: one night run on the queue, a metrics report, a promotion dry run, and one eval run. | green |

`pnpm gaia clean`, which removes kept worktrees with the engineer's `--yes`, is deferred to slice 4.

## Engineer decisions (2026-12-10)

Strong escape signals were chosen on 2026-12-10: reverts and "`main` broke right after a bot PR merged". Suspect signals came next: rework by blame, a changed acceptance criterion, and an eval regression bisected to one agent PR. A suspect blocks promotion of its green or yellow lane but never demotes, until a code owner labels the suspected PR `not-escape` (dismiss) or `escaped-bug` (confirm, and then the PR is the escape of itself). Red and lane-less PRs get no suspects, because they have no level. A fourth suspect comes from MINERVA: its finding may name a commit on `main` as the cause (`causeCommit`), chosen from the recent commits the diagnosis prompt lists, and code checks it with git before the run record keeps it. See `docs/runbook/report.md`.

1. **A6 window.** Each of the 20 PRs must have been merged at least 14 days ago, with no revert or escape linked to it.
2. **Escapes.** For now, only a code owner's `escaped-bug` label with `Escape-of: #<n>` counts. A code owner's `reverted` label is the fallback for undetected reverts. **To revisit:** the engineer expects better signals that do not depend on manual labelling, so this comes back before promotions start mattering. Candidates:
   - a later PR whose spec or tests touch the same criterion ids, or the same files, within the window;
   - failing evals that are bisected to a merged PR;
   - MINERVA findings that name a merged PR as the cause.
3. **Night window and caps.** Start at 01:00 and stop at the first of: a usage-limit signal, 5 hours, 6 runs, 400k output tokens, or 2 failed runs in a row. The loop uses `caffeinate`; `pmset` is not used. The engineer can change the values in `~/.zero-dawn/config.json`.
4. **App permission.** The engineer adds **Commit statuses: write** to `zd-factory-bot` before PR 5.
