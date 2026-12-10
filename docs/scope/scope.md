# Project Zero Dawn: product scope

An agent factory for the engineer's software projects. It aims for near-total autonomy, and it is built so the engineer learns how to make that autonomy safe. This file covers what to build and in what order. It does not cover how to build it or which tools to use; the architect step decides that.

Written 2026-12-09 by DEMETER (scope). Fresh start: an earlier attempt was deliberately not read. The engineer compares the two after reviewing this scope.

## Status at a glance

| # | Slice | Outcome | Autonomy | Status |
|---|-------|---------|----------|--------|
| 1 | Pilot pipeline | The factory gates its own repo: bot identity, ruleset, SOBECK, hooks, green auto-merge | N2 (green) | Done (2026-12-10): exit report in `docs/pilot/slice-1-exit.md` |
| 2 | Deterministic task flow | One task goes from spec to merged PR through code-driven stages | N2 | Done (2026-12-10): exit report in `docs/pilot/slice-2-exit.md` |
| 3 | Measure and run unattended | Metrics, promotion engine, eval suite, capped night loop | N2 | Done (2026-12-10): exit report in `docs/pilot/slice-3-exit.md` |
| 4 | Yellow lane | Cross-model review gate; yellow auto-merges once promoted | N3 (yellow) | Done except F4.4 (2026-12-10): exit report in `docs/pilot/slice-4-exit.md`; F4.4 waits for the yellow promotion |
| 4.5 | Direction before build | Every behaviour decision has an owner before the build; open questions park the task; the review is measured | N2 (no level change) | Not started |
| 5 | Second repo | A second repo runs on the factory | N2 → N3 | Not started |
| 6 | Self-planned backlog | Agent proposes and orders its own backlog | N4 | Not started |

Current level: **N2 for green** on `project-zero-dawn`, proven by 5 agent PRs that merged with no engineer action (see `docs/pilot/slice-1-exit.md`). Yellow and red wait for the engineer. Open questions: none.

## Vocabulary

- **Lane**: the risk class of a change, computed by code from the policy file. A PR takes the highest lane among the files it touches.
  - **Green**: UI, copy, tests, refactors outside risk areas. Checks pass → auto-merge.
  - **Yellow**: business rules, new APIs, new dependencies. Checks pass and a cross-model review reports no blocking finding → auto-merge.
  - **Red**: auth, billing, migrations, secrets, the factory's control surface. Always a human PR review.
  - **Unmatched**: a change outside every declared area goes through like green, with no extra friction.
- **Level** (autonomy ladder): N1 agent opens PRs, engineer merges · N2 green auto-merges · N3 yellow auto-merges · N4 agent plans its own backlog. Each level applies per lane and per repo.
- **SOBECK**: the gate. A program, not an AI.
- **GAIA**: the orchestrator (control plane).
- **Functions**: DEMETER scope · POSEIDON audit · ELEUTHIA architect · HEPHAESTUS develop · HADES check · ARTEMIS test · APOLLO document · AETHER sync · MINERVA debug. These names are tracking labels only.

## Decisions

The engineer made these decisions. They are settled and this scope builds on them.

### D1. Near-total autonomy is the target, reached gradually
**Why:** the goal is a factory that ships most work without the engineer, but trust has to be earned by evidence. Each step up is small enough that a failure is cheap and teaches something.

### D2. Deterministic flows wherever possible
A code control plane decides when the agent runs, what context it gets, and whether its output advances. The LLM does only judgment work (writing specs, writing code, reviewing, diagnosing), and code validates its output before anything advances.
**Why:** code behaves the same way every time, can be tested, and cannot be talked out of a rule. Keeping the model in a narrow judgment role keeps the blast radius small and the behaviour easy to audit.

### D3. Risk is declarative
A policy file maps paths and content patterns to lanes (green, yellow, red, as in [Vocabulary](#vocabulary)). Changes outside every area pass with no friction.
**Why:** a reviewable file beats ad hoc judgment per PR. Changing what counts as risky is then a visible, versioned change. Friction goes only where the risk is.

### D4. The gate is a program, not an AI (SOBECK)
**Why:** the thing that says "this may merge" must be deterministic and impossible to persuade. An AI gate could be prompt-injected, would be non-reproducible, and would be judged by the same kind of system it is judging.

### D5. Human approval must be unforgeable
The agent commits and opens PRs as its own bot identity (a GitHub App). Approvals live in GitHub (rulesets, required checks, CODEOWNERS, PR review), never in commit trailers or files the agent can write.
**Why:** anything the agent can write, it can forge. GitHub's review and ruleset system checks identity on the server, and the bot cannot approve its own PR or bypass the ruleset.

### D6. Claude Code hooks enforce rules inside the session
PreToolUse blocks risky paths and commands. Stop runs the checks and refuses to end the session while they fail. PostToolUse runs the formatter. A sandbox and permission denies sit on top.
**Why:** catching a violation while the agent works is cheaper than catching it at PR time, and it gives the agent fast feedback. The hooks are the first line of defence. SOBECK in CI is the line that cannot be skipped.

### D7. Autonomy ladder promoted by metrics from deterministic logs
N1 → N2 → N3 → N4 as in [Vocabulary](#vocabulary). The red lane never automates. Deploying, spending money and deleting data always ask the engineer.
**Why:** promotion should follow measured behaviour, not mood. Logs written by code are the only evidence the agent cannot shade. Some actions cannot be undone, so no metric unlocks them.

### D8. Claude models only, on Claude Pro
Headless `claude -p` shares the Pro quota, so the quota is the ceiling on autonomy. No paid API without the engineer's OK.
**Why:** one model family and one subscription keep cost fixed and predictable. Making the quota the explicit ceiling forces the factory to spend tokens on work that matters.

### D9. Names are tracking labels
GAIA orchestrates. The function names and SOBECK are listed in [Vocabulary](#vocabulary). The names appear in:
- git trailers (`Zd-Function`, `Zd-Run`, `Zd-Spec`, `Zd-Lane`, `Zd-Model`), added by a commit-msg hook
- branches named `zd/<function>/<slug>`
- PR labels and JSONL run logs

They never appear as personas in prompts. No art or logos from the game.
**Why:** stable names let code join a commit, a PR, a run log and a spec without guessing. Personas would add tokens and role-play without making the output better.

### D10. Prompts and skills have three parts: goal, effort, done when
"Done when" is a list of pass/fail checks.
**Why:** a pass/fail end state can be checked by code (D2). Stating the effort explicitly stops both gold-plating and under-thinking.

### D11. Ideas adopted from evaluated sources
- From `jsmastery-pro/skills`: fixed file ownership per function; an acceptance-criteria thread from spec to test; a skill size linter in CI.
- From harnaissance: a worktree per task; an executable definition of done; retry with compressed errors only; a JSONL run log with tokens and tool calls; an eval suite replayed from fixed commits against a baseline; cost caps and usage-limit backoff.
- From a third evaluated source: only the gate as a program and the declarative risk file.
- From Tech Leads Club's [`agent-skills`](https://github.com/tech-leads-club/agent-skills) (skills under CC-BY-4.0): settle every product decision and "what must never happen" before the plan (`tlc-spec-lean`); a finding cites `file:line` evidence or is not made, and the review skips what tooling already catches (`the-judge`).
- From Fabio Akita's [`my-skills`](https://github.com/akitaonrails/my-skills) (no license, so ideas only): an evidence path for each claim (`verification-planning`); audit a ticket and get a human answer before building it.
- From Thiago Xikota's talk ["O AI slop começa antes do código"](https://thiagoxikota.com/frontin/) (Front in Floripa 2026): the premise behind D12.
- From Lucas Montano's PR quality pipeline (a talk): one aggregator check over fast checks; checks declared blocking or advisory; one summary comment per PR; inspecting the artifact that ships.
- From Vinícius Lana's [talk on the harness learning curve](https://www.youtube.com/watch?v=yXS85cv5B5o) (Front in Floripa 2026): a map of where a harness is weak. Here that is scores, routing and input guardrails.

The last five are credited as sources of ideas only, with a link. No text was copied from them (A13).

**Why:** these ideas were each judged on their own merits and fit D2 to D7. Everything else in those sources was left out on purpose.

### D12. No one asked for it. The model decided.
Without direction a model falls back on its prior: the most common pattern it has seen. Every decision a request leaves open is filled silently with that default. So every product or behaviour decision has an owner and is written down before the build. A behaviour choice that no one asked for is a defect, not initiative.
**Why:** builders reported 8 to 17 unasked choices per PR in slices 2 and 3, some of them security-relevant, and the engineer saw most of them only in long PR bodies. D2 controls when the model runs; D12 controls what it may decide on its own.

## Engineer answers (2026-12-09)

| # | Question | Answer | Consequence |
|---|----------|--------|-------------|
| A1 | Which repo is the pilot? | **`project-zero-dawn` itself** | The factory gates its own development from slice 1. |
| A2 | The factory repo was private, and GitHub Free gives private repos no rulesets. How to close that gap? | **Make it public.** Done on 2026-12-09. | Rulesets, required checks and CODEOWNERS now work here. Nothing private may ever be committed. |
| A3 | Where does the control plane run at first? | **On the engineer's Mac** | The Pro login never leaves the machine. Unattended runs happen only while the Mac is awake. |
| A4 | How much Pro quota may night loops use? | **None until slice 3.** From then on, at most one 5-hour window per night, stopping at the first usage-limit signal. | Slices 1 and 2 run only when the engineer starts them. |
| A5 | What is red inside the factory repo? | **Only the control surface** | Red: policy file, SOBECK, hooks and session settings, CI workflows, CODEOWNERS, ruleset definitions, bot permissions, `AGENTS.md`/`CLAUDE.md`. Yellow: prompts and skills. Green: docs and tests. |
| A6 | When does a lane move up a level? | **After 20 agent PRs at the current level with 0 reverts and 0 escaped-bug fixes within 14 days.** Any revert or escape drops the lane one level at once. | Computed by code from run logs and GitHub (slice 3). A promotion takes effect through a red PR the engineer merges. |
| A7 | How should slices be delivered? | **One PR per feature** | Small PRs. Most of them are red, so the engineer reviews them. A slice is done when all its PRs are merged. |
| A8 | Which repo comes second? | **Chosen.** The name is kept out of this public repo (see [Project registry](#project-registry)). | Slice 5 targets a repo with real yellow and red areas. |
| A9 | GitHub does not let anyone approve their own PR. How do the engineer's own red PRs merge? | **The engineer is the only bypass actor on the `main` ruleset, in pull-request-only mode.** | No direct pushes, ever. Every bypass happens on a PR and leaves a trace. The bot is never a bypass actor (F1.4). |
| A10 | Who owns the GitHub App, and what is it called? | **The engineer's personal account owns it, under a neutral name.** | The engineer creates the App (F1.1). The name uses no names from the game and must be unique on GitHub. |

## Engineer answers (2026-12-10)

| # | Question | Answer | Consequence |
|---|---|---|---|
| A11 | When does the D12 work happen? | **In a short slice before slice 5**, not inside it. | Slice 5 moves the factory to a product repo, where spec gaps cost more. Slice 4.5 comes first and keeps the later slice numbers. |
| A12 | What does GAIA do when a spec or plan lists questions that are the engineer's to answer? | **It stops the task and waits for the engineer**, as in the red lane. It never goes on with the model's recommendation. | The task stays parked until the engineer answers (F4.5.2). |
| A13 | May this public repo credit the new sources? | **Yes, as sources of ideas only, with a link and no copied text:** Tech Leads Club, Thiago Xikota, Fabio Akita, Lucas Montano and Vinícius Lana. | D11 lists them. This is the OK that `AGENTS.md` asks for before new attribution. |

## Slices

Each feature lists its definition of done as pass/fail checks. A slice is done when every check in it passes.

### Slice 1: Pilot pipeline (N2 green, on `project-zero-dawn`)

Goal: the factory repo is protected by GitHub, gated by SOBECK, and an agent working in it can open PRs as a bot. Green PRs auto-merge. Nothing else does.

Bootstrap note: almost every feature in this slice touches the control surface, so it is red and the engineer merges it by hand. That is expected.

**F1.1 Bot identity**
- [ ] A GitHub App exists and is installed only on `project-zero-dawn`, with the fewest permissions that let it push branches and open PRs.
- [ ] Agent runs authenticate as the App. They never use the engineer's own token.
- [ ] Commits and PRs from agent runs show the App as author.
- [ ] The App's key lives outside the repo, and a check proves the repo contains no key material.

**F1.2 Risk policy file**
- [ ] One declarative file maps path globs and content patterns to green, yellow and red.
- [ ] It encodes A5: the control surface is red, prompts and skills are yellow, docs and tests are green.
- [ ] Red also lists the standard areas (auth, billing, migrations, secrets), so the same file format works in other repos.
- [ ] Fixture tests cover: one file per lane; mixed diffs (the highest lane wins); unmatched files (treated as green); and a secret-looking content pattern inside a green path (red).

**F1.3 SOBECK v1 (deterministic gate)**
- [ ] Runs in CI on every PR and reports one required status check.
- [ ] Computes the lane from the policy file and the diff, then labels the PR with its lane.
- [ ] Gives the same verdict for the same input. Errors, unknown cases or an unreadable policy fail closed: the PR is treated as red.
- [ ] Runs the gate and the policy file from the base branch, so a PR cannot change the rules it is judged by.
- [ ] Green with all checks passing → auto-merge is enabled. Yellow at N2, or red → the PR waits for the engineer.
- [ ] Tests prove both paths: a green PR is cleared, and a PR that edits SOBECK itself is held.

**F1.4 Ruleset, required checks, CODEOWNERS**
- [ ] The `main` ruleset requires a PR, requires SOBECK and the repo's checks, and blocks force-push and deletion.
- [ ] CODEOWNERS assigns every red path to the engineer, and the ruleset requires code-owner review.
- [ ] The bot is not a bypass actor. The engineer is the only bypass actor, in pull-request-only mode (A9).
- [ ] The ruleset definition is versioned in the repo (red), so changes to it are reviewable.
- [ ] Forgery test: a bot PR that touches a red path and carries a fake approval trailer, or an approval written in a file, still cannot merge.

**F1.5 Session hooks and sandbox**
- [ ] PreToolUse blocks edits to red paths and blocks risky commands: force push, history rewrite, deleting outside the worktree, reading secrets, network calls outside an allow list.
- [ ] Stop runs the repo's checks and refuses to end the session while they fail.
- [ ] PostToolUse runs the formatter on the files that were touched.
- [ ] The sandbox and permission denies are on, and the agent cannot edit hook or settings files, because they are red and denied.
- [ ] Each hook has a test showing that it blocks or passes as intended.

**F1.6 Tracking conventions**
- [ ] A commit-msg hook adds the `Zd-Function`, `Zd-Run`, `Zd-Spec`, `Zd-Lane` and `Zd-Model` trailers, and rejects a commit when a value is missing.
- [ ] Agent branches follow `zd/<function>/<slug>`. Any other agent branch name is rejected.
- [ ] PRs carry function and lane labels.

**F1.7 GAIA v0: manual run harness on the Mac (A3)**
- [ ] The engineer starts a task with one command.
- [ ] GAIA creates a worktree and branch, then runs `claude -p` with a goal/effort/done-when prompt and only the context the task declares.
- [ ] Each task has an executable definition of done. GAIA checks it, not the model.
- [ ] Retries send only the compressed failing output, up to a fixed limit, then stop and report.
- [ ] One JSONL record per run: run id, function, task, model, tokens, tool calls, duration, retries, outcome, PR link.
- [ ] Per-run caps (tokens, turns, wall time) are enforced. A usage-limit signal makes GAIA back off and stop instead of looping.
- [ ] The PR is opened as the bot.

**F1.8 Pilot exit check**
- [ ] At least 5 real agent PRs in green paths (docs or tests) auto-merged without the engineer touching them.
- [ ] At least 1 agent attempt on a red path was blocked by a hook, and 1 was held by SOBECK and the ruleset.
- [ ] The forgery test from F1.4 passes against the live repo.
- [ ] Every one of those runs has a complete JSONL record.

### Slice 2: Deterministic task flow (N2)

Goal: a task moves through stages that code advances. The model only fills each stage.

**F2.1 Stage machine**
- [ ] A task's states and transitions are defined in code: scope → architect → develop → check → test → document → PR.
- [ ] Code validates each stage's output against a schema before the next stage starts. Invalid output triggers a retry with compressed errors, then stops.
- [ ] Each stage runs in a fresh context with only what it declares as input.

**F2.2 Fixed file ownership**
- [ ] Each function has a declared set of paths it may write.
- [ ] A hook and SOBECK reject writes outside that set.

**F2.3 Acceptance-criteria thread**
- [ ] Every acceptance criterion in a spec has a stable id.
- [ ] Each id maps to at least one test.
- [ ] SOBECK fails a PR when a criterion in its spec has no test.

**F2.4 Prompt and skill format**
- [ ] Every prompt and skill has goal, effort and done-when sections. A linter in CI rejects any that do not.
- [ ] A size linter in CI enforces a maximum skill size.

**F2.5 MINERVA on failure**
- [ ] When a stage exhausts its retries, GAIA opens a diagnosis task with the logs.
- [ ] The diagnosis output is a structured finding that code can route: to a fix task, to the engineer, or to drop the task.

**F2.6 Task queue with merge trigger**
- [ ] Each queued task declares the tasks it depends on. The order lives in data that code reads, not only in this file.
- [ ] A task becomes ready when every PR it depends on is merged into `main`.
- [ ] A light scheduled job on the Mac checks GitHub every few minutes and calls no model, so it spends no Pro quota.
- [ ] When a task becomes ready, GAIA starts it from the new `main` with no word from the engineer. It also rebases any open PR built on the one that merged.
- [ ] A task whose dependency PR waits on the engineer stays queued, and the engineer is told what it waits on. Red PRs still need the engineer's approval (D3).

**Why F2.6:** today the engineer merges a PR and then has to tell the agent to go on. A merge is a fact GitHub records, so code can watch for it and decide what runs next (D2). Polling from the Mac needs no public endpoint, and the agent runs where the Pro quota is (A3, D8).

### Slice 3: Measure and run unattended (N2)

Goal: autonomy decisions come from numbers, and the factory can work at night within a fixed budget.

**F3.1 Metrics from logs**
- [ ] A report computed only from JSONL logs and GitHub data shows, per lane and per repo: PRs, first-pass rate, retries, reverts, escaped bugs, tokens per merged PR, and quota used.

**F3.2 Promotion engine (A6)**
- [ ] Code evaluates the A6 rule: 20 PRs, 0 reverts, 0 escapes within 14 days.
- [ ] When the rule passes, code opens a red PR proposing the promotion. When it fails, code demotes the lane immediately.
- [ ] Tests cover the edges of the rule (for example 19 vs 20 PRs, a revert on day 13 vs day 15).

**F3.3 Eval suite**
- [ ] A fixed set of tasks is replayed from pinned commits, and the results are compared with a stored baseline.
- [ ] Any change to prompts, skills or model routing must run the suite and show no regression against the baseline before it can merge.

**F3.4 Night loop (A4)**
- [ ] A scheduled loop on the Mac picks ready tasks from the F2.6 queue.
- [ ] It uses at most one 5-hour Pro window per night and stops at the first usage-limit signal.
- [ ] It writes a morning summary: what merged, what waits on the engineer, and quota used.

### Slice 4: Yellow lane (N3)

Goal: business-logic changes can merge without the engineer, once the metrics earn it.

**F4.1 Cross-model review**
- [ ] Yellow PRs get a review from the contrasting Claude model (Opus-authored code is reviewed by Sonnet, and the reverse).
- [ ] Findings come out in a fixed schema, with a severity and a "blocking" flag that code validates.

**F4.2 SOBECK yellow rule**
- [ ] Yellow PRs auto-merge only when all of these hold: checks pass, the review produced valid output, there is no blocking finding, and the yellow lane is at N3 for that repo.
- [ ] A missing or malformed review counts as blocking.

**F4.3 Dependency and API detection**
- [ ] A new dependency or a new public API in a PR forces the lane to at least yellow, whatever paths it touches.

**F4.4 Yellow exit check**
- [ ] The yellow lane in `project-zero-dawn` reached N3 through the F3.2 promotion engine, not by hand.
- The engineer decided on 2026-12-10 that F4.4 may stay open while slice 5 starts. It closes when the promotion engine's PR merges.

### Slice 4.5: Direction before build (N2, no level change)

Goal: every product and behaviour decision has an owner and is written down before the build (D12). This lands before slice 5, where a silent default in a product repo costs more (A11).

**F4.5.1 Firmer specs**
- [ ] The `scope` and `architect` stage prompts require a "must never happen" section: outcomes that are wrong even if every criterion passes.
- [ ] Both prompts walk a fixed edge-case checklist: empty input, limits and time windows, rename and delete, truncation, the identity of whoever wrote an input (a label, a status, a comment), and the fail-closed default.
- [ ] Every acceptance criterion names its evidence path: what must become true, what could make a confident pass wrong, and the cheapest check that shows it.
- [ ] Code checks that the spec has these sections before the task advances (D2). A spec without them fails the stage.

**F4.5.2 Open questions park the task (A12)**
- [ ] The `scope` and `architect` stages return an `openQuestions` list in their JSON, and code validates it.
- [ ] When the list is not empty, GAIA parks the task for the engineer, as it does for the red lane, and runs no later stage.
- [ ] The task resumes only after the engineer answers. The model's recommendation is never applied in place of an answer.
- [ ] A missing or malformed list counts as not empty (fail-closed). Tests cover an empty list, a non-empty one and a malformed one.

**F4.5.3 Choices sorted by kind**
- [ ] Builders sort every choice the spec did not cover into implementation or behaviour. A safety-relevant choice counts as behaviour.
- [ ] Only behaviour choices go into the PR's TL;DR. Implementation choices stay in the body.
- [ ] The metrics report (F3.1) shows unasked behaviour choices per PR.

**F4.5.4 Review eval**
- [ ] A fixed set of review fixtures holds PRs with a planted bug and clean PRs.
- [ ] Code measures, for each reviewer model, the recall on planted bugs and the false blocks on clean PRs, against a stored baseline.
- [ ] The review prompt requires `file:line` evidence for every finding, or no finding. It does not report what the checks already catch (format, lint, types).
- [ ] A change to the review prompt runs this eval and shows no regression before it can merge (as in F3.3).
- Why: slice 4 proved the review only on a one-line PR with 0 findings.

**Not in this slice** (from the same sources, A13):
- In slice 5: checks declared blocking or advisory in the policy file, one summary comment per PR, and inspecting the artifact that ships.
- Before slice 6: input guardrails against prompt injection from issue and PR text, and a reflect loop that turns repeated failures into rules.
- After slice 5: a model matrix per function, and an audit of the combined `main` after several merges.

### Slice 5: Second repo (A8)

Goal: the factory works on a real product repo with its own policy file.

**F5.1 Install from the factory**
- [ ] The repo uses the factory's gate, hooks and conventions from `project-zero-dawn` and keeps only its own policy file and checks.
- [ ] Any earlier gate workflow or ruleset in that repo is replaced by the factory's.

**F5.2 Repo policy**
- [ ] The policy file covers that repo's red areas (release config, secrets, anything else the repo declares) and its yellow areas (public APIs, new dependencies).

**F5.3 Start at N2**
- [ ] Green auto-merges there. Yellow and red wait for the engineer until that repo's own metrics promote them.

### Slice 6: Self-planned backlog (N4)

Goal: the agent proposes what to work on next. Code and the engineer decide what runs.

**F6.1 Backlog proposals**
- [ ] AETHER and POSEIDON turn audits, failing evals and open issues into backlog items, each with acceptance criteria.
- [ ] Code validates each item against a schema before it enters the queue.

**F6.2 Ordering under budget**
- [ ] GAIA orders the queue within the quota budget.
- [ ] Red items are never auto-queued for merge. They become PRs for the engineer.

**F6.3 N4 gate**
- [ ] N4 for a repo turns on only through the A6 rule, applied to planned tasks, through a red PR.

## Out of scope / deferred

- **Never automated:** merging red-lane changes, deploying, spending money, deleting data. These always ask the engineer (D7).
- **Paid API use** and any non-Claude model (D8).
- **Running the control plane on a remote server or in CI.** Revisit only if the Mac becomes the bottleneck for night loops (A3).
- **Private repos.** They need GitHub Pro or to become public before the factory can gate them.
- **Repos beyond the second one.** They come after slice 5.
- **Packaging the factory** as a plugin or marketplace item.
- **A visual dashboard.** Slice 3's report is enough.
- **Comparing with the earlier attempt.** The engineer does it after reviewing this scope.

## Project registry

Which projects the factory runs on, their status, and follow-ups about them stay out of this public repo. That control arrives later with the harness, as private configuration the factory reads.

- [ ] Before slice 5 starts, the harness has a private project registry. This repo names no other project.

## Open questions

None. Questions 1 and 2 were answered as A9 and A10.
