import { laneOfDiff } from "../policy/lane.ts";
import type { OwnershipLoad } from "../policy/ownership.ts";
import { LANES_BY_RISK, type Lane, type PolicyLoad } from "../policy/policy.ts";
import { requiredReviewers } from "../policy/reviewers.ts";
import { type CommitFacts, checkCommits } from "./commits.ts";
import { BRANCH_PATTERN, MAX_FILES, YELLOW_AUTO_ENABLED } from "./config.ts";
import type { EffectiveLevels } from "./demotion.ts";
import { type EvalStatusFacts, evalGateHold, evalGateRequired } from "./eval-gate.ts";
import { type GhFile, mapFile } from "./files.ts";
import { type ReviewStatusFacts, reviewGateHolds } from "./review-gate.ts";
import { judgeThread, type ThreadFacts } from "./thread.ts";
import { checkTriggers, type ManifestReads } from "./triggers.ts";

// One entry of `GET /pulls/{n}/reviews`.
export type GhReview = {
  state: string;
  commit_id?: string | null;
  user?: { login?: string } | null;
};

export type PrFacts = {
  number: number;
  headSha: string;
  author: string;
  headBranch: string;
  files: GhFile[];
  changedFiles: number;
  reviews: GhReview[];
  commits: CommitFacts[];
  thread?: ThreadFacts; // read by run.ts, only when the bot commits name a docs/specs/<id>.md
  ownership: OwnershipLoad;
  codeOwners: string[];
  botLogin: string;
  policy: PolicyLoad;
  baseRef: string; // the PR's base branch
  defaultBranch: string;
  headRepo: string; // owner/name the head branch lives in (differs for forks)
  repo: string; // this repo, owner/name
  levels: EffectiveLevels; // effective levels of green and yellow (file level minus demotions)
  // The `eval` commit status of the head SHA, read by run.ts only when the PR touches an
  // `evalGate` path. Missing when it is needed means the PR is held.
  evalStatus?: EvalStatusFacts;
  // The `review/<family>` statuses of the head SHA, read by run.ts only for a yellow PR.
  reviewStatuses?: ReviewStatusFacts;
  // The manifests the PR changes, at the base and the head (F4.3), read by run.ts only
  // when a changed file matches `yellowTriggers.dependencyManifests`.
  manifests?: ManifestReads;
};

// Test seam: run.ts never passes options, so the real constant decides.
export type VerdictOptions = { yellowAutoEnabled?: boolean };

export type PerFile = { path: string; lane: Lane; reason: string };

export type Verdict = {
  lane: Lane;
  cleared: boolean;
  reasons: string[];
  labels: string[];
  perFile: PerFile[];
  levels: { green: number; yellow: number };
};

function rank(lane: Lane): number {
  return LANES_BY_RISK.length - LANES_BY_RISK.indexOf(lane);
}

const failClosed = (reason: string): Verdict => ({
  lane: "red",
  cleared: false,
  reasons: [reason],
  labels: ["lane:red"],
  perFile: [],
  levels: { green: 1, yellow: 1 },
});

// Does a code owner's approval stand on the current head?
export function codeOwnerApproval(
  reviews: GhReview[],
  headSha: string,
  codeOwners: string[],
): { approved: boolean; by: string[] } {
  const owners = new Set(codeOwners.map((o) => o.toLowerCase()));
  const latest = new Map<string, GhReview>();
  for (const review of reviews) {
    const login = review.user?.login;
    if (typeof login !== "string" || login === "") continue;
    // A plain comment (or a pending draft) does not change what a reviewer decided.
    if (review.state === "COMMENTED" || review.state === "PENDING") continue;
    latest.set(login.toLowerCase(), review);
  }
  const by: string[] = [];
  for (const [login, review] of latest) {
    if (review.state === "APPROVED" && review.commit_id === headSha && owners.has(login)) {
      by.push(login);
    }
  }
  return { approved: by.length > 0, by };
}

function judge(facts: PrFacts, options: VerdictOptions): Verdict {
  const reasons: string[] = [];
  const perFile: PerFile[] = [];
  let lane: Lane = "green";
  const raise = (to: Lane) => {
    if (rank(to) > rank(lane)) lane = to;
  };

  if (!Array.isArray(facts.files)) return failClosed("file list is not a list");
  const count = facts.files.length;
  if (count >= MAX_FILES || count !== facts.changedFiles) {
    raise("red");
    reasons.push(`truncated file list (${count} collected, ${facts.changedFiles} changed)`);
  }

  for (const file of facts.files) {
    const mapped = mapFile(file);
    if (mapped.forcedRed !== undefined) {
      raise("red");
      perFile.push({ path: mapped.path, lane: "red", reason: mapped.forcedRed });
    } else if (mapped.entry) {
      const result = laneOfDiff(facts.policy, [mapped.entry]);
      raise(result.lane);
      perFile.push({ path: mapped.path, lane: result.lane, reason: result.reason });
    }
  }
  if (count === 0) {
    // Nothing to judge from files: let the policy say (it is red when it is unreadable).
    const result = laneOfDiff(facts.policy, []);
    raise(result.lane);
    reasons.push(result.reason);
  } else if (!facts.policy.ok) {
    raise("red");
    reasons.push(facts.policy.reason);
  }

  const found = checkCommits(facts.commits, facts);
  if (found.red) raise("red");
  reasons.push(...found.reasons);
  perFile.push(...found.perFile);

  // F4.3: dependency and public API changes make the PR at least yellow.
  for (const t of checkTriggers(facts.policy, facts.files, facts.changedFiles, facts.manifests)) {
    raise("yellow");
    perFile.push({ path: t.path, lane: "yellow", reason: t.reason });
    reasons.push(`yellow trigger: ${t.path}: ${t.reason}`);
  }

  // F4.1: who must review. A commit that cannot be classified makes the PR red.
  const required = requiredReviewers(
    Array.isArray(facts.commits)
      ? facts.commits.map((c) => ({ login: c?.login, message: c?.message }))
      : [],
    facts.botLogin,
  );
  if (!required.ok) {
    raise("red");
    reasons.push(`review gate: required reviewers cannot be computed: ${required.reason}`);
  }

  const thread = judgeThread(facts.commits, facts.botLogin, facts.thread);
  if (thread.red) raise("red");
  reasons.push(...thread.reasons);

  const fn = BRANCH_PATTERN.exec(facts.headBranch)?.[1];
  if (facts.author.toLowerCase() === facts.botLogin.toLowerCase() && fn === undefined) {
    raise("red");
    reasons.push(`bot branch "${facts.headBranch}" does not match zd/<function>/<slug>`);
  }

  if (facts.baseRef !== facts.defaultBranch) {
    raise("red");
    reasons.push(`base "${facts.baseRef}" is not the default branch "${facts.defaultBranch}"`);
  }

  // Green clears alone only for a trusted author on a branch of this repo: the bot or
  // a code owner. A green PR from anyone else (a fork, an outside account) needs a
  // code-owner approval, like any other lane. The lane itself stays as judged.
  const author = facts.author.toLowerCase();
  const trusted =
    facts.headRepo.toLowerCase() === facts.repo.toLowerCase() &&
    (author === facts.botLogin.toLowerCase() ||
      facts.codeOwners.some((o) => o.toLowerCase() === author));

  const judged: Lane = lane as Lane; // `lane` changes inside raise(); TS cannot see it
  const { levels } = facts;
  const why = levels.reasons.length > 0 ? `demoted: ${levels.reasons.join("; ")}` : "file level";
  // Yellow clears alone only with every condition of F4.2. The other rules (checks,
  // ownership, thread, base branch) already made the lane red when they failed, the eval
  // gate holds below, and run.ts holds PRs that share a head.
  const yellowAutoEnabled = options.yellowAutoEnabled ?? YELLOW_AUTO_ENABLED;
  const reviewHolds =
    judged === "yellow" && required.ok
      ? reviewGateHolds(required.reviewers, facts.reviewStatuses, facts.botLogin)
      : [];
  const yellowAuto =
    judged === "yellow" &&
    trusted &&
    levels.yellow >= 3 &&
    yellowAutoEnabled &&
    reviewHolds.length === 0;
  let cleared: boolean;
  if (judged === "green" && trusted && levels.green >= 2) {
    cleared = true;
    reasons.push("green: no approval needed");
  } else if (judged === "yellow" && yellowAuto) {
    cleared = true;
    reasons.push("yellow: cleared by its autonomy level and the review gate");
  } else {
    if (judged === "green" && !trusted) {
      reasons.push("green from an untrusted author or a fork: needs approval");
    } else if (judged === "green") {
      reasons.push(`green at N${levels.green} (${why}): needs approval`);
    } else if (judged === "yellow") {
      reasons.push(`yellow at N${levels.yellow} (${why}): needs approval`);
      if (!trusted) reasons.push("yellow: from an untrusted author or a fork");
      if (!yellowAutoEnabled) reasons.push("yellow: automatic clearing is switched off");
      reasons.push(...reviewHolds);
    }
    const approval = codeOwnerApproval(facts.reviews, facts.headSha, facts.codeOwners);
    cleared = approval.approved;
    reasons.push(
      cleared
        ? `${lane}: approved on the current head by code owner ${approval.by.join(", ")}`
        : `${lane}: held, needs a code-owner approval of the current head`,
    );
  }

  // The eval gate holds even an approved PR.
  if (evalGateRequired(facts.policy, facts.files, facts.changedFiles)) {
    const hold = evalGateHold(facts.evalStatus, facts.botLogin);
    if (hold !== undefined) {
      cleared = false;
      reasons.push(hold);
    } else {
      reasons.push("eval gate: success from the bot on the head commit");
    }
  }

  const labels = [`lane:${lane}`];
  if (fn !== undefined) labels.push(`zd:${fn}`);
  return {
    lane,
    cleared,
    reasons,
    labels,
    perFile,
    levels: { green: levels.green, yellow: levels.yellow },
  };
}

// Pure and total: it never throws, and any surprise gives red and not cleared.
export function computeVerdict(facts: PrFacts, options: VerdictOptions = {}): Verdict {
  try {
    return judge(facts, options);
  } catch (error) {
    return failClosed(`gate error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function verdictTitle(verdict: Verdict): string {
  return `${verdict.lane}: ${verdict.cleared ? "cleared" : "held"}`;
}

function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("`", "'").replace(/\s+/g, " ");
}

const MAX_ROWS = 200;

export function verdictSummary(verdict: Verdict): string {
  const lines = ["| File | Lane | Rule |", "| --- | --- | --- |"];
  const sorted = [...verdict.perFile].sort((a, b) => rank(b.lane) - rank(a.lane));
  for (const f of sorted.slice(0, MAX_ROWS)) {
    lines.push(`| ${cell(f.path)} | ${f.lane} | ${cell(f.reason)} |`);
  }
  if (sorted.length > MAX_ROWS) lines.push("", `${sorted.length - MAX_ROWS} more files not shown.`);
  lines.push(
    "",
    `Effective levels: green N${verdict.levels.green}, yellow N${verdict.levels.yellow}`,
  );
  lines.push("", ...verdict.reasons.map((r) => `- ${cell(r)}`));
  return lines.join("\n");
}
