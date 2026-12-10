// Demotion (F3.2): the effective level of a lane is its file level minus the reverts and
// escapes in that lane since the last change to policy/levels.json. This module is pure.
// run.ts and demotion-read.ts fetch the facts. Anything unclear makes every lane N1.

import { effectiveLevel, fileLevel, type LevelsLoad } from "../policy/levels.ts";

// A label event of a PR (`GET /issues/{n}/events`, kinds `labeled` and `unlabeled`).
export type LabelEvent = {
  event: string;
  label: string;
  actor: string | undefined;
  createdAt: string;
};

// A PR that carries the label in question, with what it takes to place it in a lane.
export type LabelledPr = {
  number: number;
  createdAt: string;
  mergedAt: string | undefined;
  events: LabelEvent[];
  // `reverted`: unused. `escaped-bug`: the PR that its body names with `Escape-of: #n`;
  // undefined when it names none, and then the labelled PR is the escape of itself.
  // `lane` comes from SOBECK's check run, and is undefined when there is none.
  target: { number: number; lane: string | undefined } | undefined;
  lane: string | undefined; // this PR's own lane (for `reverted`)
};

// A commit on the base branch since the window start that says `This reverts commit <sha>`.
export type RevertCommit = {
  date: string;
  target: string; // the reverted sha
  pull: { number: number; lane: string | undefined } | undefined; // undefined: maps to no PR
};

// A commit on the base branch whose `checks` run failed right after its parent's passed,
// and that a bot PR merged. `pull` is undefined when a bot commit maps to no merged PR.
export type MainBreak = {
  date: string;
  sha: string;
  pull: { number: number; lane: string | undefined } | undefined;
};

export type DemotionFacts = {
  codeOwners: string[];
  windowStart: string | undefined; // date of the last commit that touched policy/levels.json
  revertCommits: RevertCommit[];
  mainBreaks?: MainBreak[]; // absent means none
  mainBreakNotes?: string[]; // commits that were skipped, and why (shown, never demoting)
  reverted: LabelledPr[]; // PRs found by label `reverted`
  escaped: LabelledPr[]; // PRs found by label `escaped-bug`
};

export type DemotionResult =
  | { ok: true; green: number; yellow: number; reasons: string[] }
  | { ok: false; reasons: string[] };

const EPOCH = "1970-01-01T00:00:00Z";
// An unreadable date counts as later, so a bad date can only demote, never spare.
const later = (a: string, b: string) => {
  const [x, y] = [Date.parse(a), Date.parse(b)];
  return Number.isNaN(x) || Number.isNaN(y) || x > y;
};

// The time a code owner's label stands from, or undefined when it does not stand. Events
// run oldest first. Only a code owner's events count: an owner's `labeled` sets the
// label, and only an owner's `unlabeled` clears it. Everyone else is ignored.
export function ownerLabelledAt(
  events: LabelEvent[],
  label: string,
  codeOwners: string[],
): string | undefined {
  const owners = new Set(codeOwners.map((o) => o.toLowerCase()));
  let at: string | undefined;
  for (const e of events) {
    if (e.label !== label || e.actor === undefined || !owners.has(e.actor.toLowerCase())) continue;
    if (e.event === "labeled") at = e.createdAt;
    else if (e.event === "unlabeled") at = undefined;
  }
  return at;
}

export function computeDemotions(facts: DemotionFacts): DemotionResult {
  try {
    const start = facts.windowStart;
    if (start === undefined || Number.isNaN(Date.parse(start))) {
      return { ok: false, reasons: ["levels window start unknown: every lane at N1"] };
    }
    const lanes: Record<string, string[]> = { green: [], yellow: [] };
    const seenReverts = new Set<number>();
    const seenEscapes = new Set<number>();
    const problems: string[] = [];
    const add = (
      kind: string,
      pr: number,
      lane: string | undefined,
      seen: Set<number>,
      label = `${kind} #${pr}`,
    ) => {
      if (lane === undefined) {
        problems.push(`${kind} #${pr} has no SOBECK verdict lane`);
      } else if (!seen.has(pr)) {
        seen.add(pr);
        lanes[lane]?.push(label); // red (and anything unknown) has no level
      }
    };

    for (const c of facts.revertCommits) {
      if (!later(c.date, start)) continue;
      if (c.pull === undefined) {
        problems.push(`revert of ${c.target} maps to no PR`);
        continue;
      }
      add("revert of PR", c.pull.number, c.pull.lane, seenReverts);
    }
    // A PR that was reverted and also broke main is already in `seenReverts`: it counts once.
    for (const b of facts.mainBreaks ?? []) {
      if (!later(b.date, start)) continue;
      if (b.pull === undefined) {
        problems.push(`main broke at ${b.sha} and maps to no PR`);
        continue;
      }
      const lane = b.pull.lane;
      add("main-break", b.pull.number, lane, seenReverts, `main-break #${b.pull.number} (${lane})`);
    }
    for (const pr of facts.reverted) {
      const at = ownerLabelledAt(pr.events, "reverted", facts.codeOwners);
      if (at !== undefined && later(at, start)) add("reverted PR", pr.number, pr.lane, seenReverts);
    }
    for (const pr of facts.escaped) {
      if (ownerLabelledAt(pr.events, "escaped-bug", facts.codeOwners) === undefined) continue;
      const inWindow = later(pr.createdAt, start) || later(pr.mergedAt ?? EPOCH, start);
      if (!inWindow) continue;
      // No `Escape-of` means the labelled PR shipped the bug itself (a suspect that an owner
      // confirmed): its own lane takes the demotion.
      const target = pr.target ?? { number: pr.number, lane: pr.lane };
      add(`escape PR #${pr.number} of PR`, target.number, target.lane, seenEscapes);
    }

    if (problems.length > 0) {
      return { ok: false, reasons: problems.map((p) => `${p}: every lane at N1`) };
    }
    const reasons = Object.entries(lanes)
      .filter(([, found]) => found.length > 0)
      .map(([lane, found]) => `${lane} demoted by ${found.length} (${found.join(", ")})`);
    reasons.push(...(facts.mainBreakNotes ?? []));
    return {
      ok: true,
      green: lanes.green?.length ?? 0,
      yellow: lanes.yellow?.length ?? 0,
      reasons,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reasons: [`demotion error: ${message}: every lane at N1`] };
  }
}

export type EffectiveLevels = { green: number; yellow: number; reasons: string[] };

// File levels minus demotions. A failed computation or an unreadable file gives N1.
export function resolveLevels(
  load: LevelsLoad,
  repo: string,
  result: DemotionResult,
): EffectiveLevels {
  const reasons = [...result.reasons];
  if (!load.ok) reasons.push(load.reason);
  if (!result.ok) return { green: 1, yellow: 1, reasons };
  return {
    green: effectiveLevel(fileLevel(load, repo, "green"), result.green),
    yellow: effectiveLevel(fileLevel(load, repo, "yellow"), result.yellow),
    reasons,
  };
}

export const failedLevels = (reason: string): EffectiveLevels => ({
  green: 1,
  yellow: 1,
  reasons: [reason],
});
