import type { GhFile } from "../../src/sobeck/files.ts";
import type { GithubClient } from "../../src/sobeck/github.ts";
import type { GhReview, PrFacts } from "../../src/sobeck/verdict.ts";
import { realPolicy } from "../helpers.ts";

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

export function review(login: string, state: string, commitId = HEAD): GhReview {
  return { state, commit_id: commitId, user: { login } };
}

export function facts(overrides: Partial<PrFacts> = {}): PrFacts {
  const files = overrides.files ?? [file("docs/a.md")];
  return {
    number: 7,
    headSha: HEAD,
    author: OWNER,
    headBranch: "zd/apollo/docs-a",
    files,
    changedFiles: files.length,
    reviews: [],
    codeOwners: [OWNER],
    botLogin: BOT,
    policy: realPolicy,
    baseRef: "main",
    defaultBranch: "main",
    headRepo: "renonreis/project-zero-dawn",
    repo: "renonreis/project-zero-dawn",
    ...overrides,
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
