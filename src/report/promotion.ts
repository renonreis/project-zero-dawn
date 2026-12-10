// F3.2 promotion rule. Pure: it decides which lane may move up one level, and the
// `promote` command turns that into a red PR. Red code on purpose (D7): only the
// engineer can raise autonomy, and an unclear input proposes nothing.

import { effectiveLevel, fileLevel, type LevelsLoad } from "../policy/levels.ts";
import { YELLOW_AUTO_ENABLED } from "../sobeck/config.ts";
import { type IncidentRead, isAgentPr, laneOf, type PrFact } from "./facts.ts";
import type { SuspectRead } from "./suspects.ts";

export const PROMOTION_MIN_PRS = 20;
export const PROMOTION_MIN_AGE_DAYS = 14;

const DAY_MS = 86_400_000;

export type PromotableLane = "green" | "yellow";
export const PROMOTABLE_LANES: readonly PromotableLane[] = ["green", "yellow"];

export type PromotionInput = {
  repo: string;
  now: Date;
  levels: LevelsLoad;
  // The date of the newest commit on main that touched policy/levels.json.
  levelsChangedAt: string | undefined;
  incidents: IncidentRead;
  // Suspect escapes: unlabelled doubts that block, but do not demote. Required, so a caller
  // that forgets to read them does not promote by accident.
  suspects: SuspectRead;
  prs: PrFact[]; // merged PRs of the repo; only agent PRs count
  // Yellow 2 to 3 is offered only while SOBECK's yellow gate is on, so a promotion never
  // points at a gate that is switched off. Defaults to the real switch; tests inject it.
  yellowAutoEnabled?: boolean;
};

export type LanePromotion = {
  lane: PromotableLane;
  fileLevel: number;
  effectiveLevel: number;
  // The level to write: effective level + 1, never file level + 1. Undefined when none.
  target: number | undefined;
  qualifies: boolean;
  // The file already says `target` (the lane is held below it by a demotion), so a PR
  // would change nothing. The engineer has to act by hand.
  noop: boolean;
  prs: PrFact[]; // the qualifying PRs, oldest first
  reasons: string[];
};

export function evaluatePromotion(input: PromotionInput): LanePromotion[] {
  return PROMOTABLE_LANES.map((lane) => evaluateLane(input, lane));
}

function evaluateLane(input: PromotionInput, lane: PromotableLane): LanePromotion {
  const result: LanePromotion = {
    lane,
    fileLevel: 1,
    effectiveLevel: 1,
    target: undefined,
    qualifies: false,
    noop: false,
    prs: [],
    reasons: [],
  };
  const no = (reason: string): LanePromotion => {
    result.reasons.push(reason);
    return result;
  };

  const { levels, incidents } = input;
  if (!levels.ok) return no(levels.reason);
  if (!levels.repos.has(input.repo.toLowerCase())) {
    return no(`policy/levels.json has no entry for ${input.repo}`);
  }
  result.fileLevel = fileLevel(levels, input.repo, lane);
  if (!incidents.ok) return no(`reverts and escapes unreadable: ${incidents.reasons.join("; ")}`);
  if (!input.suspects.ok) return no(`suspects unreadable: ${input.suspects.reasons.join("; ")}`);
  const demotions = lane === "green" ? incidents.green : incidents.yellow;
  result.effectiveLevel = effectiveLevel(result.fileLevel, demotions);

  // The legal moves are 1 to 2 (green and yellow) and yellow 2 to 3, the last only while
  // the yellow gate is switched on. Green has no level 3.
  const yellowOn = input.yellowAutoEnabled ?? YELLOW_AUTO_ENABLED;
  const legal =
    result.effectiveLevel === 1 || (lane === "yellow" && result.effectiveLevel === 2 && yellowOn);
  if (!legal) {
    return no(
      lane === "yellow" && result.effectiveLevel === 2
        ? "effective level is 2 and automatic yellow clearing is switched off: no legal move up"
        : `effective level is ${result.effectiveLevel}: no legal move up`,
    );
  }

  const changed = Date.parse(input.levelsChangedAt ?? "");
  if (Number.isNaN(changed))
    return no("the date of the last change to policy/levels.json is unknown");

  // PRs of this lane merged strictly after the last levels change. A merge date that
  // cannot be read keeps the PR here (it can still block) but never makes it mature.
  const since = input.prs.filter((p) => {
    if (!isAgentPr(p) || laneOf(p) !== lane || p.repo.toLowerCase() !== input.repo.toLowerCase()) {
      return false;
    }
    const at = Date.parse(p.mergedAt);
    return Number.isNaN(at) || at > changed;
  });
  const cutoff = input.now.getTime() - PROMOTION_MIN_AGE_DAYS * DAY_MS;
  const mature = since.filter((p) => Date.parse(p.mergedAt) <= cutoff);
  const hit = new Set(since.map((p) => p.number));
  const blocked = incidents.incidents.filter((i) => i.lane === lane && hit.has(i.pr));

  if (blocked.length > 0) {
    return no(
      `a revert or escape targets ${[...new Set(blocked.map((i) => `#${i.pr}`))].join(", ")}`,
    );
  }
  const open = input.suspects.suspects.filter((s) => s.lane === lane && hit.has(s.pr));
  if (open.length > 0) {
    return no(
      open
        .map((s) => `open suspect on #${s.pr} (${s.kind}) — label it not-escape or escaped-bug`)
        .join("; "),
    );
  }
  if (mature.length < PROMOTION_MIN_PRS) {
    return no(
      `${mature.length} agent PR(s) merged at least ${PROMOTION_MIN_AGE_DAYS} days ago since the last levels change (${since.length} merged in all); ${PROMOTION_MIN_PRS} needed`,
    );
  }
  result.prs = mature.sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
  result.target = result.effectiveLevel + 1;
  result.qualifies = true;
  result.noop = result.target === result.fileLevel;
  result.reasons.push(
    `${mature.length} agent PRs merged at least ${PROMOTION_MIN_AGE_DAYS} days ago, none reverted, escaped or under suspicion`,
  );
  return result;
}
