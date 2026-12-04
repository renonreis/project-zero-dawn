# 0002. Model routing per skill

**Status**: Accepted
**Date**: 2026-11-20
**Amended**: 2026-12-04, Antigravity now offers only `gemini-4-hydrogen` (engineer's choices recorded below)
**Scope**: feature 6
**Supersedes**: the "GPT on GitHub Copilot" reviewer preference in spec 0001

## Summary

Zero Dawn routes work across two providers only: Claude Pro (`claudeAgent`) and Antigravity (`antigravity`). GitHub Copilot is dropped. Claude Pro writes everything (judgment and builds); Antigravity reviews, critiques, and drafts prose, so review always comes from another model family. GAIA applies the table when it launches or delegates a thread. No `SKILL.md` carries a `model:` field.

## Requirements

- AC1: Each of the nine skills and both subagents has exactly one routed target and an ordered fallback, recorded in this spec as T3 IDs.
- AC2: Review and critique never run on the family that wrote the artifact, except as a last resort fallback for a Claude authored artifact or when the engineer explicitly picks `Same model`; then the reply states that the review was not independent. A Gemini authored artifact has no automatic same family fallback (see *Review inverted*).
- AC3: Claude Pro quota goes to authoring (judgment and builds); review, critique, and prose run on Antigravity. Exception: the weekly retro loop runs on Claude Pro Sonnet (spec 0005, AC-14), a small weekly synthesis.
- AC4: The routing works whether the session runs in Claude Code or in another T3 provider (no harness only fields in skills).
- AC5: A session on a model other than the routed one is told once and offered a relaunch; it is never blocked.
- AC6: `global/RULES.md` carries the routing summary and an absolute link to this spec, so every session in every repo sees it.

## Decision

### Routing table

Targets as `providerInstanceId` · `model`, confirmed with `orchestrator_capabilities` on 2026-12-04. Binding: `delegate_task` takes `target.providerInstanceId` + `target.model`; `t3_thread_launch` takes `modelSelection.instanceId` + `modelSelection.model` with the same values. Model options such as `thinking_level` go in `target.options` and `modelSelection.options` as `{id, value}` pairs; a scheduled task stores them in `scheduled_tasks.model_selection_json`.

| Skill or subagent | Routed target | Fallback, in order |
|---|---|---|
| `/scope`, `/architect`, `/debug` | `claudeAgent` · `claude-opus-5-5` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`), review inverted |
| `/develop`, `/test`, `/check verify` | `claudeAgent` · `claude-sonnet-5-5` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`), review inverted |
| `/develop`, escalated | `claudeAgent` · `claude-opus-5-5` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`), review inverted |
| `/audit`, `/sync` | `claudeAgent` · `claude-sonnet-5-5` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`) |
| `/architect` cross check, `/check review`, Claude author | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`) | the contrasting Claude model: author Opus → `claudeAgent` · `claude-sonnet-5-5`, author Sonnet, Fable, or Haiku → `claudeAgent` · `claude-opus-5-5` (AC2 exception) |
| `/architect` cross check, `/check review`, Gemini author | `claudeAgent` · `claude-opus-5-5` | none automatic: wait for Claude Pro quota, or Gemini on the engineer's `Same model` |
| Nightly security loop | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`) | `claudeAgent` · `claude-sonnet-5-5` after 2 failed runs, the engineer's move (spec 0005) |
| Weekly retro loop | `claudeAgent` · `claude-sonnet-5-5` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`) after 2 failed runs, the engineer's move (spec 0005) |
| `/document` | `antigravity` · `gemini-4-hydrogen` (`thinking_level: high`) | `claudeAgent` · `claude-haiku-5-5` |
| `scout`, `researcher` subagents | `haiku` (agent frontmatter, Claude Code) | session model outside Claude Code |

### Rules

- **Authoring stays in the Claude family, review leaves it.** Builds and specs are Claude; the reviewer is Gemini, so the review is independent by construction. `/check review` step 1b can answer "Claude, <tier>" from this table.
- **Review inverted**: when the artifact was written on the `gemini-4-hydrogen` fallback, its `/check review` and `/architect` cross check run on `claudeAgent` · `claude-opus-5-5` (the writer's family is now Gemini). If Claude Pro has no quota yet, the review waits for it; it runs on Gemini only when the engineer picks `Same model` (AC2 exception, stated in the reply). The author is recorded durably: every commit made on the fallback carries the trailer `Authored-on: antigravity/gemini-4-hydrogen`, and a spec written there carries `**Authored on**: antigravity/gemini-4-hydrogen` under its date. `/check review` step 1a reads the trailer from the branch's commits; any match makes the author Gemini.
- **Critical area**: a spec is critical when its Summary or Decision covers authentication or permissions, data integrity, payments, or schema or data migrations. When unsure, ask the engineer once and record the answer in the spec.
- **`/develop` escalates to Opus** when its spec is critical, or after two consecutive failing `/check verify` reports in `<base>/reviews/` (`docs/` or `.workflow/`) for the same feature. A passing verify resets the count. `/test` and `/check verify` stay on Sonnet: their output is checked by running it.
- **Fallback trigger**: the routed provider is disabled in `orchestrator_capabilities`, or a delegated or launched run fails with a quota, rate limit, capacity ("No capacity available"), or unavailable error. A capacity or rate limit error gets one retry on the same target first; a disabled provider or exhausted quota goes straight to the fallback. GAIA dispatches to the next fallback without asking and names the fallback used in the reply. If the fallback fails too, GAIA stops and tells the engineer; it never picks a third target on its own.
- **Mismatch** (AC5): checked by the skill at start, only when the session's model comes from a reliable source (the T3 thread's model selection, `ANTHROPIC_MODEL`, or settings; never self introspection). If it differs, say so once per thread and offer to relaunch through `t3_thread_launch` on the routed target; relaunch only on the engineer's yes, otherwise continue.
- **Where it is applied**: GAIA reads this table when launching or delegating. `/check review` and the `/architect` cross check pick the reviewer themselves from the author's family: Antigravity for a Claude author, Claude Opus for a Gemini author (adaptations A2, A3). Subagent models stay in `agents/*.md` frontmatter. No `model:` in any `SKILL.md`.

## Rationale

- **Copilot dropped** (engineer decision, 2026-11-20): its monthly quota ran out mid task, the first attempt to cross check this spec on GPT 6.2 Sol failed with "You have exceeded your monthly quota", and two providers are simpler to reason about.
- **Builds on Claude Pro Sonnet 5.5**: the engineer's earlier split (Pro for interactive work, Copilot for long builds) has no Copilot left. Antigravity's Claude models are one generation older, so they serve as the quota fallback, not the default.
- **Gemini as reviewer**: it is the only strong non Claude family model available (since 2026-12-04, `gemini-4-hydrogen`; before, `gemini-3.8-flash`). Five earlier cross checks on GPT 6.2 Sol (Triquetra specs 0001 to 0003, renon.dev page design, Zero Dawn PR #7) proved cross family review finds real blockers; this spec's own cross check on Gemini 3.8 Flash returned 13 findings, nine applied (two contradictions between ACs and fallbacks, unbound criteria for escalation and mismatch, malformed IDs), which is the first evidence for Gemini in that role.
- **No third family since 2026-12-04**: Antigravity dropped GPT OSS 120B and its Claude 4.6 models and kept one model. The reviewer fallback is therefore the contrasting Claude model, and authoring falls back to Gemini with the review inverted, so a Claude Pro quota gap never stops work (engineer's choice; the alternative, waiting for quota, was rejected as blocking). `gemini-4-hydrogen` returned "No capacity available" once on 2026-12-04 and passed on the retry; a capacity error is a fallback trigger like a quota error.
- **`thinking_level: high`, not `xhigh`**: the round 1 review of spec 0005 ran on `high` and found three real majors; `xhigh` costs more time and capacity for no measured gain yet.
- **`/document` on Gemini Flash**: prose drafted from a diff is cheap to verify and costs no Claude quota.
- **No `model:` in skills**: only Claude Code reads it; it would misroute other providers and diverge from upstream.
- **Rejected**: GPT reviews via Copilot (dropped); builds on Antigravity Claude 4.6 by default (older models where the most code is written); a hard block on mismatch; bypassing `/check review` step 1b (an upstream divergence to save one question).

## Build plan

1. Write this spec (AC1, AC2, AC3)
2. Routing summary, absolute spec link, and mismatch rule in `global/RULES.md` (AC4, AC5, AC6)
3. Reviewer order in `skills/check/modes/review.md` and `skills/architect/internal/after-subagent.md` (A2, A3)
4. `docs/workflow/06-modelos.md`, adaptations table in `docs/workflow/09-mantendo-o-core.md`, feature 6 in `docs/scope/scope.md`
5. `npm run check`

## Consequences

- Claude Pro carries all authoring. When its quota runs out, work drops to `gemini-4-hydrogen`, another family with its own habits; expect more correction rounds, and reviews of that work wait for Claude quota.
- Antigravity carries every review and all docs; if it is down, review falls to a contrasting Claude model and loses independence (stated in the reply).
- Outside Claude Code, `scout` and `researcher` inherit the session model; delegating each scan would cost more than it saves.
- Model IDs change. When a routed model disappears, run `orchestrator_capabilities` and amend this spec rather than improvising.
- Specs and diffs go to Google for review (accepted in spec 0001 for the engineer's own projects; reconsider for client work).
- `scripts/install.sh` still links `global/RULES.md` into the Copilot CLI instructions; harmless, removed with feature 10 if Copilot stays dropped.

## Follow-up

- ~~Compare Gemini 3.8 Flash and GPT OSS 120B once on the next pilot `/check review`~~: both models left Antigravity on or before 2026-12-04; nothing to compare.
- Spec 0004 T2 steps name Gemini 3.8 Flash and GPT OSS 120B for blind judging; with one Antigravity model they need amending before the next pruning run.
- Revisit if Antigravity gains a Gemini Pro model (it would replace Flash as the reviewer).
