**Verdict**: BLOCKED

# /check verify scheduled loops · BLOCKED

Branch `feat/scheduled-loops-build` after the merge of `origin/main` (`a2f0f83`) and the time zone fix. Re-check of the 2026-11-24 FAIL. The failing step now passes. AC-11 (part), AC-14, AC-16, and AC-17 still cannot be exercised.
Next: `/check review`, then the PR; schedules after the engineer's yes.

## Fixed since 2026-11-24

- **AC-9, time zone step**: the retro state now records `reviewBefore`, the local day the run stopped before; the next run starts its review days there (`retroWindow` in `scripts/loop-collect.mjs`). A 28 day gap still restarts from the window start.
  - Regression test `retro: a review file counts once when the time zone moves between runs (AC-9)`: fails before the fix (`from` was `2026-11-24`, expected `2026-11-25`), passes after.
  - Reproduction script, real `start`, `check`, `finish`, two files dated 2026-11-24 and 2026-11-25: fixed zone, zone moved back (Auckland then Sao Paulo), zone moved forward (Sao Paulo then Auckland). Each counts 2 in total across its two runs; before the fix, the backward case counted the 24th twice.
  - Real `start retro` on the registry (7 projects), exit 0; `finish` saved state with `"reviewBefore": "2026-12-04"`. `check` reported 2 real differences from parallel work (Triquetra #89, a new branch in the checkout), as it should.

## Blocked

- **AC-11, part**: a second verify on one day (`-2`), two `/check review` runs, `/sync` committing one file and listing another. The installed skills are those of `main` until the merge.
- **AC-14, AC-16**: no schedule exists; needs the engineer's yes. The nightly also waits for a live row.
- **AC-17**: `docs/loops/` reaches `origin/main` only with the merge.

## Evidence

- `npm test`: 39 pass, 0 fail. `npm run check`: passed.
- `zd-gate`: STOP, `workflow` needs the engineer's ok for `scripts/loop-collect.mjs` and its test (expected).
- Everything else passed on 2026-11-24 (see `2026-11-24-verify-scheduled-loops.md`); only the collector's retro window changed since.

## For /check review

- The retro prompt answered `Needs your OK` itself; `(sim ou não per adjustment)` is ambiguous.
- CI failures before the gate (Triquetra PR 81, missing `pnpm`) count as gate stops of kind `unknown`.
- The checkout fingerprint hashes `git status --porcelain`, so a further edit to an already modified file would not show.
- Spec 0005's state sketch does not list `windowEnd` or `reviewBefore`.

## Files ticked

None: the verdict is BLOCKED.
