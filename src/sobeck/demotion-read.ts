// Reads the facts that demotion needs (F3.2) and hands them to the pure computation.
// Any failure, truncated list or oddity gives a result that puts every lane at N1.

import { CHECK_NAME, GATE_EXTERNAL_ID, LEVELS_PATH, MAX_EVENT_PAGES } from "./config.ts";
import {
  computeDemotions,
  type DemotionFacts,
  type DemotionResult,
  type LabelEvent,
  type LabelledPr,
  ownerLabelledAt,
  type RevertCommit,
} from "./demotion.ts";
import type { GithubClient } from "./github.ts";
import { commitDate, type ListedCommit, readMainBreaks, readPushRuns } from "./main-breaks.ts";

type GhPullRef = {
  number: number;
  merged_at?: string | null;
  created_at?: string;
  body?: string | null;
  head?: { sha?: string };
};
type GhListedCommit = {
  sha: string;
  commit?: {
    message?: string;
    committer?: { date?: string } | null;
    author?: { date?: string } | null;
  };
};
// One entry of the repo-wide `GET /issues/events`.
type GhRepoEvent = {
  event?: string;
  created_at?: string;
  actor?: { login?: string } | null;
  label?: { name?: string } | null;
  issue?: { number?: number; pull_request?: unknown } | null;
};
type GhCheckRun = {
  id?: number;
  external_id?: string | null;
  app?: { slug?: string } | null;
  output?: { title?: string | null } | null;
};

const LABELS = ["reverted", "escaped-bug"] as const;

// The lane of a verdict title ("green: cleared", "red: held"); undefined if it has none.
export function laneOfTitle(title: string | null | undefined): string | undefined {
  return /^(green|yellow|red):/.exec(title ?? "")?.[1];
}

// SOBECK's own verdict, read from its newest gate-owned check run (the bot cannot write
// check runs, so this cannot be forged with its token). Labels are not trusted.
export function laneOfCheckRuns(runs: GhCheckRun[] | undefined): string | undefined {
  const ours = (runs ?? []).filter(
    (r) =>
      r.external_id === GATE_EXTERNAL_ID &&
      r.app?.slug === "github-actions" &&
      typeof r.id === "number",
  );
  const newest = ours.reduce<GhCheckRun | undefined>(
    (best, r) => (best === undefined || Number(r.id) > Number(best.id) ? r : best),
    undefined,
  );
  return laneOfTitle(newest?.output?.title);
}

async function laneAt(client: GithubClient, repo: string, sha: string | undefined) {
  if (!sha) return undefined;
  const got = await client.rest<{ check_runs?: GhCheckRun[] } | undefined>(
    "GET",
    `/repos/${repo}/commits/${sha}/check-runs?check_name=${CHECK_NAME}`,
  );
  if (!got || !Array.isArray(got.check_runs)) throw new Error(`check runs of ${sha} unreadable`);
  return laneOfCheckRuns(got.check_runs);
}

export function parseEscapeOf(body: string | null | undefined): number | undefined {
  const found = [...(body ?? "").matchAll(/^[ \t]*Escape-of:[ \t]*#(\d+)[ \t]*$/gim)];
  const numbers = new Set(found.map((m) => Number(m[1])));
  return numbers.size === 1 ? [...numbers][0] : undefined;
}

// Label events of code owners on PRs since `start`, from the repo-wide feed (newest
// first). The feed holds every actor's events, so a non-owner's removal changes nothing:
// only owners' `labeled` and `unlabeled` events are kept, oldest first, per issue.
async function ownerLabelEvents(
  client: GithubClient,
  repo: string,
  start: string,
  owners: Set<string>,
): Promise<Map<number, LabelEvent[]>> {
  const byIssue = new Map<number, LabelEvent[]>();
  for (let page = 1; ; page++) {
    if (page > MAX_EVENT_PAGES) {
      throw new Error(`more than ${MAX_EVENT_PAGES} pages of events since the window start`);
    }
    const list = await client.rest<GhRepoEvent[] | undefined>(
      "GET",
      `/repos/${repo}/issues/events?per_page=100&page=${page}`,
    );
    if (!Array.isArray(list)) throw new Error("the repo events cannot be read");
    let reached = list.length < 100; // the last page
    for (const e of list) {
      const at = Date.parse(e.created_at ?? "");
      if (!Number.isNaN(at) && at <= Date.parse(start)) {
        reached = true;
        continue;
      }
      const name = e.label?.name;
      if (e.event !== "labeled" && e.event !== "unlabeled") continue;
      if (typeof name !== "string" || !(LABELS as readonly string[]).includes(name)) continue;
      if (!owners.has((e.actor?.login ?? "").toLowerCase())) continue;
      const n = e.issue?.number;
      if (Number.isNaN(at) || typeof n !== "number") {
        throw new Error("a label event cannot be resolved to an issue and a date");
      }
      if (e.issue?.pull_request === undefined) continue; // an issue, not a PR
      const events = byIssue.get(n) ?? [];
      events.push({
        event: e.event,
        label: name,
        actor: e.actor?.login ?? undefined,
        createdAt: e.created_at ?? "",
      });
      byIssue.set(n, events);
    }
    if (reached) break;
  }
  for (const events of byIssue.values()) events.reverse(); // oldest first
  return byIssue;
}

// The PRs that an owner labelled with `label` (and whose label no owner removed).
async function labelled(
  client: GithubClient,
  repo: string,
  label: string,
  byIssue: Map<number, LabelEvent[]>,
  owners: string[],
): Promise<LabelledPr[]> {
  const out: LabelledPr[] = [];
  for (const [number, all] of byIssue) {
    const events = all.filter((e) => e.label === label);
    if (ownerLabelledAt(events, label, owners) === undefined) continue;
    const pr = await client.rest<GhPullRef | undefined>("GET", `/repos/${repo}/pulls/${number}`);
    if (!pr || pr.number !== number) throw new Error(`PR #${number} cannot be read`);
    let target: LabelledPr["target"];
    const named = label === "escaped-bug" ? parseEscapeOf(pr.body) : undefined;
    // An `Escape-of` that cannot be read (two numbers, or odd spacing) is not "names none":
    // the lane would be guessed. It fails the read, so every lane goes to N1.
    if (label === "escaped-bug" && named === undefined && /Escape-of:/i.test(pr.body ?? "")) {
      throw new Error(`PR #${number} has an Escape-of line that cannot be read`);
    }
    if (named !== undefined) {
      const t = await client.rest<GhPullRef | undefined>("GET", `/repos/${repo}/pulls/${named}`);
      if (!t || t.number !== named) throw new Error(`PR #${named} cannot be read`);
      target = { number: named, lane: await laneAt(client, repo, t.head?.sha) };
    }
    out.push({
      number,
      createdAt: pr.created_at ?? "",
      mergedAt: pr.merged_at ?? undefined,
      events,
      target,
      lane: await laneAt(client, repo, pr.head?.sha),
    });
  }
  return out;
}

async function windowStart(
  client: GithubClient,
  repo: string,
  base: string,
): Promise<string | undefined> {
  const list = await client.rest<GhListedCommit[] | undefined>(
    "GET",
    `/repos/${repo}/commits?path=${LEVELS_PATH}&sha=${encodeURIComponent(base)}&per_page=1`,
  );
  if (!Array.isArray(list)) throw new Error(`the history of ${LEVELS_PATH} cannot be read`);
  const first = list[0];
  return first?.commit?.committer?.date ?? first?.commit?.author?.date ?? undefined;
}

async function revertCommits(
  client: GithubClient,
  repo: string,
  commits: ListedCommit[],
): Promise<RevertCommit[]> {
  const out: RevertCommit[] = [];
  for (const c of commits) {
    const date = commitDate(c);
    const message = c.commit?.message ?? "";
    for (const m of message.matchAll(/This reverts commit ([0-9a-f]{7,40})/gi)) {
      const target = String(m[1]);
      const pulls = await client.rest<GhPullRef[] | undefined>(
        "GET",
        `/repos/${repo}/commits/${target}/pulls`,
      );
      if (!Array.isArray(pulls)) throw new Error(`the PRs of commit ${target} cannot be read`);
      const merged = pulls.find((p) => typeof p.merged_at === "string");
      out.push({
        date,
        target,
        pull: merged
          ? { number: merged.number, lane: await laneAt(client, repo, merged.head?.sha) }
          : undefined,
      });
    }
  }
  return out;
}

// Never throws: a read that fails is a result that puts every lane at N1.
export async function readDemotions(
  client: GithubClient,
  repo: string,
  base: string,
  codeOwners: string[],
): Promise<DemotionResult> {
  try {
    const start = await windowStart(client, repo, base);
    const owners = new Set(codeOwners.map((o) => o.toLowerCase()));
    const byIssue =
      start === undefined
        ? new Map<number, LabelEvent[]>()
        : await ownerLabelEvents(client, repo, start, owners);
    // One read of the base branch's commits since the window start, shared by two signals.
    const commits =
      start === undefined
        ? []
        : await client.paginate<ListedCommit>(
            `/repos/${repo}/commits?sha=${encodeURIComponent(base)}&since=${encodeURIComponent(start)}`,
          );
    const breaks =
      start === undefined
        ? { breaks: [], notes: [] }
        : await readMainBreaks(
            client,
            repo,
            commits,
            () => readPushRuns(client, repo, base, start),
            (sha) => laneAt(client, repo, sha),
            (date) => !Number.isNaN(Date.parse(date)) && Date.parse(date) > Date.parse(start),
          );
    const facts: DemotionFacts = {
      codeOwners,
      windowStart: start,
      revertCommits: await revertCommits(client, repo, commits),
      mainBreaks: breaks.breaks,
      mainBreakNotes: breaks.notes,
      reverted: await labelled(client, repo, "reverted", byIssue, codeOwners),
      escaped: await labelled(client, repo, "escaped-bug", byIssue, codeOwners),
    };
    return computeDemotions(facts);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reasons: [`demotion facts unreadable (${message}): every lane at N1`] };
  }
}
