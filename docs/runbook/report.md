# Report runbook

Two commands read the run logs and GitHub. Both run from the repo root as `node src/report/main.ts <command>`. Only the engineer runs them.

Both need a GitHub token for read-only calls. They use `GITHUB_TOKEN` if it is set, otherwise the output of `gh auth token`. Both take `--repo owner/name`; the default is the `origin` remote.

## metrics

```
node src/report/main.ts metrics [--days N]
```

`--days` defaults to 30. It reads `~/.zero-dawn/runs/*.jsonl` and the merged PRs of the bot in the window. It prints JSON and writes `~/.zero-dawn/reports/metrics-<date>.md`.

Per repo and lane (`green`, `yellow`, `red`, or `unknown` when SOBECK left no verdict):

- agent PRs merged: PRs by the bot whose bot commits all carry a valid `Zd-Function` trailer;
- first-pass rate: final records with a PR and no retries, over final records with a PR;
- mean retries per run;
- reverts and escapes since the last change to `policy/levels.json`;
- output tokens per merged PR: all output tokens of the lane over its merged agent PRs;
- behaviour choices per merged PR (second table): the mean number of behaviour choices that the PR's GAIA run made without being asked, with the number of PRs it covers. Only GAIA runs have a final record, so a PR opened by hand is not counted, and a merged PR whose run has no count (an older run) is left out of the mean. `n/a` means no PR is covered;
- parked runs: final records that ended in `needs_answers`;
- estimated quota: total output tokens plus the count of `usage_limit` stops. The Pro plan shows no quota number, so this is an estimate.

Eval records (`kind: "eval"`) are never counted. With no `escaped-bug` labels, the report says "no escapes labelled in N days". That is a prompt to check by hand, not proof that nothing escaped.

## promote

```
node src/report/main.ts promote [--dry-run]
```

It applies the rule from `src/report/promotion.ts`. A lane qualifies when all of these hold:

- at least 20 agent PRs merged after the last commit that touched `policy/levels.json`, each at least 14 days ago;
- none of those PRs is the target of a revert or an escape;
- none of those PRs has an open suspect (see below), and the suspects could be read;
- the lane's effective level allows a move. The legal moves are green 1 to 2, yellow 1 to 2 and yellow 2 to 3. Green never goes past 2. Yellow 2 to 3 is offered only while `YELLOW_AUTO_ENABLED` is on in `src/sobeck/config.ts`.

With `--dry-run`, or when no lane qualifies, it only prints. Otherwise, for each lane that qualifies, it acts as the bot. It makes a scratch worktree from `origin/main`, writes `policy/levels.json`, commits with the `Zd-*` trailers, pushes `zd/aether/promote-<lane>-<date>` and opens a PR labelled `lane:red` and `zd:aether`. The new level is the effective level plus 1, never the file level plus 1. The PR body lists the file level, the effective level and every qualifying PR with its task id, merge date and diff size.

The PR is red, so SOBECK holds it for the engineer. A read error anywhere proposes nothing. When a demotion holds a lane below a level the file already states, nothing is opened, because the file would not change: edit it by hand if you agree.

Yellow 2 to 3 is the one that lets SOBECK clear a yellow PR without an approval. Even then, a yellow PR clears alone only with a passing `review/*` status from the bot for each required reviewer, a passing `eval` status when it touches `evalGate` paths, and every other rule of the gate. Merging the promotion PR is your decision, as for any level.

The commit uses `Zd-Model: claude-none`, because the commit-msg hook accepts only `claude-*` values.

## Suspects

A suspect is a doubt about a merged agent PR in the green or yellow lane. It never demotes. It blocks promotion of its lane until a code owner labels **the suspected PR**:

- `not-escape` dismisses every suspect on that PR;
- `escaped-bug` confirms it. With no `Escape-of: #<n>` line in its body, the PR counts as the escape of itself, and SOBECK demotes its lane.

If both labels stand, `escaped-bug` wins. Create the `not-escape` label the first time you need it.

The four signals are:

- **rework:** within 14 days after the PR merged, a commit of another PR (or of no PR) changed or deleted lines the PR wrote, by `git blame`. Markdown files and reverts are ignored;
- **criterion:** within the same 14 days, a commit removed or reworded an `AC-<id>-<n>` line of a spec that the PR's `Zd-Spec` trailer names;
- **eval:** a suite run on `main` (`eval run` without `--pr`) regressed, and exactly one agent PR touched the `evalGate` paths between the baseline commit and that run. Zero or several PRs leave a note instead. Suite records older than 30 days are not bisected again.
- **diagnosis:** in the last 30 days, MINERVA's finding on a failed run named a commit on `main` as the cause (`causeCommit`). Code keeps the claim only when git resolves it to a commit that is on `origin/main`, and the PR that brought that commit in is the suspect.

`metrics` and the morning summary list the open suspects. The reader uses local git, so run it from a clone: it runs `git fetch origin main` first. Any read error blocks both lanes, and nothing is proposed.
