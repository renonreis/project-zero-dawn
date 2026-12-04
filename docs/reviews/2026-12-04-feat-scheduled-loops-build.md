**Verdict**: Changes requested

# Review, feat/scheduled-loops-build, 2026-12-04

**Reviewed by**: gemini-4-hydrogen (author on claude-opus-5-5)
**Scope**: 18 files, branch vs origin/main (`77453b36`)
**Verdict**: Changes requested

## Summary
This branch implements spec 0005 (the `loop-collect.mjs` evidence collector, the `nightly-security` and `weekly-retro` prompts, `Live` registry column, durable `/check verify` and `/check review` round files, and `/sync` commit wiring). The collector itself is clean, well-structured, and thoroughly tested on local git repos and stubbed GitHub APIs (39 passing tests and `npm run check` green). However, three issues from the verify runs and environment drift should be resolved before merge: stale Antigravity model IDs in AC-14 and `docs/loops/README.md`, an ambiguous `Needs your OK` instruction in the retro prompt that causes the loop to answer for the engineer, and pre-gate CI setup failures being counted as gate stops of kind `unknown`.

## Major

### 🟠 Nightly model and fallback in AC-14 and `docs/loops/README.md` are no longer offered, `docs/specs/0005-scheduled-loops/index.md:32`
**Problem**: AC-14 (`docs/specs/0005-scheduled-loops/index.md:32`), `docs/loops/README.md:12`, and `docs/specs/0005-scheduled-loops/verify.md:8` specify `antigravity · gemini-3.8-flash` and fallback `antigravity · gpt-oss-120b-medium`, neither of which is offered by Antigravity anymore (replaced by `gemini-4-hydrogen`).
**Why it matters**: AC-16 forbids enabling a scheduled task whose stored model does not confirm against AC-14. Anyone setting up the nightly loop from `docs/loops/README.md` cannot select the specified model, and a task on `gemini-4-hydrogen` fails AC-16 confirmation until the spec and routing table are updated.
**Suggested fix**: Update AC-14, `docs/loops/README.md`, and `docs/specs/0005-scheduled-loops/verify.md` to the current Antigravity model (`gemini-4-hydrogen` and any current fallback or note that none exists), and amend `docs/specs/0002-model-routing.md` / `global/RULES.md` as required by spec 0002.

### 🟠 Retro prompt asks `(sim or não per adjustment)`, causing the loop to answer `Needs your OK` itself, `docs/loops/weekly-retro.md:29`
**Problem**: `docs/loops/weekly-retro.md:29` ends the report template with `5. **Not tested** and **Needs your OK** (sim or não per adjustment).`
**Why it matters**: As observed in the 2026-11-24 verify run, the model interprets `(sim or não per adjustment)` as a value to fill in and prints e.g. `ajuste 1: não`, answering `Needs your OK` on behalf of the engineer instead of leaving the decision to the engineer in the thread (AC-12).
**Suggested fix**: Reword line 29 to instruct the model to ask the engineer to reply `sim` or `não` for each proposed adjustment and never answer for them (or write `none` when 0 adjustments are proposed).

### 🟠 Pre-gate CI setup failures are counted as gate stops of kind `unknown`, `scripts/loop-collect.mjs:225-232`
**Problem**: `gateEvidence` (`scripts/loop-collect.mjs:225-232`) counts every failed or timed-out run of `zd-gate.yml` as a gate stop and sets `kind: "unknown"` via `parseGateLog` (`scripts/loop-collect.mjs:193-205`) whenever the log lacks `Result:` or `zd-gate:` lines (matching `docs/specs/0005-scheduled-loops/index.md:76`). Additionally, line 230 selects `jobs.find((j) => j.conclusion !== "success")`, which can pick a `skipped` or `cancelled` job ahead of a failed job in multi-job workflows.
**Why it matters**: As seen on Triquetra PR #81 (failed due to missing `pnpm` before `zd-gate` ran), CI/environment setup failures inflate `gate.count` and mislead the retro into proposing fixes for gate stops that never happened.
**Suggested fix**: In `parseGateLog` / `gateEvidence`, distinguish runs where `zd-gate` never started (no `zd-gate · ` header, `Result:`, or `zd-gate:` error line in the failed job log) as a CI/setup failure (`ciFailures` or separate non-stop entry) rather than counting them in `gate.count`, filter jobs on `failure` / `timed_out` first, and update `docs/specs/0005-scheduled-loops/index.md:76` to match.

## Minor

### 🟡 Checkout fingerprint hashes only `git status --porcelain`, missing edits to already-dirty files, `scripts/loop-collect.mjs:154`
**Problem**: `fingerprint` (`scripts/loop-collect.mjs:154`) hashes `git status --porcelain`. If `--cwd` starts with an already-modified tracked file or an untracked file/directory, a subsequent edit to that file or inside that untracked directory produces the exact same `git status --porcelain` string.
**Why it matters**: Under AC-2, concurrent edits or tampering in an already-dirty starting checkout would pass `check` as `clean`.
**Suggested fix**: Include a hash of `git diff HEAD` plus mtimes/hashes of untracked files (`git ls-files --others --exclude-standard`) in the `checkout` fingerprint object.

### 🟡 Spec 0005 state sketch omits `windowEnd` and `reviewBefore`, `docs/specs/0005-scheduled-loops/index.md:47`
**Problem**: `docs/specs/0005-scheduled-loops/index.md:47` lists the state schema as `{version: 1, loop, finishedAt, heads}` and line 75 says the retro window starts from `finishedAt`, whereas `scripts/loop-collect.mjs:180` and `541` store and read `windowEnd` and `reviewBefore`.
**Why it matters**: Future maintenance or independent checks against the spec will see undocumented fields in `~/.local/state/zero-dawn/loops/retro.json` and a mismatch on window boundary semantics (`startedAt` vs `finishedAt`).
**Suggested fix**: Update `docs/specs/0005-scheduled-loops/index.md:47, 75` to document `windowEnd` and `reviewBefore`.

### 🟡 `reviewBefore` can regress if time zone moves backward across midnight, `scripts/loop-collect.mjs:499`
**Problem**: `retroWindow` (`scripts/loop-collect.mjs:183-185`) clamps `from` to `before` when `from > before`, and `start()` (`scripts/loop-collect.mjs:499`) unconditionally persists `reviewBefore = window.days.before` (`scripts/loop-collect.mjs:541`). If a run executes while the shifted local date is earlier than the previously saved `reviewBefore`, the saved watermark moves backward and the next day's run will re-count that day.
**Why it matters**: A double-count can still occur if a retro runs right after a backward TZ shift across midnight.
**Suggested fix**: Keep `reviewBefore` monotonic on non-gap runs (store the later of `state?.reviewBefore` and `window.days.before`).

### 🟡 Multi-ref review tie-breaker `when()` is untested and `pulls?state=all` fetches full PR history, `scripts/loop-collect.mjs:293,329`
**Problem**: `when()` (`scripts/loop-collect.mjs:293`) is only invoked when the same review path exists on multiple refs with differing blob SHAs (`line 298`), and `hub()` in `scripts/loop-collect.test.mjs` does not mock that endpoint so the branch is never exercised. Separately, `retroProject` (`scripts/loop-collect.mjs:329`) paginates `pulls?state=all` for the entire repository history on every run.
**Why it matters**: A bug in the `commits?sha=...&path=...` query or `.commit.committer.date` jq extraction would only surface in production on an unmerged PR updating an existing review file; fetching all historical PRs will also scale poorly as repositories age.
**Suggested fix**: Add a unit test in `scripts/loop-collect.test.mjs` covering the differing-SHA multi-ref case, and consider limiting closed PR pagination by `sort=updated&direction=desc` once past `win.start`.

### 🟡 Rewritten-history alert is overwritten on a young repo, `scripts/loop-collect.mjs:420`
**Problem**: In `nightlyProject` (`scripts/loop-collect.mjs:418-421`), if `s.from` is `null` (no commit older than 24h), `out.alert` is overwritten with `"Young repo: ..."`, discarding any `"The recorded commit is not in the default branch history (rewritten)..."` alert set by `nightlyStart`.
**Why it matters**: If a young repo has its history rewritten, the rewrite alert is silently dropped.
**Suggested fix**: Combine both messages when `out.alert` is already set.

## Nits
- `scripts/loop-collect.mjs:396`: `redact` passes `+++ ` and `--- ` diff header lines through content regexes; skipping `+++ `/`--- ` headers avoids redacting a file header if a filename ever resembled a pattern.
- `docs/loops/weekly-retro.md:18`: When `quiet` is `true`, skipping straight to step 3 bypasses the `list_scheduled_tasks` nightly health check even if `liveProjects > 0`.

## Strengths
- Strict read-only enforcement in `scripts/loop-collect.mjs`: `ghGet` hardcodes `--method GET`, `git` sets `core.hooksPath=/dev/null` and disables interactive prompts, and report files are written exclusively (`wx`, `0o600`) before atomic state rename (`AC-1`, `AC-18`).
- Secret redaction in `collectDiff` checks regexes before line truncation (`CAPS.lineChars`) and withholds blocked-path diffs completely, preventing partial secret leaks (`AC-8`).
- Skill edits (`skills/check/*`, `skills/sync/SKILL.md`) are minimal, pass all `npm run check` budgets and hyphen/dash rules, and are properly recorded as adaptation `A12` in `docs/workflow/09-mantendo-o-core.md`.

## Test coverage
- `npm test`: 39/39 tests pass (`scripts/zd-gate.test.mjs` and `scripts/loop-collect.test.mjs`), running real `git` against temp repos for nightly windows, caps, secret redaction, fingerprints, `finish` atomicity, external-repo stripping, and time-zone shifts.
- `npm run check`: passes all skill portability checks and hot-path budgets.
- Gap: `when()` (`scripts/loop-collect.mjs:293,298`) for conflicting review blob SHAs across multiple refs is not covered in `scripts/loop-collect.test.mjs`.
