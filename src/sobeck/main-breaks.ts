// Strong escape signal (F3.2): `main` broke right after a bot PR merged. Reads the `checks`
// runs of the base branch's commits since the window start. Any doubt throws, and the
// caller turns a throw into N1 in every lane. A commit with no verdict yet is skipped.

import { BOT_LOGIN, MAIN_WORKFLOW, MAX_MAIN_COMMITS, MAX_RUN_PAGES } from "./config.ts";
import type { MainBreak } from "./demotion.ts";
import { type GithubClient, GithubError } from "./github.ts";

export type ListedCommit = {
  sha: string;
  parents?: { sha?: string }[];
  author?: { login?: string } | null;
  commit?: {
    message?: string;
    committer?: { date?: string } | null;
    author?: { date?: string } | null;
  };
};

// One entry of `GET /actions/workflows/{file}/runs`.
export type WorkflowRun = {
  id?: number;
  head_sha?: string;
  status?: string;
  conclusion?: string | null;
  created_at?: string;
  run_attempt?: number;
};
type MergedPull = {
  number: number;
  merged_at?: string | null;
  user?: { login?: string } | null;
  head?: { sha?: string };
};

export const commitDate = (c: ListedCommit) =>
  c.commit?.committer?.date ?? c.commit?.author?.date ?? "";

const DAY_MS = 86_400_000;

// The runs are all push runs of the base branch from a day before the window start, so the
// first commit of the window finds its parent's run too. Bulk: a few calls for the window.
export async function readPushRuns(
  client: GithubClient,
  repo: string,
  base: string,
  start: string,
): Promise<WorkflowRun[]> {
  const day = new Date(Date.parse(start) - DAY_MS).toISOString().slice(0, 10);
  const out: WorkflowRun[] = [];
  for (let page = 1; ; page++) {
    if (page > MAX_RUN_PAGES) throw new Error(`more than ${MAX_RUN_PAGES} pages of workflow runs`);
    let got: { workflow_runs?: WorkflowRun[] } | undefined;
    try {
      got = await client.rest(
        "GET",
        `/repos/${repo}/actions/workflows/${MAIN_WORKFLOW}/runs?branch=${encodeURIComponent(base)}&event=push&created=>=${day}&per_page=100&page=${page}`,
      );
    } catch (error) {
      if (error instanceof GithubError && (error.status === 403 || error.status === 404)) {
        throw new Error("cannot read Actions runs (needs actions: read)");
      }
      throw error;
    }
    if (!got || !Array.isArray(got.workflow_runs))
      throw new Error("the Actions runs are unreadable");
    out.push(...got.workflow_runs);
    if (got.workflow_runs.length < 100) return out;
  }
}

// The conclusion of each commit's newest run (by `created_at`, then `run_attempt`, then id).
// A commit whose newest run has not completed has no entry: it has no verdict yet.
export function newestConclusions(runs: WorkflowRun[]): Map<string, string> {
  const key = (r: WorkflowRun) => [Date.parse(r.created_at ?? ""), r.run_attempt ?? 0, r.id ?? 0];
  const newest = new Map<string, WorkflowRun>();
  for (const r of runs) {
    if (typeof r.head_sha !== "string") continue;
    const best = newest.get(r.head_sha);
    if (best === undefined) newest.set(r.head_sha, r);
    else {
      const [a, b] = [key(r), key(best)];
      const newer = a.findIndex((v, i) => v !== b[i]);
      if (newer >= 0 && (a[newer] ?? 0) > (b[newer] ?? 0)) newest.set(r.head_sha, r);
    }
  }
  const out = new Map<string, string>();
  for (const [sha, r] of newest) {
    if (r.status === "completed" && typeof r.conclusion === "string") out.set(sha, r.conclusion);
  }
  return out;
}

export async function readMainBreaks(
  client: GithubClient,
  repo: string,
  commits: ListedCommit[],
  loadRuns: () => Promise<WorkflowRun[]>, // called only after the commit cap passed
  laneOfHead: (sha: string | undefined) => Promise<string | undefined>,
  isLater: (date: string) => boolean, // is the commit after the window start
): Promise<{ breaks: MainBreak[]; notes: string[] }> {
  if (commits.length > MAX_MAIN_COMMITS) {
    throw new Error(`more than ${MAX_MAIN_COMMITS} commits on the base branch in the window`);
  }
  const results = newestConclusions(commits.length === 0 ? [] : await loadRuns());
  const conclusion = (sha: string) => results.get(sha);
  const breaks: MainBreak[] = [];
  const notes: string[] = [];
  for (const c of commits) {
    const date = commitDate(c);
    if (!isLater(date)) continue;
    if (conclusion(c.sha) !== "failure") continue; // passed, or no verdict yet
    const parent = c.parents?.[0]?.sha;
    const parentResult = parent === undefined ? undefined : conclusion(parent);
    if (parentResult === undefined) {
      notes.push(`main-break skipped: parent of ${c.sha.slice(0, 7)} has no completed checks run`);
      continue;
    }
    if (parentResult !== "success") continue; // main was already red: not this commit's doing
    const pulls = await client.rest<MergedPull[] | undefined>(
      "GET",
      `/repos/${repo}/commits/${c.sha}/pulls`,
    );
    if (!Array.isArray(pulls)) throw new Error(`the PRs of commit ${c.sha} cannot be read`);
    const merged = pulls.find((p) => typeof p.merged_at === "string");
    const isBot = (login: string | undefined) => (login ?? "").toLowerCase() === BOT_LOGIN;
    if (merged === undefined) {
      // A bot commit with no PR cannot be placed in a lane. Anyone else's is not ours.
      if (isBot(c.author?.login)) breaks.push({ date, sha: c.sha, pull: undefined });
      continue;
    }
    if (!isBot(merged.user?.login)) continue;
    breaks.push({
      date,
      sha: c.sha,
      pull: { number: merged.number, lane: await laneOfHead(merged.head?.sha) },
    });
  }
  return { breaks, notes };
}
