import { parseLevels } from "../../src/policy/levels.ts";
import type { CommitFacts } from "../../src/sobeck/commits.ts";
import type { GhFile } from "../../src/sobeck/files.ts";
import type { GithubClient } from "../../src/sobeck/github.ts";
import type { GhReview, PrFacts } from "../../src/sobeck/verdict.ts";
import { realOwnership, realPolicy } from "../helpers.ts";

export const HEAD = "a".repeat(40);
export const OLD = "b".repeat(40);
export const OWNER = "renonreis";
export const BOT = "zd-factory-bot[bot]";

export function file(
  filename: string,
  patch = "@@ -0,0 +1 @@\n+text",
  status = "modified",
): GhFile {
  return { filename, status, patch };
}

export const trailers = (fn: string) =>
  `Zd-Function: ${fn}\nZd-Run: r-1\nZd-Spec: docs/scope/scope.md#x\nZd-Lane: green\nZd-Model: claude-sonnet-5-5`;

export const botMessage = (fn: string) => `${fn}(x): stage\n\n${trailers(fn)}\n`;

// A commit by the bot with the given function trailer and touched files.
export function botCommit(fn: string, filenames: string[], sha = HEAD): CommitFacts {
  return {
    sha,
    login: BOT,
    message: botMessage(fn),
    files: filenames.map((filename) => ({ filename })),
  };
}

export function review(login: string, state: string, commitId = HEAD): GhReview {
  return { state, commit_id: commitId, user: { login } };
}

export function facts(overrides: Partial<PrFacts> = {}): PrFacts {
  const files = overrides.files ?? [file("docs/guides/a.md")];
  const author = overrides.author ?? OWNER;
  // By default one commit by the PR author: the bot's commit follows the branch's function
  // and touches exactly the PR's files.
  const fn = /^zd\/([a-z]+)\//.exec(overrides.headBranch ?? "zd/apollo/docs-a")?.[1] ?? "apollo";
  const commits: CommitFacts[] =
    author === BOT
      ? [
          botCommit(
            fn,
            files.flatMap((f) => [
              f.filename,
              ...(f.previous_filename ? [f.previous_filename] : []),
            ]),
          ),
        ]
      : [{ sha: HEAD, login: author, message: "x" }];
  return {
    number: 7,
    headSha: HEAD,
    author: OWNER,
    headBranch: "zd/apollo/docs-a",
    files,
    changedFiles: files.length,
    reviews: [],
    commits,
    ownership: realOwnership,
    codeOwners: [OWNER],
    botLogin: BOT,
    policy: realPolicy,
    baseRef: "main",
    defaultBranch: "main",
    headRepo: "renonreis/project-zero-dawn",
    repo: "renonreis/project-zero-dawn",
    levels: { green: 2, yellow: 2, reasons: [] },
    ...overrides,
  };
}

// An `eval` status read from the head SHA: success by the bot, unless overridden.
export function evalStatus(
  over: { state?: string; creator?: string | undefined } = {},
): NonNullable<PrFacts["evalStatus"]> {
  return {
    read: true,
    found: true,
    state: over.state ?? "success",
    creator: "creator" in over ? over.creator : BOT,
  };
}

export type Call = {
  kind: "rest" | "paginate" | "graphql";
  method: string;
  path: string;
  body?: unknown;
};

// A fake GitHub client. `routes` maps "METHOD path" (or "GRAPHQL") to a response or a function.
export function fakeClient(routes: Record<string, unknown>): {
  client: GithubClient;
  calls: Call[];
} {
  const calls: Call[] = [];
  const answer = (key: string, body?: unknown): unknown => {
    if (!(key in routes)) return undefined;
    const value = routes[key];
    return typeof value === "function" ? (value as (b: unknown) => unknown)(body) : value;
  };
  const client: GithubClient = {
    async rest<T>(method: string, path: string, body?: unknown): Promise<T> {
      calls.push({ kind: "rest", method, path, body });
      return answer(`${method} ${path}`, body) as T;
    },
    async paginate<T>(path: string): Promise<T[]> {
      calls.push({ kind: "paginate", method: "GET", path });
      return (answer(`GET ${path}`) ?? []) as T[];
    },
    async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
      const name = /(enable|disable)PullRequestAutoMerge/.exec(query)?.[0] ?? "graphql";
      calls.push({ kind: "graphql", method: name, path: "", body: variables });
      return answer(`GRAPHQL ${name}`, variables) as T;
    },
  };
  return { client, calls };
}

// A levels file that grants repo `o/r` green N2 and yellow N2.
export const testLevels = parseLevels(
  JSON.stringify({ version: 1, repos: { "o/r": { green: 2, yellow: 2 } } }),
);

export const WINDOW_START = "2026-01-01T00:00:00Z";

export const eventsPath = (repo: string, page = 1) =>
  `/repos/${repo}/issues/events?per_page=100&page=${page}`;

// The demotion routes with nothing to find: a levels commit at WINDOW_START, no reverts
// since, and no label events.
export function demotionRoutes(repo: string, base = "main"): Record<string, unknown> {
  return {
    [`GET /repos/${repo}/commits?path=policy/levels.json&sha=${base}&per_page=1`]: [
      { sha: "c".repeat(40), commit: { committer: { date: WINDOW_START } } },
    ],
    [`GET /repos/${repo}/commits?sha=${base}&since=${encodeURIComponent(WINDOW_START)}`]: [],
    [`GET ${eventsPath(repo)}`]: [],
  };
}
