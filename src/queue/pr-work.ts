// What the night loop reviews and evaluates (F4.1). It reads the open bot PRs and says
// which of them need `gaia review` or `gaia eval run`. Read-only: it never calls a model.
//
// - Review: the PR is yellow (SOBECK's own verdict on the head) and a required reviewer has
//   no bot-created status on the head. A status of any state counts, so the loop never
//   re-rolls a review; only the engineer can (`--again`).
// - Eval: the PR touches `evalGate` paths of main's policy and has no bot-created `eval`
//   status on the head. A policy or file list that cannot be read counts as touching.
//
// Anything that cannot be read skips that PR for the night, with a note, and never throws.

import { EVAL_CONTEXT } from "../gaia/eval.ts";
import { parsePolicy } from "../policy/policy.ts";
import { REVIEW_CONTEXTS, type Reviewer, requiredReviewers } from "../policy/reviewers.ts";
import { readBotStatus } from "../sobeck/bot-status.ts";
import { BOT_LOGIN } from "../sobeck/config.ts";
import { laneOfCheckRuns } from "../sobeck/demotion-read.ts";
import { evalGateRequired } from "../sobeck/eval-gate.ts";
import type { GhFile } from "../sobeck/files.ts";
import type { GithubClient } from "../sobeck/github.ts";
import type { PrWorkItem } from "./night.ts";
import type { OpenPr } from "./rebase.ts";

export type PrWorkPlan = { items: PrWorkItem[]; notes: string[] };

const isBot = (login: string | undefined) => login?.toLowerCase() === BOT_LOGIN.toLowerCase();

export async function planPrWork(
  client: GithubClient,
  repo: string,
  prs: readonly OpenPr[],
  readPolicy: () => Promise<string | undefined>,
): Promise<PrWorkPlan> {
  const reviews: PrWorkItem[] = [];
  const evals: PrWorkItem[] = [];
  const notes: string[] = [];
  // A policy that cannot be read plans no eval: SOBECK's check would call every PR gated,
  // and the night must not spend its quota on that.
  let policy: ReturnType<typeof parsePolicy> | undefined;
  try {
    const loaded = parsePolicy((await readPolicy()) ?? "");
    if (loaded.ok) policy = loaded;
  } catch {
    // reported below
  }
  for (const pr of prs) {
    if (pr.author.toLowerCase() !== BOT_LOGIN.toLowerCase()) continue;
    try {
      // Reviews
      const runs = await client.rest<{ check_runs?: Parameters<typeof laneOfCheckRuns>[0] }>(
        "GET",
        `/repos/${repo}/commits/${pr.headSha}/check-runs?check_name=sobeck`,
      );
      const lane = laneOfCheckRuns(runs?.check_runs);
      if (lane === undefined) notes.push(`#${pr.number}: no SOBECK verdict on the head yet`);
      if (lane === "yellow" && (await needsReview(client, repo, pr))) {
        reviews.push({ pr: pr.number, head: pr.headSha, kind: "review" });
      }
      // Evals
      if (policy !== undefined && (await needsEval(client, repo, pr, policy))) {
        evals.push({ pr: pr.number, head: pr.headSha, kind: "eval" });
      }
    } catch (error) {
      notes.push(`#${pr.number}: skipped (${error instanceof Error ? error.message : error})`);
    }
  }
  if (policy === undefined) notes.push("no eval was planned: the policy could not be read");
  return { items: [...reviews, ...evals], notes };
}

async function needsReview(client: GithubClient, repo: string, pr: OpenPr): Promise<boolean> {
  const commits = await client.paginate<{
    author?: { login?: string } | null;
    commit?: { message?: string };
  }>(`/repos/${repo}/pulls/${pr.number}/commits`);
  const required = requiredReviewers(
    commits.map((c) => ({ login: c.author?.login ?? undefined, message: c.commit?.message ?? "" })),
  );
  // When the set cannot be told, `gaia review` posts a failure for every reviewer that
  // has no status yet, so it is asked for the same way.
  const everyone = Object.keys(REVIEW_CONTEXTS) as Reviewer[];
  const targets = required.ok ? required.reviewers : everyone;
  const statuses = await client.paginate<{
    context?: string;
    creator?: { login?: string } | null;
  }>(`/repos/${repo}/commits/${pr.headSha}/statuses`);
  const have = new Set(
    statuses.filter((s) => isBot(s.creator?.login ?? undefined)).map((s) => s.context),
  );
  return targets.some((r) => !have.has(REVIEW_CONTEXTS[r]));
}

async function needsEval(
  client: GithubClient,
  repo: string,
  pr: OpenPr,
  policy: ReturnType<typeof parsePolicy>,
): Promise<boolean> {
  const pull = await client.rest<{ changed_files?: number } | undefined>(
    "GET",
    `/repos/${repo}/pulls/${pr.number}`,
  );
  const files = await client.paginate<GhFile>(`/repos/${repo}/pulls/${pr.number}/files`);
  if (!evalGateRequired(policy, files, Number(pull?.changed_files))) return false;
  const status = await readBotStatus(client, repo, pr.headSha, EVAL_CONTEXT);
  if (!status.read) throw new Error(`eval status unreadable: ${status.error}`);
  return !(status.found && isBot(status.creator));
}

// What a night needs to know about the JSON that `gaia review` or `gaia eval run` printed.
export function readPrWork(
  kind: PrWorkItem["kind"],
  json: unknown,
): { outcome: string; outputTokens: number; usageLimit: boolean } {
  const o = (typeof json === "object" && json !== null ? json : {}) as Record<string, unknown>;
  const errors = Array.isArray(o.errors) ? o.errors.map(String) : [];
  if (kind === "review") {
    const results = Array.isArray(o.results) ? (o.results as { state?: string }[]) : [];
    const outcome =
      results.length > 0
        ? results.map((r) => String(r?.state)).join("+")
        : errors.length > 0
          ? "error"
          : "skipped";
    return {
      outcome,
      outputTokens: typeof o.outputTokens === "number" ? o.outputTokens : 0,
      usageLimit: o.usageLimit === true,
    };
  }
  const comparisons = Array.isArray(o.comparisons)
    ? (o.comparisons as { result?: { outputTokens?: number; outcome?: string } }[])
    : [];
  return {
    outcome: errors.length > 0 ? "error" : String(o.state ?? "error"),
    outputTokens: comparisons.reduce((n, c) => n + (Number(c?.result?.outputTokens) || 0), 0),
    usageLimit: comparisons.some((c) => c?.result?.outcome === "usage_limit"),
  };
}
