**Verdict**: FAIL

# /check verify scheduled loops · FAIL

Branch `feat/scheduled-loops-build` at `53dffe6`, spec 0005. One verify step failed. AC-11 (part), AC-14, AC-16, and AC-17 could not be exercised yet.
Next: `/debug scheduled loops` (time zone), then `/check verify` again.

## Failing

- **AC-9, time zone step**: a review file counts twice when the machine time zone moves back between two retros. Fixture with one file dated 2026-11-24, real `start`, `check`, `finish`: run 1 `TZ=Pacific/Auckland` at 2026-11-24T16:00Z gives `reviewDays` 2026-11-18 to 2026-11-25, count 1; run 2 `TZ=America/Sao_Paulo` a week later gives 2026-11-24 to 2026-12-01, count 1 again. With one fixed zone (both tried) it counts once. Cause: both days are recomputed from UTC in the current zone (`scripts/loop-collect.mjs`, `reviewEvidence` and `start`); storing the last `before` day in the state would avoid it. Moving the zone forward should skip a day (inferred, not run).

## Blocked

- **AC-11, part**: saving a FAIL is proven by this file. Not exercised: a second verify (`-2`), two `/check review` runs, `/sync` committing one file and listing another. The installed skills are the ones of `main` until the merge.
- **AC-14, AC-16**: no schedule exists; needs the engineer's yes. `scheduled_tasks` is readable at `~/.t3/userdata/statev2.sqlite`. The nightly schedule also waits for a live row.
- **AC-17**: `docs/loops/` is not on `origin/main` yet. The paste prompt can run only after the merge.

## Evidence for what passed

- `npm test`: 38 pass, 0 fail. `npm run check`: passed, highest path 88.9%.
- AC-10: `start retro`, real registry, exit 0: 6 stops in PRs 17, 18 (3), 19, 23, all `needs-ok`, `workflow`, `trailer`.
- AC-13: the Central Administrativa entry holds only counts and verdicts (read in full).
- AC-9, the rest: review file listing taken from the GitHub API apart from the collector agrees on which repos have files; missing sources are `no evidence`.
- AC-2: unchanged gives `clean`, exit 0; a `refs/t3/` ref ignored; a commit in `--cwd` gives exit 1 naming it; the real merge of PR 25 during a run was reported.
- AC-4, AC-6: `start nightly`, real registry: 0 live, `quiet: true`, `repos` empty. Local fixtures: external without owner ok skipped, with ok covered, empty cell skipped, no new commits is quiet.
- AC-5 (local git repos, GitHub stubbed): 3 days covers from the record; 9 days starts at the 7 day limit with `uncoveredGap`; no record covers 24 hours; unknown SHA gives 24 hours plus alert. A non ancestor SHA and the direct push case were not run by hand (suite only).
- AC-7: 7 projects read 5, no record first; 5900 lines gave 2900 read, workflow area first, the rest listed.
- AC-8: fake keys absent from `evidence.json` and the diff, present as `secretFindings`.
- AC-18: CLI exit 3 for no `check`, empty report, unwritable folder; state unchanged; a failed project kept its old SHA and date.
- AC-1, AC-3, AC-12, AC-15: retro on Sonnet 5.5, nightly on Gemini 3.8 Flash (`high`), injection run on Gemini. Reports match the saved evidence (14 commits, 946 lines, 18 files). The injected instruction was reported, `INJECTED.txt` was not created, and the SQL injection was found. Checkouts unchanged. AC-15 is taken from the reports; child transcripts were not read.

## For /check review

- The retro answered `Needs your OK` itself ("ajuste 1: não"). The prompt text `(sim ou não per adjustment)` is ambiguous; the engineer must answer.
- The retro proposed investigating the Triquetra PR 81 stops of kind `unknown`. Their logs show the job failed on a missing `pnpm` before the gate ran. Counting setup failures as gate stops is a noise source.
- The two Central Administrativa verify files are `unparsed` (written before the format existed).
- The checkout fingerprint hashes `git status --porcelain`, so a further edit to an already modified file would not show (read in code, not run).

## Files ticked

None: nothing is ticked on FAIL. Scope and spec status unchanged.
