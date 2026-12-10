// Safe rebase of stacked PRs (F2.6). When a dependency PR merges, the PR stacked on it is
// behind main. The queue rebases it only when nothing can be lost: the bot opened it, it has
// no review, its head is a branch of this repo, and its base is main. The work happens in a
// scratch worktree, with no hooks, no install and no scripts. Any conflict leaves the PR
// untouched. The push is the bot's, and it only replaces the head the queue saw.

import type { Exec } from "../gaia/run.ts";
import { BOT_LOGIN, BRANCH_PATTERN } from "../sobeck/config.ts";

export type OpenPr = {
  number: number;
  headRef: string;
  headSha: string;
  headRepo: string; // owner/name, lower case
  base: string;
  author: string;
  title: string;
  url: string;
};

export type RebaseReader = {
  reviewCount: (number: number) => Promise<number>;
  behindBy: (headSha: string) => Promise<number>;
};

export type RebaseResult = {
  pr: number;
  result: "rebased" | "skipped" | "needs-engineer-rebase" | "conflict" | "error";
  reason: string;
};

export type RebaseDeps = {
  exec: Exec;
  reader: RebaseReader;
  botEnv: () => Promise<{ env: NodeJS.ProcessEnv; revoke: () => Promise<void> }>;
  mkTmp: () => string; // a new empty directory
  rmTmp: (path: string) => void;
  log: (message: string) => void;
};

export const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

// Why a PR may not be rebased by the queue, or undefined when the first checks pass.
export function ineligible(pr: OpenPr, repo: string): string | undefined {
  if (pr.author !== BOT_LOGIN) return "the author is not the bot";
  if (!pr.headRef.startsWith("zd/") || !BRANCH_PATTERN.test(pr.headRef))
    return "the head is not a zd/<function>/<slug> branch";
  if (pr.headRepo !== repo.toLowerCase()) return "the head is not a branch of this repo";
  if (pr.base !== "main") return "the base is not main";
  return undefined;
}

export async function rebasePrs(
  deps: RebaseDeps,
  repoDir: string,
  repo: string,
  candidates: OpenPr[],
): Promise<RebaseResult[]> {
  const results: RebaseResult[] = [];
  const todo: OpenPr[] = [];
  for (const pr of candidates) {
    const why = ineligible(pr, repo);
    if (why !== undefined) {
      results.push({ pr: pr.number, result: "skipped", reason: why });
      continue;
    }
    try {
      if ((await deps.reader.behindBy(pr.headSha)) === 0) {
        results.push({ pr: pr.number, result: "skipped", reason: "not behind main" });
      } else if ((await deps.reader.reviewCount(pr.number)) > 0) {
        results.push({
          pr: pr.number,
          result: "needs-engineer-rebase",
          reason: "it has a review, and a rebase would drop an approval",
        });
      } else {
        todo.push(pr);
      }
    } catch (error) {
      results.push({ pr: pr.number, result: "error", reason: message(error) });
    }
  }
  if (todo.length === 0) return results;

  const bot = await deps.botEnv();
  try {
    for (const pr of todo) results.push(await rebaseOne(deps, bot.env, repoDir, pr));
  } finally {
    await bot.revoke();
  }
  return results;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function rebaseOne(
  deps: RebaseDeps,
  env: NodeJS.ProcessEnv,
  repoDir: string,
  pr: OpenPr,
): Promise<RebaseResult> {
  // Every git command goes through here, so none of them can run a hook.
  const git = (args: string[], cwd: string) =>
    deps.exec("git", [...NO_HOOKS, ...args], { cwd, env });
  const branch = pr.headRef;
  const tmp = deps.mkTmp();
  const worktree = `${tmp}/wt`;
  let added = false;
  const fail = (result: RebaseResult["result"], reason: string): RebaseResult => ({
    pr: pr.number,
    result,
    reason,
  });
  try {
    const fetched = git(
      [
        "fetch",
        "-q",
        "origin",
        "+refs/heads/main:refs/remotes/origin/main",
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      repoDir,
    );
    if (fetched.status !== 0) return fail("error", `fetch failed: ${first(fetched.stderr)}`);
    const head = git(["rev-parse", `refs/remotes/origin/${branch}`], repoDir).stdout.trim();
    if (head !== pr.headSha) return fail("skipped", "the head moved since it was read");

    const wt = git(["worktree", "add", "-q", "--detach", worktree, `origin/${branch}`], repoDir);
    if (wt.status !== 0) return fail("error", `worktree add failed: ${first(wt.stderr)}`);
    added = true;

    const rebase = git(["rebase", "origin/main"], worktree);
    if (rebase.status !== 0) {
      git(["rebase", "--abort"], worktree);
      return fail("conflict", "the rebase has a conflict; the PR was left untouched");
    }
    const push = git(
      [
        "push",
        "-q",
        `--force-with-lease=${branch}:${pr.headSha}`,
        "origin",
        `HEAD:refs/heads/${branch}`,
      ],
      worktree,
    );
    if (push.status !== 0) return fail("error", `push refused: ${first(push.stderr)}`);
    deps.log(`rebased #${pr.number} onto main`);
    return fail("rebased", "rebased onto main and pushed with --force-with-lease");
  } catch (error) {
    return fail("error", message(error));
  } finally {
    if (added) git(["worktree", "remove", "--force", worktree], repoDir);
    git(["worktree", "prune"], repoDir);
    deps.rmTmp(tmp);
  }
}

const first = (text: string) => text.trim().split("\n")[0] ?? "";
