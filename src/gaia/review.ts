// F4.1 cross-model review: `node src/gaia/main.ts review --pr <n> [--again]`.
//
// What comes from where (this is the gate's integrity):
// - The review prompt, the routing, the settings and the policy come from the control copy
//   of main, never from the PR head.
// - GAIA's own code reads the PR with the engineer's read login. The session reads files
//   of a scratch worktree of the PR head, with Read, Grep and Glob only, and no token.
// - The bot token is minted only after the sessions end, to post the statuses and the comment.
// - A PR that adds or changes a symlink is not reviewed: the status is `failure`.
//
// Every outside effect goes through `ReviewDeps`, so tests run it with fakes.

import { randomUUID } from "node:crypto";
import { parseTrailers } from "../githooks/tracking.ts";
import { compressOutput } from "../hooks/decide.ts";
import { laneOfDiff } from "../policy/lane.ts";
import { type Policy, parsePolicy } from "../policy/policy.ts";
import {
  REVIEW_CONTEXTS,
  type RequiredReviewers,
  type Reviewer,
  requiredReviewers,
} from "../policy/reviewers.ts";
import type { GithubClient } from "../sobeck/github.ts";
import { addedLinesByFile, parseNameStatus, withAddedLines } from "./diff.ts";
import { BOT_LOGIN } from "./github-app.ts";
import { loadRouting, REVIEW_ROUTES } from "./routing.ts";
import { type Deps, must, type Paths, refreshControl } from "./run.ts";
import { scrubbedEnv } from "./sandbox.ts";
import { parseReview, type Review, type Severity } from "./schemas.ts";
import { emptyStats, finalText, foldEvent, isUsageLimit, type Usage } from "./stream.ts";

export const REVIEW_PROMPT = "prompts/stages/review.md";
export const REVIEW_SETTINGS = "src/gaia/review-settings.json";
export const MAX_REVIEW_DIFF_CHARS = 60_000;
export const MAX_SPEC_CHARS = 12_000;
export const MAX_SPECS = 3;
export const MAX_LANE_TABLE_CHARS = 8_000;
export const MAX_COMMENT_CHARS = 60_000;
export const MAX_DESCRIPTION = 140; // GitHub's limit for a status description
// Caps of one reviewer's session (both attempts together).
export const REVIEW_CAPS = { turns: 30, outputTokens: 60_000, wallMinutes: 15 } as const;

const FULL_SHA = /^[0-9a-f]{40}$/;
const SYMLINK_MODE = "120000";

export type ReviewDeps = {
  flow: Deps; // exec, claude, readFile, writeFile, appendLog, exists, now and log
  // The engineer's read-only client (GETs only).
  reader: GithubClient;
  // The bot's client and a token that `revoke` removes. Used after the sessions end.
  github: () => Promise<{ client: GithubClient; revoke: () => Promise<void> }>;
  env: NodeJS.ProcessEnv; // the base of the session environment, scrubbed before use
  mkTmp: () => string;
  rmTmp: (path: string) => void;
  // Waits before the one re-read of a PR whose head moved while it was read.
  sleep?: (ms: number) => Promise<void>;
};

// GitHub can show a new head through the API a few seconds before `pull/<n>/head` fetches
// it (right after a push). The read is tried twice, this far apart.
export const MOVED_RETRY_MS = 5_000;

// `maxOutputTokens` and `maxWallMs` lower the caps of the whole call (all reviewers together)
// for a caller that has less left than REVIEW_CAPS, such as a GAIA run or the night loop.
export type ReviewOptions = {
  repo: string;
  pr: number;
  again: boolean;
  maxOutputTokens?: number;
  maxWallMs?: number;
};

export type ReviewerResult = {
  reviewer: Reviewer;
  context: string;
  state: "success" | "failure";
  description: string;
  review?: Review; // set when the review is valid
  posted: boolean;
};

export type ReviewOutcome = {
  head?: string;
  required: Reviewer[];
  results: ReviewerResult[];
  skipped: Reviewer[]; // already had a status from the bot on this SHA
  commentPosted: boolean;
  errors: string[];
  outputTokens: number; // spent by every session of the call
  usageLimit: boolean; // a session hit the usage limit; no status was posted for it
  budgetLimit: boolean; // the caller's budget ran out mid-review; no status was posted for it
};

// ---- pure helpers ----

// Paths of a `git diff --raw -z --no-abbrev` output that end as a symlink (mode 120000).
// Records are `:old new oldsha newsha status NUL path [NUL path2]`; a rename or copy has two paths.
export function symlinkPaths(raw: string): string[] {
  const parts = raw.split("\0");
  const found: string[] = [];
  for (let i = 0; i < parts.length; ) {
    const head = parts[i++] ?? "";
    if (!head.startsWith(":")) continue;
    const fields = head.slice(1).split(" ");
    const newMode = fields[1];
    const status = fields[4] ?? "";
    const path = parts[i++] ?? "";
    const second = status.startsWith("R") || status.startsWith("C") ? (parts[i++] ?? "") : path;
    if (newMode === SYMLINK_MODE) found.push(second);
  }
  return found;
}

// Counts of findings by severity.
export function countBySeverity(review: Review | undefined): Record<Severity, number> {
  const out: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
  for (const f of review?.findings ?? []) out[f.severity]++;
  return out;
}

export const blockingCount = (review: Review): number =>
  review.findings.filter((f) => f.blocking).length;

// The status of a review that parsed: success only with no blocking finding.
export function reviewState(review: Review): { state: "success" | "failure"; description: string } {
  const n = blockingCount(review);
  if (n > 0) {
    return { state: "failure", description: `${n} blocking finding${n === 1 ? "" : "s"}` };
  }
  return {
    state: "success",
    description: `no blocking finding (${review.findings.length} findings)`,
  };
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

// A `@` followed by a zero-width joiner never mentions anyone.
export const breakMentions = (text: string): string => text.replaceAll("@", "@‍");

// Model text as one table cell: no HTML, no pipes, no line breaks.
const cell = (text: string, max: number): string =>
  clip(text.replaceAll("<", "&lt;").replaceAll("|", "\\|").replace(/\s+/g, " ").trim(), max);

export const marker = (sha: string) => `<!-- zd-review ${sha} -->`;

const REVIEWER_NAME: Record<Reviewer, string> = { opus: "Opus", sonnet: "Sonnet" };

export function renderComment(sha: string, results: readonly ReviewerResult[]): string {
  const lines = [marker(sha), `## Cross-model review of ${sha.slice(0, 7)}`, ""];
  for (const r of results) {
    lines.push(`### ${REVIEWER_NAME[r.reviewer]} (${r.context}): ${r.state}`, "");
    if (r.review === undefined) {
      lines.push(`No valid review: ${cell(r.description, 300)}`, "");
      continue;
    }
    lines.push(cell(r.review.summary, 4000), "");
    if (r.review.findings.length === 0) {
      lines.push("No findings.", "");
      continue;
    }
    lines.push(
      "| Severity | Blocking | Where | Title | Detail | Evidence |",
      "| --- | --- | --- | --- | --- | --- |",
      ...r.review.findings.map(
        (f) =>
          `| ${f.severity} | ${f.blocking ? "yes" : "no"} | ${cell(`${f.file}${f.line === undefined ? "" : `:${f.line}`}`, 300)} | ${cell(f.title, 200)} | ${cell(f.detail, 2000)} | ${cell(f.evidence, 1000)} |`,
      ),
      "",
    );
  }
  return lines.join("\n");
}

// The text that is actually posted: the marker stays, every @ is broken, and a text that
// matches a `content` secret pattern of the policy (or whose policy did not load) is
// replaced by a short notice. Never throws.
export function safeComment(
  sha: string,
  body: string,
  patterns: readonly RegExp[] | undefined,
  results: readonly ReviewerResult[],
): string {
  const text = breakMentions(body);
  const leaks = patterns === undefined || patterns.some((p) => p.test(body) || p.test(text));
  if (!leaks) return clip(text, MAX_COMMENT_CHARS);
  return [
    marker(sha),
    `## Cross-model review of ${sha.slice(0, 7)}`,
    "",
    patterns === undefined
      ? "The review text is withheld: the secret patterns could not be loaded."
      : "The review text is withheld: it matches a secret pattern.",
    "",
    ...results.map((r) => `- ${r.context}: ${r.state}, ${cell(r.description, 140)}`),
  ].join("\n");
}

// ---- the prompt, shared with the review eval (F4.5.4) ----

// The lane table of a diff: the overall lane, then one row per path.
export function laneTable(
  policy: ReturnType<typeof parsePolicy>,
  entries: Parameters<typeof withAddedLines>[0],
  added: Parameters<typeof withAddedLines>[1],
): string {
  const withLines = withAddedLines(entries, added);
  const laneRows = withLines.map((e) => {
    const lane = laneOfDiff(policy, [e]);
    return `${e.path}${e.previousPath ? ` (from ${e.previousPath})` : ""}: ${lane.lane}`;
  });
  return [`Overall lane: ${laneOfDiff(policy, withLines).lane}`, ...laneRows].join("\n");
}

// One spec block; `text` is undefined when the path is not in the PR head.
export function specBlock(path: string, text: string | undefined): string {
  return `<spec path="${path}">\n${text !== undefined ? clip(text, MAX_SPEC_CHARS) : "(not in the PR head)"}\n</spec>`;
}

// The whole prompt of a reviewer session. `control` is the review prompt of the control copy.
export function buildReviewPrompt(a: {
  control: string;
  number: number;
  head: string;
  lanes: string;
  specs: readonly string[];
  diff: string;
}): string {
  return [
    a.control.trimEnd(),
    "",
    `## Pull request`,
    `Number: ${a.number}`,
    `Head: ${a.head}`,
    "",
    "## Lanes",
    `<lanes>\n${clip(a.lanes, MAX_LANE_TABLE_CHARS)}\n</lanes>`,
    "",
    "## Spec",
    a.specs.length > 0 ? a.specs.join("\n") : "(no spec named)",
    "",
    "## Diff",
    `<diff>\n${a.diff.length > MAX_REVIEW_DIFF_CHARS ? `${a.diff.slice(0, MAX_REVIEW_DIFF_CHARS)}\n(diff cut: ${MAX_REVIEW_DIFF_CHARS} of ${a.diff.length} characters shown)` : a.diff}\n</diff>`,
  ].join("\n");
}

// ---- the run ----

export type SessionResult =
  | { kind: "review"; review: Review }
  | { kind: "invalid"; errors: string[] }
  | { kind: "cap"; reason: string }
  | { kind: "usage_limit" };

export async function runReview(
  options: ReviewOptions,
  paths: Paths,
  deps: ReviewDeps,
): Promise<ReviewOutcome> {
  const { exec, log } = deps.flow;
  const { repo, pr } = options;
  const out: ReviewOutcome = {
    required: [],
    results: [],
    skipped: [],
    commentPosted: false,
    errors: [],
    outputTokens: 0,
    usageLimit: false,
    budgetLimit: false,
  };
  if (!Number.isInteger(pr) || pr <= 0) {
    out.errors.push("--pr needs a PR number");
    return out;
  }
  const tmp = deps.mkTmp();
  const tree = `${tmp}/tree`;
  let built = false;
  let posting = false;
  try {
    refreshControl(paths, deps.flow);

    // 1. The PR, read by code. A head that moved between the API and the fetch is read
    // once more after a pause; if it still differs, nothing is reviewed, so a status can
    // never describe a commit that was not read.
    const readPr = async () => {
      const pull = await deps.reader.rest<{
        state?: string;
        changed_files?: number;
        commits?: number;
        head?: { sha?: string };
        base?: { ref?: string };
      }>("GET", `/repos/${repo}/pulls/${pr}`);
      const head = String(pull?.head?.sha ?? "");
      if (pull?.state !== "open") throw new Error(`PR #${pr} is not open`);
      if (!FULL_SHA.test(head)) throw new Error(`PR #${pr} has no usable head sha`);
      if (pull.base?.ref !== "main") throw new Error(`PR #${pr} is not based on main`);
      must(
        exec("git", ["fetch", "-q", "origin", `pull/${pr}/head`], { cwd: paths.repo }),
        "git fetch pr",
      );
      const fetched = must(
        exec("git", ["rev-parse", "FETCH_HEAD"], { cwd: paths.repo }),
        "rev-parse",
      ).trim();
      return { pull, head, fetched };
    };
    let read = await readPr();
    if (read.fetched !== read.head) {
      log(`review #${pr}: the head moved while it was read; reading again`);
      await (deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(MOVED_RETRY_MS);
      read = await readPr();
    }
    const { pull, head } = read;
    if (read.fetched !== head) throw new Error(`PR #${pr} moved while it was read; run again`);
    out.head = head;
    const commits = await deps.reader.paginate<{
      author?: { login?: string } | null;
      commit?: { message?: string };
    }>(`/repos/${repo}/pulls/${pr}/commits`);
    const files = await deps.reader.paginate<{ filename?: string }>(
      `/repos/${repo}/pulls/${pr}/files`,
    );
    const statuses = await deps.reader.paginate<{
      context?: string;
      creator?: { login?: string } | null;
    }>(`/repos/${repo}/commits/${head}/statuses`);

    // 2. Who must review. A PR whose commits or files are not whole is refused.
    const required: RequiredReviewers = (() => {
      if (typeof pull.commits !== "number" || pull.commits !== commits.length) {
        return { ok: false, reason: "the commit list is not whole" } as const;
      }
      if (typeof pull.changed_files !== "number" || pull.changed_files !== files.length) {
        return { ok: false, reason: "the file list is not whole" } as const;
      }
      return requiredReviewers(
        commits.map((c) => ({
          login: c.author?.login ?? undefined,
          message: c.commit?.message ?? "",
        })),
      );
    })();
    const everyone = Object.keys(REVIEW_CONTEXTS) as Reviewer[];
    const botAlready = new Set(
      statuses
        .filter((s) => s.creator?.login?.toLowerCase() === BOT_LOGIN.toLowerCase())
        .map((s) => s.context),
    );
    const targets = required.ok ? required.reviewers : everyone;
    out.required = targets;
    const todo = targets.filter((r) => {
      const has = botAlready.has(REVIEW_CONTEXTS[r]);
      if (has && !options.again) out.skipped.push(r);
      return !has || options.again;
    });
    if (todo.length === 0) {
      log(`review #${pr}: every required reviewer already has a status on ${head.slice(0, 7)}`);
      return out;
    }
    const finished: ReviewerResult[] = [];
    const result = (
      reviewer: Reviewer,
      state: "success" | "failure",
      description: string,
      review?: Review,
    ) =>
      finished.push({
        reviewer,
        context: REVIEW_CONTEXTS[reviewer],
        state,
        description: clip(description, MAX_DESCRIPTION),
        review,
        posted: false,
      });

    if (!required.ok) {
      for (const r of todo) result(r, "failure", `cannot tell who must review: ${required.reason}`);
    } else {
      // 3. The scratch tree of the PR head, hooks off, and what the diff holds.
      must(
        exec(
          "git",
          ["-c", "core.hooksPath=/dev/null", "worktree", "add", "-q", "--detach", tree, head],
          { cwd: paths.repo },
        ),
        "review worktree",
      );
      built = true;
      const range = `origin/main...${head}`;
      const rawModes = must(
        exec("git", ["diff", "--raw", "-z", "--no-abbrev", "-M", range], { cwd: paths.repo }),
        "git diff --raw",
      );
      const links = symlinkPaths(rawModes);
      if (links.length > 0) {
        log(`review #${pr}: symlink in the PR (${links.slice(0, 3).join(", ")})`);
        for (const r of todo) result(r, "failure", "symlink in the PR");
      } else {
        const entries = parseNameStatus(
          must(
            exec("git", ["diff", "--name-status", "-M", "-z", range], { cwd: paths.repo }),
            "git diff --name-status",
          ),
        );
        const added = addedLinesByFile(
          must(
            exec("git", ["diff", "-U0", "--no-color", "-M", range], { cwd: paths.repo }),
            "git diff -U0",
          ),
        );
        const diff = must(
          exec("git", ["diff", "--no-color", "-M", range], { cwd: paths.repo }),
          "git diff",
        );
        const diffPaths = new Set(
          entries.flatMap((e) => [e.path, ...(e.previousPath ? [e.previousPath] : [])]),
        );
        const policyText = deps.flow.exists(`${paths.control}/policy/risk.json`)
          ? deps.flow.readFile(`${paths.control}/policy/risk.json`)
          : "";
        const policy = parsePolicy(policyText);
        const lanes = laneTable(policy, entries, added);

        const specs = [
          ...new Set(commits.flatMap((c) => [...trailerSpecs(c.commit?.message ?? "")])),
        ].slice(0, MAX_SPECS);
        const specText = specs.map((path) => {
          const shown = exec("git", ["show", `${head}:${path}`], { cwd: paths.repo });
          return specBlock(path, shown.status === 0 ? shown.stdout : undefined);
        });

        const prompt = buildReviewPrompt({
          control: deps.flow.readFile(`${paths.control}/${REVIEW_PROMPT}`),
          number: pr,
          head,
          lanes,
          specs: specText,
          diff,
        });

        // Settings and instructions of the PR head must not load into the session.
        exec("rm", ["-rf", "--", ".claude", ".mcp.json", "CLAUDE.md", "CLAUDE.local.md"], {
          cwd: tree,
        });
        const routing = loadRouting(paths.control, deps.flow);
        const callDeadline =
          options.maxWallMs === undefined
            ? undefined
            : deps.flow.now().getTime() + options.maxWallMs;
        for (const reviewer of todo) {
          const model = routing.stages[REVIEW_ROUTES[reviewer]];
          if (model === undefined) throw new Error(`no model routed for review-${reviewer}`);
          const spent = { output: 0 };
          // What the caller has left; when it is below the review's own cap, a cap hit on it
          // is the caller's budget, not the review.
          const tokensLeft = Math.max(0, (options.maxOutputTokens ?? Infinity) - out.outputTokens);
          const minutesLeft =
            callDeadline === undefined
              ? Infinity
              : Math.max(0, (callDeadline - deps.flow.now().getTime()) / 60_000);
          const budgetBound = (reason: string) =>
            (reason === "output tokens" && tokensLeft < REVIEW_CAPS.outputTokens) ||
            (reason === "wall time" && minutesLeft < REVIEW_CAPS.wallMinutes);
          const got = await reviewSession(deps, paths, {
            pr,
            head,
            reviewer,
            model,
            prompt,
            tree,
            diffPaths,
            spent,
            maxOutputTokens: Math.min(REVIEW_CAPS.outputTokens, tokensLeft),
            wallMinutes: Math.min(REVIEW_CAPS.wallMinutes, minutesLeft),
          });
          out.outputTokens += spent.output;
          const context = REVIEW_CONTEXTS[reviewer];
          if (got.kind === "usage_limit") {
            // No status: a usage limit says nothing about the PR, and a later run may review it.
            out.errors.push(`${context}: usage limit; no status posted`);
            out.usageLimit = true;
            break; // the next reviewer would hit the same limit
          } else if (got.kind === "cap" && budgetBound(got.reason)) {
            // The caller's budget ran out, not the review's own cap: no status, so a later
            // run (the next night) reviews it instead of a sticky failure.
            out.errors.push(`${context}: the caller's budget ran out; no status posted`);
            out.budgetLimit = true;
            break; // the next reviewer has even less left
          } else if (got.kind === "cap") {
            result(reviewer, "failure", `review incomplete: ${got.reason}`);
          } else if (got.kind === "invalid") {
            result(reviewer, "failure", `invalid review: ${got.errors[0] ?? "unknown"}`);
          } else {
            const verdict = reviewState(got.review);
            result(reviewer, verdict.state, verdict.description, got.review);
          }
        }
      }
    }

    // 4. Post, as the bot, only if the head did not move during the sessions.
    if (finished.length === 0) return out;
    const nowHead = (
      await deps.reader.rest<{ head?: { sha?: string } }>("GET", `/repos/${repo}/pulls/${pr}`)
    )?.head?.sha;
    if (nowHead !== head) {
      out.errors.push(`PR #${pr} moved during the review; nothing was posted`);
      out.results = finished;
      return out;
    }
    const patterns = redContentPatterns(
      deps.flow.exists(`${paths.control}/policy/risk.json`)
        ? parsePolicy(deps.flow.readFile(`${paths.control}/policy/risk.json`))
        : { ok: false as const, reason: "missing" },
    );
    const comment = safeComment(head, renderComment(head, finished), patterns, finished);
    posting = true;
    const gh = await deps.github();
    try {
      for (const r of finished) {
        try {
          await gh.client.rest("POST", `/repos/${repo}/statuses/${head}`, {
            state: r.state,
            context: r.context,
            description: r.description.slice(0, MAX_DESCRIPTION),
          });
          r.posted = true;
        } catch (error) {
          out.errors.push(`could not post ${r.context}: ${String(error)}`);
        }
      }
      try {
        const existing = (
          await deps.reader.paginate<{
            id: number;
            body?: string;
            user?: { login?: string } | null;
          }>(`/repos/${repo}/issues/${pr}/comments`)
        ).find(
          (c) =>
            c.user?.login?.toLowerCase() === BOT_LOGIN.toLowerCase() &&
            typeof c.body === "string" &&
            c.body.includes(marker(head)),
        );
        if (existing) {
          await gh.client.rest("PATCH", `/repos/${repo}/issues/comments/${existing.id}`, {
            body: comment,
          });
        } else {
          await gh.client.rest("POST", `/repos/${repo}/issues/${pr}/comments`, { body: comment });
        }
        out.commentPosted = true;
      } catch (error) {
        out.errors.push(`could not post the comment: ${String(error)}`);
      }
    } finally {
      await gh.revoke();
    }
    out.results = finished;
  } catch (error) {
    out.errors.push(error instanceof Error ? error.message : String(error));
    // Fail closed on a PR that was read: an old success on this head must not stand for a
    // review that broke. Only when the head is known and nothing was posted yet.
    if (out.head !== undefined && !posting) {
      await failClosed(deps, options, out);
    }
  } finally {
    if (built) exec("git", ["worktree", "remove", "--force", tree], { cwd: paths.repo });
    deps.rmTmp(tmp);
  }
  return out;
}

// A run that broke after the PR was read posts `failure` for each required reviewer that
// has no status of the bot yet. When the required set is not known yet (the run broke
// before it), it posts nothing: SOBECK already holds a PR with a missing status, and a
// `failure` on a reviewer the PR does not need is only noise. Never throws.
async function failClosed(
  deps: ReviewDeps,
  options: ReviewOptions,
  out: ReviewOutcome,
): Promise<void> {
  const head = out.head;
  if (head === undefined) return;
  const contexts = out.required.filter((r) => !out.skipped.includes(r));
  if (contexts.length === 0) return;
  try {
    const nowHead = (
      await deps.reader.rest<{ head?: { sha?: string } }>(
        "GET",
        `/repos/${options.repo}/pulls/${options.pr}`,
      )
    )?.head?.sha;
    if (nowHead !== head) return;
    const gh = await deps.github();
    try {
      for (const r of contexts) {
        await gh.client.rest("POST", `/repos/${options.repo}/statuses/${head}`, {
          state: "failure",
          context: REVIEW_CONTEXTS[r],
          description: "review: the runner failed",
        });
        out.results.push({
          reviewer: r,
          context: REVIEW_CONTEXTS[r],
          state: "failure",
          description: "review: the runner failed",
          posted: true,
        });
      }
    } finally {
      await gh.revoke();
    }
  } catch (inner) {
    out.errors.push(`could not post the failure status: ${String(inner)}`);
  }
}

// The `Zd-Spec` paths of a commit message: the value before any `#`, a clean relative path.
function trailerSpecs(message: string): string[] {
  const values = parseTrailers(message).get("Zd-Spec") ?? [];
  return values
    .map((v) => v.split("#")[0] ?? "")
    .filter(
      (p) => p !== "" && !p.startsWith("/") && !p.split("/").includes("..") && !/[\0\n\\]/.test(p),
    );
}

function redContentPatterns(load: ReturnType<typeof parsePolicy>): RegExp[] | undefined {
  if (!load.ok) return undefined;
  const policy: Policy = load.policy;
  return policy.lanes.red.content.map((c) => c.regex);
}

// One reviewer's session, with one retry that carries the compressed errors. With `fixture`
// set (the review eval), its run records are `kind: "eval"`, never `kind: "review"`, so
// nothing that reads review records counts them.
export async function reviewSession(
  deps: Pick<ReviewDeps, "flow" | "env">,
  paths: Paths,
  a: {
    fixture?: string;
    rerun?: boolean; // a fixture session run again to confirm a changed result
    pr: number;
    head: string;
    reviewer: Reviewer;
    model: string;
    prompt: string;
    tree: string;
    diffPaths: ReadonlySet<string>;
    spent: { output: number }; // incremented as the session spends output tokens
    maxOutputTokens: number;
    wallMinutes: number;
  },
): Promise<SessionResult> {
  const { exec } = deps.flow;
  const deadline = deps.flow.now().getTime() + a.wallMinutes * 60_000;
  const env: NodeJS.ProcessEnv = {
    ...scrubbedEnv(deps.env),
    ZD_STAGE: "review",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  };
  const porcelain = () => {
    const r = exec("git", ["status", "--porcelain"], { cwd: a.tree });
    return r.status === 0 ? r.stdout : undefined;
  };
  let outputSpent = 0;
  let turnsSpent = 0;
  let errors: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt =
      attempt === 1
        ? a.prompt
        : `${a.prompt}\n\n## Your last answer was invalid\n${compressOutput(errors.join("\n"), 10, 600)}\nAnswer again with only the JSON object.`;
    const wallMs = deadline - deps.flow.now().getTime();
    const turns = REVIEW_CAPS.turns - turnsSpent;
    if (wallMs <= 0) return { kind: "cap", reason: "wall time" };
    if (turns <= 0) return { kind: "cap", reason: "turns" };
    let st = emptyStats();
    let capHit = false;
    const before = porcelain();
    let ended: { exitCode: number; stderr: string; killed: boolean };
    try {
      ended = await deps.flow.claude({
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--model",
          a.model,
          "--max-turns",
          String(turns),
          "--permission-mode",
          "dontAsk",
          "--setting-sources",
          "project",
          "--settings",
          `${paths.control}/${REVIEW_SETTINGS}`,
          "--session-id",
          randomUUID(),
          prompt,
        ],
        cwd: a.tree,
        env,
        wallMs,
        onLine: (line) => {
          st = foldEvent(st, line);
          if (outputSpent + st.usage.output > a.maxOutputTokens) capHit = true;
          return !capHit;
        },
      });
    } catch (error) {
      errors = [`the session failed: ${clip(String(error), 200)}`];
      record(deps, a, attempt, undefined, st.usage);
      outputSpent += st.usage.output;
      a.spent.output += st.usage.output;
      continue;
    }
    outputSpent += st.usage.output;
    a.spent.output += st.usage.output;
    turnsSpent += st.turns;
    if (isUsageLimit(st, ended.stderr)) {
      deps.flow.writeFile(
        paths.backoff,
        new Date(deps.flow.now().getTime() + 60 * 60_000).toISOString(),
      );
      record(deps, a, attempt, undefined, st.usage);
      return { kind: "usage_limit" };
    }
    if (capHit || ended.killed || st.result?.subtype === "error_max_turns") {
      record(deps, a, attempt, undefined, st.usage);
      return {
        kind: "cap",
        reason: ended.killed ? "wall time" : capHit ? "output tokens" : "turns",
      };
    }
    const after = porcelain();
    if (st.result?.isError || st.result === undefined) {
      errors = ["the session ended with an error"];
    } else if (before === undefined || after === undefined || before !== after) {
      errors = ["the scratch tree changed during the review"];
    } else {
      const parsed = parseReview(finalText(st), a.diffPaths);
      if (parsed.ok) {
        record(deps, a, attempt, parsed.value, st.usage);
        return { kind: "review", review: parsed.value };
      }
      errors = parsed.errors;
    }
    record(deps, a, attempt, undefined, st.usage);
  }
  return { kind: "invalid", errors };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;
export const MAX_RECORDED_FINDINGS = 10;
const MAX_RECORDED_TITLE = 150;

// The blocking findings of a fixture review as data for the run record: capped, and with
// control characters out of the title and the path.
export function blockingTitles(
  review: Review | undefined,
): { title: string; file: string; line: number | null; severity: string }[] {
  if (review === undefined) return [];
  const flat = (text: string, max: number) => text.replace(CONTROL_CHARS, " ").trim().slice(0, max);
  return review.findings
    .filter((f) => f.blocking)
    .slice(0, MAX_RECORDED_FINDINGS)
    .map((f) => ({
      title: flat(f.title, MAX_RECORDED_TITLE),
      file: flat(f.file, MAX_RECORDED_TITLE),
      line: f.line ?? null,
      severity: f.severity,
    }));
}

// One run record per session attempt. It has no `phase: "final"`, so `toFinal`, the queue
// and `summarize` skip it.
function record(
  deps: Pick<ReviewDeps, "flow">,
  a: { fixture?: string; rerun?: boolean; pr: number; head: string; reviewer: Reviewer },
  attempt: number,
  review: Review | undefined,
  tokens: Usage,
): void {
  if (a.fixture !== undefined) {
    deps.flow.appendLog({
      kind: "eval",
      phase: "review-fixture",
      fixture: a.fixture,
      reviewer: a.reviewer,
      attempt,
      rerun: a.rerun === true,
      valid: review !== undefined,
      blocking: review !== undefined && blockingCount(review) > 0,
      // What the reviewer blocked on, so noise can be told from a real issue later.
      blockingFindings: blockingTitles(review),
      tokens,
      at: deps.flow.now().toISOString(),
    });
    return;
  }
  deps.flow.appendLog({
    kind: "review",
    pr: a.pr,
    sha: a.head,
    reviewer: a.reviewer,
    attempt,
    valid: review !== undefined,
    blocking: review !== undefined && blockingCount(review) > 0,
    findings: countBySeverity(review),
    tokens,
    at: deps.flow.now().toISOString(),
  });
}
