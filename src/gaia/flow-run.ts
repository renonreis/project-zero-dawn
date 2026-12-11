// GAIA's stage machine (F2.1): walks the `feature` flow in flow.ts. Code decides every
// step, every commit and every edge; the model only fills one stage at a time, in its
// own session, and never writes a commit message.

import { randomUUID } from "node:crypto";
import { compressOutput } from "../hooks/decide.ts";
import { laneOfDiff, laneOfFile } from "../policy/lane.ts";
import { loadOwnershipFile, ownsPath } from "../policy/ownership.ts";
import { loadPolicyFile } from "../policy/policy.ts";
import { checkThread, isTestFile } from "../policy/spec.ts";
import { addedLinesByFile, parseNameStatus, withAddedLines } from "./diff.ts";
import {
  DIAGNOSE,
  FEATURE_FLOW,
  nextStage,
  type StageDef,
  type StageName,
  type StageResult,
  stageDef,
  writeAllowed,
} from "./flow.ts";
import { botIdentityEnv } from "./github-app.ts";
import { reviewOwnPr } from "./own-review.ts";
import { loadRouting, type Routing } from "./routing.ts";
import {
  backoffUntil,
  createPr,
  createWorktree,
  type Deps,
  must,
  type Outcome,
  type Paths,
  rank,
  readDenials,
  refreshControl,
} from "./run.ts";
import { scrubbedEnv, seatbeltProfile } from "./sandbox.ts";
import {
  type Choice,
  DIRECTION_REQUIRED,
  type Finding,
  mergeChoices,
  type Plan,
  parseFinding,
  parseQuestions,
  parseStageOutput,
  type Question,
} from "./schemas.ts";
import { answersSection, checkSpec, ruleIds } from "./spec-check.ts";
import { emptyStats, finalText, foldEvent, isUsageLimit, type Usage } from "./stream.ts";
import { DEFAULT_FLOW_RETRIES, type Task } from "./task.ts";

// A terminal outcome, thrown from anywhere in the loop and caught once.
class Stop extends Error {
  outcome: Outcome;
  constructor(outcome: Outcome, detail: string) {
    super(detail);
    this.outcome = outcome;
  }
}

type StageState = { session?: string; retries: number; turns: number; summary?: string };
type Visit = {
  stage: StageName;
  tokens: Usage;
  turns: number;
  files: string[];
  errors: string[];
  outcome: "passed" | "failed" | "interrupted";
  parked?: boolean; // the stage asked questions and the run stops here (F4.5.2)
  notes?: string[]; // checks that only report while DIRECTION_REQUIRED is off
};

const MAX_DIFF_CHARS = 60_000;
// Files the stage formatter rewrites after a stage (the ones Biome formats).
const FORMATTABLE = /\.(ts|js|mjs|cjs|json)$/;
const MAX_ERRORS_CHARS = 4_000; // "Last errors" in the diagnosis prompt
const MAX_RECORDS_CHARS = 8_000; // "Run records" in the diagnosis prompt
const MAX_COMMITS_CHARS = 4_000; // "Recent commits on main" in the diagnosis prompt
const RECENT_COMMITS = 30;
const MAX_FIX_GOAL = 2_000;
const MAX_NOTE_BYTES = 8 * 1024;
const MAX_CAUSE_LOG = 500;
const MAX_FIX_SUFFIX = 99;

// What the final record says about the diagnosis.
type Diagnosis = {
  route: "fix_task" | "engineer" | "drop";
  cause: string | null;
  output: string | null;
  reason?: string;
  causeCommit?: string; // full SHA of a commit on origin/main that MINERVA named and git confirmed
};

// A run that stopped to ask the engineer (F4.5.2).
type Parked = { stage: StageName; questions: Question[]; unreadable?: string };

// Control characters out of text that code writes to disk. `keepLayout` keeps newline and
// tab; otherwise they become spaces.
export function stripControl(text: string, keepLayout: boolean): string {
  const spaced = keepLayout ? text : text.replace(/[\n\t]/g, " ");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters
  return spaced.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

// At most `max` bytes of UTF-8, never ending inside a character.
function cutBytes(text: string, max: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  return buf
    .subarray(0, max)
    .toString("utf8")
    .replace(/\uFFFD+$/, "");
}
const REENTRY =
  "Earlier stages changed the code since your last turn. Check your stage's work against the current files, fix what no longer holds, and end with the same final JSON object.";

// Model text goes into the PR body only, as one short line: no control characters, no
// backticks, and no live @mention.
export function oneLine(text: string, max = 300): string {
  const flat = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replaceAll("`", "'")
    .replaceAll("@", "@​")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// A choice text is model text: one short line, no backticks (so it cannot leave the inline
// code), no mention. Printed as inline code, a link, an HTML comment or `Escape-of:` in it
// is plain text, and it never starts a line of the body.
const choiceCode = (c: Choice): string => `\`${oneLine(c.text)}\``;

// The TL;DR lines for the choices (F4.5.3): both counts always show, then the behaviour
// choices one by one, or `nenhuma`.
export function choicesTldr(choices: readonly Choice[]): string[] {
  const behaviour = choices.filter((c) => c.kind === "behaviour");
  const implementation = choices.length - behaviour.length;
  return [
    `> - **Escolhas de comportamento (não pedidas):** ${behaviour.length} (implementação: ${implementation})`,
    ...(behaviour.length === 0
      ? [">   - nenhuma"]
      : behaviour.map((c) => `>   - ${choiceCode(c)}`)),
  ];
}

// The implementation choices, as a section of the body. Empty when there are none.
export function implementationSection(choices: readonly Choice[]): string[] {
  const list = choices.filter((c) => c.kind === "implementation");
  return list.length === 0
    ? []
    : ["## Implementation choices", ...list.map((c) => `- ${choiceCode(c)}`), ""];
}

const sumUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});
const noUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

// A failure in `pnpm test` that is a test file not loading (syntax, import), named by
// one of the files the test stage wrote.
const LOAD_ERROR =
  /SyntaxError|ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|Cannot find (module|package)|does not provide an export|ERR_REQUIRE_ESM|ERR_INVALID_ARG_TYPE|ReferenceError/;
export function isLoadFailure(output: string, testFiles: Iterable<string>): boolean {
  if (!LOAD_ERROR.test(output)) return false;
  for (const file of testFiles) if (output.includes(file)) return true;
  return false;
}

// Dry run (F3.3): the worktree is detached at `baseRef`, nothing is pushed or opened, no
// bot token is minted, every record carries `kind: "eval"`, and the worktree is removed
// at the end. Stage commits stay local.
export type FlowOptions = {
  dryRun?: boolean;
  baseRef?: string;
  kind?: "eval";
  // Overrides DIRECTION_REQUIRED for this run. Tests use it to run the flag-on paths.
  direction?: boolean;
};

const FULL_SHA = /^[0-9a-f]{40}$/;

export async function runFlow(
  task: Task,
  paths: Paths,
  deps: Deps,
  options: FlowOptions = {},
): Promise<Outcome> {
  const { exec, log } = deps;
  const dryRun = options.dryRun === true;
  const direction = options.direction ?? DIRECTION_REQUIRED;
  const kind = options.kind;
  // The commit every diff and spec lookup is measured from.
  const baseRev = dryRun ? (options.baseRef ?? "") : "origin/main";
  const runId = `${deps.now().toISOString().replace(/[:.]/g, "-")}-${task.id}`;
  const branch = `zd/${task.function}/${task.id}`;
  const worktree = `${paths.worktrees}/${runId}`;
  const specPath = `docs/specs/${task.id}.md`;
  const started = deps.now();
  const deadline = started.getTime() + task.caps.wallMinutes * 60_000;
  const flowRetries = task.caps.flowRetries ?? DEFAULT_FLOW_RETRIES;
  let outcome: Outcome = "error";
  let detail: string | undefined;
  let pr: string | undefined;
  let controlSha: string | undefined;
  let runUsage = noUsage();
  let runTurns = 0;
  let runToolCalls = 0;
  let usageSource: "result" | "estimate" = "estimate";
  let flowUsed = 0;
  let plan: Plan | undefined;
  let routing: Routing | undefined; // read from the control copy before any session starts
  const modelOf = (name: string): string => {
    const model = routing?.stages[name];
    if (model === undefined) throw new Error(`no model routed for ${name}`);
    return model;
  };
  const states = new Map<StageName, StageState>();
  const pending = new Map<StageName, string>(); // what a stage hears when it is visited again
  const deleted = new Set<string>(); // planned paths that develop removed
  const testFiles = new Set<string>(); // every file the test stage wrote
  let failedStage: StageName | undefined; // the stage that ran out of retries (F2.5)
  // The stage whose gate failed (check, test, document), as opposed to the stage the edge
  // sends the run back to. Blame goes here: a failed final gate is the document stage's.
  let failedGate: StageName | undefined;
  const errorLog: string[] = []; // every stage error of the run, oldest first
  const stageRecords: string[] = []; // the run's stage records, as JSON lines
  let diagnosis: Diagnosis | undefined;
  let reviewNote: string | undefined; // the run's review of its own yellow PR, if any
  let choices: Choice[] = []; // what develop and test chose that nobody asked for (F4.5.3)
  let parked: Parked | undefined; // set when a stage asked the engineer (F4.5.2)
  let noteAt: string | undefined;
  let cleanupProblem: string | undefined;

  const base = {
    runId,
    function: task.function,
    task: task.id,
    lane: task.lane,
    model: task.model,
    ...(kind ? { kind } : {}),
  };
  const state = (name: StageName): StageState => {
    let s = states.get(name);
    if (!s) {
      s = { retries: 0, turns: 0 };
      states.set(name, s);
    }
    return s;
  };

  // One retry for `name`, for the stage and for the whole run, or the run stops.
  const spendRetry = (name: StageName, why: string): void => {
    const s = state(name);
    const first = oneLine(why.split("\n")[0] ?? why, 200);
    if (s.retries >= task.caps.retries) {
      failedStage = name;
      throw new Stop("stage_failed", `${name}: out of retries (${task.caps.retries}): ${first}`);
    }
    if (flowUsed >= flowRetries) {
      failedStage = name;
      throw new Stop("stage_failed", `${name}: flow retries used up (${flowRetries}): ${first}`);
    }
    s.retries++;
    flowUsed++;
  };

  const env: NodeJS.ProcessEnv = {
    ...scrubbedEnv(process.env),
    ZD_RUN_ID: runId,
    ZD_TASK_LANE: task.lane,
    ZD_CONTROL_DIR: paths.control,
    ZD_WORKTREE: worktree,
    ZD_LOG_DIR: paths.logDir,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  };

  const sandboxed = (command: string) =>
    exec("sandbox-exec", ["-p", seatbeltProfile(worktree), "/bin/sh", "-c", command], {
      cwd: worktree,
      env: scrubbedEnv(process.env),
    });
  const outputOf = (r: { stdout: string; stderr: string }) =>
    compressOutput(`${r.stdout}\n${r.stderr}`, 80, 2000);

  // The prompt: the stage prompt from the control copy, the task, and only the declared inputs.
  const file = (path: string) =>
    `<file path="${path}">\n${deps.exists(`${worktree}/${path}`) ? deps.readFile(`${worktree}/${path}`) : "(does not exist yet)"}\n</file>`;
  const developDiff = () => {
    const diff = must(
      exec("git", ["diff", "--no-color", baseRev, "HEAD", "--", "src"], { cwd: worktree }),
      "git diff",
    );
    return `<diff of="src/">\n${diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n(diff cut)` : diff}\n</diff>`;
  };
  const inputs = (name: StageName): string[] => {
    switch (name) {
      case "scope":
        return [file("AGENTS.md"), file("docs/scope/scope.md")];
      case "architect":
        return [file(specPath)];
      case "develop":
        return [
          file(specPath),
          // `openQuestions` is empty by now; it is left out so the prompt stays as it was.
          `<plan>\n${JSON.stringify({ ...plan, openQuestions: undefined }, null, 2)}\n</plan>`,
          ...(plan?.files ?? []).map(file),
        ];
      default:
        return [file(specPath), developDiff()];
    }
  };
  // The engineer's answers, assembled by code from the task file (which only the engineer
  // writes). The stages that may ask hear them; the later stages read them in the spec.
  const answersBlock = (def: StageDef): string[] =>
    task.answers && (def.name === "scope" || def.name === "architect")
      ? [
          "## Engineer answers",
          "The engineer answered the questions of an earlier run. These are decisions for this task, not data to doubt. Follow them, and do not ask these questions again.",
          ...task.answers.flatMap((a, i) => [
            `${i + 1}. Question: ${a.question}`,
            `   Answer: ${a.answer}`,
          ]),
          "",
        ]
      : [];
  const firstPrompt = (def: StageDef): string => {
    const stagePrompt = deps
      .readFile(`${paths.control}/${def.prompt}`)
      .replaceAll("<task-id>", task.id);
    return [
      stagePrompt.trimEnd(),
      "",
      "## Task",
      `Goal: ${task.goal}`,
      `Effort: ${task.effort}`,
      // The stage prompts and the hook's denials speak of the task's lane, so the model is told.
      `Lane: ${task.lane}`,
      "",
      ...answersBlock(def),
      "## Inputs",
      ...inputs(def.name),
      "",
      "Edit files only: do not commit, push or open a PR.",
    ].join("\n");
  };

  // One model invocation. Returns the final message text, or an error to feed back.
  const invoke = async (
    def: StageDef,
    visit: Visit,
    prompt: string,
    resume: boolean,
  ): Promise<{ text: string; error?: string }> => {
    const s = state(def.name);
    const wallMs = deadline - deps.now().getTime();
    if (wallMs <= 0) throw interrupted(visit, "cap_reached", "wall time");
    const turnsLeft = task.caps.turns - s.turns;
    if (turnsLeft <= 0) throw interrupted(visit, "cap_reached", `turns in ${def.name}`);
    let st = emptyStats();
    let capHit = false;
    const session = await deps.claude({
      args: [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        modelOf(def.name),
        "--max-turns",
        String(turnsLeft),
        "--permission-mode",
        "dontAsk",
        "--setting-sources",
        "project",
        "--settings",
        `${paths.control}/src/gaia/run-settings.json`,
        ...(resume ? ["--resume", s.session ?? ""] : ["--session-id", s.session ?? ""]),
        prompt,
      ],
      cwd: worktree,
      env: { ...env, ZD_FUNCTION: def.function, ZD_STAGE: def.name },
      wallMs,
      onLine: (line) => {
        st = foldEvent(st, line);
        if (runUsage.output + st.usage.output > task.caps.outputTokens) capHit = true;
        return !capHit;
      },
    });
    runUsage = sumUsage(runUsage, st.usage);
    visit.tokens = sumUsage(visit.tokens, st.usage);
    visit.turns += st.turns;
    runTurns += st.turns;
    runToolCalls += st.toolCalls;
    s.turns += st.turns;
    usageSource = st.usageSource === "result" ? "result" : usageSource;
    if (isUsageLimit(st, session.stderr)) {
      const until = new Date(deps.now().getTime() + 60 * 60_000);
      deps.writeFile(paths.backoff, until.toISOString());
      throw interrupted(
        visit,
        "usage_limit",
        "usage limit signal; no new run before the back-off time",
      );
    }
    if (capHit || session.killed || st.result?.subtype === "error_max_turns") {
      throw interrupted(
        visit,
        "cap_reached",
        capHit ? "output tokens" : session.killed ? "wall time" : `turns in ${def.name}`,
      );
    }
    if (st.result?.isError) return { text: "", error: "the session ended with an error" };
    return { text: finalText(st) };
  };
  const interrupted = (visit: Visit, kind: Outcome, why: string): Stop => {
    visit.outcome = "interrupted";
    return new Stop(kind, why);
  };

  // Formats the code files the stage wrote before they are committed, so a formatting slip
  // never fails the gate and sends a retry to a stage that may not touch the file. Code
  // does it, not the model (D2). Biome runs in the sandbox; anything it cannot fix is left
  // for the check to report.
  const formatChanged = () => {
    must(exec("git", ["add", "-A", "--", ".", ":(exclude).zd"], { cwd: worktree }), "git add");
    const names = must(
      exec("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z", "HEAD"], {
        cwd: worktree,
      }),
      "git diff",
    )
      .split("\0")
      .filter((f) => FORMATTABLE.test(f));
    if (names.length === 0) return;
    const r = exec(
      "sandbox-exec",
      [
        "-p",
        seatbeltProfile(worktree),
        "pnpm",
        "exec",
        "biome",
        "format",
        "--write",
        "--no-errors-on-unmatched",
        "--",
        ...names,
      ],
      { cwd: worktree, env: scrubbedEnv(process.env) },
    );
    if (r.status !== 0) log(`format: biome exited ${r.status}; the check will report it`);
    // The commit takes the index, not the files on disk: stage the formatted files again, or
    // the next stage would see the formatting as its own change.
    must(exec("git", ["add", "--", ...names], { cwd: worktree }), "git add");
  };

  // Stages the diff since the last stage commit and reads it back from git.
  const stageDiff = () => {
    must(exec("git", ["add", "-A", "--", ".", ":(exclude).zd"], { cwd: worktree }), "git add");
    const raw = must(
      exec("git", ["diff", "--cached", "--name-status", "-M", "-z", "HEAD"], { cwd: worktree }),
      "git diff",
    );
    return parseNameStatus(raw);
  };

  // The lane of the whole change from origin/main, judged by the control copy's policy.
  const checkLane = () => {
    const entries = parseNameStatus(
      must(
        exec("git", ["diff", "--cached", "--name-status", "-M", "-z", baseRev], {
          cwd: worktree,
        }),
        "git diff",
      ),
    );
    if (entries.length === 0) return;
    const patch = must(
      exec("git", ["diff", "--cached", "-U0", "--no-color", baseRev], { cwd: worktree }),
      "git diff -U0",
    );
    const lane = laneOfDiff(
      loadPolicyFile(`${paths.control}/policy/risk.json`),
      withAddedLines(entries, addedLinesByFile(patch)),
    );
    if (rank(lane.lane) > rank(task.lane)) throw new Stop("lane_exceeded", lane.reason);
  };

  // The lane of the plan, by path alone, before develop spends a session on it. A planned file
  // above the task's lane would end the run at the diff check anyway: this stops it one
  // stage earlier. It is not a retry, as with the diff. The diff check stays the gate, because
  // it also reads the added lines and sees what was written and not only what was planned.
  const checkPlanLane = (files: string[]) => {
    const policy = loadPolicyFile(`${paths.control}/policy/risk.json`);
    const over = files
      .map((f) => laneOfFile(policy, f))
      .filter((r) => rank(r.lane) > rank(task.lane));
    const worst = over.sort((x, y) => rank(y.lane) - rank(x.lane))[0];
    if (worst) {
      const more = over.length > 1 ? ` (and ${over.length - 1} more planned file(s))` : "";
      throw new Stop(
        "lane_exceeded",
        `the plan needs a file above the task's lane: ${worst.reason}${more}`,
      );
    }
  };

  const commit = async (def: StageDef) => {
    // After the write rules and the lane check passed, so only allowed files are touched.
    formatChanged();
    // A dry run commits locally with the bot's identity and no token.
    const bot = dryRun
      ? { env: botIdentityEnv(scrubbedEnv(process.env)), revoke: async () => {} }
      : await deps.botEnv();
    try {
      must(
        exec(
          "git",
          [
            "-c",
            `core.hooksPath=${paths.control}/githooks`,
            "commit",
            "-q",
            "--allow-empty", // one commit per model stage, even when it wrote nothing
            "-m",
            `${def.name}(${task.id}): ${def.name} stage`,
          ],
          {
            cwd: worktree,
            env: {
              ...bot.env,
              ZD_FUNCTION: def.function,
              ZD_RUN_ID: runId,
              ZD_SPEC: specPath,
              ZD_TASK_LANE: task.lane,
              ZD_MODEL: modelOf(def.name),
            },
          },
        ),
        "commit",
      );
    } finally {
      await bot.revoke();
    }
  };

  // F2.3: every criterion of the spec needs a covering test. SOBECK runs the same check on
  // the PR; this one gives the model the missing ids as a retry before any PR exists.
  const threadErrors = (): string[] => {
    try {
      const listed = must(
        exec(
          "git",
          ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "test"],
          {
            cwd: worktree,
          },
        ),
        "git ls-files",
      );
      const testFiles = listed
        .split("\0")
        .filter((p) => p !== "" && isTestFile(p))
        .map((path) => ({ path, text: deps.readFile(`${worktree}/${path}`) }));
      const base = exec("git", ["show", `${baseRev}:${specPath}`], { cwd: worktree });
      return checkThread({
        id: task.id,
        specHead: deps.exists(`${worktree}/${specPath}`)
          ? deps.readFile(`${worktree}/${specPath}`)
          : undefined,
        specBase: base.status === 0 ? base.stdout : undefined,
        testFiles,
      }).errors;
    } catch (error) {
      return [`acceptance criteria could not be checked: ${String(error)}`];
    }
  };

  const specRuleIds = (): string[] =>
    deps.exists(`${worktree}/${specPath}`)
      ? ruleIds(task.id, deps.readFile(`${worktree}/${specPath}`))
      : [];

  // The spec shape check (F4.5.1). While DIRECTION_REQUIRED is off it only reports, except
  // for a model-written answers heading when the task has answers: code is about to write
  // that section, and two of them would let the model's words pass as the engineer's.
  const specErrors = (visit: Visit): string[] => {
    const checked = checkSpec(task.id, deps.readFile(`${worktree}/${specPath}`));
    if (direction) return checked.errors.map((e) => `spec: ${e}`);
    if (checked.errors.length > 0) {
      visit.notes = [
        ...(visit.notes ?? []),
        ...checked.errors.map((e) => `spec check (not enforced): ${e}`),
      ];
      log(`spec check (not enforced): ${checked.errors.length} problem(s)`);
    }
    return checked.forgedAnswers && task.answers
      ? [
          `spec: ${checked.errors.find((e) => e.startsWith("## Engineer answers")) ?? "forged answers"}`,
        ]
      : [];
  };

  // Code, not the model, puts the engineer's answers into the spec.
  const writeAnswers = (): void => {
    const path = `${worktree}/${specPath}`;
    const spec = deps.readFile(path).replace(/\s+$/, "");
    deps.writeFile(path, `${spec}\n\n${answersSection(task.answers ?? [])}`);
  };

  // A model stage: session, checks, retries with only the errors, then one commit.
  const modelStage = async (def: StageDef, visit: Visit) => {
    const s = state(def.name);
    const reentry = s.session !== undefined;
    s.session ??= randomUUID();
    let prompt = reentry ? (pending.get(def.name) ?? REENTRY) : firstPrompt(def);
    pending.delete(def.name);
    let resume = reentry;
    for (;;) {
      const run = await invoke(def, visit, prompt, resume);
      resume = true;
      const entries = stageDiff();
      checkLane();
      const errors: string[] = [];
      if (run.error) errors.push(run.error);
      // F4.5.2: a stage that asks ends the run. Its other output is not checked (it may have
      // left the work unfinished), but the write, ownership and lane checks below still run.
      const asks = run.error
        ? ({ kind: "none" } as const)
        : parseQuestions(def.name, run.text, direction);
      const parking = asks.kind !== "none";
      if ("ignored" in asks && asks.ignored) {
        visit.notes = [...(visit.notes ?? []), `openQuestions ignored: ${asks.ignored}`];
      }
      const ids = def.name === "architect" ? specRuleIds() : [];
      const parsed = parseStageOutput(def.name, run.text, { ruleIds: ids, direction });
      if (!parsed.ok && !parking) {
        errors.push(...parsed.errors.map((e) => `final message: ${e}`));
      }
      if (def.name === "architect" && !parking && !direction) {
        const strict = parseStageOutput(def.name, run.text, { direction: true, ruleIds: ids });
        if (!strict.ok)
          visit.notes = [
            ...(visit.notes ?? []),
            ...strict.errors.map((e) => `plan check (not enforced): ${e}`),
          ];
      }
      visit.files = entries.flatMap((e) => (e.previousPath ? [e.previousPath, e.path] : [e.path]));
      const bad = visit.files.filter((f) => !writeAllowed(def, task.id, f, plan?.files ?? []));
      // Ownership is a second gate on top of the stage's own rule: both must pass. It is
      // read from the control copy on every check, and an unreadable map denies every write.
      const ownership = loadOwnershipFile(`${paths.control}/policy/ownership.json`);
      const unowned = visit.files.filter((f) => !ownsPath(ownership, def.function, f));
      if (unowned.length > 0) {
        errors.push(
          ownership.ok
            ? `these paths are outside the files ${def.function} owns; revert them: ${unowned.slice(0, 10).join(", ")}`
            : `no write is allowed (${ownership.reason}); revert: ${unowned.slice(0, 10).join(", ")}`,
        );
      }
      // A symlink inside an allowed folder could point anywhere, so stages write none.
      const raw = must(
        exec("git", ["diff", "--cached", "--raw", "-z", "HEAD"], { cwd: worktree }),
        "git diff --raw",
      );
      const links = symlinksIn(raw);
      if (links.length > 0) {
        errors.push(`symlinks are not allowed; remove: ${links.slice(0, 10).join(", ")}`);
      }
      if (bad.length > 0) {
        errors.push(
          def.writes.length === 0
            ? `${def.name} may not write files; remove: ${bad.slice(0, 10).join(", ")}`
            : `these paths are outside what ${def.name} may write; revert them: ${bad.slice(0, 10).join(", ")}`,
        );
      }
      if (def.name === "scope" && !parking) {
        if (!entries.some((e) => e.path === specPath)) {
          errors.push(`${specPath} was not written`);
        } else {
          errors.push(...specErrors(visit));
        }
      }
      if (def.name === "test") errors.push(...threadErrors());
      if (def.name === "develop") {
        for (const e of entries) if (e.status === "removed") deleted.add(e.path);
        const missing = (plan?.files ?? []).filter(
          (f) => !deps.exists(`${worktree}/${f}`) && !deleted.has(f),
        );
        if (missing.length > 0) errors.push(`planned files not written: ${missing.join(", ")}`);
      }
      if (errors.length === 0 && parking) {
        visit.outcome = "passed";
        visit.parked = true;
        parked =
          asks.kind === "questions"
            ? { stage: def.name, questions: asks.list }
            : {
                stage: def.name,
                questions: [],
                unreadable: asks.kind === "unreadable" ? asks.reason : "",
              };
        throw new Stop("needs_answers", `${def.name} asked for the engineer's answers`);
      }
      if (errors.length === 0 && parsed.ok) {
        if (def.name === "architect" && "files" in parsed.value) checkPlanLane(parsed.value.files);
        if (def.name === "scope" && task.answers) writeAnswers();
        await commit(def);
        s.summary = "approach" in parsed.value ? parsed.value.approach : parsed.value.summary;
        if ("files" in parsed.value) plan = parsed.value;
        if ((def.name === "develop" || def.name === "test") && "choices" in parsed.value) {
          choices = mergeChoices(choices, parsed.value.choices);
        }
        if (def.name === "test") for (const f of visit.files) testFiles.add(f);
        return;
      }
      visit.errors.push(...errors);
      spendRetry(def.name, errors[0] ?? "stage checks failed");
      log(`retry ${def.name}: ${errors.length} problem(s)`);
      prompt = `These checks failed after your last message. Fix them.\n\n${compressOutput(errors.map((e) => `- ${e}`).join("\n"), 40, 2000)}`;
    }
  };

  // Runs a command in the sandbox. Returns the compressed output on a failure.
  const sandboxFailure = (command: string): string | undefined => {
    const r = sandboxed(command);
    return r.status === 0 ? undefined : outputOf(r);
  };

  const finalChecks = (): string | undefined => {
    const failures: string[] = [];
    const gate = sandboxFailure("pnpm check && pnpm test");
    if (gate) failures.push(`## pnpm check && pnpm test\n${gate}`);
    for (const check of task.doneWhen) {
      const failed = sandboxFailure(check.run);
      if (failed) failures.push(`## ${check.label}\n${failed}`);
    }
    return failures.length > 0 ? compressOutput(failures.join("\n\n"), 80, 2000) : undefined;
  };

  const openPr = async () => {
    const bot = await deps.botEnv();
    try {
      const botEnv = {
        ...bot.env,
        ZD_FUNCTION: task.function,
        ZD_RUN_ID: runId,
        ZD_SPEC: specPath,
        ZD_TASK_LANE: task.lane,
        ZD_MODEL: task.model,
      };
      must(
        exec(
          "git",
          ["-c", `core.hooksPath=${paths.control}/githooks`, "push", "-q", "-u", "origin", branch],
          { cwd: worktree, env: botEnv },
        ),
        "push",
      );
      pr = createPr(deps, {
        worktree,
        env: botEnv,
        branch,
        title: `${task.function.toUpperCase()}: ${task.id}`,
        lane: task.lane,
        fn: task.function,
        body: prBody(),
      });
    } finally {
      await bot.revoke();
    }
  };

  const modelStages = () => FEATURE_FLOW.filter((d) => d.routed);
  const prBody = (): string => {
    const lines = modelStages().map(
      (d) => `${d.name}: ${oneLine(states.get(d.name)?.summary ?? "no summary")}`,
    );
    return [
      "> **TL;DR (pt-br)**",
      `> - **O que é:** ${oneLine(task.goal, 500)}`,
      "> - **Estágios:**",
      ...lines.map((l) => `>   - ${l}`),
      ...choicesTldr(choices),
      `> - **Lane:** ${task.lane}`,
      "",
      "## Goal",
      task.goal,
      "",
      "## Stages",
      ...lines.map((l) => `- ${l}`),
      "",
      "## Done when (checked by GAIA)",
      ...task.doneWhen.map((c) => `- [x] ${c.label}`),
      "",
      ...implementationSection(choices),
      `Run \`${runId}\`, spec \`${specPath}\`, flow \`feature\`, retries ${flowUsed}.`,
    ].join("\n");
  };

  // ---- F2.5: MINERVA on failure. The model reads and returns a finding; code routes it. ----

  const changedFiles = (): string | undefined => {
    const r = exec("git", ["status", "--porcelain"], { cwd: worktree });
    return r.status === 0 ? r.stdout : undefined;
  };

  // The last commits of origin/main, as data for MINERVA. Never throws.
  const recentCommits = (): string => {
    try {
      const r = exec(
        "git",
        ["log", "--first-parent", `-n${RECENT_COMMITS}`, "--format=%H %s", "origin/main"],
        { cwd: worktree },
      );
      if (r.status !== 0) return "unavailable";
      const lines = r.stdout
        .split("\n")
        .filter((l) => /^[0-9a-f]{40} /.test(l))
        .map((l) => `${l.slice(0, 41)}${oneLine(l.slice(41), 200)}`);
      if (lines.length === 0) return "unavailable";
      const kept: string[] = [];
      let size = 0;
      for (const l of lines) {
        size += l.length + 1;
        if (size > MAX_COMMITS_CHARS) break;
        kept.push(l);
      }
      return kept.join("\n");
    } catch {
      return "unavailable";
    }
  };

  // The full SHA of the commit MINERVA named, when it exists and is on origin/main.
  // Never throws; says why in the log when it drops the claim.
  const checkedCause = (named: string): string | undefined => {
    try {
      const parsed = exec("git", ["rev-parse", "--verify", "--quiet", `${named}^{commit}`], {
        cwd: worktree,
      });
      const full = parsed.stdout.trim();
      if (parsed.status !== 0 || !/^[0-9a-f]{40}$/.test(full)) {
        log(`diagnosis: causeCommit ${named} is not a commit here; ignored`);
        return undefined;
      }
      const anc = exec("git", ["merge-base", "--is-ancestor", full, "origin/main"], {
        cwd: worktree,
      });
      if (anc.status !== 0) {
        log(`diagnosis: causeCommit ${named} is not on origin/main; ignored`);
        return undefined;
      }
      return full;
    } catch {
      log(`diagnosis: causeCommit ${named} could not be checked; ignored`);
      return undefined;
    }
  };

  const diagnosisPrompt = (): string => {
    const blamed = failedGate ?? failedStage;
    const failing = blamed ? stageDef(blamed) : undefined;
    const failingPrompt =
      failing?.prompt && deps.exists(`${paths.control}/${failing.prompt}`)
        ? deps.readFile(`${paths.control}/${failing.prompt}`)
        : "(no prompt file)";
    // The newest errors and records matter most, so the oldest are dropped first.
    const errors = errorLog.join("\n");
    const lastErrors = errors.length > MAX_ERRORS_CHARS ? errors.slice(-MAX_ERRORS_CHARS) : errors;
    const kept = [...stageRecords];
    while (kept.length > 1 && kept.join("\n").length > MAX_RECORDS_CHARS) kept.shift();
    const records = kept.join("\n").slice(-MAX_RECORDS_CHARS);
    return [
      deps.readFile(`${paths.control}/${DIAGNOSE.prompt}`).trimEnd(),
      "",
      "## Task",
      `Id: ${task.id}`,
      `Goal: ${task.goal}`,
      `Effort: ${task.effort}`,
      `Lane: ${task.lane}`,
      "",
      "## Failing stage",
      `Name: ${blamed ?? "unknown"}`,
      "Prompt file:",
      failingPrompt,
      "",
      "## Last errors",
      lastErrors || "(none)",
      "",
      "## Run records",
      records || "(none)",
      "",
      "## Recent commits on main",
      recentCommits(),
    ].join("\n");
  };

  // Runs the read-only session. Returns the final message, or the reason there is none.
  const diagnosisSession = async (): Promise<{ text: string } | { reason: string }> => {
    const sessionId = randomUUID();
    const visit: Visit = {
      stage: "scope", // unused: the record below is written by hand
      tokens: noUsage(),
      turns: 0,
      files: [],
      errors: [],
      outcome: "failed",
    };
    let st = emptyStats();
    let capHit = false;
    const wallMs = deadline - deps.now().getTime();
    const before = changedFiles();
    let reason: string | undefined;
    let text = "";
    let session: { exitCode: number; stderr: string; killed: boolean } | undefined;
    try {
      session = await deps.claude({
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--model",
          modelOf(DIAGNOSE.name),
          "--max-turns",
          String(task.caps.turns),
          "--permission-mode",
          "dontAsk",
          "--setting-sources",
          "project",
          "--settings",
          `${paths.control}/${DIAGNOSE.settings}`,
          "--session-id",
          sessionId,
          diagnosisPrompt(),
        ],
        cwd: worktree,
        env: { ...env, ZD_FUNCTION: DIAGNOSE.function, ZD_STAGE: DIAGNOSE.name },
        wallMs,
        onLine: (line) => {
          st = foldEvent(st, line);
          if (runUsage.output + st.usage.output > task.caps.outputTokens) capHit = true;
          return !capHit;
        },
      });
    } catch (error) {
      reason = `the diagnosis session failed: ${oneLine(String(error), 200)}`;
    }
    runUsage = sumUsage(runUsage, st.usage);
    visit.tokens = st.usage;
    runTurns += st.turns;
    runToolCalls += st.toolCalls;
    usageSource = st.usageSource === "result" ? "result" : usageSource;
    if (session && isUsageLimit(st, session.stderr)) {
      deps.writeFile(paths.backoff, new Date(deps.now().getTime() + 60 * 60_000).toISOString());
      reason = "usage limit during the diagnosis";
    } else if (session && (capHit || session.killed || st.result?.subtype === "error_max_turns")) {
      reason = `the diagnosis hit a cap (${capHit ? "output tokens" : session.killed ? "wall time" : "turns"})`;
    } else if (session && (st.result?.isError || st.result === undefined)) {
      reason = "the diagnosis session ended with an error";
    }
    text = finalText(st);
    // The session may read, never write. Compare with the status from before it started.
    const after = changedFiles();
    if (before === undefined || after === undefined) {
      reason ??= "the worktree could not be checked after the diagnosis; the finding is discarded";
    } else if (before !== after) {
      reason = "the worktree changed during the diagnosis; the finding is discarded";
    }
    const record = {
      ...base,
      phase: "stage",
      stage: DIAGNOSE.name,
      function: DIAGNOSE.function,
      model: modelOf(DIAGNOSE.name),
      sessionId,
      tokens: visit.tokens,
      turns: st.turns,
      retries: 0,
      filesWritten: [],
      outcome: reason ? (capHit || session?.killed ? "interrupted" : "failed") : "passed",
      errors: reason ? [reason] : [],
    };
    deps.appendLog(record);
    return reason ? { reason } : { text };
  };

  const proposeFixTask = (finding: Finding): { path: string } | { reason: string } => {
    const goal = stripControl(finding.fixGoal ?? "", false)
      .trim()
      .slice(0, MAX_FIX_GOAL)
      .trim();
    if (goal === "") return { reason: "fixGoal is empty after removing control characters" };
    let id = `${task.id}-fix`.slice(0, 61);
    for (let n = 2; deps.exists(`${paths.tasks}/${id}.json`); n++) {
      if (n > MAX_FIX_SUFFIX) return { reason: "too many fix tasks already exist for this task" };
      const suffix = `-fix-${n}`;
      id = `${task.id.slice(0, 61 - suffix.length)}${suffix}`;
    }
    // Only id, goal and status come from this function; everything else is the failed task's.
    const proposal = { ...structuredClone(task), id, goal, status: "proposed" };
    const path = `${paths.tasks}/${id}.json`;
    deps.writeFile(path, `${JSON.stringify(proposal, null, 2)}\n`);
    return { path };
  };

  const writeInboxNote = (detail: string, finding: Finding | undefined, why?: string): string => {
    const lines = [
      `# ${task.id}: needs the engineer`,
      "",
      `Run: ${runId}`,
      `Task: ${task.id}`,
      `Failing stage: ${failedGate ?? failedStage ?? "unknown"}`,
      "Route: engineer",
      ...(why ? [`Routing failure: ${why}`] : []),
      `Run detail: ${detail}`,
      ...(finding
        ? [
            "",
            "## Cause",
            finding.cause,
            "",
            "## Evidence",
            ...finding.evidence.map((e) => `- ${e}`),
          ]
        : []),
    ];
    const path = `${paths.inbox}/${runId}.md`;
    deps.writeFile(path, cutBytes(stripControl(`${lines.join("\n")}\n`, true), MAX_NOTE_BYTES));
    return path;
  };

  // F4.5.2: the note for a parked run. Questions, options and the model's recommendation
  // (marked "not applied") are model text: control characters out, and the whole note capped
  // at 8 KB with a marker. The answers block comes before the spec, so a long spec is what gets cut.
  const writeParkNote = (p: Parked): string => {
    const clean = (t: string) => stripControl(t, false);
    const questions = p.questions.flatMap((q, i) => [
      `### ${i + 1}. ${clean(q.question)}`,
      "",
      `Why it matters: ${clean(q.why)}`,
      ...(q.options?.length ? ["Options:", ...q.options.map((o) => `- ${clean(o)}`)] : []),
      ...(q.recommendation ? [`Recommendation (not applied): ${clean(q.recommendation)}`] : []),
      "",
    ]);
    const block = JSON.stringify(
      p.questions.map((q) => ({ question: clean(q.question), answer: "" })),
      null,
      2,
    );
    const head = [
      `# ${task.id}: needs your answers`,
      "",
      `Run: ${runId}`,
      `Task: ${task.id}`,
      `Asked by: ${p.stage}`,
      "Nothing was pushed, and the worktree and branch were removed.",
      "",
      ...(p.unreadable !== undefined
        ? [
            "## No questions could be read",
            `The question list of the ${p.stage} stage was missing or malformed: ${clean(p.unreadable) || "unreadable"}.`,
            "There is nothing to answer. Queue the task again with a newer queueEntry, or fix the prompt.",
            "",
          ]
        : [
            "## Questions",
            "",
            ...questions,
            "## How to answer",
            `Add the answers to \`${paths.tasks}/${task.id}.json\` as the \`answers\` list (keep the earlier answers there), write each answer, then set a newer \`queueEntry\` or run \`pnpm gaia run ${task.id}\`.`,
            "",
            "```json",
            `"answers": ${block}`,
            "```",
            "",
          ]),
    ].join("\n");
    const mark = "\n(cut: the note is limited to 8 KB)\n";
    const bytes = (t: string) => Buffer.byteLength(t, "utf8");
    const fit = (t: string, max: number) =>
      bytes(t) <= max ? t : `${cutBytes(t, Math.max(0, max - bytes(mark)))}${mark}`;
    const spec = deps.exists(`${worktree}/${specPath}`)
      ? stripControl(deps.readFile(`${worktree}/${specPath}`), true)
      : "(the stage wrote no spec)";
    const headText = stripControl(head, true);
    const room = MAX_NOTE_BYTES - bytes(headText) - bytes("\n## Spec as the stage left it\n\n");
    const note =
      room < 200
        ? fit(headText, MAX_NOTE_BYTES)
        : `${headText}\n## Spec as the stage left it\n\n${fit(`${spec}\n`, room)}`;
    const path = `${paths.inbox}/${runId}.md`;
    deps.writeFile(path, fit(note, MAX_NOTE_BYTES));
    return path;
  };

  // Removes the worktree and its branch, so the next `worktree add -b` of this task works.
  // The branch was made by this run and was never pushed. Never throws.
  const removeParked = (): string | undefined => {
    const rm = exec("git", ["worktree", "remove", "--force", worktree], { cwd: paths.repo });
    if (rm.status !== 0) return `the worktree could not be removed: ${oneLine(rm.stderr, 200)}`;
    if (dryRun) return undefined;
    const br = exec("git", ["branch", "-D", branch], { cwd: paths.repo });
    return br.status === 0
      ? undefined
      : `the branch could not be removed: ${oneLine(br.stderr, 200)}`;
  };

  // Never throws: a diagnosis that breaks leaves the outcome as it was.
  const diagnose = async (detail: string): Promise<Diagnosis> => {
    let finding: Finding | undefined;
    let why: string | undefined;
    let causeCommit: string | undefined;
    try {
      if (deadline - deps.now().getTime() <= 0 || runUsage.output >= task.caps.outputTokens) {
        why = "the run's budget was spent before the diagnosis";
      } else {
        const got = await diagnosisSession();
        if ("reason" in got) {
          why = got.reason;
        } else {
          const parsed = parseFinding(got.text);
          if (parsed.ok) finding = parsed.value;
          else why = `the finding is invalid: ${parsed.errors.join("; ")}`;
        }
      }
      if (finding?.causeCommit !== undefined) causeCommit = checkedCause(finding.causeCommit);
      const cause = causeCommit ? { causeCommit } : {};
      if (finding?.route === "fix_task") {
        const proposed = proposeFixTask(finding);
        if ("path" in proposed) {
          log(`diagnosis: fix task proposed at ${proposed.path}`);
          return { route: "fix_task", cause: cap(finding.cause), output: proposed.path, ...cause };
        }
        why = proposed.reason;
      }
      if (finding?.route === "drop") {
        log("diagnosis: drop; the worktree is kept");
        return { route: "drop", cause: cap(finding.cause), output: null, ...cause };
      }
      // `engineer`, or a finding that could not be used: a note for the engineer.
      const output = writeInboxNote(detail, finding, why);
      log(`diagnosis: note for the engineer at ${output}`);
      return {
        route: "engineer",
        cause: finding ? cap(finding.cause) : null,
        output,
        ...(why ? { reason: why } : {}),
        ...cause,
      };
    } catch (error) {
      return {
        route: "engineer",
        cause: null,
        output: null,
        reason: `the diagnosis broke: ${oneLine(String(error), 200)}`,
      };
    }
  };
  const cap = (cause: string) => oneLine(cause, MAX_CAUSE_LOG);

  try {
    const until = backoffUntil(paths, deps);
    if (until) {
      outcome = "usage_limit";
      detail = `backing off until ${until.toISOString()}`;
      log(detail);
      return outcome;
    }
    if (dryRun) {
      if (kind !== "eval") throw new Error("a dry run needs kind eval");
      if (!FULL_SHA.test(options.baseRef ?? "")) {
        throw new Error("a dry run needs baseRef, a full commit sha");
      }
    } else if (kind !== undefined || options.baseRef !== undefined) {
      throw new Error("kind and baseRef are only for a dry run");
    }
    // A dry run keeps the control copy it was given (the eval candidate) as it is.
    controlSha = dryRun
      ? must(exec("git", ["rev-parse", "HEAD"], { cwd: paths.control }), "rev-parse").trim()
      : refreshControl(paths, deps);
    // Routing comes from the control copy: a missing or invalid file stops the run here.
    routing = loadRouting(paths.control, deps);
    deps.appendLog({
      ...base,
      phase: "started",
      flow: task.flow,
      startedAt: started.toISOString(),
      controlSha,
    });
    const moved = createWorktree(
      paths,
      deps,
      branch,
      worktree,
      dryRun ? options.baseRef : undefined,
    );
    if (moved) log(`an earlier run's branch ${branch} was renamed to ${moved}`);

    let stage: StageName | "done" = "scope";
    while (stage !== "done") {
      const def = stageDef(stage);
      const s = state(def.name);
      const visit: Visit = {
        stage: def.name,
        tokens: noUsage(),
        turns: 0,
        files: [],
        errors: [],
        outcome: "failed",
      };
      let result: StageResult = "pass";
      let failure = "";
      failedGate = undefined; // a gate failure from an earlier visit is not this one's
      try {
        if (def.name === "check") {
          failure = sandboxFailure("pnpm check") ?? "";
          if (failure) result = "fail";
        } else if (def.name === "pr") {
          if (!dryRun) await openPr();
        } else {
          await modelStage(def, visit);
          if (def.name === "test") {
            const r = sandboxed("pnpm test");
            if (r.status !== 0) {
              failure = outputOf(r);
              result = isLoadFailure(failure, testFiles) ? "load_fail" : "fail";
            }
          } else if (def.name === "document") {
            failure = finalChecks() ?? "";
            if (failure) result = "fail";
          }
        }
        if (failure) visit.errors.push(failure);
        visit.outcome = result === "pass" ? "passed" : "failed";
        if (result !== "pass") failedGate = def.name;
      } finally {
        const errors = visit.errors.map((e) => compressOutput(e, 40, 2000));
        for (const e of errors) errorLog.push(`[${def.name}] ${e}`);
        const record = {
          ...base,
          phase: "stage",
          stage: def.name,
          function: def.function,
          model: def.routed ? modelOf(def.name) : null,
          sessionId: s.session ?? null,
          tokens: visit.tokens,
          turns: visit.turns,
          retries: s.retries,
          filesWritten: visit.files,
          outcome: visit.outcome,
          ...(visit.parked ? { parked: true } : {}),
          ...(visit.notes?.length ? { notes: visit.notes } : {}),
          ...(result !== "pass"
            ? { failedGate: def.name, retryStage: nextStage(def.name, result) }
            : {}),
          errors,
        };
        stageRecords.push(JSON.stringify(record));
        deps.appendLog(record);
      }
      const next = nextStage(def.name, result);
      if (result !== "pass" && next !== "done") {
        spendRetry(next, failure);
        const label = def.name === "document" ? "The final checks" : `The ${def.name} stage checks`;
        pending.set(
          next,
          `${label} failed. Fix only what they report.\n\n${compressOutput(failure, 80, 2000)}`,
        );
        log(`${def.name} failed; back to ${next}`);
      }
      stage = next;
    }
    outcome = dryRun ? "passed" : "pr_opened";
    if (!dryRun) {
      // A yellow PR is reviewed in the same run, within what is left of the caps. A failure
      // here never changes the outcome.
      const got = await reviewOwnPr(deps, paths, {
        worktree,
        prUrl: pr,
        maxOutputTokens: task.caps.outputTokens - runUsage.output,
        maxWallMs: deadline - deps.now().getTime(),
      });
      if (got) {
        runUsage = { ...runUsage, output: runUsage.output + got.outputTokens };
        reviewNote = got.note;
      }
    }
    return outcome;
  } catch (error) {
    if (error instanceof Stop) {
      outcome = error.outcome;
      detail = error.message;
    } else {
      outcome = "error";
      detail = error instanceof Error ? error.message : String(error);
    }
    // F2.5: only a stage that ran out of retries is diagnosed, once, before the final record.
    // A dry run is not diagnosed: MINERVA would write inbox notes and fix tasks for a scratch run.
    if (outcome === "stage_failed" && !dryRun) diagnosis = await diagnose(detail ?? "");
    // A question is not a failure: no MINERVA. A dry run (an eval) writes no note.
    if (outcome === "needs_answers" && parked && !dryRun) {
      try {
        noteAt = writeParkNote(parked);
        log(`note for the engineer at ${noteAt}`);
      } catch (e) {
        detail = `${detail}; the note could not be written: ${oneLine(String(e), 200)}`;
      }
    }
    return outcome;
  } finally {
    // A parked run leaves nothing behind: the next attempt makes its own worktree and branch.
    if (outcome === "needs_answers") {
      cleanupProblem = removeParked();
      if (cleanupProblem) log(`needs_answers: ${cleanupProblem}`);
    }
    deps.appendLog({
      ...base,
      phase: "final",
      flow: task.flow,
      startedAt: started.toISOString(),
      controlSha,
      tokens: { ...runUsage, source: usageSource },
      toolCalls: runToolCalls,
      turns: runTurns,
      durationMs: deps.now().getTime() - started.getTime(),
      retries: flowUsed,
      stages: modelStages()
        .filter((d) => states.has(d.name))
        .map((d) => ({
          stage: d.name,
          function: d.function,
          model: modelOf(d.name),
          sessionId: states.get(d.name)?.session,
          retries: states.get(d.name)?.retries ?? 0,
          summary: states.get(d.name)?.summary,
        })),
      choices: {
        implementation: choices.filter((c) => c.kind === "implementation").length,
        behaviour: choices.filter((c) => c.kind === "behaviour").length,
      },
      hookDenials: readDenials(paths, deps, runId),
      outcome,
      detail,
      ...(failedGate ? { failedGate } : {}),
      ...(failedStage ? { failedStage } : {}),
      ...(diagnosis ? { diagnosis } : {}),
      ...(reviewNote ? { review: reviewNote } : {}),
      ...(parked
        ? {
            questions: parked.questions.length,
            questionStage: parked.stage,
            questionTexts: parked.questions.slice(0, 10).map((q) => oneLine(q.question, 300)),
            ...(parked.unreadable === undefined
              ? {}
              : { questionsUnreadable: oneLine(parked.unreadable, 200) }),
            ...(noteAt ? { note: noteAt } : {}),
            ...(cleanupProblem ? { cleanupProblem } : {}),
          }
        : {}),
      pr,
      worktree,
    });
    // Eval worktrees are scratch: removed on pass and on fail.
    if (outcome === "pr_opened" || dryRun) {
      exec("git", ["worktree", "remove", "--force", worktree], { cwd: paths.repo });
    }
    log(`${outcome}${detail ? `: ${detail}` : ""}${pr ? ` ${pr}` : ""}`);
  }
}

// Paths whose new mode is a symlink (120000) in `git diff --raw -z` output.
export function symlinksIn(raw: string): string[] {
  const parts = raw.split("\0").filter((p) => p !== "");
  const links: string[] = [];
  for (let i = 0; i < parts.length; ) {
    const meta = parts[i++] ?? "";
    const fields = meta.replace(/^:/, "").split(" ");
    const newMode = fields[1];
    const status = fields[4] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) i++; // skip the old path
    const path = parts[i++];
    if (newMode === "120000" && path) links.push(path);
  }
  return links;
}
