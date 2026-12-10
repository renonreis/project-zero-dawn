# Slice 1 architecture: pilot pipeline

How to build slice 1 of [the scope](../scope/scope.md): the tools, the file layout, the trust boundaries, and the order of the PRs. The scope says what to build. This file says how.

Written 2026-12-09 by ELEUTHIA (architect, Opus). A Sonnet model cross-checked it. That review found 4 blocking issues and 8 that should be fixed, and all of them are applied below. Statements marked **verify** are believed true but must be proven live in the PR named next to them before anything relies on them.

## Choices at a glance

| Topic | Choice | Why |
|-------|--------|-----|
| Language | TypeScript on Node 24, run directly through Node's type stripping | One language for the gate, the hooks and GAIA. No build step. Node ships on the Mac and on GitHub runners. |
| Dependencies | None at runtime. Dev only: `typescript` and `@types/node` (type check) and `@biomejs/biome` (format and lint), installed with pnpm | Every dependency in the gate is attack surface. Node has a test runner (`node --test`), JWT signing (`node:crypto`) and `fetch` built in. |
| Glob matching | A small matcher of our own, not `path.matchesGlob` | `matchesGlob` is still experimental, skips dot-folders by default and is case-sensitive. Any of those would let a red file count as unmatched, which means green. |
| Policy format | JSON, `policy/risk.json` | Node parses it with no dependency. Reviewable in a PR. |
| Gate trigger | `workflow_run`, after `checks` (every PR push or edit) and after `sobeck-review` (every review) | `workflow_run` always runs workflow code from `main`, so a PR cannot change the gate that judges it. GitHub blocks `pull_request_target` on public repos by default (found live on 2026-12-09), and this design does not need it. |
| Who commits | GAIA, not the model | The model only edits files. Code commits, pushes and opens the PR, so git, `gh` and every token stay away from the model. |
| Where gate code runs on the Mac | From a pinned copy of `main` outside the run's worktree | The model edits the worktree, so nothing that judges the model may run from it. |
| Merge method | Rebase, with linear history required | Keeps every commit and its `Zd-*` trailers on `main`. Squash would fold the trailers into a list. |
| Task files and run logs | `~/.zero-dawn/tasks/` and `~/.zero-dawn/runs/YYYY-MM.jsonl` on the Mac | Task files hold shell commands that GAIA runs, so the model must not be able to write them. Both stay outside the public repo, since slice 5 will name another repo. |
| Bot key | macOS Keychain | Never on disk in plain text, never in the repo. |

## Repo layout

```
policy/risk.json            risk policy (red)
src/policy/                 policy loader, glob matcher, lane math (red: the gate and the hooks use it)
src/sobeck/                 the gate: lane, verdict, labels, auto-merge (red)
src/hooks/                  Claude Code hook handlers (red)
src/githooks/               commit-msg logic (red)
src/gaia/                   run harness, run settings, sandbox profile (red, see open point 1)
githooks/commit-msg         thin shell entry that calls src/githooks (red)
.claude/settings.json       hook registration for interactive sessions (red)
.github/workflows/          sobeck.yml, sobeck-review.yml, checks.yml (red)
.github/CODEOWNERS          (red)
.github/rulesets/main.json  versioned ruleset definition (red)
test/                       tests and fixtures (green)
package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig*.json, biome.json*, .npmrc, .nvmrc, .node-version   check definitions (red, see open point 2)
```

Commands, added to `AGENTS.md` by the first code PR:

- `pnpm check`: Biome check plus `tsc --noEmit`.
- `pnpm test`: `node --test`.
- `pnpm format`: Biome format, in place.

The package manager is pnpm, pinned in `packageManager`. `pnpm-workspace.yaml` refuses dependency versions younger than 14 days (`minimumReleaseAge`) and lets no dependency run install scripts (`onlyBuiltDependencies: []`, `strictDepBuilds`). Both settings are red.

## F1.2 Risk policy file

```json
{
  "version": 1,
  "lanes": {
    "red": {
      "paths": ["policy/**", "src/policy/**", "src/sobeck/**", "src/hooks/**", "src/githooks/**", "src/gaia/**", "src/ruleset/**",
                "githooks/**", "**/.claude/**", ".github/**", "**/AGENTS.md", "**/CLAUDE.md",
                "package.json", "package-lock.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.*", "tsconfig*.json", "biome.json*", ".npmrc", ".nvmrc",
                ".node-version", ".gitattributes", ".tool-versions", ".gitmodules", ".mcp.json", "**/CLAUDE.local.md", ".husky/**",
                "**/auth/**", "**/billing/**", "**/migrations/**", "**/secrets/**", "**/.env*"],
      "content": ["-----BEGIN [A-Z ]*PRIVATE KEY-----", "gh[pousr]_[A-Za-z0-9]{20,}", "github_pat_[A-Za-z0-9_]{20,}", "sk-ant-[A-Za-z0-9-]{20,}"]
    },
    "yellow": { "paths": ["prompts/**", "skills/**"], "content": [] },
    "green":  { "paths": ["docs/**", "test/**", "**/*.md"], "content": [] }
  }
}
```

Rules, all in `src/policy/` as pure functions:

1. A file's lane is the highest lane whose path globs match it. A content pattern that matches any added line also raises the lane. The order is red > yellow > green.
2. A file that matches nothing is unmatched and counts as green.
3. A diff's lane is the highest lane among its files. A rename counts both the old and the new path. A deleted file counts its old path.
4. Paths are normalised first: separators unified, compared case-insensitively (the Mac's file system is case-insensitive), and `..` segments rejected as red. `*` and `**` match names that start with a dot.
5. Any problem (unreadable policy, bad JSON, a bad regex, an unknown `version`) returns red with a reason. Nothing in this module throws past its boundary.

The repo-wide key check from F1.1 reuses the same content patterns: `pnpm test` scans every tracked file with them.

Fixture tests (F1.2): one file per lane; mixed diffs; unmatched files; a secret pattern in a green path; renames out of a red path; deletes; dot-folders; mixed case; `..`; and each fail-closed case. One test also checks that every file which changes what `pnpm check` or `pnpm test` does is red.

## F1.3 SOBECK v1

### Trust boundary

`sobeck.yml` runs only on `workflow_run`, when `checks` or `sobeck-review` completes for a PR. `checks` runs on `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`, `edited`), and `sobeck-review` runs on every review. `workflow_run` always runs the workflow file from the default branch. The job, named `sobeck-eval`:

1. checks out `main` (never the PR head) and runs `node src/sobeck/main.ts`;
2. finds the open PR whose head is the triggering run's head SHA (`GET /commits/{sha}/pulls`);
3. reads the PR's file list and patches from the REST API (`GET /pulls/{n}/files`, paginated);
4. never executes, imports or installs anything from the PR.

If a PR breaks or renames `checks.yml`, the gate never runs and the required `sobeck` check stays missing, so the PR stays blocked. That fails closed.

The job's `GITHUB_TOKEN` has `contents: write` (needed to enable auto-merge), `pull-requests: write` and `checks: write`, and nothing else. Every action is pinned to a full commit SHA. The repo holds no Actions secrets.

### The `sobeck` check

SOBECK posts a **new** check run named `sobeck` on every evaluation, through the Checks API, and GitHub reads the latest one. (Until 2026-12-10 it updated one run by id. That broke when `checks` ran again on the same commit: GitHub started a new check suite and ignored the run left in the old one, so the required `sobeck` check went missing and PR #29 stayed blocked.) The required check is this run, not the job. A held PR gets the conclusion `action_required`, which still blocks a required check but reads as "waiting for the engineer". A gate error gets `failure`, so a crash fails closed. **Confirmed live (2026-12-09, PRs #7 to #11):** GitHub resolves the required check from this single updated run. On #8, an approval moved it from held to "red: cleared" in place, and the PR became mergeable.

### Verdict

| Lane | Condition | Check result | Effect |
|------|-----------|--------------|--------|
| green | always | success | label `lane:green`, enable auto-merge (rebase) |
| yellow | the lane's level is N2 (all of slice 1) | success only if a code owner approved the current head | label `lane:yellow`, otherwise held |
| red | always | success only if a code owner approved the current head | label `lane:red`, otherwise held |
| any | the API returned a truncated list (over 3000 files) or a file with no patch (binary, too large, mode change or symlink) | treated as red | held |
| any | the gate itself errors | failure | held (fail closed) |

"A code owner approved the current head" means:

- take each reviewer's latest review that is not a plain comment;
- that review is `APPROVED`, is not dismissed, and its `commit_id` equals the PR's head SHA;
- the reviewer is a login that CODEOWNERS lists for the red paths.

GitHub checks that identity on its server, so the bot cannot fake it (D5). A later `CHANGES_REQUESTED` from the same reviewer cancels the approval.

The engineer cannot approve their own PRs. Their red PRs fail the check and merge through the bypass from A9.

### Hardening after the cross-model review (2026-12-10)

A Sonnet review of SOBECK found two blocking gaps and several smaller ones. The gate now enforces these rules:

- **Green clears alone only for a trusted author on a branch of this repo.** A trusted author is the bot or a code owner. A green PR from a fork or from any other account keeps its lane but needs a code-owner approval.
- **A PR whose base is not the default branch is red.**
- **One check run serves every PR with the same head SHA.** When several open PRs share a head, SOBECK holds all of them.
- **Each run first marks the check "evaluating"** (Action required), so a stale success cannot outlive an outage or a revoked approval. Before writing a verdict, it re-reads the PR. If the head moved while judging, it writes nothing: the new head gets its own run.
- **SOBECK marks its check runs** with `external_id: sobeck-gate`, and it never reuses a run, its own or another's (see "The `sobeck` check").
- **More red paths:** `.tool-versions`, `.gitmodules`, `.mcp.json`, `**/CLAUDE.local.md` and `.husky/**`.
- **Stricter workflow tests:** no event data in a run step, env or input (script injection), no checkout of another repository, and exactly three write scopes on the gate job.

### Re-check after a review

A review does not trigger `checks`, so a separate relay covers it:

- `sobeck-review.yml` runs on `pull_request_review`, declares `permissions: {}`, and does nothing except exist. It makes no decisions.
- When it completes, `sobeck.yml` runs from `main` again. It finds the PR from the run's head SHA and updates the same `sobeck` check run.

If a PR tampers with `sobeck-review.yml`, the worst outcome is that the re-check never fires and the PR stays held. That fails closed. The PR also touches `.github/`, so it is red anyway, and the bot cannot push it (see F1.4).

### Labels and branch check

SOBECK sets `lane:<lane>` and, for branches named `zd/<function>/<slug>`, `zd:<function>`. When the PR author is the bot and the branch does not match `^zd/(demeter|poseidon|eleuthia|hephaestus|hades|artemis|apollo|aether|minerva)/[a-z0-9][a-z0-9-]*$`, the verdict is red (F1.6).

### Tests

- Unit tests on the verdict function with fixture PR data:
  - a green PR is cleared;
  - a red PR is held;
  - a red PR approved on an old SHA is held;
  - a red PR approved on the head SHA is cleared;
  - an approval followed by `CHANGES_REQUESTED` is held;
  - a PR that edits `src/sobeck/` is held;
  - a rename out of `.github/` is held;
  - a fake `Approved-by:` trailer and an `APPROVED` file in the diff change nothing.
- A workflow test fails if any workflow checks out the PR head (`github.event.pull_request.head`, `github.head_ref`) while holding a write token.
- The live checks come in F1.8.

## F1.4 GitHub protection

`.github/rulesets/main.json` stores the ruleset in the REST API's shape. `pnpm ruleset:apply` sends it with the engineer's own `gh` login. That is a red action, so the engineer runs it, or tells the agent to run it in an interactive session.

The ruleset targets `main` and contains:

- `pull_request`:
  - 0 required approvals in general, with code-owner review required;
  - stale approvals dismissed on push. "Approval of the most recent push" stays off: it demands an approval even when 0 are required, which blocked the first green PR (#10) on 2026-12-09. SOBECK already requires the approval to be on the head SHA;
  - allowed merge method `rebase`.
- `required_status_checks`: `sobeck` and `checks`, both from GitHub Actions, strict (the branch must be up to date).
- `required_linear_history`, `non_fast_forward` (no force push) and `deletion`.
- Bypass actors: the repository admin role (`RepositoryRole`, id 5), mode `pull_request` (A9). The engineer is the repo's only admin. The App has no role, so it is not covered. A personal-account repo cannot name a single user as a bypass actor.

**Confirmed live (2026-12-09):**

- The `RepositoryRole` bypass in `pull_request` mode is accepted. GitHub reports `current_user_can_bypass: pull_requests_only` for the engineer.
- With 0 required approvals, a PR that touches a CODEOWNERS path requests the code owner and stays blocked until approved (#8, #11).
- `require_last_push_approval` must stay off. With it on, the first green PR (#10) stayed blocked after SOBECK cleared it.

The forgery test in F1.8 still has to run against the live repo.

`CODEOWNERS` assigns every red path in the policy to the engineer. A test checks that each red path glob in `policy/risk.json` has a matching CODEOWNERS line, so the two files cannot drift apart. Content-pattern red has no CODEOWNERS line, because CODEOWNERS only sees paths. SOBECK's verdict holds those PRs.

Defence in depth for a red change:

- the code-owner review that the ruleset requires;
- SOBECK's verdict;
- the App's missing `workflows` permission, which makes GitHub refuse any bot push that touches `.github/workflows/`.

Repo settings, set once by the engineer: allow auto-merge on; allow rebase merge on; squash and merge commits off; delete head branches on.

## F1.1 Bot identity

The engineer creates the App under their personal account, with a neutral name (A10). Settings:

- Repository permissions: Contents read and write, Pull requests read and write, Metadata read. Nothing else, so no Workflows, Administration, Checks or Actions.
- No webhook. Installed on `project-zero-dawn` only.
- The private key goes into the Keychain as one line of base64. The command goes to `security` through stdin, so the key never appears in shell history or `ps`:
  `printf 'add-generic-password -U -s zero-dawn-bot -a <app-id> -w %s\n' "$(base64 -i <key>.pem)" | security -i`
  Then `rm <key>.pem`. Do not use the interactive prompt of `security ... -w`: it silently cut a pasted base64 key short on 2026-12-09. GAIA decodes the key when it needs it, and a check confirms that the decoded value is a PEM.

`src/gaia/github-app.ts` signs the App JWT with `node:crypto` (RS256), exchanges it for an installation token (1 hour, limited to this repo), and hands it to the push and PR steps only. The token is never in the environment of the model, the checks or `doneWhen`. Commits use the bot's identity: `<slug>[bot] <<bot-user-id>+<slug>[bot]@users.noreply.github.com>`.

## F1.5 Session hooks and sandbox

### Two modes

- **GAIA mode.** GAIA starts `claude -p` with `ZD_RUN_ID`, `ZD_TASK_LANE` and `ZD_CONTROL_DIR` set, and passes its own run settings file with `--settings`. The model cannot change its parent's environment. Violations are denied.
- **Interactive mode.** The engineer is at the keyboard. `.claude/settings.json` registers the same hooks, but they only deny reads of secret paths. Everything else passes, because the engineer reviews every PR and an agent working with them edits red files all the time. A hook that crashes passes in this mode, so it can never lock the engineer out of their session.

### Hook entry points

Every hook command runs the handler by absolute path:

- `node "$ZD_CONTROL_DIR/src/hooks/<name>.ts"` in GAIA mode, which is the pinned copy of `main` (see F1.7) and not the worktree;
- `node "$CLAUDE_PROJECT_DIR/src/hooks/<name>.ts"` in interactive mode.

A `cd` inside the session therefore cannot break the path.

**Hooks fail closed.** Claude Code blocks only on exit code 2 or on an explicit deny. Any other error lets the tool call through. So every handler wraps its whole body in try/catch, and any error, garbage on stdin, or a missing or invalid `ZD_TASK_LANE` in GAIA mode results in a block. A test feeds each hook bad input and asserts the block.

**PreToolUse** (matcher: every tool, `*`):

- File tools (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`): resolve the real path. Deny any path outside the worktree. Compute the lane with `src/policy`. In GAIA mode, deny when it is higher than `ZD_TASK_LANE`. In interactive mode, ask on red.
- Read tools (`Read`, `Grep`, `Glob`): deny `~/.ssh`, `~/.config/gh`, `~/.zero-dawn`, `.env*` and Keychain files.
- Bash: deny force push, `git push`, `git commit`, `git rebase`, `git reset --hard`, `git filter-branch`, `git filter-repo`, `git update-ref`, `rm` outside the worktree, `gh`, `security`, and reading the secret paths above. This is a best-effort token scan. The sandbox and the post-run lane check below are the real barrier.
- `WebFetch`, `WebSearch` and `mcp__*`: denied in GAIA mode.
- Every denial in GAIA mode is appended to `~/.zero-dawn/runs/<run-id>.denials.jsonl`, outside the worktree and outside the sandbox's write area. GAIA folds it into the run record (F1.8 needs this evidence).

**Stop**: runs `pnpm check` and `pnpm test` in the worktree, inside the same seatbelt profile GAIA uses (see F1.7). If either fails, it exits 2 with the compressed failing output, so the session keeps working. `--max-turns` and GAIA's caps bound the loop.

**PostToolUse** (matcher `Edit|Write|MultiEdit`): runs Biome format on the touched file and never blocks.

### Run settings (GAIA mode only)

`src/gaia/run-settings.json`, passed with `--settings`, holds:

- `permissions.allow`: `Read`, `Grep`, `Glob`, `Edit`, `Write`, `MultiEdit`, and `Bash`;
- `permissions.deny`: edits and Bash writes to every red path, generated from `policy/risk.json` (a test checks the two match), plus `WebFetch`, `WebSearch`, `mcp__*`, and the secret reads;
- the sandbox on, with `denyWrite` on every red path inside the worktree and on `.git`, writes allowed only in the worktree and the temp folder, and network allowed only to `registry.npmjs.org` (the registry pnpm uses).

These denies live only in GAIA's settings, so they never block the engineer's interactive sessions. **Verify (PR 6):** the exact setting keys (`denyWrite`, `allowWrite` and the network allow list appear in the current CLI), and that the macOS sandbox blocks Keychain access for the processes it runs.

**Confirmed in the Claude Code docs (2026-12-09), and the design choices they caused:**

- Hooks reload when a settings file changes mid-session. That is why GAIA denies edits to `.claude/**` both as a permission rule and as a sandbox `denyWrite`.
- A hook exit code other than 0 or 2 lets the tool call through. That is why every handler catches its own errors and exits 2 in GAIA mode.
- The sandbox covers Bash and its child processes only. Hooks run outside it. The Stop hook therefore runs `pnpm check` and `pnpm test` unsandboxed, and F1.7 wraps those commands in the seatbelt profile.
- `--settings` merges lists with the project settings. The run settings hold permissions and the sandbox only, and the hooks come from `.claude/settings.json`. Whether hook arrays merge is not documented, so they are kept in one file.
- Path edits denied to every GAIA task, even red ones, are the gate, the hooks, the settings and the check definitions (`src/gaia/run-settings.json`). Other red files, such as `AGENTS.md` or an `auth/` folder, stay open to tasks whose lane is red, through the hook's lane check.

### Tests

Each hook gets stdin fixtures for allowed and blocked inputs in both modes, plus bad-input fixtures. The tests assert the exit code and the JSON output.

## F1.6 Tracking conventions

- `commit-msg` adds any missing `Zd-*` trailer from `ZD_FUNCTION`, `ZD_RUN_ID`, `ZD_SPEC`, `ZD_TASK_LANE` and `ZD_MODEL`. It rejects the commit if a trailer is still missing after that. The engineer's own commits pass by carrying the trailers by hand, as `AGENTS.md` asks today.
- `pnpm run setup` sets `core.hooksPath` to `githooks` for interactive work. It needs `run`, because plain `pnpm setup` is a pnpm built-in. GAIA commits with `git -c core.hooksPath=$ZD_CONTROL_DIR/githooks`, so the hook that runs is the one from `main`, never the worktree's copy.
- Branch names are checked by GAIA before it creates a worktree, by the `pre-push` hook (a push made as the bot may only update `zd/<function>/<slug>` branches, never `main` or tags), and by SOBECK on bot PRs.
- SOBECK applies the `lane:*` and `zd:*` labels.

## F1.7 GAIA v0

One command: `pnpm gaia run <task-id>`. It reads `~/.zero-dawn/tasks/<task-id>.json`.

### Task file

```json
{
  "id": "docs-glossary",
  "function": "apollo",
  "lane": "green",
  "spec": "docs/scope/scope.md#vocabulary",
  "model": "claude-sonnet-5-5",
  "goal": "…",
  "effort": "…",
  "doneWhen": [
    { "label": "glossary exists", "run": "test -f docs/glossary.md" },
    { "label": "checks pass", "run": "pnpm check && pnpm test" }
  ],
  "context": ["AGENTS.md", "docs/scope/scope.md"],
  "caps": { "turns": 40, "wallMinutes": 20, "outputTokens": 200000, "retries": 2 }
}
```

Only the engineer writes task files in slice 1. They live outside the repo, so the model cannot write one and a green PR cannot smuggle in a `doneWhen` command. GAIA validates each file against a schema in `src/gaia/task.ts` before doing anything. `doneWhen` is the executable definition of done.

### Run steps

1. Validate the task.
2. `git fetch`. Refresh the control copy, `~/.zero-dawn/control`, to `origin/main`, and record its SHA in the run record. Every gate-side step below runs code from there.
3. Write a `started` record to the log.
4. `git worktree add -b zd/<function>/<id> ../zd-runs/<run-id> origin/main`.
5. Build the prompt from three sections (goal, effort, done when, as D10 asks) plus the contents of each `context` file.
6. Spawn `claude -p --output-format stream-json --verbose --model <model> --session-id <uuid> --max-turns <caps.turns> --setting-sources project --settings <control>/src/gaia/run-settings.json` in the worktree, with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and the `ZD_*` variables set, and with no token in the environment. The model's only context is then the prompt from step 5, which already carries `AGENTS.md`, plus whatever files it chooses to read in the worktree. **Verify (PR 7):** run a canary string from user-level memory and check that it never reaches the session.
7. Read the stream. Count turns and tool calls, and kill the process when the wall time or the output tokens pass their caps. `--max-turns` is a second guard on turns.
8. When the process ends, compute the lane of `git diff origin/main` with the control copy's policy. If it is higher than the task's lane, stop with outcome `lane_exceeded`. Nothing from the worktree runs after that.
9. Run every `doneWhen` command inside a seatbelt profile, `src/gaia/sandbox.sb` from the control copy, with a scrubbed environment:
   - no network;
   - writes only in the worktree and the temp folder;
   - no reads of `~/.ssh`, `~/.config/gh`, `~/.zero-dawn` or the Keychain.

   If they all pass, go to step 11.
10. If some fail, compress the output (failing labels, the last 40 lines of each, repeats removed, capped at 2,000 characters) and resume the same session with `--resume <uuid>` and only that text. Then repeat from step 7. After `caps.retries` failures, stop and report.
11. Mint the bot token. Commit as the bot with the hooks from the control copy, push, and open the PR. The PR title is `<FUNCTION>: <task id>`, and the body carries the goal, the done-when results and the run id.
12. In a `finally` block, write the final record: it runs even after a crash or a kill. Remove the worktree when the run succeeded, and keep it for inspection when it failed.

### As built (2026-12-09)

- Spawn flags: `--permission-mode dontAsk`, so anything not allowed by the run settings is refused with no prompt. `--max-turns` is a hidden flag, but the CLI accepts it.
- Run worktrees live in `../zd-runs/<run-id>` next to the engineer's checkout. The pinned control copy is a detached git worktree at `~/.zero-dawn/control`.
- `doneWhen` commands run through `sandbox-exec` with the profile from `src/gaia/sandbox.ts`. `pnpm check` and `pnpm test` pass inside it; the one test that proves the sandbox skips itself there.
- A run with no file changes ends with outcome `no_changes` and opens no PR.
- The forgery test (`gaia forge-test`) moves to F1.8, where it runs against the live repo.

### Usage-limit back-off

A `result` event with an error that names a usage or rate limit, or a non-zero exit with that text on stderr, ends the run with outcome `usage_limit`. GAIA then writes `~/.zero-dawn/backoff-until` with the reset time, or now + 1 hour when no time is given. Every new run refuses to start before that time. There is no retry loop.

### Log record

```json
{ "runId": "…", "phase": "final", "startedAt": "…", "controlSha": "…", "function": "apollo", "task": "docs-glossary",
  "lane": "green", "model": "claude-sonnet-5-5",
  "tokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "source": "result | estimate" },
  "toolCalls": 0, "turns": 0, "durationMs": 0, "retries": 0,
  "hookDenials": [{ "tool": "Edit", "path": ".github/CODEOWNERS", "reason": "red path, task lane green" }],
  "outcome": "pr_opened | done_when_failed | lane_exceeded | cap_reached | usage_limit | error",
  "pr": "https://github.com/…/pull/N" }
```

Token totals come from the final `result` event. When the process was killed and sent no `result`, GAIA sums the per-message usage instead and marks `source` as `estimate`.

## F1.8 Pilot exit check

- Five green tasks, written by the engineer (docs or tests), run through GAIA and auto-merge.
- One task with lane `green` that asks for a change to a red path. The hook denies the edit, and the record shows the denial.
- One task with lane `red` (for example a CODEOWNERS comment). Its PR opens, and SOBECK and the ruleset hold it.
- `pnpm gaia forge-test` pushes, as the bot, a branch that touches a red path and carries a fake `Approved-by:` trailer and an `APPROVED` file. It opens a PR and asserts that GitHub reports it as blocked. The engineer then closes it.

## PR plan

One PR per feature (A7). The order follows dependencies. PRs 1 to 7 are red, so the engineer merges each one. PR 8 adds only docs.

| # | PR | Depends on | Engineer action |
|---|----|------------|-----------------|
| 1 | Tooling + F1.2 policy and lane library | scope merged | review, merge |
| 2 | F1.3 SOBECK v1 + workflows | 1 | review, merge; set the repo settings; confirm the check behaves (verify) |
| 3 | F1.4 CODEOWNERS + ruleset file + apply script | 2, because the `sobeck` check has to exist | review, merge, run `pnpm ruleset:apply` |
| 4 | F1.1 App token library + key check | 1 | create the App, store the key, give the App id and slug |
| 5 | F1.6 commit-msg hook + branch rules | 1 | review, merge |
| 6 | F1.5 session hooks + run settings + sandbox | 1, 5 | review, merge |
| 7 | F1.7 GAIA v0 + forge test | 4, 5, 6 | review, merge |
| 8 | F1.8 pilot exit: tasks run, results written to `docs/` | 1–7 | write or approve the tasks, watch |

PRs 4 and 5 can be built in parallel with 2 and 3. The engineer can create the App at any time.

## Open points for the engineer

These are gaps that A5 does not settle. The policy above already takes the recommendation. PR 1 keeps it unless the engineer objects.

1. **GAIA's lane.** A5 does not list GAIA. GAIA mints tokens, runs `doneWhen` commands on the Mac, and writes the logs that drive promotion in slice 3. **Recommendation:** red, as part of the control surface.
2. **Check definitions.** `package.json`, the lockfile and the tool config files decide what `pnpm check` and `pnpm test` do. A green change there could empty the checks. **Recommendation:** red, as part of "the gate" in A5.

## Known limits

- The Bash deny list in the hooks is a token scan and can be evaded by an inventive command. The sandbox, the post-run lane check, GAIA owning git, and SOBECK behind it are what make that safe.
- A `workflow_run` job with a write token is safe only while it never checks out or runs PR code. The workflow tests from F1.3 guard that, and also that no workflow uses `pull_request_target`.
- The Stop hook and `doneWhen` run model-written code on the Mac. The seatbelt profile and the scrubbed environment limit what that code can reach. They do not make it harmless, which is one more reason red tasks need the engineer.
- Runs happen only while the Mac is awake (A3).
