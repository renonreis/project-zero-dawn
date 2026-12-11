# Slice 4.5 exit report

Run on 2026-12-11 against the live `project-zero-dawn` repo. The proof is task `report-duration`. Its first run parked on four questions, and a later run with the engineer's answers opened #82, which merged.

## Result: F4.5.1 to F4.5.4 pass

| Check | Evidence |
|---|---|
| **F4.5.1** Firmer specs, checked by code | `src/gaia/spec-check.ts` (#78) checks the spec's five sections, an `Evidence:` line under every criterion, at least one `MN-` rule, and the six edge-case keys. With `DIRECTION_REQUIRED` on (#79), a spec without them fails the stage. The spec of #82 has 6 criteria with evidence lines, 3 rules and the 6 keys. The thread check covers `MN-` ids in GAIA and SOBECK, and #82's tests name all 9 ids. |
| **F4.5.2** Open questions park the task | The first run of `report-duration` ended `needs_answers` at `scope`, with 4 questions: under one second, leftover milliseconds, zero units, invalid input. Each had options and a recommendation marked "not applied". Nothing was pushed, and the worktree and branch were gone. The engineer answered in the task file, and code copied the answers byte for byte into the spec's `## Engineer answers`. The code in #82 follows all four answers. A missing or malformed list parks the run at once, as tests show. |
| **F4.5.3** Choices sorted by kind | #82's TL;DR lists 4 behaviour choices the answers did not cover, such as `-0` giving `"0s"` and fractional milliseconds being floored. Its body lists 3 implementation choices. The final record holds `choices: {implementation: 3, behaviour: 4}`. The metrics report shows the mean per merged agent PR by lane, plus parked runs (#81). |
| **F4.5.4** Review eval | 17 fixtures (10 planted bugs, 7 clean), each reviewed by both reviewers, scored by code against `evals/review/baseline.json`. A result that differs from the baseline is rerun once (#72). The review prompt requires `file:line` evidence, and `line` is required in `parseReview` (#74). #74's eval showed no regression. |

## Review eval numbers

| Run | Opus found / false blocks | Sonnet found / false blocks |
|---|---|---|
| #69, first 10 fixtures | 6 of 6 / 0 of 4 | 6 of 6 / 0 of 4 |
| #73, 17 fixtures, old prompt | 9 of 10 / 0 of 7 | 6 of 10 / 0 of 7 |
| #74's eval, new rules | 9 of 10 / 0 of 7 | 7 of 10 / 0 of 7 |
| `main` after #74 | 9 of 10 / 0 of 7 | 9 of 10 / 1 of 7 (r07, confirmed) |
| #76, the current baseline | 9 of 10 / 1 of 7 (r09) | 8 of 10 / 0 of 7 |

- The evidence rules helped Sonnet most. It went from 6 to 8 or 9 found, and the gain held across three runs.
- Neither model finds r14, the ISO week near New Year.
- Opus's block on r09 was a real bug in `main`: a session killed by its token cap was reported as "wall time". It was fixed in #77. The fixture's pin has the bug, so r09 is not fully clean.
- Sonnet's block on r07 is an edge the merged change chose on purpose. It comes and goes between runs.

## Problems the live runs found

| Found | Fix |
|---|---|
| The test stage prompt did not mention `MN-` ids. With the new specs, every flow eval needed a test-stage retry (#79's first eval). | The test prompt names the rule ids (#79). |
| The second run of `report-duration` failed in `develop`. The task file said green, but `src/report/**` is red, so the hook blocked every write. MINERVA found the cause. The orchestrator wrote the task file wrong. | The task was re-filed as red. |
| That failed run kept its worktree and branch, so the next run would have collided with them. This is the gap noted in the architecture doc. | The engineer approved removing them by hand. The general fix is still open. |
| Token caps were reported as "wall time" in four places (found by the review eval). | #77. |

## Cost

- **Flow evals:** about 15k to 30k output tokens a run. The firmer spec and plan raised a run from about 4.5k to 6.5k to 9.5k output tokens (+45% to +100%). The engineer accepted it, and the baseline was refreshed (#80).
- **Review evals:** about 45k to 50k output tokens for each 34-session run, plus reruns.
- **`report-duration`:** 4.3k for the parked run, 10.3k for the failed one and 8.5k for the run that opened #82.
- Two runs hit the Pro usage limit and ended with no result: #74's first eval, and the `slugify` case of #81's eval.

## Known gaps

- **Stale branch after a failed run.** Any outcome other than `pr_opened` and `needs_answers` keeps the worktree and branch, so a re-run fails at `worktree add -b`. This needs its own task.
- **The PR TL;DR's "O que é" repeats the task goal.** In #82 it still said "the engineer has not decided", although the answers had decided it. The TL;DR could say the answers were applied.
- **Architect plans a red path in a green task.** The architect prompt says not to, but it planned `src/report/duration.ts` because the goal named it. Code did not stop it before `develop`.
- **#81 had only a partial eval.** `clamp` and `parse-duration` passed. `slugify` hit the usage limit. The first full flow eval on the choices prompts is still to come.
- **The metric covers one PR.** #82 is the only GAIA PR with a `choices` count so far.
- F4.4 is still open, by the engineer's decision of 2026-12-10.
