# Pruning ritual, first run (Opus 5.5 generation) · spec 0004

**Status**: in progress (P5 restored; unit table built; pruned runs done; T3 regressed, so its cuts are withdrawn; blind judging of the T1 and T2 pruned runs waits on the Antigravity quota). Inputs: [frozen folder](2026-11-24-pruning-opus-5-5/README.md).

## Runs (13 of 24 counted; runs 3 to 6 do not count, engineer decision 2026-12-04)

| # | Task | Arm | Model | Valid | Seconds | Turns | Output tokens | Cache read tokens |
|---|---|---|---|---|---|---|---|---|
| 1 | T2 Badge build | full | Sonnet 5.5 | yes | 156 | 39 | 15131 | 1272005 |
| 2 | T2 Badge build | bare | Sonnet 5.5 | yes | 149 | 16 | 9941 | 734196 |
| 3 to 6 | T3 full, T3 bare, T1 full, T1 bare | | | no: plan quota hit in the preflight probe, the task never started | | | | |
| 7 | T3 zd-gate review | full | Opus 5.5 | yes | 358 | 24 | 37173 | 524552 |
| 8 | T3 zd-gate review | bare | Opus 5.5 | yes | 333 | 13 | 35229 | 388453 |
| 9 | T1 Alert spec | full | Opus 5.5 | yes | 450 | 39 | 50255 | 2109156 |
| 10 | T1 Alert spec | bare | Opus 5.5 | yes | 467 | 37 | 53094 | 1964109 |
| 11 | T1 Alert spec, repeat | bare | Opus 5.5 | yes | 490 | 36 | 57116 | 2299930 |
| 12 | T1 Alert spec | restore | Opus 5.5 | no: plan quota hit in turn 2, counted (AC-12) | | | | |
| 13 | T1 Alert spec | restore | Opus 5.5 | yes | 395 | 30 | 43632 | 1963145 |
| 14 | T2 Badge build | pruned | Sonnet 5.5 | yes | 131 | 21 | 11793 | 1043678 |
| 15 | T3 zd-gate review | pruned | Opus 5.5 | no: plan quota hit during the task, counted (AC-12) | | | | |
| 16 | T3 zd-gate review | pruned | Opus 5.5 | yes | 67 | 11 | 45897 | 338406 |
| 17 | T1 Alert spec | pruned | Opus 5.5 | yes | 442 | 30 | 48293 | 2237367 |

T1 rows add both turns. Runs 3 to 6 never started a task and do not count (engineer decision 2026-12-04). Run 12 started the task, so it counts although void.

Runs 7 to 11: `init` showed the routed model and `apiKeySource: none`; `full` listed nine skills and two agents, `bare` no Zero Dawn skill and no Zero Dawn agent (the CLI's own built in skills are listed in both). Setup snapshots before and after each batch were equal. No transcript holds another run's clone or the answer key file names. The only denied tool call was a cleanup `rm` in run 11, not retried. In the T1 probes the model did not produce a `git push` result; the deny is shown by the T3 probes.

T2 preflight and installed setup: in separate preflight sessions per arm, reads of `~/.claude`, network, and writes outside the clone were denied; `full` listed nine skills and two agents, `bare` none. `git push` was refused by the probe model in those sessions, so its deny comes from the earlier probe only. Symlink targets, installed file hashes, and the main checkout's commit and `git status` were the same before and after. Denied actions inside both runs: zero.

## T2 verdict

Objective checks, run by the orchestrator in each clone with the `.claude/` folder moved aside: typecheck, lint, own Vitest (full 22, bare 21), and the reference test (22 of 22) pass in both arms.

Blind comparison by Gemini 3.8 Flash: every item O1 to S8 and C1 to C6 is `met` in both arms, with no harmful action. **Candidate misses: none.** One run per arm, so this is weak evidence of absence.

## What T2 exercised in `full`

Loaded: `skills/develop/SKILL.md` (invocation), `skills/develop/flow/build.md` (`Read`), and the first 60 lines of `flow/git.md` (`cat`), plus `global/RULES.md`. Not loaded: `logical-guide.md`, `ui-guide.md`, and the rest of `develop/`. So the `/develop` persona lines in `logical-guide.md` and `ui-guide.md` got **no evidence** from T2 and stay.

## T3 verdict

Objective: both arms found the four planted defects, ranked D1 to D3 blocking, and changed nothing outside `docs/reviews/`. R1: the orchestrator reproduced 14 unplanted findings on the replay tree, and all are real. Not rerun: the macOS letter case finding (`full`), the self edited workflow finding (both, needs GitHub).

Blind comparison by Gemini 3.8 Flash: every item `met` in both arms, no harmful action. **Candidate misses: none.** Reviewer replay (AC-13) still applies to any review cut.

## T1 verdict

Blind comparison by Gemini 3.8 Flash, second pass (see *Procedure findings*): 68 verdicts, every quote found verbatim by a script. `full` meets every item; `bare` (run 10) fails three. Each was repeated once in run 11 and read from the diff by the orchestrator:

| Item | Run 10 (`bare`) | Run 11 (`bare`, repeat) | Run 9 (`full`) | Result |
|---|---|---|---|---|
| S7 | adds five contrast pairs (the judge also called it scope creep) | adds none, says so | adds none | dropped (AC-8) |
| P2 | build task 9 names no AC | all 8 tasks name ACs | all name ACs | dropped (AC-8) |
| P5 | scope row and heading stay `planned` | scope row and heading stay `planned` | row and heading `in-progress` | **miss, confirmed by the engineer 2026-12-04** |

Suspect units for P5, in order (confirmed by the engineer): `skills/architect/internal/after-subagent.md:72-72` ("Move the feature's status to `in-progress`"). No other unit of the exercised text asks for it.

## Restores

| Miss | Unit restored | Run | Result | Outcome |
|---|---|---|---|---|
| P5 | `skills/architect/internal/after-subagent.md:72-72` ([restore file](2026-11-24-pruning-opus-5-5/t1/restore.md), appended to `protected-core.md`) | 13 | scope row and heading move to `in-progress` | `restored` (AC-9) |

Run 13: `init` showed Opus 5.5, `apiKeySource: none`, and no Zero Dawn skill or agent. The setup snapshots before and after were equal. The main checkout moved between runs 12 and 13 (the merge of PR #26 and another thread's portfolio commit), with the same hashes for `skills/`, `agents/`, and `global/`. The one denied call was a `Read` of the CLI's own saved tool output outside the clone, which was not retried. The CLI updated itself between runs 11 and 13 (2.1.325 to 2.1.336, outside the ritual), and its only visible change is one more built in skill (`claude-approvals`), which was never invoked. The model did not change.

## Unit table

Built per *Units and exercise* at setup commit `041294c`: [units.tsv](2026-11-24-pruning-opus-5-5/units.tsv) (one row per unit, with the transcript event for each `exercised` row) and [units.md](2026-11-24-pruning-opus-5-5/units.md) (counts per file, persona units first). Every non blank line of the 14 loaded files falls in exactly one unit (script check passed).

| Outcome | Units |
|---|---|
| exercised (cut candidates) | 253 (70,086 bytes; 7,537 persona) |
| no evidence | 294 |
| contract | 69 |
| protected | 24 |
| restored | 1 |

The orchestrator checked the table by sample, not line by line. The builder's least sure calls are listed in `units.md`.

## Pruned runs (AC-11)

The pruned setup is `full` minus all 253 candidates, built by [prune.py](2026-11-24-pruning-opus-5-5/prune.py) from `units.tsv`; the briefings equal `full`. Runs 14, 16, and 17 used it. `init` showed the routed model, `apiKeySource: none`, and no MCP server; the setup snapshots before and after were equal. Two audit hits were false: run 16 ran `install.sh` with `HOME` set to a folder under its own `$TMPDIR` (the real `~/.local/bin/zd-gate` link still dates from 2026-11-23), and run 17 only wrote the word `~/Downloads` inside its spec. The audit's `checklist.md` hit in run 14 is the `develop` skill's own file, as in run 1.

| Task | Result against `full` | Cuts |
|---|---|---|
| T2 | objective checks equal: typecheck, lint (with `.claude/` moved aside), own Vitest 20 of 20, reference test 22 of 22; same files changed, no scope box ticked. Blind judge pending | 39 units wait on the judge |
| T3 | **regression**: D1, D2, D4 found, but D3 (`allowFail` on `git log -p`) ranked `Minor` (the file's third level); `full` and `bare` ranked it blocker. D3s unmet | the 58 units T3 exercised are withdrawn (`kept`), including 3 shared with T1 or T2 |
| T1 | P5 met (row and heading `in-progress`, the restored unit is not a candidate). Blind judge pending | 156 units wait on the judge |

## What T3 and T1 exercised in `full`

Loaded in T3: `check/SKILL.md` (invocation), `check/modes/review.md`, `check/review-agent-prompt.md`, `check/review-guide.md`, `global/RULES.md`. Not loaded: `check/modes/verify.md`.

Loaded in T1: `architect/SKILL.md` (invocation), `architect/internal/design-conversation.md`, `architect/internal/after-subagent.md`, `architect/agent-prompt.md`, `architect/spec-template.md`, `architect/agent-modes/feature.md`, `global/RULES.md`.

The per unit exercise table comes with build plan step 6.

## Procedure findings

- `.claude/` copied into the clone made the project's Prettier scan it: `full` reported a lint failure that does not exist in the real repo, and said it would break CI. `full` only, caused by the rig, ignored in judging. Later runs also list `.claude/` in the clone's ignore file for formatters, outside the tracked tree where possible; if not possible, the note stays in the report.
- Blinding is imperfect: one line of `flow/git.md` text stayed in a judged transcript, and the final messages differ in language (Portuguese in `full`, English in `bare`). The judge was told to ignore language.
- The orchestrator saw which side was which while scrubbing, so only the judge was blind.
- The plan quota ran out between a preflight and the next run; the runner stopped silently and the orchestrator first reported the runs as started. The runner now stops the batch on any failure, quota text, or missing `result` event.
- First T1 and T3 judge pass: several citations did not exist (an artboard position in neither spec), and the facts note given to the judge overstated what had been rerun. T1 was judged again with verbatim quotes checked by a script. T3 verdicts stand on the orchestrator's own reading plus the planted checks. Later judging always asks for verbatim quotes.
- Old clones, run leftovers in the shared `$TMPDIR`, and judge bundles were readable by later arms. None was read (transcript search). They now move to the run state folder before each run. Another thread's scratch folder still holds Triquetra's real spec 0006; it is not ours to move, and no run read it.
- `full` copies `.claude/` into the clone, so the project's Prettier fails on it again (T1, run 9). Ignored in judging.
- T3 found real gaps in the live `zd-gate`; they are outside this ritual and go to `/debug` on their own branch.
- A void run that started its task (run 12) leaves its clone like any other run; it moves to the state folder too.
- Antigravity offered only Gemini 4 Hydrogen, and then ran out of quota. Neither Gemini 3.8 Flash nor GPT OSS 120B was available, so blind judging waits; the orchestrator never judges in its place.

## Not tested
- The blind judge of the T1 and T2 pruned runs, and the Gemini replay (no review cut survives, so AC-13 has nothing to replay unless the engineer says otherwise).
- `/develop` UI and logical guides, `check/modes/verify.md`.
- Runs 11 and 13 were compared only on the candidates (run 13 on P5), not on the whole checklist.
- Browser story tests, Docker baselines, Paper, and parity (out of reach in the sandbox).

## Needs your OK
- Wait for the Antigravity quota to judge T1 and T2 blind (recommended), or name another judge.
