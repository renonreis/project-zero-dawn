// The thin GitHub reader of the reports. Read-only: it only issues GET requests. Any
// failure throws, so a report never rests on a half-read list.

import { BOT } from "../gaia/github-app.ts";
import { parseCodeOwners } from "../sobeck/codeowners.ts";
import { CHECK_NAME, LEVELS_PATH } from "../sobeck/config.ts";
import { laneOfCheckRuns, readDemotions } from "../sobeck/demotion-read.ts";
import { type GithubClient, GithubError } from "../sobeck/github.ts";
import { type IncidentRead, incidentsFromDemotion, type PrFact } from "./facts.ts";

// GitHub search returns at most 1000 results. A window that fills it is refused.
const SEARCH_PAGES = 10;

type SearchPage = { total_count?: number; items?: { number?: number }[] };
type GhPull = {
  number?: number;
  merged_at?: string | null;
  additions?: number;
  deletions?: number;
  user?: { login?: string } | null;
  head?: { sha?: string };
};
type GhPullCommit = {
  author?: { login?: string } | null;
  commit?: { message?: string };
};

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// A file of `repo` at `ref`, or undefined when it does not exist.
export async function readRepoFile(
  client: GithubClient,
  repo: string,
  path: string,
  ref: string,
): Promise<string | undefined> {
  try {
    const got = await client.rest<{ content?: string; encoding?: string } | undefined>(
      "GET",
      `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    );
    if (got?.encoding !== "base64" || typeof got.content !== "string") {
      throw new Error(`${path} cannot be read`);
    }
    return Buffer.from(got.content, "base64").toString("utf8");
  } catch (error) {
    if (error instanceof GithubError && error.status === 404) return undefined;
    throw error;
  }
}

// The date of the newest commit on `base` that touched policy/levels.json.
export async function readLevelsChangedAt(
  client: GithubClient,
  repo: string,
  base = "main",
): Promise<string | undefined> {
  const list = await client.rest<
    { commit?: { committer?: { date?: string } | null; author?: { date?: string } | null } }[]
  >("GET", `/repos/${repo}/commits?path=${LEVELS_PATH}&sha=${encodeURIComponent(base)}&per_page=1`);
  if (!Array.isArray(list)) throw new Error(`the history of ${LEVELS_PATH} cannot be read`);
  const first = list[0];
  return first?.commit?.committer?.date ?? first?.commit?.author?.date ?? undefined;
}

// Reverts and escapes, through the same reader SOBECK uses for demotion.
export async function readIncidents(
  client: GithubClient,
  repo: string,
  base = "main",
): Promise<IncidentRead> {
  const owners = parseCodeOwners(await readRepoFile(client, repo, ".github/CODEOWNERS", base));
  return incidentsFromDemotion(await readDemotions(client, repo, base, owners));
}

// Merged PRs of the bot since `since` (by day), with their commits and SOBECK lane.
export async function readMergedBotPrs(
  client: GithubClient,
  repo: string,
  since: Date,
): Promise<PrFact[]> {
  const numbers: number[] = [];
  const q = `repo:${repo}+is:pr+is:merged+author:app/${BOT.slug}+merged:>=${isoDay(since)}`;
  for (let page = 1; ; page++) {
    if (page > SEARCH_PAGES) throw new Error("more merged bot PRs than the search can list");
    const got = await client.rest<SearchPage | undefined>(
      "GET",
      `/search/issues?q=${q}&per_page=100&page=${page}`,
    );
    if (!got || !Array.isArray(got.items)) throw new Error("the PR search cannot be read");
    for (const item of got.items) {
      if (typeof item.number !== "number") throw new Error("a search result has no number");
      numbers.push(item.number);
    }
    if (got.items.length < 100) break;
  }
  const out: PrFact[] = [];
  for (const number of numbers) {
    const pull = await client.rest<GhPull | undefined>("GET", `/repos/${repo}/pulls/${number}`);
    if (!pull || pull.number !== number) throw new Error(`PR #${number} cannot be read`);
    if (typeof pull.merged_at !== "string") continue; // closed without a merge
    const commits = await client.paginate<GhPullCommit>(`/repos/${repo}/pulls/${number}/commits`);
    const runs = pull.head?.sha
      ? await client.rest<{ check_runs?: Parameters<typeof laneOfCheckRuns>[0] } | undefined>(
          "GET",
          `/repos/${repo}/commits/${pull.head.sha}/check-runs?check_name=${CHECK_NAME}`,
        )
      : undefined;
    if (pull.head?.sha && (!runs || !Array.isArray(runs.check_runs))) {
      throw new Error(`check runs of PR #${number} cannot be read`);
    }
    out.push({
      repo: repo.toLowerCase(),
      number,
      author: pull.user?.login,
      mergedAt: pull.merged_at,
      additions: typeof pull.additions === "number" ? pull.additions : 0,
      deletions: typeof pull.deletions === "number" ? pull.deletions : 0,
      lane: laneOfCheckRuns(runs?.check_runs),
      commits: commits.map((c) => ({
        login: c.author?.login ?? undefined,
        message: c.commit?.message ?? "",
      })),
    });
  }
  return out;
}
