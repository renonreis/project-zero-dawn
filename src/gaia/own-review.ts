// After a GAIA run opens a PR, the run reviews its own PR when the PR is yellow (F4.1).
// The lane is computed with the control copy's policy over the PR's changed files, so the
// PR cannot change the rule that decides whether it is reviewed. A failure here never
// changes the run's outcome: it is logged and returned as a note for the final record.

import { laneOfDiff } from "../policy/lane.ts";
import { loadPolicyFile } from "../policy/policy.ts";
import { addedLinesByFile, parseNameStatus, withAddedLines } from "./diff.ts";
import type { Deps, Paths } from "./run.ts";

// What the caller can run: one review of PR `pr`, within these caps.
export type ReviewPr = (a: { pr: number; maxOutputTokens: number; maxWallMs: number }) => Promise<{
  outputTokens: number;
  usageLimit: boolean;
  states: string[]; // "review/opus: success"
  errors: string[];
}>;

export type OwnReview = {
  outputTokens: number;
  note: string; // goes to the log and the final record
};

export const prNumber = (url: string | undefined): number | undefined => {
  const m = /\/pull\/(\d+)\s*$/.exec(url ?? "");
  return m ? Number(m[1]) : undefined;
};

// The overall lane of `HEAD` against origin/main in `worktree`, or an error text.
export function prLane(deps: Deps, paths: Paths, worktree: string): string {
  const range = "origin/main...HEAD";
  const names = deps.exec("git", ["diff", "--name-status", "-M", "-z", range], { cwd: worktree });
  const patch = deps.exec("git", ["diff", "-U0", "--no-color", "-M", range], { cwd: worktree });
  if (names.status !== 0 || patch.status !== 0) throw new Error("git diff failed");
  const entries = withAddedLines(parseNameStatus(names.stdout), addedLinesByFile(patch.stdout));
  return laneOfDiff(loadPolicyFile(`${paths.control}/policy/risk.json`), entries).lane;
}

// Never throws. Returns undefined when no review was due.
export async function reviewOwnPr(
  deps: Deps,
  paths: Paths,
  a: {
    worktree: string;
    prUrl: string | undefined;
    maxOutputTokens: number; // what the run has left
    maxWallMs: number;
  },
): Promise<OwnReview | undefined> {
  try {
    const pr = prNumber(a.prUrl);
    if (pr === undefined || deps.reviewPr === undefined) return undefined;
    if (prLane(deps, paths, a.worktree) !== "yellow") return undefined;
    if (a.maxOutputTokens <= 0 || a.maxWallMs <= 0) {
      // No status is posted, so the night loop can still review this head.
      const note = `review of #${pr} skipped: the run has no caps left`;
      deps.log(note);
      return { outputTokens: 0, note };
    }
    const got = await deps.reviewPr({
      pr,
      maxOutputTokens: a.maxOutputTokens,
      maxWallMs: a.maxWallMs,
    });
    const parts = [...got.states, ...got.errors.map((e) => `error: ${e}`)];
    if (got.usageLimit) parts.push("usage limit");
    const note = `review of #${pr}: ${parts.length > 0 ? parts.join("; ") : "nothing to review"}`;
    deps.log(note);
    return { outputTokens: got.outputTokens, note };
  } catch (error) {
    const note = `review failed: ${error instanceof Error ? error.message : String(error)}`;
    deps.log(note);
    return { outputTokens: 0, note };
  }
}
