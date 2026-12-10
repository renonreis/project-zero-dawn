# Slice 4 architecture: yellow lane

This file explains how to build slice 4 of [the scope](../scope/scope.md): F4.1 (cross-model review), F4.2 (the SOBECK yellow rule), F4.3 (dependency and public API detection) and F4.4 (the yellow exit check). Earlier work: [slice 1](slice-1.md), [slice 2](slice-2.md), [slice 3](slice-3.md), and the exit reports in `docs/pilot/`.

Written 2026-12-10 by ELEUTHIA (architect, Opus). A Sonnet model cross-checked the draft and found 3 blocking issues, 9 should-fix issues and 4 nits. The blocking issues were: the relay workflow would carry the wrong SHA, one `review` status could stand in for two required reviews, and a symlink in a PR could leak local files into a public comment. All of them are fixed below, and so are most of the others.

## Choices at a glance

| Topic | Choice | Why |
|-------|--------|-----|
| Where the review runs | On the Mac, through GAIA, with the Pro login. Never in CI. | D8: no paid API. The CI has no Claude login. |
| Who reviews | The contrasting model of each authoring model family. SOBECK computes the required set itself, from the head commits. | F4.1. The gate must not take the reviewer list from the thing it judges. |
| How the result reaches the gate | One commit status per reviewer (`review/opus`, `review/sonnet`) on the head SHA, created by the bot. A PR comment carries the findings for the engineer. | The same pattern as the `eval` status, which already resists forgery. |
| What "blocking" means | Code decides. The model's flag can only add blocking: any `high` finding blocks. A missing or invalid review blocks. | F4.2: a malformed review counts as blocking. |
| Re-running the gate | `sobeck.yml` also listens to the `status` event, filtered to the `review/*` and `eval` contexts. The engineer pushes that change. | A yellow PR at N3 has no human approval to re-run SOBECK. The bot cannot push `.github/workflows`. |
| What the review runs with | The review prompt, routing and policy come from `main` (the control copy). `review.md` and `routing.json` become red. | A PR must not change the reviewer that judges it. |
| Dependencies and public APIs | Declared in `policy/risk.json` under `yellowTriggers`. SOBECK compares base and head. | F4.3. A reviewable file, as D3 asks, and it fails closed. |
| Reaching N3 | Only through the A6 rule. The promotion engine gains the yellow 2→3 move. | F4.4 says "not by hand". The engineer chose the full rule on 2026-12-10. |
| Quota | Reviews and evals of unattended PRs run only in the night loop and count toward its caps. The 5-minute tick never calls a model. | A4. |

## F4.1 Cross-model review

### Who reviews

- **Families.** A `Zd-Model` value is `claude-<family>-<version>`, where the family is `opus`, `sonnet` or `haiku`. The reviewer of `opus` is **Sonnet**. The reviewer of `sonnet` and `haiku` is **Opus**.
- **Required set.** SOBECK reads every commit of the PR. A bot commit adds the reviewer of its `Zd-Model` family. Any other commit, including a commit by the engineer or a bot commit with `Zd-Model: claude-none` (code-written commits, such as a promotion), adds **Opus**. A bot commit whose `Zd-Model` cannot be read makes the PR red, because the commit-msg hook should have refused it.
- **Mixed authors.** A PR authored by both families needs both reviews, and each one must pass.
- **Model IDs.** They come from `prompts/stages/routing.json` (new keys `review-opus` and `review-sonnet`). A model change is then a routing change, which is red from this slice on.

### What the reviewer sees

The review is a new GAIA stage, `review`, run by `pnpm gaia review --pr <n>`. It is read-only, like MINERVA, and it runs entirely from the control copy of `main`: the prompt, the routing and the policy all come from there, never from the PR head.

- **Scratch tree.** GAIA checks out the PR head into a scratch worktree with hooks off. If the PR adds or changes a **symlink** (git mode `120000`), the review is not run, and the status is `failure` with "symlink in the PR". A symlink could point the reviewer at files outside the repo.
- **Settings.** `src/gaia/review-settings.json` allows only Read, Grep and Glob. The sandbox denies reads outside the scratch tree, and the session gets a scrubbed environment with no tokens.
- **Prompt.** `prompts/stages/review.md` has the three sections (goal, effort, done when). Code appends these sections as data:
  - the PR diff, capped at 60,000 characters (a cut diff says it was cut);
  - the spec named by `Zd-Spec`, if there is one;
  - SOBECK's lane table for the PR, computed with the policy of `main`.
- **Tokens.** GAIA's own code reads the PR, never the session. The bot token is used only after the session ends, to post the result.

### Findings schema

The final message is one JSON object, validated by `parseReview` in `src/gaia/schemas.ts`:

```json
{
  "summary": "<one paragraph>",
  "findings": [
    {
      "severity": "high" | "medium" | "low",
      "blocking": true | false,
      "file": "<path in the diff>",
      "line": 12,
      "title": "<one line>",
      "detail": "<what is wrong and why>",
      "evidence": "<a quoted line of the diff>"
    }
  ]
}
```

Code checks:

- `findings` is a list of 0 to 50 entries. An empty list is valid.
- Each `file` is a path that the diff touches. `line` is optional, and when present it is a positive integer.
- `severity` is one of the three values. `title`, `detail` and `evidence` are non-empty, and each is capped.
- **Code computes `blocking`:** a finding blocks when the model says so, or when its severity is `high`.

Any validation error makes the review **invalid**, and an invalid review blocks. There is one retry with the compressed errors, as for the other stages.

### What GAIA writes

- **A commit status per reviewer** on the head SHA, created by the bot, with context `review/opus` or `review/sonnet`:
  - `success` when the review is valid and has no blocking finding;
  - `failure` otherwise. The description says why, for example `1 blocking finding`.
- **One PR comment by the bot** with the summary and a table of findings. It carries a hidden marker `<!-- zd-review <sha> -->`, and GAIA edits its own comment for the same SHA instead of adding another. Before posting, GAIA:
  - runs the `content` secret patterns of `policy/risk.json` over the text, and posts only a short notice if one matches;
  - breaks every `@name` so the comment notifies nobody.

  SOBECK never reads the comment.
- **A run record** `{ kind: "review", pr, sha, reviewer, attempt, valid, blocking, findings: <count by severity>, tokens }` in the JSONL log, so metrics can count reviews, their cost and any re-review.

### When reviews run

- **After a GAIA run opens a yellow PR**, in the same run, within the run's caps.
- **In the night loop**, for every open bot PR that is yellow and lacks a required `review/*` status on its head. It runs after the safe rebase step, because a rebase changes the head SHA. It counts toward the night caps.
- **By hand:** `pnpm gaia review --pr <n>`, started by the engineer.
- **Never** in the 5-minute tick.
- **No re-rolls.** The night loop never reviews a SHA that already has a status for that reviewer. Only the engineer can review the same SHA again (`--again`). Each attempt is a run record, so re-reviews show in the metrics.

The same applies to `eval`. A yellow PR in this repo touches `prompts/**`, so it also needs `eval`. The night loop runs `eval run --pr <n>` for open bot PRs that touch `evalGate` paths and have no `eval` status on their head. It runs after the reviews, and stops at the first usage-limit signal.

**Who may post statuses.** Only GAIA code posts statuses: `eval` and `review/*`, after a session ends. No stage session holds the bot token. A test checks that the status contexts posted by code are exactly these.

## F4.2 SOBECK yellow rule

A yellow PR clears **without an approval** only when all of these hold:

1. it is from a trusted author on a branch of this repo (the bot or a code owner), as for green;
2. the effective yellow level of the repo is **3 or more** (file level minus demotions, as in slice 3);
3. `YELLOW_AUTO_ENABLED` is on in `src/sobeck/config.ts`;
4. for every reviewer in the required set, the newest status with that context on the head SHA is `success` and was created by the bot;
5. the eval gate passes, when the PR touches `evalGate` paths;
6. every other rule that already applies passes: `checks`, ownership, the acceptance-criteria thread, the base branch, and the shared-head rule (several open PRs with one head SHA are all held, so one SHA's statuses cannot clear a second PR).

Anything else falls back to today's rule: a code owner's approval of the current head. A missing, `failure`, `pending` or forged `review/*` status holds the PR, and the reason names the reviewer. **An approval still clears a yellow PR**, even with a blocking finding: the engineer has read the comment and decided. The verdict lists the blocking reviews either way.

`readReviewStatus` and `readEvalStatus` become one helper, `readBotStatus(context)`, so that the two gates cannot drift apart.

**Re-running SOBECK.** `sobeck.yml` gains an `on: status` trigger. A `status` workflow always runs the file from the default branch, as `workflow_run` does, so a PR cannot change it.

- The job runs only when `github.event.context` is `eval` or starts with `review/`.
- It takes the SHA from `github.event.sha`, and its concurrency group is keyed on that SHA.
- `src/sobeck/run.ts` gains a `status` branch that finds the open PRs by that SHA, as it does today with `workflow_run.head_sha`.
- SOBECK's own output is check runs, not statuses, so it cannot trigger itself.
- This also removes the slice 3 workaround of re-approving a PR to make SOBECK see a late `eval` status.

The bot cannot push `.github/workflows`, so the engineer pushes this change and merges it through the bypass, as with #50.

## F4.3 Dependency and public API detection

`policy/risk.json` gains:

```json
"yellowTriggers": {
  "dependencyManifests": ["**/package.json"],
  "publicApi": []
}
```

- **Dependencies.** For each manifest that the PR adds, changes or renames, SOBECK reads it at the base and at the head. The lane rises to at least yellow when any of these holds:
  - a key in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` is new, or its value changed to a different source kind (registry, `npm:` alias, `git`, `file:`, `link:`, URL);
  - `overrides`, `resolutions` or `pnpm.overrides` changed;
  - an install lifecycle script (`preinstall`, `install`, `postinstall`, `prepare`) was added or changed;
  - a key in `exports` or `bin` is new.
- **Public API.** For each changed file that matches a `publicApi` glob, SOBECK reads the patch. An added line that starts with `export` (after whitespace) raises the lane to at least yellow, unless a removed line has the same text. A file that is renamed into a glob counts as fully added.
- **Fail closed.** A manifest that cannot be read or parsed, a missing patch (GitHub leaves it out for large files), or a file list that is not whole all raise the lane to at least yellow, with a reason.
- **This repo.** `package.json` is already red here, and `src/**` is mostly red, so `publicApi` stays empty. The detection matters for slice 5, where the second repo declares its own public API paths. The tests cover it with fixtures.

## F4.4 Yellow exit check

- The promotion engine gains one legal move: **yellow from 2 to 3**, under the same A6 rule: 20 yellow agent PRs merged at least 14 days ago since the last levels change, with no revert, no escape and no open suspect. Green stays at most 2.
- The move is offered only while `YELLOW_AUTO_ENABLED` is on, so a promotion never points at a gate that is switched off.
- F4.4 is done when `policy/levels.json` says yellow 3 for this repo, through a PR that `promote` opened and the engineer merged. **The engineer decided on 2026-12-10 that slice 4 closes its other features first, and that F4.4 may stay open while slice 5 starts.** The scope records this.

## Edge-case checklist

Every PR of this slice answers each item in its body, under "Edge cases":

- **Empty input:** no findings, no bot commits, no manifest, an empty diff.
- **Boundaries and windows:** a status on an older SHA, a review that arrives after a push, a late `failure` after a `success` on the same SHA, the 14-day line.
- **Renames and deletes:** a renamed manifest, a deleted export, a file that moves into a `publicApi` glob, a symlink.
- **Truncation:** a capped diff, a missing patch, paginated lists that hit a limit.
- **Actor identity:** who created each status, comment, label or commit that the code trusts, and who can write the trailers it reads.
- **Fail-closed defaults:** what the code does when a read fails or a value cannot be parsed.

## As built

Each PR of this slice adds its behaviour-changing and safety-relevant choices here, under its PR number, when it merges. Builders sort their choices into three groups: implementation-only, behaviour-changing and safety-relevant. Only the last two reach this section and the PR's TL;DR.

**#56, review stage.**
- A usage-limit signal posts no status, so a later run can still review that SHA. A cap, or an invalid review after one retry, posts `failure`.
- A GAIA error after the PR was read posts `failure`, so an older `success` cannot stand.
- "Already reviewed" counts only bot-created statuses. Only `--again` re-runs a reviewer, and it rewrites the comment with that reviewer only.
- The session runs in a scratch tree outside the home folder. The PR head's `.claude/`, `.mcp.json`, `CLAUDE.md` and `CLAUDE.local.md` are removed first, so the head cannot load its own hooks or settings. If the head moves during the review, nothing is posted.
- A file or commit list that is not whole, a reviewer-set error, or a base other than `main` fails closed, with no session.

**PR 3, SOBECK yellow rule and triggers.**
- Yellow auto-clear also needs a trusted author on a branch of this repo.
- A reviewer-set error (a bot commit with an unreadable or doubled `Zd-Model`) makes any PR red.
- A `status` event goes through the same path as `workflow_run`: the "evaluating" check, the shared-head hold, and the head-moved check. Contexts other than `eval` and `review/*` are ignored.
- Triggers: moving a package between dependency sections counts as new, and only top-level `exports` and `bin` keys are compared. A removed manifest or public-API file never triggers. A manifest over 1 MB is unreadable, so it raises.
- **Gap found:** `policy/ownership.json` gives no function `prompts/**`, so a bot commit there is red, and a bot-authored yellow PR cannot exist in this repo yet. PR 5 must close this before F4.4 can ever qualify.

**PR 5, wiring.**
- `prompts/**` is owned by `poseidon` and `aether`, following the JSM workflow, where `audit` creates the agents' context and `sync` maintains it. The engineer decided this on 2026-12-10. `review.md` and `routing.json` stay red.
- The feature flow's architect plans files only under `src/`, and `src/**` is never yellow here, so in this repo only single-task runs can produce a yellow PR today.
- The night loop's PR step runs only when the task loop ends with no ready task, or after failed runs in a row. A cap or a usage limit skips it. Each review or eval counts as one run against the caps.
- The night loop decides "yellow" from SOBECK's own verdict on the head. A PR with no verdict yet is skipped and listed in the summary.
- Any bot status counts as "already reviewed". Only the engineer's `--again` re-runs it, and an approval still clears the PR.
- `YELLOW_AUTO_ENABLED` is on. Yellow stays held until a promotion PR sets yellow 3, and a test pins that.

## PR plan

| # | PR | Lane |
|---|----|------|
| 1 | Policy: `yellowTriggers` in `policy/risk.json` and its parser; `prompts/stages/review.md` and `prompts/stages/routing.json` made red. | red |
| 2 | F4.1 review stage: `prompts/stages/review.md`, `parseReview`, routing keys, `review-settings.json`, the symlink refusal, `pnpm gaia review --pr <n>`, the statuses, the comment and the run record. Needs an eval run. | red |
| 3 | F4.2 and F4.3 in SOBECK: the required reviewer set, the yellow rule, `readBotStatus`, the `status` branch in `run.ts`, and dependency and public API detection. `YELLOW_AUTO_ENABLED` stays off. | red |
| 4 | `sobeck.yml` gains `on: status`, filtered by context. Pushed by the engineer, merged through the bypass. | red |
| 5 | Wiring: a GAIA run reviews its own yellow PR; the night loop reviews and evaluates open yellow PRs; the promotion engine allows yellow 2→3; `YELLOW_AUTO_ENABLED` turns on. | red |
| 6 | Slice 4 exit report: one live yellow PR reviewed, held below N3 with the reason shown, and cleared by approval. F4.4 is recorded as open until the promotion. | green |

## Engineer decisions (2026-12-10)

1. **Where the review runs:** on the Mac, through GAIA. A yellow PR opened by hand is reviewed by the next night loop, or by `pnpm gaia review --pr <n>`.
2. **F4.4:** the full A6 rule. Slice 4 ships the code and the yellow 2→3 move. F4.4 stays open until 20 mature yellow PRs qualify, and slice 5 may start before then.
3. **Public API:** declared in the policy file (`yellowTriggers.publicApi`), plus the manifest changes listed under F4.3.
4. **Spec gaps:** this file has the edge-case checklist and an "As built" section. Builders sort their choices, and only behaviour-changing and safety-relevant ones reach the TL;DR.

**#64 and the follow-up, after the exit report.**
- A review that breaks before it knows the required reviewers posts nothing. SOBECK already holds a PR with a missing status.
- A head that moved while it was read (the API ahead of the fetch, right after a push) is read once more after 5 seconds. Only if it still differs does the review stop, and it posts nothing.
- When the caller's budget runs out mid-review (the GAIA run's or the night's tokens or time, below the review's own caps), no status is posted and the remaining reviewers are skipped, so the next night reviews it again. Hitting the review's own caps, or its turn cap, still posts `failure`.

