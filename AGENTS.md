# AGENTS.md

Project Zero Dawn is an agent factory. Read `docs/scope/scope.md` before you change anything. It holds the decisions and the order of the work.

## Commands

- `pnpm install`: install the dev dependencies. Use pnpm, never npm or yarn.
- `pnpm run setup`: turn on the git hooks in `githooks/` (commit-msg adds and checks the `Zd-*` trailers; pre-push keeps the bot on `zd/<function>/<slug>` branches).
- `pnpm check`: Biome check plus `tsc --noEmit`.
- `pnpm test`: run the tests with `node --test`.
- `pnpm format`: format the code with Biome, in place.
- `pnpm bot <command> [args...]`: run one command as the bot (`git commit`, `git push`, `gh pr create`). It mints a 1-hour token from the Keychain key, limited to this repo, and revokes it after.
- `pnpm gaia run <task-id>`: run the task in `~/.zero-dawn/tasks/<task-id>.json` from worktree to PR. Only the engineer starts a run by hand. The night loop starts queued tasks on its own, within its caps (A4, `docs/runbook/night.md`).
- See docs/scope/scope.md for what to build and in what order.
- `pnpm ruleset:apply [--dry-run]`: apply `.github/rulesets/main.json` to GitHub. Only the engineer runs it, or tells you to.

## Rules

- **This repo is public.** Never commit secrets, keys, tokens, personal data, or any mention of the engineer's other projects (names, plans, status). Those live in the harness's private registry.
- **Red paths need a human PR review.** `policy/risk.json` says which lane a path is in, and that file decides. In short, red is the control surface: the policy, the gate (SOBECK), GAIA, the queue, the report, the evals, hooks and `.claude/` settings, `.github/` (workflows, CODEOWNERS, rulesets), package and tool config, and `AGENTS.md`/`CLAUDE.md`. Prompts and skills are yellow, except the review prompt and the model routing, which are red. Docs and tests are green.
- **Approvals live only in GitHub** (PR review, rulesets, required checks). Never write approval trailers or approval files.
- **Always ask the engineer first** before deploying, spending money, deleting data, or using a paid API. Use Claude models only.
- **Do not fill an open decision with a default (D12).** When a task leaves a product or behaviour decision open, ask the engineer first. If you made a behaviour choice no one asked for, list it in the PR's TL;DR.
- **Each prompt or skill has three sections:** goal, effort, and done when. "Done when" lists pass/fail checks.

## Conventions

- **Branches:** `zd/<function>/<slug>`. The functions are demeter, poseidon, eleuthia, hephaestus, hades, artemis, apollo, aether and minerva.
- **Commit trailers:** `Zd-Function`, `Zd-Run`, `Zd-Spec`, `Zd-Lane`, `Zd-Model`. The commit-msg hook fills them from `ZD_FUNCTION`, `ZD_RUN_ID`, `ZD_SPEC`, `ZD_TASK_LANE` and `ZD_MODEL`, or you write them by hand, and it rejects a commit that lacks one.
- **Function names** (GAIA, SOBECK and the functions) are tracking labels. Never use them as personas in prompts. Use no art or logos from the game.
- **Language:** repo files are written in English. Replies to the engineer are in PT-BR.
- **Attribution:** credit only the sources already credited in the scope. Add no new external attribution without the engineer's OK.
