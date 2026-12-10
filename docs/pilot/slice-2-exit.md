# Slice 2 exit report

Run on 2026-12-10 against the live `project-zero-dawn` repo. GAIA ran both tasks with the `feature` flow. Scope, architect and diagnose ran on `claude-opus-5-5`, develop and test on `claude-sonnet-5-5`, and document on `claude-haiku-5-5`.

## Result: every slice 2 check passes

| Check | Evidence |
|---|---|
| F2.1: code-defined stages, each in a fresh context, with validated output | `run-report-b` ran scope → architect → develop → check → test → document → PR. That is 5 model sessions with distinct session ids, and every final-message JSON was validated. No stage needed a retry. |
| F2.2: each function writes only its own paths | PR #36 has one commit per stage. SOBECK reported *"5 bot commit(s) inside their function's files"*. |
| F2.3: every criterion has a test, and SOBECK checks it | The spec `docs/specs/run-report-b.md` has its criteria, and the tests carry the ids in their titles. SOBECK reported *"every criterion of docs/specs/run-report-b.md has a covering test"*. |
| F2.4: prompt and skill format is linted | The 6 stage prompts pass the linter in CI. |
| F2.5: on failure, a routed diagnosis | `probe-diagnosis` has a done-when check that always fails. Its retries ran out, and MINERVA (read-only) found that the check fails by design and that no code change can fix it. It routed to `engineer` and wrote a note to `~/.zero-dawn/inbox/`. No PR and no fix task were made. |
| End to end with no human | PR #36 was opened by the bot, cleared green by SOBECK and merged by `github-actions`. |

## Runs

| Task | Outcome | Stages | Retries | Output tokens | Seconds |
|---|---|---|---|---|---|
| run-report (first try) | cap_reached in scope | 1 | 1 | 4,279 | 76 |
| run-report-b | pr_opened, auto-merged (#36) | 7 | 0 | 7,681 | 101 |
| probe-diagnosis | stage_failed → MINERVA → engineer | 7 + diagnose | 1 (architect) | 3,988 | 66 |

## Fixes found by running it live

The first `run-report` run stopped in the scope stage. The model had written a valid spec and answer, but a chain of bugs ended the session:
1. The Stop hook ran `pnpm test`.
2. One test inherited the run's `ZD_*` variables and failed.
3. So the hook kept the session open again and again.
4. Every stream event counted as a turn, which ran out the turn cap.
5. The last nudge buried the JSON answer.

PR #35 fixed all of it:
- the Stop hook no longer holds flow stages;
- a turn is now one assistant message;
- the answer falls back to the newest message that holds JSON;
- tests now scrub the `ZD_*` variables from the environment.

## Known gaps

- **The wrong stage gets the blame.** When the final gate after `document` fails, the run records and MINERVA's input name `develop` as the failing stage, because the gate's edge leads back to develop. MINERVA saw through it in this run. The record should still name the stage where the gate ran.
- **The architect stage once answered without JSON** and passed on its retry. Watch this in the slice 3 metrics.
- **The first run's worktree and branch** (`zd/hephaestus/run-report`) are kept, waiting for the engineer to decide.
