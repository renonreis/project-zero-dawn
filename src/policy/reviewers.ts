// Who must review a PR (F4.1), and the commit status context of each reviewer. Pure, and
// free of GAIA runtime code, so that GAIA (which posts the statuses) and SOBECK (which
// reads them) share one rule. Red: it decides what the gate asks for.

import { parseTrailers } from "../githooks/tracking.ts";
import { BOT_LOGIN } from "../sobeck/config.ts";

export type Reviewer = "opus" | "sonnet";
export const REVIEWERS: readonly Reviewer[] = ["opus", "sonnet"];
export const REVIEW_CONTEXTS: Readonly<Record<Reviewer, string>> = {
  opus: "review/opus",
  sonnet: "review/sonnet",
};

export type ReviewCommit = { login: string | undefined; message: string };
export type RequiredReviewers = { ok: true; reviewers: Reviewer[] } | { ok: false; reason: string };

const MODEL = /^claude-(opus|sonnet|haiku)(-[a-z0-9.-]+)?$/;

// The contrasting model: Sonnet reviews Opus, Opus reviews Sonnet and Haiku.
// A bot commit adds the reviewer of its `Zd-Model` family. Any other commit, and a bot
// commit with `claude-none` (written by code), adds Opus. A bot commit whose `Zd-Model`
// cannot be read is an error, never a guess.
export function requiredReviewers(
  commits: readonly ReviewCommit[],
  botLogin: string = BOT_LOGIN,
): RequiredReviewers {
  if (!Array.isArray(commits) || commits.length === 0) {
    return { ok: false, reason: "no commits could be read" };
  }
  const bot = botLogin.toLowerCase();
  const set = new Set<Reviewer>();
  for (const commit of commits) {
    if (typeof commit?.login !== "string" || commit.login.toLowerCase() !== bot) {
      set.add("opus");
      continue;
    }
    const values = parseTrailers(String(commit.message)).get("Zd-Model") ?? [];
    const model = values.length === 1 ? values[0] : undefined;
    if (model === undefined) {
      return { ok: false, reason: `a bot commit has ${values.length} Zd-Model trailers, not 1` };
    }
    if (model === "claude-none") {
      set.add("opus");
      continue;
    }
    const family = MODEL.exec(model)?.[1];
    if (family === undefined)
      return { ok: false, reason: `Zd-Model "${model.slice(0, 60)}" is not readable` };
    set.add(family === "opus" ? "sonnet" : "opus");
  }
  return { ok: true, reviewers: REVIEWERS.filter((r) => set.has(r)) };
}
