# Slice 2 architecture: deterministic task flow

This file says how to build slice 2 of [the scope](../scope/scope.md): a task moves through stages that code advances, and the model only fills each stage. It builds on slice 1 ([architecture](slice-1.md), [exit report](../pilot/slice-1-exit.md)).

Written 2026-12-10 by ELEUTHIA (architect, Opus). A Sonnet model cross-checked the draft and found 3 blocking issues, 5 should-fix issues and 2 nits. All of them are applied below.

## Choices at a glance

| Topic | Choice | Why |
|-------|--------|-----|
| Flow | One code-defined flow, `feature`, in `src/gaia/flow.ts`: a table of stages and edges, plus a loop. A task with `"flow": "feature"` runs it. A task without `flow` keeps the slice 1 single-session path | One flow covers the scope's order. Single-stage work already has a path, so there is nothing more to build for it. |
| Stage output | The stage's **final message** is one JSON object. GAIA parses it from the `result` event that `stream.ts` already reads | No file channel, so one stage cannot plant another stage's output. |
| What a stage wrote | Computed by GAIA from git, against the previous stage's commit. It is never taken from the model's JSON | The model cannot under-report its writes. |
| Schemas | Hand-written validators in `src/gaia/schemas.ts`, no dependency | Same rule as slice 1. |
| Stage prompts | `prompts/stages/<stage>.md` (yellow), with goal, effort and done when, **loaded from the pinned control copy** | They are reviewable, and a stage cannot rewrite the prompt the next stage reads. |
| Commits | One commit per model stage. GAIA builds the message only from code-controlled values, with that stage's `Zd-Function` | Ownership can be checked per commit, and model text never reaches a trailer. |
| Ownership | `policy/ownership.json` (red): an allowlist of globs per function, disjoint, with no negation | The glob matcher has no `!`, and disjoint sets are easy to test. |
| Acceptance criteria | Specs in `docs/specs/<id>.md`. Criteria are `AC-<id>-<n>`. Tests put the id in their title | A literal id that code finds in both files. |
| Failure | MINERVA (Opus, read-only) returns a routed finding. Code builds any fix task | F2.5, with no model-written shell commands. |

## F2.1 Stage machine

### Stages of the `feature` flow

| Stage | Function | Model | Session | Prompt inputs | May write | Final-message JSON |
|-------|----------|-------|---------|---------------|-----------|--------------------|
| scope | DEMETER | Opus | own | task goal, `AGENTS.md`, `docs/scope/scope.md` | `docs/specs/<id>.md` | `{ "summary": string }` |
| architect | ELEUTHIA | Opus | own | spec, the files the spec names | nothing | `{ "approach": string, "files": [path], "risks": [string] }` |
| develop | HEPHAESTUS | Sonnet | own | spec, plan, the planned files | `src/**`, and only the planned paths | `{ "summary": string }` |
| check | HADES | none | none | none | none | Code runs `pnpm check`. A failure sends the errors back to develop. |
| test | ARTEMIS | Sonnet | own | spec, the diff from develop | `test/**` | `{ "summary": string }` |
| document | APOLLO | Haiku | own | spec, the diff from develop | APOLLO's paths | `{ "summary": string }` |
| pr | GAIA | none | none | none | none | Code pushes and opens the PR. |

- Each model stage gets a **new session** (`--session-id`). A retry resumes only that stage's session, with only the compressed errors.
- GAIA tells each stage its inputs in the prompt. The model can still read other files in the worktree, because per-stage read denies are out of scope for slice 2. The guarantee is on writes, not reads.

### Code checks after each model stage

1. The final message parses as JSON and passes the stage's validator.
2. **Written files.** GAIA runs `git add -A` and computes the files changed since the previous stage's commit: adds, modifies, deletes, both paths of a rename, mode changes and symlinks. Every one must be inside `ownership[function]`. `develop` may write only paths listed in the plan. `architect` may write nothing.
3. **Lane.** The lane of the whole diff from `origin/main` must stay within the task's lane (slice 1 rule).
4. After `test`: every criterion in the spec has a test (F2.3).
5. If a check fails, the stage gets a retry with the compressed errors. If it passes, GAIA commits the stage.

### Edges and caps

- `check` failing goes back to `develop`.
- After `test`, GAIA runs `pnpm test`. A failure in a test file ARTEMIS wrote that does not load goes back to `test`. Any other failure goes back to `develop`.
- After `document`, the final `pnpm check && pnpm test` and the task's `doneWhen` run in the seatbelt sandbox. A failure goes back to `develop`.
- **Caps:**
  - Each backward edge counts as a retry of the stage it returns to.
  - `caps.retries` applies per stage, and the new `caps.flowRetries` (default 4) applies to the whole run.
  - Wall time, turns and output tokens are counted across the whole run.
- **Interruptions.** `usage_limit` and `cap_reached` stop the run at once. MINERVA does not run, because it would spend quota into the limit. Stage commits stay local in the kept worktree, and nothing is pushed.
- **Labels and branch.** A flow task's `function` is `hephaestus`. The branch is `zd/hephaestus/<id>`. Each commit carries its own stage function.

### Run record

- **Per stage.** Each stage adds a record (`phase: "stage"`) with: stage, function, model, session id, tokens, turns, retries, files written, outcome and validation errors.
- **Final record.** It keeps the slice 1 fields and adds `flow` and the list of stages.

## F2.2 Fixed file ownership

`policy/ownership.json` (red):

```json
{
  "version": 1,
  "functions": {
    "demeter":    ["docs/specs/**"],
    "eleuthia":   [],
    "hephaestus": ["src/**"],
    "hades":      [],
    "artemis":    ["test/**"],
    "apollo":     ["README.md", "docs/runbook/**", "docs/guides/**", "docs/glossary.md"],
    "minerva":    []
  }
}
```

**Rules:**
- A function that is missing from the map owns nothing.
- An unreadable or invalid file means every write is denied, and SOBECK reports red.
- A test checks three things:
  - the sets are disjoint;
  - none of them covers `prompts/**`, `skills/**`, `docs/scope/**` or `docs/architecture/**`;
  - every stage function is listed.

Ownership is a second gate, independent of the lane. `hephaestus` owns `src/**`, but `src/sobeck/**` is still red.

**Enforcement:**
- **GAIA.** After each stage, ownership is checked against the git-computed file list. This covers Bash writes as well, so it is the real gate on the Mac.
- **Hook.** In GAIA mode, PreToolUse also denies a file-tool edit outside `ownership[ZD_FUNCTION]`. GAIA sets `ZD_FUNCTION` and `ZD_STAGE` per stage. This gives fast feedback; the git check above is what binds.
- **SOBECK.** For every commit in a PR:
  - Commits **authored by the bot** are checked. SOBECK parses the trailers with the same final-block rule as the commit-msg hook. Then:
    - a missing or duplicated `Zd-Function` is red;
    - any touched file, including a rename's previous path, outside that function's set is red.
  - A commit by a **code owner** is not checked. Any other author, or a commit with no linked login, is red.
  - It reads commits through `GET /pulls/{n}/commits` and `GET /commits/{sha}`. More than 50 commits, or a commit file list cut at 300 files, is red.

## F2.3 Acceptance-criteria thread

**Spec.** `docs/specs/<id>.md`, where `<id>` is the task id, matching `^[a-z0-9-]+$`. Each criterion has one line:

```
- **AC-<id>-<n>**: <text>
```

A shared parser (`src/policy/spec.ts`, red) reads criteria with the literal `AC-<id>-` prefix for that spec's own id. That removes the ambiguity when an id has dashes.

**Test.** A covering test names the id inside a `test(`, `it(` or `describe(` title string, for example `test("AC-docs-glossary-1: …", …)`. These do not count:
- an id followed by another digit (`AC-x-1` does not match `AC-x-12`);
- `.skip`, `.todo` and `.only`;
- comments and fixtures;
- files outside `test/**/*.test.ts`.

**When a PR is checked.** The PR's bot commits carry a `Zd-Spec` that matches `^docs/specs/[a-z0-9-]+\.md$`. GAIA takes it from the task, never from the model. These cases are red:
- bot commits disagree on `Zd-Spec`;
- a `Zd-Spec` exists but the spec file is missing at the head;
- the spec has no criteria;
- a criterion id that exists on the base branch was **removed or renumbered** (ids are stable);
- any criterion has no covering test.

The red verdict lists the missing ids.

**As built (2026-12-10).**
- A PR whose bot commits carry no spec-shaped `Zd-Spec` is not checked. GAIA always sets `Zd-Spec` from the task for flow stages, never from the model.
- A base criterion whose text changed counts as removed, so even a reworded criterion waits for the engineer.
- A failure to read the spec or the tests is red.

**How SOBECK reads files.** It reads the spec at the head and at the base, and the test files at the head, through the tree and blob APIs. They are data only and are never executed. More than 300 test files is red.

GAIA runs the same parser after the `test` stage, so the model gets the missing ids as a retry before any PR exists.

Slice 1 tasks with `Zd-Spec: docs/scope/scope.md#…` do not match the spec pattern. They are not checked, which is intended: only flow tasks have specs.

## F2.4 Prompt and skill format

- **Files.** `prompts/**/*.md` and `skills/**/*.md`, which are yellow. A PR that changes them waits for the engineer while yellow is at N2.
- **Linter.** `src/policy/prompt-lint.ts` is red because it sits under `src/policy/**`. It runs in `pnpm test` and therefore in CI. It requires:
  - `## Goal`, `## Effort` and `## Done when`, in that order;
  - at least one `- [ ]` item under Done when;
  - at most 200 lines and 12 KB per file.
- **Changing the limits** means a red PR, because the linter lives in a red path.
- **Tests:** good and bad fixtures, and a size limit set one byte over.

## F2.5 MINERVA on failure

- **Trigger.** A stage runs out of retries, or the run hits `flowRetries`. MINERVA never runs after `usage_limit` or `cap_reached`.
- **Session.** MINERVA uses Opus with read-only tools. Its run settings deny Edit, Write and Bash, and its ownership is `[]`.
- **Input:**
  - the task;
  - the failing stage and its prompt;
  - the last validation errors and the compressed check output;
  - the run's stage records.
- **Output.** The final-message JSON has these fields:
  - `cause`: a string;
  - `evidence`: a list of strings;
  - `route`: `fix_task`, `engineer` or `drop`;
  - `fixGoal`: a string, only when the route is `fix_task`.

  An invalid finding counts as `engineer`.
- **Routing (code):**
  - **`fix_task`.** Code builds the task:
    - It copies the failed task and changes only `id` (`<id>-fix`) and `goal`, which becomes `fixGoal`, cut to 2,000 characters.
    - `doneWhen`, the lane, the caps and the model are never taken from the model.
    - The task is written to `~/.zero-dawn/tasks/` with `"status": "proposed"`. `validateTask` refuses any task with a `status`, so the engineer has to remove that field to run it.
  - **`engineer`.** The finding is written as plain text, with control characters removed and cut to 8 KB, to `~/.zero-dawn/inbox/<run-id>.md`. Its path is logged. Slice 3's morning summary will read the inbox.
  - **`drop`.** The decision is recorded. The worktree is **kept**, because deleting data is the engineer's call.

## Tests per feature

- **F2.1:**
  - flow table edges and that no illegal transition exists;
  - per-stage and per-run retry exhaustion;
  - a final message that is not JSON, or has the wrong shape, triggers a retry;
  - a written-file list that includes a file outside the plan is rejected;
  - `usage_limit` in the middle of a flow stops it without MINERVA.
- **F2.2:**
  - ownership sets are disjoint, and the excluded paths stay excluded;
  - dotfiles, renames and deletes;
  - an unreadable map denies everything;
  - SOBECK cases: missing trailer, duplicate trailer, an author with no login, a non-owner human author, a truncated commit or file list.
- **F2.3:**
  - `AC-x-1` does not match `AC-x-12`;
  - `test.skip`, a comment and a fixture string do not count;
  - removing an id from the base spec makes the verdict red;
  - a spec with no criteria is red;
  - mixed `Zd-Spec` values are red.
- **F2.4:** good and bad fixtures, and the size edge.
- **F2.5:**
  - an invalid finding is routed to `engineer`;
  - the fix task keeps the failed task's `doneWhen`, lane and caps;
  - a proposed task is refused;
  - `drop` keeps the worktree.

## PR plan

The bot opens every PR, one per feature (A7).

| # | PR | Lane | Depends on |
|---|----|------|------------|
| 1 | F2.4: prompt and skill linter (`src/policy/prompt-lint.ts`) | red | none |
| 2 | Stage prompts `prompts/stages/*.md` | yellow | 1 |
| 3 | F2.1: stage machine (`flow.ts`, `schemas.ts`), per-stage sessions, commits and records | red | 2 |
| 4 | F2.2: `policy/ownership.json`, with GAIA, hook and SOBECK enforcement | red | 3 |
| 5 | F2.3: spec parser, GAIA and SOBECK criteria checks | red | 4 |
| 6 | F2.5: MINERVA session, finding validator, routing, and refusal of proposed tasks | red | 3 |
| 7 | Slice 2 exit: one real `feature` task end to end, one forced failure routed by MINERVA, and a report in `docs/pilot/` | green | 1–6 |

## Engineer decisions (2026-12-10)

1. **APOLLO's paths.** The allowlist stays as proposed: `README.md`, `docs/runbook/**`, `docs/guides/**` and `docs/glossary.md`. Any other docs path is added later through a red PR to `policy/ownership.json`.
2. **Model for `document`.** Haiku. `develop` and `test` run on Sonnet. `scope`, `architect` and MINERVA run on Opus.
