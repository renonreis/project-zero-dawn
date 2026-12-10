// Housekeeping: delete the head branches of merged bot PRs. GitHub does not delete them
// when it merges through auto-merge, so they pile up. Pure selection; the caller deletes.

import { BOT_LOGIN, BRANCH_PATTERN } from "../sobeck/config.ts";

export type BranchRef = { name: string; sha: string };
export type MergedPr = { headRef: string; headSha: string; author: string; merged: boolean };

// A branch is deleted only when all hold: it is a zd/<function>/<slug> branch, a merged
// PR by the bot has it as head, and the branch still points at that PR's head commit
// (so nothing was pushed after the merge).
export function branchesToDelete(branches: BranchRef[], prs: MergedPr[]): string[] {
  const out: string[] = [];
  for (const b of branches) {
    if (!BRANCH_PATTERN.test(b.name)) continue;
    const pr = prs.find(
      (p) => p.headRef === b.name && p.merged && p.author === BOT_LOGIN && p.headSha === b.sha,
    );
    if (pr) out.push(b.name);
  }
  return out;
}
