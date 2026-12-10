// Read-only GitHub reads of the queue: PR states, open PRs, reviews and how far behind main
// a PR is. Any failure throws, so the queue never decides on a half-read answer.

import { BOT_LOGIN, CHECK_NAME } from "../sobeck/config.ts";
import { laneOfCheckRuns } from "../sobeck/demotion-read.ts";
import type { GithubClient } from "../sobeck/github.ts";
import type { OpenPr, RebaseReader } from "./rebase.ts";
import type { PrState } from "./state.ts";

type GhPull = {
  number?: number;
  state?: string;
  merged_at?: string | null;
  title?: string;
  html_url?: string;
  user?: { login?: string } | null;
  labels?: { name?: string }[];
  head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
  base?: { ref?: string };
  merged_by?: { login?: string } | null;
};

export async function readPrStates(
  client: GithubClient,
  repo: string,
  numbers: number[],
): Promise<Map<number, PrState>> {
  const out = new Map<number, PrState>();
  for (const number of numbers) {
    const pull = await client.rest<GhPull | undefined>("GET", `/repos/${repo}/pulls/${number}`);
    if (!pull || pull.number !== number) throw new Error(`PR #${number} cannot be read`);
    const state =
      typeof pull.merged_at === "string" ? "merged" : pull.state === "open" ? "open" : "closed";
    let red = (pull.labels ?? []).some((l) => l.name === "lane:red");
    if (state === "open" && !red && pull.head?.sha) {
      const runs = await client.rest<
        { check_runs?: Parameters<typeof laneOfCheckRuns>[0] } | undefined
      >("GET", `/repos/${repo}/commits/${pull.head.sha}/check-runs?check_name=${CHECK_NAME}`);
      red = laneOfCheckRuns(runs?.check_runs) === "red";
    }
    out.set(number, { number, state, red });
  }
  return out;
}

const toOpenPr = (p: GhPull): OpenPr => ({
  number: p.number ?? 0,
  headRef: p.head?.ref ?? "",
  headSha: p.head?.sha ?? "",
  headRepo: (p.head?.repo?.full_name ?? "").toLowerCase(),
  base: p.base?.ref ?? "",
  author: p.user?.login ?? "",
  title: p.title ?? "",
  url: p.html_url ?? "",
});

export async function readOpenPrs(client: GithubClient, repo: string): Promise<OpenPr[]> {
  const list = await client.paginate<GhPull>(`/repos/${repo}/pulls?state=open`);
  return list.map(toOpenPr).filter((p) => p.number > 0);
}

export const readOpenBotPrs = async (client: GithubClient, repo: string): Promise<OpenPr[]> =>
  (await readOpenPrs(client, repo)).filter((p) => p.author === BOT_LOGIN);

export function rebaseReader(client: GithubClient, repo: string): RebaseReader {
  return {
    reviewCount: async (number) =>
      (await client.paginate<unknown>(`/repos/${repo}/pulls/${number}/reviews`)).length,
    behindBy: async (sha) => {
      const cmp = await client.rest<{ behind_by?: number } | undefined>(
        "GET",
        `/repos/${repo}/compare/main...${sha}`,
      );
      if (typeof cmp?.behind_by !== "number")
        throw new Error("the comparison with main cannot be read");
      return cmp.behind_by;
    },
  };
}

// PRs merged since `since` by `login` (the merge button of the gate's workflow).
export async function readMergedBy(
  client: GithubClient,
  repo: string,
  since: Date,
  login: string,
): Promise<OpenPr[]> {
  const day = since.toISOString().slice(0, 10);
  const found = await client.rest<{ items?: { number?: number }[] } | undefined>(
    "GET",
    `/search/issues?q=repo:${repo}+is:pr+is:merged+merged:>=${day}&per_page=100`,
  );
  if (!found || !Array.isArray(found.items)) throw new Error("the PR search cannot be read");
  const out: OpenPr[] = [];
  for (const item of found.items) {
    if (typeof item.number !== "number") continue;
    const pull = await client.rest<GhPull | undefined>(
      "GET",
      `/repos/${repo}/pulls/${item.number}`,
    );
    if (!pull || typeof pull.merged_at !== "string") continue;
    if (Date.parse(pull.merged_at) < since.getTime()) continue;
    if (pull.merged_by?.login !== login) continue;
    out.push(toOpenPr(pull));
  }
  return out;
}

// SOBECK's newest verdict title on a commit ("green: cleared", "red: held"), or undefined.
export async function sobeckVerdict(
  client: GithubClient,
  repo: string,
  sha: string,
): Promise<string | undefined> {
  const res = await client.rest<{
    check_runs?: {
      id: number;
      external_id?: string | null;
      app?: { slug?: string } | null;
      output?: { title?: string | null };
    }[];
  }>("GET", `/repos/${repo}/commits/${sha}/check-runs?check_name=sobeck`);
  const ours = (res?.check_runs ?? [])
    .filter((r) => r.external_id === "sobeck-gate" && r.app?.slug === "github-actions")
    .filter((r) => r.output?.title && r.output.title !== "evaluating")
    .sort((a, b) => b.id - a.id);
  return ours[0]?.output?.title ?? undefined;
}

export async function readBranches(client: GithubClient, repo: string) {
  const list = await client.paginate<{ name: string; commit: { sha: string } }>(
    `/repos/${repo}/branches`,
  );
  return list.map((b) => ({ name: b.name, sha: b.commit.sha }));
}

export async function readMergedPrsFor(client: GithubClient, repo: string, branch: string) {
  const owner = repo.split("/")[0];
  const list = await client.paginate<{
    merged_at: string | null;
    head: { ref: string; sha: string };
    user: { login: string };
  }>(`/repos/${repo}/pulls?state=closed&head=${owner}:${encodeURIComponent(branch)}`);
  return list.map((p) => ({
    headRef: p.head.ref,
    headSha: p.head.sha,
    author: p.user.login,
    merged: p.merged_at !== null,
  }));
}
