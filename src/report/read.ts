// The thin GitHub reader of the reports. Read-only: it only issues GET requests. Any
// failure throws, so a report never rests on a half-read list.

import { BOT } from "../gaia/github-app.ts";
import { parsePolicy } from "../policy/policy.ts";
import { parseCodeOwners } from "../sobeck/codeowners.ts";
import { CHECK_NAME, LEVELS_PATH } from "../sobeck/config.ts";
import type { LabelEvent } from "../sobeck/demotion.ts";
import { laneOfCheckRuns, readDemotions } from "../sobeck/demotion-read.ts";
import { type GithubClient, GithubError } from "../sobeck/github.ts";
import {
  type IncidentRead,
  incidentsFromDemotion,
  isAgentPr,
  laneOf,
  type PrFact,
} from "./facts.ts";
import {
  type CommitFact,
  criterionIds,
  criterionSuspects,
  evalSuites,
  evalSuspect,
  gateCommits,
  isRevertMessage,
  isSpecPath,
  namedCauses,
  parseBlame,
  parseDiff,
  promotableLane,
  REWORK_DAYS,
  resolveSuspects,
  reworkSuspects,
  type Suspect,
  type SuspectRead,
  standingOf,
} from "./suspects.ts";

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

// ---- suspects ----

export type GitExec = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string },
) => { status: number; stdout: string; stderr: string };

// Most commits of first-parent origin/main that one suspects read will diff and blame.
export const MAX_SUSPECT_COMMITS = 1000;
// Suite records older than this are not bisected again.
export const EVAL_SUITE_DAYS = 30;
const BASELINE_FILE = "evals/baseline.json";
const DAY_MS = 86_400_000;

type GhEvent = {
  event?: string;
  created_at?: string;
  actor?: { login?: string } | null;
  label?: { name?: string } | null;
};

// Every read here is local git or a GET. Any failure throws and becomes `ok: false`, so a
// promotion never rests on a half-read list of suspects.
export async function readSuspects(
  client: GithubClient,
  repo: string,
  prs: PrFact[],
  opts: { git: GitExec; cwd: string; now: Date; records: unknown[]; base?: string },
): Promise<SuspectRead> {
  const base = opts.base ?? "main";
  const ref = `origin/${base}`;
  const git = (args: string[], what: string): string => {
    const r = opts.git("git", args, { cwd: opts.cwd });
    if (r.status !== 0) {
      throw new Error(`${what} failed: ${r.stderr.trim().split("\n")[0] ?? ""}`);
    }
    return r.stdout;
  };
  try {
    git(["fetch", "-q", "origin", base], "git fetch");
    const owners = parseCodeOwners(await readRepoFile(client, repo, ".github/CODEOWNERS", base));

    // The merged PR of a commit of the base branch, read once.
    const prCache = new Map<string, number | undefined>();
    const prOf = async (sha: string): Promise<number | undefined> => {
      if (prCache.has(sha)) return prCache.get(sha);
      const pulls = await client.rest<
        { number?: number; merged_at?: string | null; base?: { ref?: string } }[] | undefined
      >("GET", `/repos/${repo}/commits/${sha}/pulls`);
      if (!Array.isArray(pulls)) throw new Error(`the PRs of commit ${sha} cannot be read`);
      const hit = pulls.find((p) => typeof p.merged_at === "string" && p.base?.ref === base);
      prCache.set(sha, hit?.number);
      return hit?.number;
    };

    const found: Suspect[] = [];
    const notes: string[] = [];
    // Only green and yellow PRs: red has no level, so a doubt there would only be noise.
    const candidates = prs.filter(
      (p) =>
        isAgentPr(p) &&
        promotableLane(p) &&
        p.repo === repo.toLowerCase() &&
        !Number.isNaN(Date.parse(p.mergedAt)),
    );
    if (candidates.length > 0) {
      found.push(...(await reworkAndCriteria(candidates)));
    }

    async function reworkAndCriteria(cands: PrFact[]): Promise<Suspect[]> {
      const merged = cands.map((p) => Date.parse(p.mergedAt));
      const earliest = Math.min(...merged);
      const inWindow = (date: string) => {
        const t = Date.parse(date);
        return merged.some((m) => t >= m && t - m <= REWORK_DAYS * DAY_MS);
      };
      const log = git(
        [
          "log",
          "--first-parent",
          "--format=%H%x1f%cI%x1f%B%x1e",
          `--since=${new Date(earliest).toISOString()}`,
          ref,
        ],
        "git log",
      );
      const listed = log
        .split("\x1e")
        .map((chunk) => chunk.replace(/^\n/, ""))
        .filter((chunk) => chunk !== "")
        .map((chunk) => {
          const [sha = "", date = "", message = ""] = chunk.split("\x1f");
          return { sha, date, message };
        });
      if (listed.length > MAX_SUSPECT_COMMITS) {
        throw new Error(`more than ${MAX_SUSPECT_COMMITS} commits on ${ref} since the first PR`);
      }
      const numbers = new Set(cands.map((p) => p.number));
      const facts: CommitFact[] = [];
      for (const c of listed) {
        if (isRevertMessage(c.message) || !inWindow(c.date)) continue;
        const diff = git(
          [
            "-c",
            "core.quotepath=off",
            "diff",
            "-U0",
            "--no-renames",
            "--no-ext-diff",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            `${c.sha}^`,
            c.sha,
          ],
          `git diff ${c.sha}`,
        );
        const hunks = parseDiff(diff);
        const removedCriteria: CommitFact["removedCriteria"] = [];
        const byFile = new Map<string, typeof hunks>();
        for (const h of hunks) {
          if (isSpecPath(h.file)) {
            const ids = h.removed.flatMap(criterionIds);
            if (ids.length > 0) removedCriteria.push({ file: h.file, ids });
          }
          if (h.file.endsWith(".md")) continue; // docs are not rework
          byFile.set(h.file, [...(byFile.get(h.file) ?? []), h]);
        }
        const blamed = new Set<number>();
        for (const [file, list] of byFile) {
          const out = git(
            [
              "blame",
              "--porcelain",
              ...list.flatMap((h) => ["-L", `${h.oldStart},+${h.oldCount}`]),
              `${c.sha}^`,
              "--",
              file,
            ],
            `git blame ${file}`,
          );
          // A line older than every candidate cannot belong to one of them (1 day of slack).
          const shas = new Set(
            parseBlame(out)
              .filter((b) => b.time === undefined || b.time * 1000 >= earliest - DAY_MS)
              .map((b) => b.sha),
          );
          for (const sha of shas) {
            const n = await prOf(sha);
            if (n !== undefined && numbers.has(n)) blamed.add(n);
          }
        }
        const needsPr = blamed.size > 0 || removedCriteria.length > 0;
        facts.push({
          sha: c.sha,
          date: c.date,
          message: c.message,
          pr: needsPr ? await prOf(c.sha) : undefined,
          blamedPrs: [...blamed],
          removedCriteria,
        });
      }
      return [...reworkSuspects(cands, facts), ...criterionSuspects(cands, facts)];
    }

    // Eval: a regression in a recent suite on main, bisected to the PRs that touched the
    // eval paths between the baseline and that run.
    const recent = evalSuites(opts.records).filter(
      (s) => opts.now.getTime() - Date.parse(s.at) <= EVAL_SUITE_DAYS * DAY_MS,
    );
    if (recent.length > 0) {
      const loaded = parsePolicy(git(["show", `${ref}:policy/risk.json`], "git show policy"));
      if (!loaded.ok) throw new Error(loaded.reason);
      for (const suite of recent) {
        if (suite.baselineSha === undefined) {
          notes.push(
            `eval regression in the suite at ${suite.sha.slice(0, 7)} has no baseline commit, so it was not bisected`,
          );
          continue;
        }
        const log = git(
          [
            "log",
            "--first-parent",
            "--name-only",
            "--format=%x1e%H",
            `${suite.baselineSha}..${suite.sha}`,
            "--",
          ],
          "git log eval range",
        );
        const culprits: (number | undefined)[] = [];
        for (const sha of gateCommits(log, loaded.policy.evalGate, BASELINE_FILE)) {
          culprits.push(await prOf(sha));
        }
        const r = evalSuspect(suite, culprits, prs);
        if (r.note !== undefined) notes.push(r.note);
        if (
          r.suspect !== undefined &&
          !found.some((f) => f.pr === r.suspect?.pr && f.kind === "eval")
        ) {
          found.push(r.suspect);
        }
      }
    }

    // Diagnosis: MINERVA named a commit of main as the cause of a failed run. The PR that
    // brought the commit in is the suspect, when it is a green or yellow agent PR.
    const byNumber = new Map(candidates.map((p) => [p.number, p]));
    for (const c of namedCauses(opts.records, opts.now)) {
      const n = await prOf(c.sha);
      const pr = n === undefined ? undefined : byNumber.get(n);
      if (pr === undefined || found.some((f) => f.pr === pr.number && f.kind === "diagnosis")) {
        continue;
      }
      found.push({
        pr: pr.number,
        lane: laneOf(pr),
        kind: "diagnosis",
        detail: `MINERVA named ${c.sha.slice(0, 7)} as the cause of task ${c.task}'s failure`,
        at: c.at,
      });
    }

    // What the owners said on each suspected PR.
    const standing = new Map<number, ReturnType<typeof standingOf>>();
    for (const n of new Set(found.map((s) => s.pr))) {
      const events = await client.paginate<GhEvent>(`/repos/${repo}/issues/${n}/events`);
      const labels: LabelEvent[] = events.flatMap((e) =>
        (e.event === "labeled" || e.event === "unlabeled") &&
        (e.label?.name === "not-escape" || e.label?.name === "escaped-bug")
          ? [
              {
                event: e.event,
                label: e.label.name,
                actor: e.actor?.login ?? undefined,
                createdAt: e.created_at ?? "",
              },
            ]
          : [],
      );
      standing.set(n, standingOf(labels, owners));
    }
    return resolveSuspects(found, (n) => standing.get(n) ?? "open", notes);
  } catch (error) {
    return { ok: false, reasons: [error instanceof Error ? error.message : String(error)] };
  }
}
