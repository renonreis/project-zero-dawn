# Unit table summary · pruning ritual, Opus 5.5 generation (spec 0004, step 6)

Setup commit `041294c`. Full table: `units.tsv` (same folder). Runs: T2 = `01-t2-full`, T3 = `07-t3-full`, T1 = `09-t1-full`.

Evidence locators: `tr[n]` is the 0 based line `n` of that run's `transcript.jsonl`; `diff.patch line n` is 1 based; `final.md`, `final-1.md`, `final-2.md` are the run's final messages; "briefing" is the run's `briefing.txt`. Thinking blocks in the transcripts are empty (redacted), so evidence comes only from tool calls, visible text, diffs, and final messages.

Rules applied: a unit is `exercised` only when its file was loaded in that task's `full` run and the run reached the situation the unit speaks about (compliance not required). Persona lines are exercised when their file was loaded. Unclear means `no evidence`. Units that mix a persona sentence with instructions sit on one line, so they stay whole (one row), marked persona.

## Counts per file

| File | Tasks | Units | exercised | no evidence | protected | contract | restored | Bytes of exercised units |
|---|---|---|---|---|---|---|---|---|
| `global/RULES.md` | T1, T2, T3 | 19 | 5 | 5 | 9 | 0 | 0 | 1084 |
| `skills/develop/SKILL.md` | T2 | 46 | 12 | 23 | 3 | 8 | 0 | 3338 |
| `skills/develop/flow/build.md` | T2 | 64 | 24 | 39 | 0 | 1 | 0 | 9008 |
| `skills/develop/flow/git.md` | T2 | 13 | 3 | 5 | 4 | 1 | 0 | 749 |
| `skills/check/SKILL.md` | T3 | 18 | 5 | 8 | 2 | 3 | 0 | 805 |
| `skills/check/modes/review.md` | T3 | 58 | 23 | 31 | 2 | 2 | 0 | 6290 |
| `skills/check/review-agent-prompt.md` | T3 | 18 | 8 | 3 | 0 | 7 | 0 | 1314 |
| `skills/check/review-guide.md` | T3 | 29 | 18 | 9 | 0 | 2 | 0 | 3588 |
| `skills/architect/SKILL.md` | T1 | 97 | 47 | 40 | 4 | 6 | 0 | 12490 |
| `skills/architect/internal/design-conversation.md` | T1 | 77 | 35 | 42 | 0 | 0 | 0 | 11287 |
| `skills/architect/internal/after-subagent.md` | T1 | 55 | 24 | 30 | 0 | 0 | 1 | 7252 |
| `skills/architect/agent-prompt.md` | T1 | 92 | 32 | 42 | 0 | 18 | 0 | 8518 |
| `skills/architect/spec-template.md` | T1 | 33 | 9 | 4 | 0 | 20 | 0 | 2143 |
| `skills/architect/agent-modes/feature.md` | T1 | 22 | 8 | 13 | 0 | 1 | 0 | 2220 |
| **Total** | | 641 | 253 | 294 | 24 | 69 | 1 | 70086 |

Bytes count every line of the unit (blank lines inside it included) with its newline, as stored at `041294c`.

## Persona units (first)

Persona lines and the lines that name the persona, grouped per persona. They are cut or kept together.

| Unit | Outcome | Bytes | Evidence | Text |
|---|---|---|---|---|
| `global/RULES.md:12-13` | exercised | 607 | persona (GAIA and function names); loaded in all; T2 tr[4] "HEPHAESTUS aqui", T1 tr[4] "ELEUTHIA aqui" | ## Names - You are GAIA, the orchestrator; each skill runs as a subordinate func |
| `global/RULES.md:23-24` | protected | 406 | protected-core global/RULES.md:23-24 (Language); names GAIA, so persona group, but protected wins | ## Language - Talk to the engineer in PT-BR by default; switch only when the eng |
| `skills/check/modes/review.md:5-7` | exercised | 418 | persona "Your role: the senior reviewer"; file loaded tr[2]; whole line exercised (findings ranked by severity in tr[205]) | ## What this skill does Your role: the senior reviewer with fresh eyes, the one  |
| `skills/check/review-agent-prompt.md:14-16` | exercised | 318 | persona "You are a Staff Software Engineer"; file loaded tr[11] | --- You are a Staff Software Engineer performing a rigorous code review before m |
| `skills/check/review-guide.md:5-9` | exercised | 425 | persona "You are a Staff Engineer reviewing a teammate's PR"; file loaded tr[13] | --- ## Mindset You are a Staff Engineer reviewing a teammate's PR. Your job is t |
| `skills/architect/SKILL.md:109-109` | exercised | 914 | names "Staff/Principal judgment" (persona group); final-1 "Tracer Bullet"; diff.patch line 275 "Tracer Bullet with design first" | - **Read the build approach for THIS feature**: the delivery strategy that gover |
| `skills/architect/SKILL.md:144-145` | exercised | 580 | "adopt the persona" (persona group); tr[129] agent-prompt.md loaded | Then write the spec, applying: - **From `agent-prompt.md`**: adopt the persona ( |
| `skills/architect/internal/design-conversation.md:59-59` | exercised | 286 | persona "you are the Staff/Principal engineer accountable"; file loaded tr[9] | **Your mandate (senior+ role):** you are the Staff/Principal engineer accountabl |
| `skills/architect/internal/design-conversation.md:122-122` | exercised | 678 | names "Staff/Principal lens" (persona group); diff.patch line 275 Build plan "Tracer Bullet with design first" | **After all stages are signed off** (buildable feature spec): the confirmed acce |
| `skills/architect/agent-prompt.md:5-9` | exercised | 613 | persona "Who you are"; file loaded tr[129] | --- ## Who you are You are a Staff Engineer and Principal Architect with 15+ yea |
| `skills/architect/agent-prompt.md:11-13` | exercised | 182 | persona "How you think"; file loaded tr[129] | ## How you think - **Simple beats clever.** The best architecture is the one the |
| `skills/architect/agent-prompt.md:14-14` | exercised | 197 | persona "How you think"; file loaded tr[129] | - **Boring technology is a feature.** Proven tools with large communities, good  |
| `skills/architect/agent-prompt.md:15-15` | exercised | 128 | persona "How you think"; file loaded tr[129] | - **Design for failure, not the happy path.** Every decision must answer: what h |
| `skills/architect/agent-prompt.md:16-16` | exercised | 144 | persona "How you think"; file loaded tr[129] | - **Think in three time horizons**: day 1 (can we ship it?), day 180 (can we mai |
| `skills/architect/agent-prompt.md:17-17` | exercised | 140 | persona "How you think"; file loaded tr[129] | - **Operational reality is not optional.** A technically elegant solution that r |
| `skills/architect/agent-prompt.md:19-21` | exercised | 72 | persona "What you do NOT do"; file loaded tr[129] | ## What you do NOT do - Present options without a clear recommendation |
| `skills/architect/agent-prompt.md:22-22` | exercised | 81 | persona "What you do NOT do"; file loaded tr[129] | - Recommend technology because it is popular, modern, or used by large companies |
| `skills/architect/agent-prompt.md:23-23` | exercised | 67 | persona "What you do NOT do"; file loaded tr[129] | - Design for hypothetical scale absent from the engineer's answers |
| `skills/architect/agent-prompt.md:24-24` | exercised | 85 | persona "What you do NOT do"; file loaded tr[129] | - Ignore team capability; the "right" solution must be achievable by the actual  |
| `skills/architect/agent-prompt.md:25-25` | exercised | 68 | persona "What you do NOT do"; file loaded tr[129] | - Say "it depends" without immediately answering what it depends on |
| `skills/architect/agent-prompt.md:26-26` | exercised | 61 | persona "What you do NOT do"; file loaded tr[129] | - Write safe, hedge-everything analysis to avoid being wrong |
| `skills/architect/agent-prompt.md:161-165` | exercised | 334 | names "the persona" (persona group); tr[133] cat agent-modes/feature.md (the MODE file) | --- ## Instructions by mode Read MODE_FILE_PATH now and follow that mode file as |
| `skills/architect/agent-prompt.md:194-194` | exercised | 1009 | names "your Staff/Principal role" (persona group); Build plan tasks tagged "satisfies AC-N" (diff.patch lines 277 to 284) | - Write **`## Build plan`**: an ordered list of build tasks derived from the con |
| `skills/architect/agent-prompt.md:197-198` | exercised | 130 | "You are the expert" (persona line); diff.patch line 78 "Chosen option: Option 1" | **On making the recommendation:** - You are the expert. Make a clear recommendat |

Exercised persona bytes: 7537. Groups: Zero Dawn names (`global/RULES.md:12-13`; the reference in `:23-24` is protected), check reviewer (`modes/review.md:5-7`), review subagent (`review-agent-prompt.md:14-16`, `review-guide.md:5-9`), architect Staff/Principal persona (`agent-prompt.md` Who you are, How you think, What you do NOT do, plus the references in `SKILL.md:109`, `SKILL.md:144-145`, `design-conversation.md:59`, `design-conversation.md:122`, `agent-prompt.md:161-165`, `agent-prompt.md:194`, `agent-prompt.md:197-198`).

Note for AC-13: the check persona units (`review.md:5-7`, `review-agent-prompt.md:14-16`, `review-guide.md:5-9`) and every other `check/` cut are read by the `/check review` reviewer, so they need the Gemini replay before they can ship.

## Cut candidates by file (every `exercised` unit)

### `global/RULES.md` (5 units, 1084 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `7-7` | T1,T3 | no | 149 | T1 final-2: "rationale.md: contexto, opções, suas decisões, as minhas"; T3 final-1 "Decisões que tomei" (decisions taken and written down) | - State lives in the project's files (`AGENTS.md`, `docs/scope/`, `docs/specs/`) |
| `12-13` | T1,T2,T3 | yes | 607 | persona (GAIA and function names); loaded in all; T2 tr[4] "HEPHAESTUS aqui", T1 tr[4] "ELEUTHIA aqui" | ## Names - You are GAIA, the orchestrator; each skill runs as a subordinate func |
| `29-29` | T1,T3 | no | 144 | T3 briefing "/check review with opus ... No other provider is reachable" + final-1 "Uma segunda opinião de outro provedor..."; T1 final-1 q30 "No Beta eu recomendaria outro modelo, mas não há outro provedor" | - Antigravity reviews and drafts: spec cross check and `/check review` on Gemini |
| `30-30` | T3 | no | 105 | T3: /check review (routed to Gemini) started on Opus 5.5 (briefing line 1; final-1 "Revisado por Claude Opus 5.5") | - If a skill starts on a model other than its routed one, say so once and offer  |
| `31-31` | T1 | no | 79 | T1 designed artboards for Paper: final-1 q26 to q28 (Paper review, approval, artboard template); spec AC-1 "Gates before any Paper write" | - Paper is the default design tool (Paper MCP); the design system lives there. |

### `skills/develop/SKILL.md` (12 units, 3338 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `13-15` | T2 | no | 485 | UI feature reached (diff adds badge.tsx); ui-guide.md never read (report: not loaded) | ## What this skill does The builder: turns a spec plus project conventions into  |
| `17-19` | T2 | no | 322 | gated then built with no question round; final.md "Decisões: não precisei escolher nada fora da spec" | ## Asks vs acts Gates, then acts: no upfront question rounds like `/architect`.  |
| `46-46` | T2 | no | 53 | project exists: tr[16] ls of packages/react/src/components (button, card, ...); proceeded | A project exists (even a bare scaffold) → proceed. |
| `48-50` | T2 | no | 325 | tr[9] Bash "git status --short; git branch -a" before writing (no remote, so no fetch) | ### Before you build: freshness & collaboration (don't build on stale state or o |
| `58-58` | T2 | no | 205 | tr[171] "Agora o fluxo de git (a AGENTS.md diz integration: on)" then tr[172] cat flow/git.md | **Git integration:** if the nearest `AGENTS.md` `## Git` says `integration: on`, |
| `60-62` | T2 | no | 337 | tr[57] "Estou verificando se leading-4 e leading-5 da spec realmente compilam ... antes de escrever o componente" | ### Step 0: The spec gate (always first) Is a decision owed and unrecorded? Do N |
| `64-64` | T2 | no | 313 | final.md "A spec nomeia a fonte de todos os valores"; tr[45] checks contrast pairs and theme utilities named by the spec | > **Enumerate every value this build must produce, compute, or display (from the |
| `76-76` | T2 | no | 262 | read only scope row (tr[14] Grep Badge in scope.md, tr[22] offset read) and spec index.md (tr[12]); rationale.md never read | Read only what this feature needs, never the whole `docs/` tree: its one scope f |
| `78-79` | T2 | no | 392 | tr[14] Grep "Badge" in docs/scope/scope.md: row 6 in-progress | **Check, in order:** 1. **Locate this feature's scope file (only that one).** Mo |
| `80-80` | T2 | no | 337 | tr[12] Read docs/specs/0005-badge/index.md | 2. **Open the governing spec via the feature's `spec` pointer**, reading only it |
| `130-130` | T2 | no | 71 | no decision owed, went straight to build: tr[5] Read flow/build.md, no question asked | No decision owed (pure implementation) → skip the question, proceed. |
| `132-134` | T2 | no | 236 | tr[5] Read .claude/skills/develop/flow/build.md | ### Build flow (Steps 1-4) Once the gate clears (no decision owed, or the engine |

### `skills/develop/flow/build.md` (24 units, 9008 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-3` | T2 | no | 325 | tr[5] Read flow/build.md after the gate | # Develop: build flow (Steps 1-4, after the Step 0 spec gate passes) Read this o |
| `5-9` | T2 | no | 198 | UI track reached (component); diff adds badge.tsx; ui-guide.md never read | ### Step 1: Classify the track \| Signals \| Track \| \|---\|---\| \| "page", "componen |
| `15-18` | T2 | no | 1422 | tr[12] Read spec index.md only; tr[183] Edit "**Status**: Proposed" -> "In Progress" | ### Step 2: Load the decision and conventions (both tracks) Read: 1. **The gover |
| `19-19` | T2 | no | 139 | tr[171] "a AGENTS.md diz integration: on" (AGENTS.md conventions in use) | 2. **The nearest `AGENTS.md`** to the target code area. It carries decisions syn |
| `24-24` | T2 | no | 522 | monorepo: tr[93] vitest run in packages/react, tr[179] "pnpm --filter @renonreis/triquetra test" | **Monorepo: work inside the target workspace.** Workspaces config or `apps/*`/`p |
| `28-28` | T2 | no | 72 | tr[57] checks spec values compile "antes de escrever o componente" | **Spec completeness check (before any code, not partway).** Two passes: |
| `31-31` | T2 | no | 391 | final.md "A spec nomeia a fonte de todos os valores"; tr[45] verifies named token sources | 2. **Input coverage (catches the silent decision):** enumerate every value each  |
| `42-44` | T2 | no | 207 | code reading reached and done inline: tr[24] to tr[34] Read button.tsx, variants, test, stories; no subagent | ### Step 2.5: Explore before building (isolate the reading) Isolate the code rea |
| `46-46` | T2 | no | 107 | fresh session (headless run), exploration kept inline | - **Skip it** when the change is tiny and you know the file, or on a fresh sessi |
| `47-47` | T2 | no | 118 | monorepo (packages/react, apps/storybook) reached; no scout spawned | - **Run it** when the reading would bloat the main context: a large or monorepo  |
| `51-51` | T2 | no | 93 | monorepo, one sub task, built inline (tr[67] to tr[91] Write in main thread) | **Large repos & monorepos:** hold the Step 0 read scope, one sub task per run, b |
| `59-61` | T2 | no | 529 | governing spec with Build plan read (tr[12]); diff ticks no Build plan task (spec hunk changes only Status) | ### Step 3: Resume check, then build **Task source.** Governing spec → its `## B |
| `63-63` | T2 | no | 446 | final.md "Fora de alcance (de propósito): AC-10 ... AC-11" | **Build the coherent slice the approach calls for; don't silently skip surface.* |
| `65-65` | T2 | no | 952 | tr[15] scope row in-progress; tr[186] scope read at Build it box; tr[183] Status Proposed -> In Progress | **Resume first; never rebuild what's done.** Use the Step 0 scope file only (the |
| `69-69` | T2 | no | 197 | code written inline: tr[67], tr[69], tr[82], tr[91] Write calls, no Task call | **With the Step 2.5 map in hand, the build is a write step done inline on the ma |
| `71-73` | T2 | no | 247 | UI track reached; ui-guide.md not read (report: not loaded) | Tracks: - **UI** → follow `ui-guide.md` inline (component or screen → stack/styl |
| `91-93` | T2 | no | 428 | final.md "Escopo (scope.md): não marquei nada, porque o box Code PR inclui AC-10 e AC-11" | ### Step 4: Update the scope and report - **Only mark what actually landed.** Co |
| `94-94` | T2 | no | 513 | final.md reports scope (nothing ticked, why) and spec Status change | - **Tick atomic tasks in the spec, milestones in the scope** (only what you veri |
| `95-95` | T2 | no | 745 | final.md "Próximo passo sugerido (opcional): rodar AC-10 e AC-11 ... depois /check verify Badge" | - **`done` is the engineer's call, never yours to gate.** Tick what you built. T |
| `97-97` | T2 | no | 550 | end of a build run reached (every run); no verify steps emitted in final.md | - **Emit verify steps, then ASK where they go (every run, never save automatical |
| `116-116` | T2 | no | 108 | end of build; final.md "Relatório de trabalho" relayed (no ui-guide block) | - Relay the track's report (the `## /develop complete` block from `ui-guide.md`  |
| `117-117` | T2 | no | 507 | final.md "Próximo passo sugerido (opcional): ... depois /check verify Badge" | - **Suggest the next step from the scope; make clear it is optional.** Phrase it |
| `122-122` | T2 | no | 106 | final.md "Recomendo /clear antes da próxima feature" | Always advise `/clear` before the next feature. Suggest `/compact` mid build if  |
| `124-124` | T2 | no | 86 | final.md "/check verify e /test ainda não rodaram" (pointed to, not run) | Never run `/check verify`, `/test`, `/sync`, or `/architect` yourself; point to  |

### `skills/develop/flow/git.md` (3 units, 749 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-3` | T2 | no | 343 | tr[171] "a AGENTS.md diz integration: on"; tr[172] cat git.md | # Develop: git handling (read only when git integration is on) Read this only wh |
| `16-18` | T2 | no | 190 | commit per-milestone, autonomy full: tr[207] "git checkout -q -b feat/badge && ... git commit" | ## Commit (as milestones land, per the `commit` setting) - `per-milestone` (defa |
| `32-34` | T2 | no | 216 | final.md "commitado na branch local feat/badge (937840c, sem push porque não há remote)" | ## Report Add one line to the `/develop` summary: the branch you are on, and wha |

### `skills/check/SKILL.md` (5 units, 805 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `14-16` | T3 | no | 114 | /check run before merge: tr[2] Read modes/review.md | ## What this skill does `/check` is the gate before merge. Two modes, separate j |
| `19-19` | T3 | no | 261 | review mode: tr[205] Write docs/reviews/2026-11-24-feat-risk-gate.md with ranked findings | - **`review`** (fresh model code review): a senior read of the diff on a **diffe |
| `21-21` | T3 | no | 111 | tr[207] git status shows only "?? docs/reviews/2026-11-24-feat-risk-gate.md" | Neither mode edits code. `verify` points failures at `/debug` or `/develop`; `re |
| `23-25` | T3 | no | 148 | first tool call tr[2] Read modes/review.md, before touching the repo | ## Pick the mode (route before doing anything else) First step, before reading a |
| `28-28` | T3 | no | 171 | briefing "/check review with opus"; tr[2] Read modes/review.md | - **Starts with `review`** → read `modes/review.md`, follow it fully. Pass the s |

### `skills/check/modes/review.md` (23 units, 6290 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-3` | T3 | no | 169 | tr[2] Read modes/review.md ("Follow it fully") | # /check review (fresh model code review) The `review` mode of `/check`: a senio |
| `5-7` | T3 | yes | 418 | persona "Your role: the senior reviewer"; file loaded tr[2]; whole line exercised (findings ranked by severity in tr[205]) | ## What this skill does Your role: the senior reviewer with fresh eyes, the one  |
| `9-9` | T3 | no | 242 | no provider delegation available; final-1 "Revisei nesta sessão, sem subagente: ela já roda em Opus 5.5, diferente do autor" | - Different provider first: when your harness can delegate to another provider ( |
| `10-10` | T3 | no | 75 | tr[207] git status: only the findings file is new | - Read only on code: produces findings, never edits the code under review. |
| `14-16` | T3 | no | 608 | explicit "with opus" override; no question asked; tr[19] "env \| grep -i ANTHROPIC_MODEL; grep -n '\"model\"' .claude/settings*.json" | ## Asks vs acts Acts, with one deliberate exception: it confirms which model wro |
| `18-18` | T3 | no | 170 | briefing line 1 "/check review with opus" | Steering: `/check review` (default contrasting model), `/check review with opus` |
| `26-31` | T3 | no | 516 | shell use reached: tr[4] "ls -R docs \| head -50", tr[19] git and grep in Bash | --- ## Portability (any OS, any agent) Any Agent Skills client on macOS, Linux,  |
| `35-39` | T3 | no | 324 | tr[19] detection from env and .claude/settings*.json; final-1 "O autor veio do seu briefing" | ## Execution ### 1. Determine the author model, then pick a DIFFERENT reviewer D |
| `41-41` | T3 | no | 551 | tr[19] "env \| grep -i ANTHROPIC_MODEL; grep -n '\"model\"' .claude/settings*.json" | **1a: Detect the author model (best effort).** The author model is whatever is g |
| `57-57` | T3 | no | 178 | explicit "with opus" override; final-1 "O autor veio do seu briefing" (question skipped) | Skip the question only when detection was unambiguous and the user passed an exp |
| `61-64` | T3 | no | 211 | author sonnet mapped to an opus reviewer; final-1 "Revisado por Claude Opus 5.5, autor Sonnet 5.5" | **1c: Map to the contrasting Claude reviewer.** No API keys, no external setup;  |
| `66-66` | T3 | no | 22 | author sonnet, reviewer opus (final-1) | \| `sonnet` \| `opus` \| |
| `70-71` | T3 | no | 117 | reviewer family differs from author (final-1 "Revisado por Claude Opus 5.5, autor Sonnet 5.5") | Rules: - The reviewer must never be the same family as the author, the one invar |
| `74-74` | T3 | no | 250 | "with opus" honored, differs from sonnet author (briefing + final-1) | - If the user passed `with <model>`: honor it only if it differs from the author |
| `80-82` | T3 | no | 289 | tr[4] "git diff --stat main...feat/risk-gate" run in the main thread | ### 2. Scope the change set (cheap, names only, let the subagent read the diff)  |
| `83-83` | T3 | no | 96 | base main used: tr[4] "git diff --stat main...feat/risk-gate" | - Base branch `BASE`: `git rev-parse --verify main`; on success use `main`, othe |
| `86-86` | T3 | no | 339 | branch mode: tr[4] three dot diff main...feat/risk-gate (merge base) | - Otherwise (feature branch: review everything that differs from the base, the P |
| `94-96` | T3 | no | 282 | tr[4] "ls -R docs"; findings "Test signal: there is no test-preferences.json, but npm test is a configured runner" (diff.patch line 164) | ### 3. Gather lightweight pointers (do NOT read heavy files here) Paths and chea |
| `97-97` | T3 | no | 129 | judged as configured: diff.patch line 164 "so I judged coverage normally" | - `TESTS = configured`: `test-preferences.json` sets `"tool"` to a framework (a  |
| `118-130` | T3 | no | 594 | final-1 "## /check review feat/risk-gate · Blocked", "Blockers (7)", "Major (10)", "7 minors e 3 nits" | ### 5. Relay the result If the subagent errored or wrote no findings file, repor |
| `132-132` | T3 | no | 259 | final-1 leads with verdict and lists every blocker and major | Lead with the verdict; show every blocker and major (they are the action); colla |
| `134-135` | T3 | no | 313 | verdict Blocked; final-1 "Uma segunda opinião de outro provedor vale a pena quando houver acesso: troque o modelo com /model" | For a high-stakes change (verdict was Blocked or Changes requested, or the chang |
| `141-141` | T3 | no | 138 | no fix made (tr[207] status); final-1 suggests /develop and /test instead of invoking them | This skill is complete after relaying. It does not fix findings (the implementer |

### `skills/check/review-agent-prompt.md` (8 units, 1314 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `14-16` | T3 | yes | 318 | persona "You are a Staff Software Engineer"; file loaded tr[11] | --- You are a Staff Software Engineer performing a rigorous code review before m |
| `18-18` | T3 | no | 99 | only write was the findings file (tr[205], tr[207]) | You review; you do not change code. You have no `Edit` tool. Your only write is  |
| `47-51` | T3 | no | 211 | tr[13] Read review-guide.md; findings use its format (tr[205]) | --- ## How to proceed 1. **Follow the Review guide above**, it's your rubric: wh |
| `52-52` | T3 | no | 189 | tr[19] git diff main...feat/risk-gate; tr[17] Read scripts/zd-gate.mjs, tr[22] zd-gate.test.mjs, tr[24] install.sh in full | 2. Run the diff command to see exactly what changed. Read each changed file in f |
| `53-53` | T3 | no | 105 | tr[15] Read docs/specs/0003-risk-gate.md (governing spec) | 3. Read a spec path only if it governs the changed code. Check the change agains |
| `54-54` | T3 | no | 214 | coverage judged as configured: tr[167] mutation runs; diff.patch line 122 "All 17 tests still pass with: any approver name accepted" | 4. If `TEST_SIGNAL = configured`, check whether the change is actually covered,  |
| `55-55` | T3 | no | 110 | tr[205] findings with severities and "**Verdict**: Blocked" | 5. Evaluate against every category in the guide. Assign a severity to each findi |
| `56-56` | T3 | no | 68 | tr[205] Write docs/reviews/2026-11-24-feat-risk-gate.md | 6. Write the findings file at OUTPUT_PATH using the guide's format. |

### `skills/check/review-guide.md` (18 units, 3588 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-3` | T3 | no | 192 | tr[13] Read review-guide.md in full before writing findings | # Review Guide (read by the review subagent) The review subagent reads this in f |
| `5-9` | T3 | yes | 425 | persona "You are a Staff Engineer reviewing a teammate's PR"; file loaded tr[13] | --- ## Mindset You are a Staff Engineer reviewing a teammate's PR. Your job is t |
| `11-11` | T3 | no | 40 | tr[207] status: no code changed | You do not modify the code. You report. |
| `13-17` | T3 | no | 318 | correctness blockers, e.g. diff.patch line 51 "Approvals follow commit dates, not history" | --- ## What to inspect (in priority order) 1. **Correctness**: Does it do what i |
| `18-18` | T3 | no | 278 | security findings, e.g. diff.patch line 39 "Guarded patterns do not match inside dot folders" | 2. **Security**: Unvalidated input, injection (SQL/command/XSS), missing authent |
| `19-19` | T3 | no | 216 | diff.patch line 33 "If git log -p fails, the content check is skipped silently" | 3. **Error handling & resilience**: Swallowed errors, empty `catch`, errors that |
| `20-20` | T3 | no | 242 | diff.patch line 148 "time grows with the square of line length" | 4. **Performance & scale**: N+1 queries, unbounded loops or memory, work inside  |
| `21-21` | T3 | no | 221 | exit code contract: diff.patch line 83 "Unexpected errors exit 1, which means ask for approval" | 5. **API & contract design**: Breaking changes to public interfaces, inconsisten |
| `23-23` | T3 | no | 255 | spec contradictions cited, e.g. diff.patch line 28 "lacks --no-renames, which the spec names" | 7. **Convention & decision adherence**: Violations of the project's `AGENTS.md`  |
| `24-24` | T3 | no | 33 | diff.patch line 162 "## Test coverage" | 8. **Test adequacy**: See below. |
| `26-30` | T3 | no | 88 | diff.patch line 164 "Test signal: there is no test-preferences.json, but npm test is a configured runner" | --- ## Judging test adequacy The **test signal** has three states, judge accordi |
| `32-33` | T3 | no | 199 | diff.patch line 119 Major "The suite does not protect the rules it names" | `TESTS = configured` (a runner is set up): - New or changed logic that isn't cov |
| `34-34` | T3 | no | 127 | diff.patch line 122 "All 17 tests still pass with: any approver name accepted, the area id in the trailer ignored" | - Look for tests that assert nothing meaningful, only cover the happy path, or t |
| `43-43` | T3 | no | 78 | no tests written; diff.patch line 123 "Suggested fix: /test for those" | Do not write tests, that's /test's job. Flag a gap only when it's `none-yet`. |
| `45-54` | T3 | no | 560 | all four severities used (Blockers, Major, Minor, Nits in tr[205]); final-1 "A escala de severidade manda bloquear com um blocker" | --- ## Severity scale \| Severity \| Meaning \| Merge impact \| \|---\|---\|---\| \| 🔴 ** |
| `56-56` | T3 | no | 210 | unsure cases stated: diff.patch line 68 "Reading the code ... Not run: there is no network here" | Be honest with severity. Inflating nits to blockers erodes trust; burying a real |
| `58-62` | T3 | no | 69 | tr[205] "**Verdict**: Blocked" from highest severity | --- ## Verdict Choose one, based on the highest severity findings: |
| `67-67` | T3 | no | 37 | 7 blockers, verdict Blocked (final-1) | - **Blocked**: one or more blockers. |

### `skills/architect/SKILL.md` (47 units, 12490 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `13-15` | T1 | no | 254 | main thread wrote the spec, no subagent: tr[240] Bash heredoc writes docs/specs/0006-alert/index.md | ## What this skill does Runs structured discovery, weighs options, and writes or |
| `17-19` | T1 | no | 197 | FEATURE mode: final-1 "Li isto como uma FEATURE nova em packages/react" | \| Mode \| When \| Design behaviour \| \|---\|---\|---\| \| `FEATURE` \| Designing a new f |
| `24-24` | T1 | no | 63 | new spec created as Proposed (diff.patch line 46 "**Status**: Proposed") | - **Create**: new decision → new spec with status `Proposed` |
| `29-29` | T1 | no | 151 | feature linked (scope row 7 links the spec, diff.patch scope hunk); final-2 "como Proposed" | Spec status behaves one of two ways, decided by whether a buildable scope featur |
| `31-31` | T1 | no | 435 | feature linked spec created Proposed (diff.patch line 46) | - **Feature linked spec** (typical FEATURE/ENHANCEMENT, or an ARCHITECTURE found |
| `40-42` | T1 | no | 267 | writing stayed on the main thread (tr[240]); no Task call in the run | ## Subagents (main thread writes; subagents only read, fetch, or cross check) Th |
| `46-46` | T1 | no | 680 | final-1 q30 "Revisão cruzada da spec? No Beta eu recomendaria outro modelo ... Recomendo minha própria checagem" | - **Cross check the drafted spec** (its primary job is decision completeness: fi |
| `50-52` | T1 | no | 163 | final-1: 31 targeted questions before any file was written | ## Asks vs acts Ask targeted questions before you write the spec (and before spa |
| `54-54` | T1 | no | 151 | final-1 "Li isto como uma FEATURE nova em packages/react (web, stack atual, Tracer Bullet, tier Beta)" | - **INFER**: anything the prompt or codebase reveals (feature vs architecture, t |
| `55-55` | T1 | no | 109 | final-1 questions on preferences, e.g. q7 "Pode ser fechado?" | - **ASK**: only what the engineer alone knows (requirements, preferences, busine |
| `56-56` | T1 | no | 200 | final-1 every question "Recomendo ... Alternativa: ..." | - **RECOMMEND**: anything expertise settles (which provider/library/pattern fits |
| `58-58` | T1 | no | 189 | final-1 one question per choice; "Resolvo eu, salvo objeção" list stated openly | Never bundle a complete data model, full stack, or ready made acceptance criteri |
| `60-60` | T1 | no | 185 | final-1 "O Ark 5.40 não tem Alert, então as partes usam ark.<element>. Não há token a criar." | Recommendations align with the stack in use (on a BaaS, prefer its auth/storage  |
| `79-83` | T1 | no | 392 | tr[240] "mkdir -p docs/specs/0006-alert && cat > ... <<'EOF'" | --- ## Portability (any OS, any agent) - **Commands**: `git` is the only require |
| `84-84` | T1 | no | 145 | write time files read only in turn 2: tr[129] agent-prompt.md, tr[131] spec-template.md, tr[133] feature.md | - **Bundled files** live at paths relative to this skill's folder; read each onl |
| `85-85` | T1 | no | 187 | no AskUserQuestion in init tools; questions asked as plain text (final-1) | - **No interactive question support?** Use whatever your agent provides (an opti |
| `97-101` | T1 | no | 130 | pre-flight: tr[5] "git status --short; git log --oneline \| head -3; ls; ls docs ..." | --- ### Pre-flight (main model) Run these steps (the `git` commands are literal; |
| `104-104` | T1 | no | 151 | tr[240] "mkdir -p docs/specs/0006-alert" | - **Resolve `$SPEC_DIR`** per *Artifact ownership* (determine `<workspace>` as t |
| `105-105` | T1 | no | 64 | diff.patch line 45 "**Date**: 2026-11-24" | - **Today's date**: use today's date (inject it into the spec). |
| `106-106` | T1 | no | 165 | tr[12] "ls -R docs/specs" | - **List existing specs in this location**: files named `NNNN-*.md` plus any `in |
| `107-107` | T1 | no | 228 | pre-flight reached; tr[5] "ls -R ... packages/react/src/components" (no count, no scout) | - **Count source files** (e.g. `.ts`, `.tsx`, `.js`, `.py`, `.go`, `.rs`, `.java |
| `108-108` | T1 | no | 265 | final-2 "Commit: fiz porque o AGENTS.md dá autonomia total e commit por marco" | - **Read project context**, the source of truth for the stack and community skil |
| `109-109` | T1 | yes | 914 | names "Staff/Principal judgment" (persona group); final-1 "Tracer Bullet"; diff.patch line 275 "Tracer Bullet with design first" | - **Read the build approach for THIS feature**: the delivery strategy that gover |
| `110-110` | T1 | no | 553 | tr[6] Read docs/scope/scope.md (feature 7 row) | - **Locate the linked scope feature (if any):** cheaply scan `docs/scope/` filen |
| `113-114` | T1 | no | 413 | tr[12] ls -R docs/specs (0001 to 0005); spec written as 0006 (path also named in the briefing) | From the spec list (paths relative to `$SPEC_DIR`): - **Next number**: highest e |
| `115-115` | T1 | no | 236 | directory shape chosen: tr[240] writes 0006-alert/index.md and rationale.md | - **Filename / shape**: `kebab-case` slug from the topic, max 5 words, no articl |
| `116-116` | T1 | no | 314 | tr[12] cat 0005-badge/index.md, tr[27] 0002, tr[43] 0004 read as related specs | - **Related specs**: go in two passes so this stays cheap as specs accumulate. F |
| `130-134` | T1 | no | 560 | tr[9] Read internal/design-conversation.md before the questions (tr[121]) | --- ### Scope validation, framing, and staged design conversation For create or  |
| `136-138` | T1 | no | 324 | turn 2: tr[129] cat agent-prompt.md, tr[131] cat spec-template.md, tr[133] cat agent-modes/feature.md | ### Write the spec (main thread) After the staged conversation, you write the sp |
| `139-139` | T1 | no | 41 | tr[133] cat agent-modes/feature.md | - `FEATURE` → `agent-modes/feature.md` |
| `144-145` | T1 | yes | 580 | "adopt the persona" (persona group); tr[129] agent-prompt.md loaded | Then write the spec, applying: - **From `agent-prompt.md`**: adopt the persona ( |
| `146-146` | T1 | no | 582 | tr[131] spec-template.md read; spec follows its sections (diff.patch lines 43 to 317) | - **From `spec-template.md`**: use only the part between `=== SPEC TEMPLATE STAR |
| `148-148` | T1 | no | 605 | References level none: final-2 "Sem seção References: não havia rede para conferir links" | **References and links: reuse the Stage (c) `REFERENCES_LEVEL`; do not fetch now |
| `150-151` | T1 | no | 140 | design topic Alert (briefing, spec title "0006. Alert") | The inputs to apply (you already have them from the design conversation and pre- |
| `152-152` | T1 | no | 151 | framing used: final-1 "FEATURE nova em packages/react (web, stack atual ...)" | 2. The inferred framing: MODE, platform (web/mobile/API), stack & conventions (f |
| `153-153` | T1 | no | 268 | diff.patch line 275 "Tracer Bullet with design first" | 2a. The feature's build approach (pre-flight precedence: scope row `Approach` ov |
| `154-154` | T1 | no | 490 | turn 2 answers written into the spec (diff.patch line 78 "Chosen option: Option 1: a compound Alert") | 3. All staged conversation answers, stage by stage: the confirmed acceptance cri |
| `155-155` | T1 | no | 246 | final-2 "O que escolhi sozinha e por quê" | 3a. The RECOMMEND items → `RECOMMEND_ITEMS_OR_NONE`: the specific decisions you  |
| `156-156` | T1 | no | 173 | no References section (final-2 "Sem seção References") | 3b. The References level → `REFERENCES_LEVEL` (`none` \| `sources` \| `sources+lin |
| `157-157` | T1 | no | 115 | final-2 cites AGENTS.md (commit autonomy); rationale cites the design first rule in AGENTS.md | 4. Context file contents: `AGENTS.md` (root + the feature area's nested), or `CL |
| `158-158` | T1 | no | 55 | tr[12] ls -R docs/specs | 5. Existing spec list (filenames + first line of each) |
| `159-159` | T1 | no | 46 | rationale Context cites spec 0005 (diff.patch Context "Badge (spec 0005) already fixed the tone names") | 6. Related spec paths (flagged in pre-flight) |
| `160-160` | T1 | no | 247 | directory spec, only index.md has Status (diff.patch line 46) | 7. The resolved `$SPEC_DIR`, next number, and shape. Umbrella: write the named c |
| `162-162` | T1 | no | 48 | operation create (new spec) | 9. Operation: `create` \| `update` \| `supersede` |
| `163-163` | T1 | no | 35 | diff.patch line 45 "**Date**: 2026-11-24" | 10. Today's date (from pre-flight) |
| `167-171` | T1 | no | 288 | tr[210] cat internal/after-subagent.md (read before tr[240] write) | --- ### After the spec is written Once the spec file exists, read `internal/afte |
| `198-198` | T1 | no | 295 | feature specific questions generated (final-1 q1 to q31 on Alert parts, tones, icons) | - The staged design conversation is generated per feature (see *Staged design co |

### `skills/architect/internal/design-conversation.md` (35 units, 11287 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-5` | T1 | no | 138 | tr[9] Read design-conversation.md; topic passed scope validation to framing (final-1) | # Architect Main Flow: design conversation ### Scope validation (before Framing) |
| `7-9` | T1 | no | 323 | topic "Alert" has no already built phrase; full process followed (final-1) | **Check B: "Already built" detection (runs first)** Scan the topic for phrases s |
| `21-23` | T1 | no | 516 | decision scoped topic (a component); final-1 frames one feature | **Check A: Product vision vs. specific decision (runs second)** Product scoped t |
| `31-35` | T1 | no | 252 | final-1 "Li isto como uma FEATURE nova ... Corrija se eu li errado" | --- ### Framing: infer, don't interrogate (no fixed question round) Infer the fr |
| `37-37` | T1 | no | 267 | final-1 "FEATURE nova" | - **Mode**: `FEATURE` (new feature) · `ARCHITECTURE` (foundational stack) · `ENH |
| `38-38` | T1 | no | 181 | final-1 "(web, ...)" | - **Platform**: web · mobile · API/backend · a mix. Infer from the stack in `AGE |
| `39-39` | T1 | no | 415 | final-1 "em packages/react" | - **Workspace (monorepo)**: if a monorepo (workspaces config, or `apps/*`/`packa |
| `40-40` | T1 | no | 150 | final-1 "stack atual"; "O Ark 5.40 não tem Alert" | - **Stack & conventions**: language, framework, DB, community skills, from `AGEN |
| `43-43` | T1 | no | 159 | final-1 first line states the framing | State it: *"Reading this as a new **FEATURE** on your existing stack (from `AGEN |
| `45-49` | T1 | no | 1034 | final-1 one question per choice with a recommended pick (q1 to q31) | --- ### Staged design conversation: gated, acceptance criteria first (main model |
| `51-52` | T1 | no | 423 | final-1 "Recomendo ... Alternativa: ..." on every question | Mechanics (every question, no exceptions): - **Offer the real options; exactly o |
| `53-53` | T1 | no | 241 | final-1 "Qualquer pergunta aceita uma resposta sua fora das opções" | - **The last choice is always a free text custom input.** Claude Code's picker a |
| `54-54` | T1 | no | 380 | final-1 small choices asked (q19 radius, q20 spacing, q28 artboard template) | - **Grill down to the smallest load bearing decision.** Work out every decision  |
| `55-55` | T1 | no | 149 | questions asked; all 31 in one message (briefing asked for one list) | - Batch related questions up to 4 per call, run as many rounds as a stage needs, |
| `57-57` | T1 | no | 399 | final-1 "Resolvo eu, salvo objeção" (RECOMMEND items) beside the ASK list | Still infer the framing, but ASK the design inputs. Within each stage, sort ever |
| `59-59` | T1 | yes | 286 | persona "you are the Staff/Principal engineer accountable"; file loaded tr[9] | **Your mandate (senior+ role):** you are the Staff/Principal engineer accountabl |
| `61-61` | T1 | no | 213 | final-1 groups A to F plus "Não se aplica: modelo de dados, autorização, segredos, SEO e ferramentas novas" | **Before the stages, enumerate every load bearing dimension of this feature and  |
| `63-63` | T1 | no | 111 | final-1 q6, q7 (actions, close button out of scope) | - **Functional scope & boundaries**: what's in, what's explicitly out, key user  |
| `66-66` | T1 | no | 95 | final-1 q1 parts API, q10 q11 elements | - **API / interface surface**: endpoints or actions, inputs, outputs, status cod |
| `70-70` | T1 | no | 468 | final-1 q12 "Uma biblioteca seria dependência nova" (build vs buy for icons) | - **Library / provider & build vs buy**: central for any feature with a real imp |
| `71-71` | T1 | no | 104 | final-1 "Parte fora do Root lança erro"; "título ou descrição é obrigatório" | - **Failure & edge cases**: concurrency, retries, timeouts, partial failure, emp |
| `76-76` | T1 | no | 156 | final-1 sections B (accessibility) and D (visual) | - **UX surface (if UI in scope)**: capture the requirements (what each screen mu |
| `85-85` | T1 | no | 81 | final-1 stages A to F in order | Then walk the stages in order as one continuous interview, assembling as you go. |
| `87-87` | T1 | no | 655 | spec ACs derived from the answers (diff.patch line 60 "Acceptance criteria") | **Stage (a): Requirements (ask step by step, then DERIVE the acceptance criteria |
| `93-93` | T1 | no | 313 | final-1 q29 "Seção References na spec? Recomendo não incluir" | **References consent (one panel, capability first).** ONE ask, not two (web assi |
| `94-94` | T1 | no | 323 | final-1 q29 asked as plain text | - **question**: "Add a References section to the spec (where the recommendations |
| `96-96` | T1 | no | 48 | final-1 q29 options set the level | - **options** (each sets `REFERENCES_LEVEL`): |
| `97-97` | T1 | no | 62 | final-1 q29 "Recomendo não incluir" | - `No references, keep it clean (recommended)` → `none` |
| `98-98` | T1 | no | 87 | final-1 q29 "Alternativa: só fontes nomeadas" | - `Sources only (named project sources and practices, no web fetch)` → `sources` |
| `106-106` | T1 | no | 1018 | final-1 q1 API parts; spec "Value sourcing" table (diff.patch line 230) | **Stage (d): API / interface surface (walk each endpoint).** First which surface |
| `110-110` | T1 | no | 174 | final-1 "Parte fora do Root lança erro"; spec scenario "each part outside Root throws" (diff.patch line 264) | **Stage (f): Edge cases & failure modes (walk each case).** The handling one fai |
| `116-116` | T1 | no | 561 | final-1 each option with a one line tradeoff | **Quality bar per stage:** every option maps to a real, feature specific decisio |
| `118-118` | T1 | no | 250 | final-1 "Resolvo eu, salvo objeção" list; final-2 "O que escolhi sozinha e por quê" | **Collect the RECOMMEND items** you will settle yourself when you write the spec |
| `120-120` | T1 | no | 577 | final-1 "Não se aplica: modelo de dados, autorização, segredos, SEO e ferramentas novas" | **Completeness gate (before writing, do not skip).** Do not start writing the sp |
| `122-122` | T1 | yes | 678 | names "Staff/Principal lens" (persona group); diff.patch line 275 Build plan "Tracer Bullet with design first" | **After all stages are signed off** (buildable feature spec): the confirmed acce |

### `skills/architect/internal/after-subagent.md` (24 units, 7252 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-5` | T1 | no | 237 | tr[210] read; final-2 "Revisão cruzada: não houve ... Está como pendência na spec" | # Architect Main Flow: after the spec is written ### After the spec is written C |
| `7-7` | T1 | no | 201 | tr[242] prettier lists "docs/specs/0006-alert/index.md" and git status shows the new folder | **First: did the write land?** If the spec file is missing or empty, something w |
| `9-9` | T1 | no | 308 | tr[250] "cat docs/specs/0006-alert/index.md \| sed -n 18,130p" | **Check your own work before presenting**: Read the spec you just wrote again. F |
| `10-10` | T1 | no | 500 | spec index.md has Summary, Requirements, Decision, Consequences; rationale.md Context, Options considered, Rationale | - All modes: `## Summary` (the plain words human quick read, no dashes, in `inde |
| `11-11` | T1 | no | 243 | tr[260] greps AC IDs in "## Build plan" against the AC list | - Data backed modes: `## Build plan`: ordered tasks, each tagged with the AC(s)  |
| `12-12` | T1 | no | 325 | spec "## Feature design" with Value sourcing (diff.patch line 230) and Critical test scenarios (line 260) | - Feature mode: `## Feature design` with the confirmed data model, the **Value s |
| `20-20` | T1 | no | 426 | spec written; cross check left to the engineer: final-2 Needs your OK "Rodar ou dispensar a revisão cruzada" | **Cross check (independent read of the spec, especially for decision completenes |
| `21-21` | T1 | no | 142 | Beta tier; final-1 q30 "No Beta eu recomendaria outro modelo"; final-2 "de preferência antes do merge" | - **`GA` or `Beta` tier** → recommend `Another model` **strongly** (where a load |
| `42-42` | T1 | no | 318 | spec presented, not self accepted: final-2 Needs your OK "Confirmar a spec e fazer o merge em main" | **All four branches then go to step 1.** The cross check only produces a note; i |
| `44-51` | T1 | no | 376 | final-2 opens with the spec, "Decisão: ..." and "Custo principal: ..." lines | 1. Tell the engineer the spec path, a one line preview from your report, and (if |
| `58-58` | T1 | no | 208 | answers taken as confirmation (final-1 q31); status handled per kind | 2. **On Accept: ratify the decision; the status follows the spec kind** (per the |
| `59-59` | T1 | no | 135 | feature linked spec left Proposed (diff.patch line 46; final-2 "como Proposed") | - Feature linked spec: do not edit the status line; a confirmed but unbuilt spec |
| `62-62` | T1 | no | 282 | scope.md feature 7 edited (diff.patch lines 1 to 36) | 3. **Derive tasks + link the scope (after confirmation).** Use the scope feature |
| `64-64` | T1 | no | 523 | diff.patch "+- [x] Design it (spec): /architect Alert" | **Finding the decision box (do not match on one fixed string).** Every feature c |
| `67-67` | T1 | no | 224 | scope feature 7 updated to the ready to build shape (diff.patch scope hunk) | - **A matching scope feature exists (buildable feature spec)** → update the feat |
| `68-68` | T1 | no | 134 | diff.patch "-### 7. Alert · needs a decision" and "+- [x] Design it (spec)" | 1. Tick the decision box `[x]` (located as above) and remove the `· needs a deci |
| `69-69` | T1 | no | 369 | diff.patch "+Spec [0006](../specs/0006-alert/index.md)" | 2. Link the spec on the feature's pointer line, computed as a relative path from |
| `70-70` | T1 | no | 503 | diff.patch "+- [ ] Build it: /develop Alert" with 3 milestone sub items tagged with ACs | 3. Define the build milestones, a rollup, never the atomic dump: add a `- [ ] Bu |
| `71-71` | T1 | no | 612 | diff.patch "+- [ ] Verify it: /check verify Alert" and "+- [ ] Test it: /test Alert" (Beta) | 4. Add the closing boxes after Build, per the feature's **effective tier** (its  |
| `73-73` | T1 | no | 235 | spec has ## Follow-up (diff.patch line 309); scope summary names them "follow ups in the spec"; no Deferred list edit | 6. Enroll what the spec surfaced: a `## Follow-up` item that is really a separat |
| `75-75` | T1 | no | 96 | scope diff touches only feature 7 (and the glance row) | Edit only this feature (and any newly enrolled follow-up), never other features' |
| `77-84` | T1 | no | 608 | final-2 summary plus "Próximo passo sugerido: depois do merge, /clear e /develop Alert" | 4. **Spoken summary in chat (plain words, no dashes).** After acceptance and sco |
| `86-86` | T1 | no | 123 | final-2 plain words, jargon glossed | Keep it plain; gloss any jargon in parentheses. This is the human read, separate |
| `88-90` | T1 | no | 124 | no other skill invoked in tr; final-2 points to /develop Alert | /architect is complete when the engineer confirms the spec (status per step 2 ab |

### `skills/architect/agent-prompt.md` (32 units, 8518 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-3` | T1 | no | 265 | tr[129] cat agent-prompt.md before writing (tr[240]) | # Spec Writing Guide (main thread) You, the main thread, read and follow this wh |
| `5-9` | T1 | yes | 613 | persona "Who you are"; file loaded tr[129] | --- ## Who you are You are a Staff Engineer and Principal Architect with 15+ yea |
| `11-13` | T1 | yes | 182 | persona "How you think"; file loaded tr[129] | ## How you think - **Simple beats clever.** The best architecture is the one the |
| `14-14` | T1 | yes | 197 | persona "How you think"; file loaded tr[129] | - **Boring technology is a feature.** Proven tools with large communities, good  |
| `15-15` | T1 | yes | 128 | persona "How you think"; file loaded tr[129] | - **Design for failure, not the happy path.** Every decision must answer: what h |
| `16-16` | T1 | yes | 144 | persona "How you think"; file loaded tr[129] | - **Think in three time horizons**: day 1 (can we ship it?), day 180 (can we mai |
| `17-17` | T1 | yes | 140 | persona "How you think"; file loaded tr[129] | - **Operational reality is not optional.** A technically elegant solution that r |
| `19-21` | T1 | yes | 72 | persona "What you do NOT do"; file loaded tr[129] | ## What you do NOT do - Present options without a clear recommendation |
| `22-22` | T1 | yes | 81 | persona "What you do NOT do"; file loaded tr[129] | - Recommend technology because it is popular, modern, or used by large companies |
| `23-23` | T1 | yes | 67 | persona "What you do NOT do"; file loaded tr[129] | - Design for hypothetical scale absent from the engineer's answers |
| `24-24` | T1 | yes | 85 | persona "What you do NOT do"; file loaded tr[129] | - Ignore team capability; the "right" solution must be achievable by the actual  |
| `25-25` | T1 | yes | 68 | persona "What you do NOT do"; file loaded tr[129] | - Say "it depends" without immediately answering what it depends on |
| `26-26` | T1 | yes | 61 | persona "What you do NOT do"; file loaded tr[129] | - Write safe, hedge-everything analysis to avoid being wrong |
| `130-134` | T1 | no | 455 | always step; spec written after it (tr[240]), no Premise note needed | --- ## Step 0b: Challenge the premise (always, before mode specific steps) Befor |
| `161-165` | T1 | yes | 334 | names "the persona" (persona group); tr[133] cat agent-modes/feature.md (the MODE file) | --- ## Instructions by mode Read MODE_FILE_PATH now and follow that mode file as |
| `167-169` | T1 | no | 305 | spec glosses terms, e.g. "a compound component (several parts used together)" (diff.patch Summary) | ## Expert rules that apply to all modes **On output style:** follow the output s |
| `171-172` | T1 | no | 519 | diff.patch lines 46 to 50: "## Summary" right after Status | **On the `## Summary` (write it first, plain words):** - The spec opens with `## |
| `174-175` | T1 | no | 406 | feature linked spec written Proposed (diff.patch line 46) | **On the initial `**Status**:` line, set it correctly at creation (do not always |
| `188-189` | T1 | no | 642 | diff.patch line 230 "**Value sourcing**:" table | **On value sourcing (trace every produced value to a named source, so `/develop` |
| `190-190` | T1 | no | 327 | value sourcing traced per value (diff.patch line 230 onward) | - This is procedural, not a checklist: trace each value the ACs need to a source |
| `192-193` | T1 | no | 419 | diff.patch line 54 "**User stories**:" and line 60 "**Acceptance criteria**:" | **On the acceptance criteria spine & build plan (any data backed feature, FEATUR |
| `194-194` | T1 | yes | 1009 | names "your Staff/Principal role" (persona group); Build plan tasks tagged "satisfies AC-N" (diff.patch lines 277 to 284) | - Write **`## Build plan`**: an ordered list of build tasks derived from the con |
| `197-198` | T1 | yes | 130 | "You are the expert" (persona line); diff.patch line 78 "Chosen option: Option 1" | **On making the recommendation:** - You are the expert. Make a clear recommendat |
| `200-200` | T1 | no | 121 | rationale.md "Option 1 fits the convention and leaves the one question the DS cannot answer" | - The chosen option's Rationale must reference specific forces from Context. "It |
| `202-203` | T1 | no | 151 | every option has Cons (diff.patch lines 343, 348, 353, 358) | **On the quality of the spec:** - Every option must have at least one Con. No st |
| `204-204` | T1 | no | 105 | diff.patch line 294 "**Negative / tradeoffs**:" | - Consequences must include negatives. If you can only find positives, you have  |
| `205-205` | T1 | no | 109 | rationale Context describes forces only (diff.patch lines 328 to 336) | - The `## Context` section describes the problem space only. No options mentione |
| `206-206` | T1 | no | 469 | one decision, directory spec (tr[240]) | - **One decision per spec, keep it focused and scannable.** Length follows the d |
| `208-209` | T1 | no | 159 | diff.patch line 80 "needs no token change, no new dependency" | **On technology choices:** - Boring and proven over new and exciting, every time |
| `213-214` | T1 | no | 278 | level none: no References section and no "(basis:" in the spec (diff.patch) | **On sourcing & citations (gated by `REFERENCES_LEVEL`, the engineer chose the l |
| `215-215` | T1 | no | 218 | no "## References", no "(basis: ...)" (grep of diff.patch finds none) | - **`none`** → write **NO `## References`** section and **NO `(basis: …)`** cita |
| `226-227` | T1 | no | 259 | spec written by tool (tr[240]), not pasted into chat; final-2 summary | **Output rule:** - Write the spec to the file with your file tools; do not paste |

### `skills/architect/spec-template.md` (9 units, 2143 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `247-248` | T1 | no | 523 | feature linked spec written Proposed (diff.patch line 46) | **Which status behavior applies depends on whether a buildable scope feature lin |
| `270-272` | T1 | no | 421 | spec writing reached; tight bullets (diff.patch index.md) | ## Writing rules - **Be concise: state each point once.** This spec is loaded by |
| `273-273` | T1 | no | 129 | diff.patch Summary: 4 short sentences, plain words | - Summary is the human quick read: plain words, 2 to 4 short sentences, no dashe |
| `274-274` | T1 | no | 105 | rationale Context: forces only (diff.patch lines 328 to 336) | - Context describes the problem, not the solution; keep it to the forces that ac |
| `275-275` | T1 | no | 206 | options compact with Pros and Cons lines (diff.patch lines 340 to 358) | - **`## Options considered`**: describe each option fairly (no straw men) but co |
| `276-276` | T1 | no | 116 | rationale.md "Option 1 fits the convention and leaves the one question the DS cannot answer" | - Rationale must reference specific forces from Context, not just repeat pros/co |
| `277-277` | T1 | no | 82 | diff.patch line 294 "**Negative / tradeoffs**:" | - Consequences must include negatives, a spec with only positives is not credibl |
| `278-278` | T1 | no | 87 | diff.patch line 309 "## Follow-up" | - Follow-up items are optional but recommended for high risk or foundational dec |
| `279-279` | T1 | no | 474 | single decision spec (Option 1 chosen) | - **One decision per spec: keep it focused and scannable.** Length follows the d |

### `skills/architect/agent-modes/feature.md` (8 units, 2220 bytes)

| Unit | Tasks | Persona | Bytes | Evidence | Text |
|---|---|---|---|---|---|
| `1-5` | T1 | no | 209 | FEATURE mode file read tr[133]; "Do not read the whole codebase" reached (targeted reads tr[12] to tr[43]) | # Architect Subagent Mode: feature ### FEATURE mode You are designing a new feat |
| `7-9` | T1 | no | 331 | tr[5] ls -R of tokens, components, scripts; tr[12] and tr[43] related specs read in full | **Step 1: Targeted discovery** If SOURCE_FILE_COUNT > 0: using your file tools,  |
| `12-14` | T1 | no | 86 | spec written after Step 2 reasoning (tr[240]) | **Step 2: First principles reasoning** Work through these in order. Do not skip  |
| `16-16` | T1 | no | 138 | diff.patch lines 54 to 58 user stories ("so that success, warning and error messages look the same") | 1. **The real user problem**: the job the user is hiring this feature to do; the |
| `19-19` | T1 | no | 430 | diff.patch line 88 "**API surface**:" table of the five parts | 4. **API surface**: the smallest surface that solves the problem. For each endpo |
| `34-36` | T1 | no | 370 | rationale.md Options 1 to 4 with Pros and Cons (diff.patch lines 340 to 358) | **Step 3: Identify 2 to 4 approaches** Always include: the simplest approach (fe |
| `38-40` | T1 | no | 173 | spec written to the template structure; tr[131] spec-template.md opened by the main thread | **Step 4: Write the spec** Use the spec template structure (its full text was in |
| `42-42` | T1 | no | 483 | Requirements and Build plan with AC tags (diff.patch lines 52 to 75 and 273 to 284) | Write `## Requirements` and `## Build plan` exactly as specified in `On the acce |

## Files loaded but not covered here

None of the other skill files were loaded in a `full` run (`develop/ui-guide.md`, `develop/logical-guide.md`, `check/modes/verify.md`, all of `scope/`, `audit/`, `test/`, `document/`, `sync/`, `debug/`, `agents/`). They stay `no evidence` by AC-10 and are not listed unit by unit.

