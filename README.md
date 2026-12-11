# project-zero-dawn

Project Zero Dawn is an agent factory: a system where AI agents write code, open pull requests and, for safe changes, get them merged with no human in the loop. The twist is that the factory gates its own repo. Every change here, including changes made by the agents, passes through the same gate.

The aim is near-total autonomy, earned step by step. Code decides what runs and what may merge. The model only does judgment work, like writing and reviewing.

## How a change flows

1. **Task.** The engineer writes a task file and starts it by hand.
2. **GAIA run.** GAIA, the orchestrator, creates a worktree and branch, runs the agent, and checks the task's definition of done.
3. **Bot PR.** The agent pushes and opens a pull request as a bot identity (a GitHub App), never as the engineer.
4. **SOBECK lane.** SOBECK, the gate, is a program, not an AI. It reads the risk policy and the diff, then puts the PR in a lane: green, yellow or red.
5. **Merge.**
   - **Green** (docs, tests): checks pass, and the PR auto-merges.
   - **Red** (the control surface: gate, hooks, `.github/`, `AGENTS.md`): an engineer must review the PR.
   - **Yellow** (prompts, skills): waits for the engineer for now.

Approvals live only in GitHub (reviews, rulesets, required checks). The agent cannot write or forge them.

## Commands

Use pnpm, never npm or yarn.

- `pnpm install`: install the dev dependencies.
- `pnpm run setup`: turn on the git hooks in `githooks/`.
- `pnpm check`: Biome check plus `tsc --noEmit`.
- `pnpm test`: run the tests with `node --test`.
- `pnpm format`: format the code with Biome, in place.
- `pnpm bot <command> [args...]`: run one command as the bot (`git commit`, `git push`, `gh pr create`) with a short-lived token.
- `pnpm gaia run <task-id>`: run a task from worktree to PR. Only the engineer starts a run by hand. The night loop starts queued tasks (see the [night runbook](docs/runbook/night.md)).
- `pnpm ruleset:apply [--dry-run]`: apply the `main` ruleset to GitHub. Only the engineer runs it.
- `node src/report/runs.ts <runs.jsonl>`: print a JSON summary of the final records in one GAIA run log (for example `~/.zero-dawn/runs/YYYY-MM.jsonl`). It counts runs per outcome and per function, and sums output tokens. Lines that are not valid JSON are skipped. It only reads the file.

## Learn more

- [Product scope](docs/scope/scope.md): the decisions, the autonomy levels and the order of the work. Read it before you change anything.
- [Slice 1 architecture](docs/architecture/slice-1.md): how the pilot pipeline is built.
- [AGENTS.md](AGENTS.md): the rules and conventions for agents working in this repo.

This repo is public. Never commit secrets, keys or tokens.
