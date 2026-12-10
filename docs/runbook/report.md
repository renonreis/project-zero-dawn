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
- estimated quota: total output tokens plus the count of `usage_limit` stops. The Pro plan shows no quota number, so this is an estimate.

Eval records (`kind: "eval"`) are never counted. With no `escaped-bug` labels, the report says "no escapes labelled in N days". That is a prompt to check by hand, not proof that nothing escaped.

## promote

```
node src/report/main.ts promote [--dry-run]
```

It applies the rule from `src/report/promotion.ts`. A lane qualifies when all of these hold:

- at least 20 agent PRs merged after the last commit that touched `policy/levels.json`, each at least 14 days ago;
- none of those PRs is the target of a revert or an escape;
- the lane's effective level is 1. The only moves are green 1 to 2 and yellow 1 to 2.

With `--dry-run`, or when no lane qualifies, it only prints. Otherwise, for each lane that qualifies, it acts as the bot. It makes a scratch worktree from `origin/main`, writes `policy/levels.json`, commits with the `Zd-*` trailers, pushes `zd/aether/promote-<lane>-<date>` and opens a PR labelled `lane:red` and `zd:aether`. The new level is the effective level plus 1, never the file level plus 1. The PR body lists the file level, the effective level and every qualifying PR with its task id, merge date and diff size.

The PR is red, so SOBECK holds it for the engineer. A read error anywhere proposes nothing. When a demotion holds a lane below a level the file already states, nothing is opened, because the file would not change: edit it by hand if you agree.

The commit uses `Zd-Model: claude-none`, because the commit-msg hook accepts only `claude-*` values.
