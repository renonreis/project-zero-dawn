// The review gate (F4.2). For a yellow PR, every reviewer of the required set (F4.1) must
// have a `review/<family>` status on the head SHA that is `success` and was created by the
// bot. The set comes from `requiredReviewers`, shared with GAIA. `reviewGateHolds` is
// pure; `readReviewStatuses` is the only request, and run.ts calls it for yellow PRs only.

import { REVIEW_CONTEXTS, type Reviewer } from "../policy/reviewers.ts";
import { type BotStatusFacts, readBotStatus } from "./bot-status.ts";
import type { GithubClient } from "./github.ts";

// The newest status of each required context, keyed by context.
export type ReviewStatusFacts = Record<string, BotStatusFacts>;

export async function readReviewStatuses(
  client: GithubClient,
  repo: string,
  sha: string,
  reviewers: readonly Reviewer[],
): Promise<ReviewStatusFacts> {
  const out: ReviewStatusFacts = {};
  for (const reviewer of reviewers) {
    const context = REVIEW_CONTEXTS[reviewer];
    out[context] = await readBotStatus(client, repo, sha, context);
  }
  return out;
}

// One reason per reviewer that does not pass. An empty list means every required review
// passed. An empty required set is itself a hold: it cannot happen with a readable PR.
export function reviewGateHolds(
  reviewers: readonly Reviewer[],
  statuses: ReviewStatusFacts | undefined,
  botLogin: string,
): string[] {
  if (reviewers.length === 0) return ["review gate: the required reviewer set is empty"];
  const holds: string[] = [];
  for (const reviewer of reviewers) {
    const context = REVIEW_CONTEXTS[reviewer];
    const status = statuses?.[context];
    const say = (why: string) => holds.push(`review gate: ${context}: ${why}`);
    if (status === undefined) say("the status was not read");
    else if (!status.read) say(`the status could not be read (${status.error})`);
    else if (!status.found) say("no status on the head commit");
    else if (status.state !== "success") say(`the newest status is ${status.state}`);
    else if (status.creator?.toLowerCase() !== botLogin.toLowerCase()) {
      say(`created by ${status.creator ?? "an unknown account"}, not the bot`);
    }
  }
  return holds;
}
