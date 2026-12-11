// F3.3 eval suite: `node src/gaia/main.ts eval run [--pr <n> | --suite flow|review|all] [--update-baseline]`.
// F4.5.4 adds the review suite (src/gaia/review-eval.ts); `--pr` picks the suites from the
// paths the PR changes.
//
// What comes from where (this is the gate's integrity):
// - The runner code, `evals/` and `evals/baseline.json` always come from `origin/main`.
//   The evals are read with `git show origin/main:...`, never from a working copy.
// - With `--pr n`, only PROMPT_PATHS come from the PR head, copied over a scratch
//   worktree of `origin/main` made with hooks off. That worktree is the control copy
//   of every eval run.
// - Evals run as dry runs of the flow: no push, no PR, no token.
// - The `eval` status goes on the head SHA that was evaluated, as the bot.
//
// Every outside effect goes through `EvalDeps`, so tests run it with fakes.

import { parsePolicy, touchesEvalGate } from "../policy/policy.ts";
import type { GithubClient } from "../sobeck/github.ts";
import type { FlowOptions } from "./flow-run.ts";
import {
  describeReviewSuite,
  REVIEW_BASELINE_FILE,
  type ReviewComparison,
  type ReviewSuiteRun,
  renderReviewReport,
  reviewBaselineOf,
  reviewBaselinePrBody,
  routingChange,
  runReviewSuite,
  type Suites,
  selectSuites,
} from "./review-eval.ts";
import { ROUTING_FILE } from "./routing.ts";
import { type Deps, must, type Outcome, type Paths } from "./run.ts";
import { type Task, validateTask } from "./task.ts";

// The only paths taken from a PR head.
export const PR_PATHS = ["prompts", "src/gaia/flow.ts", "src/gaia/schemas.ts"] as const;
// The part of PR_PATHS that the in-process runner does not run (see `runSuite`).
const UNEXERCISED = ["src/gaia/flow.ts", "src/gaia/schemas.ts"] as const;

export const EVAL_CONTEXT = "eval";
export const BASELINE_FILE = "evals/baseline.json";
export const EVAL_SPEC = "docs/architecture/slice-3.md";
export const REVIEW_EVAL_SPEC = "docs/architecture/slice-4.5.md";
export const BASELINE_MODEL = "claude-none"; // the commit-msg hook accepts only claude-* values
export const MAX_RETRY_GROWTH = 1;
export const MAX_TOKEN_GROWTH = 0.5;

const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_DESCRIPTION = 140; // GitHub's limit for a status description

export type EvalTask = { task: Task; pin: string };
export type Measure = { passed: boolean; retries: number; outputTokens: number };
export type Baseline = { version: 1; evals: Record<string, Measure> };
export type EvalResult = Measure & { id: string; outcome: string };
// `no-result`: the run stopped on the usage limit, so it measured the quota and not the
// prompts. It is not a regression, and it is not a pass either: the suite still fails.
export type Verdict = "ok" | "regression" | "no-baseline" | "no-result";
export type Comparison = { id: string; verdict: Verdict; reasons: string[]; result: EvalResult };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// One file of `evals/`: a flow task plus `pin`, the commit the eval starts from.
export function parseEvalTask(
  text: string,
): { ok: true; value: EvalTask } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `not JSON: ${String(error)}` };
  }
  if (!isRecord(data)) return { ok: false, error: "not an object" };
  const { pin, ...rest } = data;
  if (typeof pin !== "string" || !FULL_SHA.test(pin)) {
    return { ok: false, error: "pin: a full 40-character commit sha" };
  }
  const checked = validateTask(rest);
  if (!checked.ok) return { ok: false, error: checked.errors.join("; ") };
  if (checked.task.flow !== "feature") return { ok: false, error: 'flow: "feature" is required' };
  return { ok: true, value: { task: checked.task, pin } };
}

export function parseBaseline(
  text: string,
): { ok: true; value: Baseline } | { ok: false; error: string } {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data) || data.version !== 1 || !isRecord(data.evals)) {
      return { ok: false, error: 'expected { "version": 1, "evals": { ... } }' };
    }
    const evals: Record<string, Measure> = {};
    for (const [id, m] of Object.entries(data.evals)) {
      if (
        !isRecord(m) ||
        typeof m.passed !== "boolean" ||
        !Number.isInteger(m.retries) ||
        (m.retries as number) < 0 ||
        typeof m.outputTokens !== "number" ||
        !(m.outputTokens >= 0)
      ) {
        return { ok: false, error: `entry "${id}": passed, retries and outputTokens are required` };
      }
      evals[id] = {
        passed: m.passed,
        retries: m.retries as number,
        outputTokens: m.outputTokens,
      };
    }
    return { ok: true, value: { version: 1, evals } };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

// Compares one result with its baseline entry. No entry fails closed as `no-baseline`. A run
// that stopped on the usage limit is `no-result`, with or without an entry.
export function compareEval(base: Measure | undefined, result: EvalResult): Comparison {
  const make = (verdict: Verdict, reasons: string[]): Comparison => ({
    id: result.id,
    verdict,
    reasons,
    result,
  });
  if (result.outcome === "usage_limit") {
    return make("no-result", ["stopped on the usage limit; run it again after the back-off"]);
  }
  if (base === undefined) return make("no-baseline", ["no baseline entry"]);
  const reasons: string[] = [];
  if (base.passed && !result.passed) reasons.push("passed in the baseline, fails now");
  if (result.retries > base.retries + MAX_RETRY_GROWTH) {
    reasons.push(
      `retries ${base.retries} -> ${result.retries} (more than ${MAX_RETRY_GROWTH} more)`,
    );
  }
  if (result.outputTokens > base.outputTokens * (1 + MAX_TOKEN_GROWTH)) {
    reasons.push(
      `output tokens ${base.outputTokens} -> ${result.outputTokens} (more than ${MAX_TOKEN_GROWTH * 100}% more)`,
    );
  }
  return make(reasons.length > 0 ? "regression" : "ok", reasons);
}

// The status of the whole suite: success only when every eval is `ok`. A regression, a
// `no-baseline` and a `no-result` all fail it.
export function suiteState(comparisons: readonly Comparison[]): "success" | "failure" {
  return comparisons.length > 0 && comparisons.every((c) => c.verdict === "ok")
    ? "success"
    : "failure";
}

export function describe(comparisons: readonly Comparison[], note = ""): string {
  const count = (v: Verdict) => comparisons.filter((c) => c.verdict === v).length;
  const text =
    count("ok") === comparisons.length && comparisons.length > 0
      ? `eval: ${comparisons.length} of ${comparisons.length} ok, no regression${note}`
      : `eval: ${count("regression")} regression, ${count("no-baseline")} no-baseline, ${
          count("no-result") > 0 ? `${count("no-result")} no-result (usage limit), ` : ""
        }${count("ok")} ok${note}`;
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text;
}

export type EvalDeps = {
  flow: Deps; // exec, claude, files, log and now, for the flow
  runFlow: (task: Task, paths: Paths, deps: Deps, options: FlowOptions) => Promise<Outcome>;
  // The bot's GitHub client and git environment, with a token that `revoke` removes.
  github: () => Promise<{
    client: GithubClient;
    env: NodeJS.ProcessEnv;
    revoke: () => Promise<void>;
  }>;
  mkTmp: () => string;
  rmTmp: (path: string) => void;
  reportsDir: string;
  // The base of the review sessions' environment (scrubbed before use). Defaults to process.env.
  env?: NodeJS.ProcessEnv;
};

export type SuiteName = "flow" | "review" | "all";
export type EvalOptions = {
  repo: string;
  pr?: number;
  updateBaseline: boolean;
  suite?: SuiteName; // without --pr; default "flow"
};

export type EvalOutcome = {
  head?: string;
  comparisons: Comparison[];
  suites?: Suites;
  reviewComparisons?: ReviewComparison[];
  state: "success" | "failure";
  statusPosted: boolean;
  baselinePr?: string;
  report?: string;
  errors: string[];
};

const dateOf = (deps: EvalDeps) => deps.flow.now().toISOString().slice(0, 10);

// Reads `evals/*.json` (but the baseline) and the baseline, both from origin/main.
function readSuite(deps: EvalDeps, repoRoot: string): { evals: EvalTask[]; baseline: Baseline } {
  const { exec } = deps.flow;
  const listing = must(
    exec("git", ["ls-tree", "--name-only", "origin/main", "evals/"], { cwd: repoRoot }),
    "git ls-tree",
  );
  const names = listing
    .split("\n")
    .filter((p) => /^evals\/[^/]+\.json$/.test(p) && p !== BASELINE_FILE)
    .sort();
  if (names.length === 0) throw new Error("origin/main has no evals");
  const evals: EvalTask[] = [];
  for (const name of names) {
    const text = must(
      exec("git", ["show", `origin/main:${name}`], { cwd: repoRoot }),
      `git show ${name}`,
    );
    const parsed = parseEvalTask(text);
    if (!parsed.ok) throw new Error(`${name}: ${parsed.error}`);
    if (evals.some((e) => e.task.id === parsed.value.task.id)) {
      throw new Error(`${name}: duplicate eval id ${parsed.value.task.id}`);
    }
    evals.push(parsed.value);
  }
  const baseText = must(
    exec("git", ["show", `origin/main:${BASELINE_FILE}`], { cwd: repoRoot }),
    `git show ${BASELINE_FILE}`,
  );
  const baseline = parseBaseline(baseText);
  if (!baseline.ok) throw new Error(`${BASELINE_FILE}: ${baseline.error}`);
  return { evals, baseline: baseline.value };
}

// The head SHA of the PR, from the API, with the objects fetched and checked against it.
async function fetchPrHead(
  deps: EvalDeps,
  repo: string,
  repoRoot: string,
  pr: number,
): Promise<string> {
  const gh = await deps.github();
  let head: string;
  try {
    const pull = await gh.client.rest<{ state?: string; head?: { sha?: string } }>(
      "GET",
      `/repos/${repo}/pulls/${pr}`,
    );
    head = String(pull?.head?.sha ?? "");
    if (pull?.state !== "open") throw new Error(`PR #${pr} is not open`);
  } finally {
    await gh.revoke();
  }
  if (!FULL_SHA.test(head)) throw new Error(`PR #${pr} has no usable head sha`);
  const { exec } = deps.flow;
  must(
    exec("git", ["fetch", "-q", "origin", `pull/${pr}/head`], { cwd: repoRoot }),
    "git fetch pr",
  );
  const fetched = must(
    exec("git", ["rev-parse", "FETCH_HEAD"], { cwd: repoRoot }),
    "rev-parse",
  ).trim();
  // The head moved between the API and the fetch: evaluate nothing, so the status can
  // never describe a commit that was not run.
  if (fetched !== head) throw new Error(`PR #${pr} moved while it was read; run again`);
  return head;
}

// A scratch worktree of origin/main with hooks off; with `sha`, the PR's PR_PATHS on top.
function buildCandidate(deps: EvalDeps, repoRoot: string, dir: string, sha?: string): void {
  const { exec } = deps.flow;
  const off = ["-c", "core.hooksPath=/dev/null"];
  must(
    exec("git", [...off, "worktree", "add", "-q", "--detach", dir, "origin/main"], {
      cwd: repoRoot,
    }),
    "candidate worktree",
  );
  if (sha === undefined) return;
  // Files the PR deleted must go too, so each path is cleared before it is copied.
  must(
    exec("git", [...off, "rm", "-r", "-q", "-f", "--ignore-unmatch", "--", ...PR_PATHS], {
      cwd: dir,
    }),
    "candidate clear",
  );
  must(
    exec("git", [...off, "checkout", sha, "--", ...PR_PATHS], { cwd: dir }),
    "candidate checkout",
  );
}

async function runOne(
  deps: EvalDeps,
  paths: Paths,
  candidate: string,
  entry: EvalTask,
): Promise<EvalResult> {
  const records: Record<string, unknown>[] = [];
  const flowDeps: Deps = {
    ...deps.flow,
    appendLog: (record) => {
      records.push(record as Record<string, unknown>);
      deps.flow.appendLog(record);
    },
    // A dry run mints no token; if the flow ever asks, the run fails.
    botEnv: async () => {
      throw new Error("an eval run may not mint a bot token");
    },
  };
  let outcome = "error";
  try {
    outcome = await deps.runFlow(entry.task, { ...paths, control: candidate }, flowDeps, {
      dryRun: true,
      baseRef: entry.pin,
      kind: "eval",
    });
  } catch (error) {
    deps.flow.log(
      `eval ${entry.task.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const final = records.find((r) => r.phase === "final");
  const tokens = isRecord(final?.tokens) ? final.tokens : {};
  return {
    id: entry.task.id,
    outcome,
    // Only a real pass counts, and only when the run left a final record to measure.
    passed: outcome === "passed" && final !== undefined,
    retries: Number.isInteger(final?.retries) ? (final?.retries as number) : 0,
    outputTokens: typeof tokens.output === "number" ? tokens.output : 0,
  };
}

export function renderReport(
  date: string,
  subject: string,
  comparisons: readonly Comparison[],
  state: string,
  notes: string[],
): string {
  return [
    `# Eval report ${date}`,
    "",
    `Subject: ${subject}`,
    `Status: ${state}`,
    ...notes.map((n) => `Note: ${n}`),
    "",
    "| Eval | Result | Verdict | Retries | Output tokens | Why |",
    "| --- | --- | --- | --- | --- | --- |",
    ...comparisons.map(
      (c) =>
        `| ${c.id} | ${c.result.passed ? "pass" : `fail (${c.result.outcome})`} | ${c.verdict} | ${c.result.retries} | ${c.result.outputTokens} | ${c.reasons.join("; ") || "-"} |`,
    ),
    "",
  ].join("\n");
}

export function baselineOf(results: readonly EvalResult[]): Baseline {
  return {
    version: 1,
    evals: Object.fromEntries(
      results.map((r) => [
        r.id,
        { passed: r.passed, retries: r.retries, outputTokens: r.outputTokens },
      ]),
    ),
  };
}

export function baselinePrBody(date: string, results: readonly EvalResult[], head: string): string {
  const passed = results.filter((r) => r.passed).length;
  return [
    "> **TL;DR (pt-br)**",
    `> - **O que é:** nova baseline do eval suite, rodada contra a main (${head.slice(0, 7)}) em ${date}.`,
    `> - **Resultado:** ${passed} de ${results.length} evals passaram.`,
    "> - **Decisão:** só o engenheiro aprova; a baseline vale apenas depois do merge.",
    "",
    "## Baseline",
    "",
    "| Eval | Pass | Retries | Output tokens |",
    "| --- | --- | --- | --- |",
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.passed ? "yes" : `no (${r.outcome})`} | ${r.retries} | ${r.outputTokens} |`,
    ),
    "",
    `Generated by \`node src/gaia/main.ts eval run --update-baseline\` from ${EVAL_SPEC}.`,
  ].join("\n");
}

type BaselineTarget = {
  file: string; // the file the PR replaces
  content: string;
  slug: string; // branch and run id: zd/artemis/<slug>-<date>
  spec: string; // Zd-Spec
  commit: string; // commit subject
  title: string; // PR title
  body: string;
};

// A red PR as artemis that replaces one baseline file. Never writes main directly.
async function openBaselinePr(
  deps: EvalDeps,
  repoRoot: string,
  hooksDir: string,
  target: BaselineTarget,
): Promise<string> {
  const { exec } = deps.flow;
  const date = dateOf(deps);
  const branch = `zd/artemis/${target.slug}-${date}`;
  const tmp = deps.mkTmp();
  const worktree = `${tmp}/wt`;
  const gh = await deps.github();
  let added = false;
  try {
    must(
      exec("git", ["fetch", "-q", "origin", "main"], { cwd: repoRoot, env: gh.env }),
      "git fetch",
    );
    must(
      exec("git", ["worktree", "add", "-q", "-b", branch, worktree, "origin/main"], {
        cwd: repoRoot,
      }),
      "git worktree add",
    );
    added = true;
    deps.flow.writeFile(`${worktree}/${target.file}`, target.content);
    must(exec("git", ["add", target.file], { cwd: worktree }), "git add");
    const env = {
      ...gh.env,
      ZD_FUNCTION: "artemis",
      ZD_RUN_ID: `${target.slug}-${date}`,
      ZD_SPEC: target.spec,
      ZD_TASK_LANE: "red",
      ZD_MODEL: BASELINE_MODEL,
    };
    const hooks = `core.hooksPath=${hooksDir}/githooks`;
    must(
      exec("git", ["-c", hooks, "commit", "-q", "-m", target.commit], {
        cwd: worktree,
        env,
      }),
      "git commit",
    );
    must(
      exec("git", ["-c", hooks, "push", "-q", "-u", "origin", branch], { cwd: worktree, env }),
      "git push",
    );
    const url = must(
      exec(
        "gh",
        [
          "pr",
          "create",
          "--base",
          "main",
          "--head",
          branch,
          "--title",
          target.title,
          "--label",
          "lane:red",
          "--label",
          "zd:artemis",
          "--body",
          target.body,
        ],
        { cwd: worktree, env },
      ),
      "gh pr create",
    )
      .trim()
      .split("\n")
      .pop();
    return url ?? "";
  } finally {
    await gh.revoke();
    if (added) exec("git", ["worktree", "remove", "--force", worktree], { cwd: repoRoot });
    exec("git", ["branch", "-D", branch], { cwd: repoRoot });
    deps.rmTmp(tmp);
  }
}

// The suites a PR needs, from the paths it changes against origin/main (F4.5.4). A path that
// cannot be read fails closed through `touchesEvalGate` and `routingChange`.
function selectPrSuites(deps: EvalDeps, repoRoot: string, head: string): Suites {
  const { exec } = deps.flow;
  const changed = must(
    exec("git", ["diff", "--name-only", "--no-renames", "-z", `origin/main...${head}`], {
      cwd: repoRoot,
    }),
    "git diff changed paths",
  )
    .split("\0")
    .filter((p) => p !== "");
  const show = (ref: string, path: string) => {
    const r = exec("git", ["show", `${ref}:${path}`], { cwd: repoRoot });
    return r.status === 0 ? r.stdout : undefined;
  };
  const routing = changed.includes(ROUTING_FILE)
    ? routingChange(show("origin/main", ROUTING_FILE), show(head, ROUTING_FILE))
    : { review: false, other: false };
  return selectSuites(changed, routing, (paths) =>
    touchesEvalGate(parsePolicy(show("origin/main", "policy/risk.json") ?? ""), paths),
  );
}

const clip140 = (text: string) =>
  text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text;

async function postStatus(
  deps: EvalDeps,
  repo: string,
  sha: string,
  state: "success" | "failure",
  description: string,
): Promise<void> {
  const gh = await deps.github();
  try {
    await gh.client.rest("POST", `/repos/${repo}/statuses/${sha}`, {
      state,
      context: EVAL_CONTEXT,
      description: description.slice(0, MAX_DESCRIPTION),
    });
  } finally {
    await gh.revoke();
  }
}

export async function runEval(
  options: EvalOptions,
  paths: Paths,
  deps: EvalDeps,
): Promise<EvalOutcome> {
  const { exec } = deps.flow;
  const out: EvalOutcome = { comparisons: [], state: "failure", statusPosted: false, errors: [] };
  if (options.pr !== undefined && options.updateBaseline) {
    out.errors.push(
      "--pr and --update-baseline do not go together: a baseline is made from main only",
    );
    return out;
  }
  if (options.pr !== undefined && !(Number.isInteger(options.pr) && options.pr > 0)) {
    out.errors.push("--pr needs a PR number");
    return out;
  }
  const suite = options.suite ?? "flow";
  if (!["flow", "review", "all"].includes(suite)) {
    out.errors.push("--suite is flow, review or all");
    return out;
  }
  if (options.pr !== undefined && options.suite !== undefined) {
    out.errors.push("--pr and --suite do not go together: a PR picks its suites from its paths");
    return out;
  }
  if (options.updateBaseline && suite === "all") {
    out.errors.push("--update-baseline needs one suite: --suite flow or --suite review");
    return out;
  }
  let suites: Suites = {
    flow: suite === "flow" || suite === "all",
    review: suite === "review" || suite === "all",
  };
  const tmp = deps.mkTmp();
  const candidate = `${tmp}/candidate`;
  let built = false;
  try {
    try {
      must(exec("git", ["fetch", "-q", "origin"], { cwd: paths.repo }), "git fetch");
      if (options.pr !== undefined) {
        out.head = await fetchPrHead(deps, options.repo, paths.repo, options.pr);
        suites = selectPrSuites(deps, paths.repo, out.head);
      }
      out.suites = suites;
      const mainSha = must(
        exec("git", ["rev-parse", "origin/main"], { cwd: paths.repo }),
        "rev-parse",
      ).trim();
      buildCandidate(deps, paths.repo, candidate, out.head);
      built = true;

      const results: EvalResult[] = [];
      let note = "";
      if (suites.flow) {
        const { evals, baseline } = readSuite(deps, paths.repo);
        for (const entry of evals) {
          deps.flow.log(`eval ${entry.task.id}: start (pin ${entry.pin.slice(0, 7)})`);
          results.push(await runOne(deps, paths, candidate, entry));
        }
        out.comparisons = results.map((r) => compareEval(baseline.evals[r.id], r));
        // A run against main leaves one structured record, so the metrics report can bisect a
        // regression to the PRs since the baseline. It has no `final` phase, so `toFinal`, the
        // queue and `summarize` all skip it.
        if (out.head === undefined) {
          const baselineSha = exec(
            "git",
            ["log", "-1", "--format=%H", "origin/main", "--", BASELINE_FILE],
            {
              cwd: paths.repo,
            },
          );
          deps.flow.appendLog({
            kind: "eval",
            phase: "suite",
            subject: "main",
            sha: mainSha,
            baselineSha:
              baselineSha.status === 0 && baselineSha.stdout.trim() !== ""
                ? baselineSha.stdout.trim()
                : undefined,
            at: deps.flow.now().toISOString(),
            comparisons: out.comparisons.map((c) => ({ id: c.id, verdict: c.verdict })),
          });
        }
        // The in-process runner uses main's flow-run, flow and schemas. Only the prompts
        // (and the other control files) of the candidate take effect, and the status says so.
        if (out.head !== undefined) {
          const changed = must(
            exec("git", ["diff", "--name-only", "origin/main", out.head, "--", ...UNEXERCISED], {
              cwd: paths.repo,
            }),
            "git diff",
          ).trim();
          if (changed !== "") note = "; flow.ts/schemas.ts changes not exercised";
        }
      }
      let review: ReviewSuiteRun | undefined;
      if (suites.review) {
        review = await runReviewSuite(
          { flow: deps.flow, env: deps.env ?? process.env, mkTmp: deps.mkTmp, rmTmp: deps.rmTmp },
          paths,
          candidate,
          { reruns: !options.updateBaseline },
        );
        out.reviewComparisons = review.comparisons;
        if (out.head === undefined) {
          deps.flow.appendLog({
            kind: "eval",
            phase: "review-suite",
            subject: "main",
            sha: mainSha,
            at: deps.flow.now().toISOString(),
            reruns: review.reruns,
            comparisons: review.comparisons.map((c) => ({
              reviewer: c.reviewer,
              verdict: c.verdict,
            })),
          });
        }
      }
      const flowState = suites.flow ? suiteState(out.comparisons) : "success";
      const reviewState = review === undefined ? "success" : review.state;
      out.state = flowState === "success" && reviewState === "success" ? "success" : "failure";

      const subject = out.head ? `PR #${options.pr} @ ${out.head}` : `main @ ${mainSha}`;
      const date = dateOf(deps);
      const file = `${deps.reportsDir}/eval-${date}.md`;
      const notes = note === "" ? [] : [note.slice(2)];
      const flowReport = suites.flow
        ? renderReport(date, subject, out.comparisons, out.state, notes)
        : [`# Eval report ${date}`, "", `Subject: ${subject}`, `Status: ${out.state}`, ""].join(
            "\n",
          );
      deps.flow.writeFile(
        file,
        review === undefined ? flowReport : `${flowReport}\n${renderReviewReport(review)}`,
      );
      out.report = file;

      if (out.head !== undefined && options.pr !== undefined) {
        const parts = [
          ...(suites.flow ? [describe(out.comparisons, note)] : []),
          ...(review ? [describeReviewSuite(review.comparisons)] : []),
        ];
        await postStatus(deps, options.repo, out.head, out.state, clip140(parts.join(" | ")));
        out.statusPosted = true;
      }
      if (options.updateBaseline && review !== undefined) {
        const date2 = dateOf(deps);
        out.baselinePr = await openBaselinePr(deps, paths.repo, candidate, {
          file: REVIEW_BASELINE_FILE,
          content: `${JSON.stringify(reviewBaselineOf(review.counts, review.scores), null, 2)}\n`,
          slug: "review-eval-baseline",
          spec: REVIEW_EVAL_SPEC,
          commit: `test(evals): review baseline of ${date2}`,
          title: `ARTEMIS: review eval baseline ${date2}`,
          body: reviewBaselinePrBody(date2, review, mainSha),
        });
      } else if (options.updateBaseline) {
        out.baselinePr = await openBaselinePr(deps, paths.repo, candidate, {
          file: BASELINE_FILE,
          content: `${JSON.stringify(baselineOf(results), null, 2)}\n`,
          slug: "eval-baseline",
          spec: EVAL_SPEC,
          commit: `test(evals): baseline of ${dateOf(deps)}`,
          title: `ARTEMIS: eval baseline ${dateOf(deps)}`,
          body: baselinePrBody(dateOf(deps), results, mainSha),
        });
      }
    } catch (error) {
      out.errors.push(error instanceof Error ? error.message : String(error));
      out.state = "failure";
      // Fail closed on the PR: an old success on this head must not stand for a run that broke.
      if (out.head !== undefined && !out.statusPosted) {
        try {
          await postStatus(deps, options.repo, out.head, "failure", "eval: the runner failed");
          out.statusPosted = true;
        } catch (inner) {
          out.errors.push(`could not post the failure status: ${String(inner)}`);
        }
      }
    }
  } finally {
    if (built) exec("git", ["worktree", "remove", "--force", candidate], { cwd: paths.repo });
    deps.rmTmp(tmp);
  }
  return out;
}
