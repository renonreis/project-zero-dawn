import type { OwnershipLoad } from "../policy/ownership.ts";
import type { PolicyLoad } from "../policy/policy.ts";
import { parseCodeOwners } from "./codeowners.ts";
import type { CommitFacts, CommitFile } from "./commits.ts";
import { BOT_LOGIN, CHECK_NAME, MAX_COMMITS } from "./config.ts";
import type { GhFile } from "./files.ts";
import type { GithubClient } from "./github.ts";
import { computeVerdict, type GhReview, verdictSummary, verdictTitle } from "./verdict.ts";

export type RunInput = {
  client: GithubClient;
  repo: string; // owner/name
  eventName: string;
  payload: unknown;
  policy: PolicyLoad; // from the checked-out base branch
  ownership: OwnershipLoad; // from the checked-out base branch
  codeOwnersText: string | undefined; // `.github/CODEOWNERS` from the checked-out base branch
  log?: (message: string) => void;
};

type GhPull = {
  number: number;
  node_id: string;
  state?: string;
  changed_files: number;
  head: { sha: string; ref: string; repo?: { full_name?: string } | null };
  base: { ref: string };
  user: { login: string };
};

// Marks the check runs this gate owns, so a run named `sobeck` from another source is
// never mistaken for ours.
const EXTERNAL_ID = "sobeck-gate";

const ENABLE_AUTO_MERGE = `mutation($id: ID!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: REBASE }) { clientMutationId }
}`;
const DISABLE_AUTO_MERGE = `mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId }
}`;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

// success: cleared. action_required: held, waiting for the engineer (it still blocks
// the merge, as a required check). failure: the gate itself failed.
type Conclusion = "success" | "action_required" | "failure";

async function writeCheck(
  client: GithubClient,
  repo: string,
  headSha: string,
  conclusion: Conclusion,
  title: string,
  summary: string,
  detailsUrl?: string,
): Promise<void> {
  const output = { title, summary: summary.slice(0, 60000) };
  const details = detailsUrl === undefined ? {} : { details_url: detailsUrl };
  // Always a new run. A run is tied to the check suite that was current when it was
  // created; when `checks` runs again on the same commit (a push, or an edit of the
  // PR), GitHub starts a new suite and ignores runs in the old one. Reusing an old run
  // would leave the required `sobeck` check missing. GitHub reads the latest run.
  await client.rest("POST", `/repos/${repo}/check-runs`, {
    name: CHECK_NAME,
    external_id: EXTERNAL_ID,
    head_sha: headSha,
    status: "completed",
    conclusion,
    output,
    ...details,
  });
}

async function syncLabels(
  client: GithubClient,
  repo: string,
  number: number,
  wanted: string[],
): Promise<void> {
  const current = await client.paginate<{ name: string }>(`/repos/${repo}/issues/${number}/labels`);
  for (const label of current) {
    if (label.name.startsWith("lane:") && !wanted.includes(label.name)) {
      await client.rest(
        "DELETE",
        `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(label.name)}`,
      );
    }
  }
  await client.rest("POST", `/repos/${repo}/issues/${number}/labels`, { labels: wanted });
}

// One entry of `GET /pulls/{n}/commits`.
type GhPullCommit = {
  sha: string;
  author?: { login?: string } | null;
  commit?: { message?: string };
};

// The PR's commits. A commit by the bot also gets its own file list from
// `GET /commits/{sha}`. With more than MAX_COMMITS the gate is red anyway, so it fetches
// no details.
async function readCommits(
  client: GithubClient,
  repo: string,
  pullNumber: number,
): Promise<CommitFacts[]> {
  const list = await client.paginate<GhPullCommit>(`/repos/${repo}/pulls/${pullNumber}/commits`);
  const facts: CommitFacts[] = [];
  for (const c of list) {
    const login = typeof c.author?.login === "string" ? c.author.login : undefined;
    const fact: CommitFacts = { sha: String(c.sha), login, message: c.commit?.message ?? "" };
    if (list.length <= MAX_COMMITS && login?.toLowerCase() === BOT_LOGIN.toLowerCase()) {
      const detail = await client.rest<{ files?: CommitFile[] } | undefined>(
        "GET",
        `/repos/${repo}/commits/${c.sha}`,
      );
      if (Array.isArray(detail?.files)) fact.files = detail.files;
    }
    facts.push(fact);
  }
  return facts;
}

type Judged = { pull: GhPull; verdict: ReturnType<typeof computeVerdict> };

// Reads one PR and computes its verdict. No writes.
async function evaluate(
  input: RunInput,
  pullNumber: number,
  defaultBranch: string,
): Promise<Judged> {
  const { client, repo } = input;
  const pull = await client.rest<GhPull>("GET", `/repos/${repo}/pulls/${pullNumber}`);
  const files = await client.paginate<GhFile>(`/repos/${repo}/pulls/${pullNumber}/files`);
  const reviews = await client.paginate<GhReview>(`/repos/${repo}/pulls/${pullNumber}/reviews`);
  const commits = await readCommits(client, repo, pullNumber);
  const verdict = computeVerdict({
    number: pull.number,
    headSha: pull.head.sha,
    author: pull.user.login,
    headBranch: pull.head.ref,
    files,
    changedFiles: pull.changed_files,
    reviews,
    commits,
    ownership: input.ownership,
    codeOwners: parseCodeOwners(input.codeOwnersText),
    botLogin: BOT_LOGIN,
    policy: input.policy,
    baseRef: pull.base?.ref ?? "",
    defaultBranch,
    headRepo: pull.head.repo?.full_name ?? "",
    repo,
  });
  return { pull, verdict };
}

async function applyVerdict(input: RunInput, judged: Judged): Promise<void> {
  const { client, repo } = input;
  const log = input.log ?? (() => {});
  const { pull, verdict } = judged;
  await writeCheck(
    client,
    repo,
    pull.head.sha,
    verdict.cleared ? "success" : "action_required",
    verdictTitle(verdict),
    verdictSummary(verdict),
    `https://github.com/${repo}/pull/${pull.number}`,
  );
  await syncLabels(client, repo, pull.number, verdict.labels);

  const autoMerge = verdict.lane === "green" && verdict.cleared;
  try {
    await client.graphql(autoMerge ? ENABLE_AUTO_MERGE : DISABLE_AUTO_MERGE, { id: pull.node_id });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Turning auto-merge off when it was never on is fine. Failing to turn it on is
    // only a warning: the check stays as the verdict says.
    if (autoMerge && /clean status/i.test(message)) {
      // Every requirement already passed (this check was the last one), and GitHub
      // only enables auto-merge while something is still pending. Merge now, pinned
      // to the judged head: if the head moved, GitHub refuses and the next run judges
      // the new head. The ruleset still applies; github-actions is no bypass actor.
      try {
        await client.rest("PUT", `/repos/${repo}/pulls/${pull.number}/merge`, {
          merge_method: "rebase",
          sha: pull.head.sha,
        });
        log(`merged PR #${pull.number} (rebase): already clean`);
      } catch (mergeError) {
        log(`warning: could not merge a clean green PR: ${String(mergeError)}`);
      }
    } else if (autoMerge) log(`warning: could not enable auto-merge: ${message}`);
    else log(`note: could not disable auto-merge (probably not enabled): ${message}`);
  }
}

// Returns the process exit code. The gate runs only on workflow_run, which always
// runs from the default branch: after `checks` (any PR push or edit) and after
// `sobeck-review` (any review). It finds the open PR by the triggering head SHA.
export async function run(input: RunInput): Promise<number> {
  const log = input.log ?? (() => {});
  let headSha: string | undefined;
  try {
    const payload = asRecord(input.payload);
    if (input.eventName === "workflow_run") {
      const sha = asRecord(payload.workflow_run).head_sha;
      if (typeof sha !== "string" || sha === "") throw new Error("event has no head_sha");
      headSha = sha;
      const pulls = await input.client.rest<GhPull[]>(
        "GET",
        `/repos/${input.repo}/commits/${sha}/pulls`,
      );
      const open = (Array.isArray(pulls) ? pulls : []).filter(
        (p) => p.state === "open" && p.head?.sha === sha,
      );
      if (open.length === 0) {
        log(`no open PR has head ${sha}; nothing to judge`);
        return 0;
      }
      // While the gate works, the check is not a success: a stale pass from an older
      // verdict must not survive an outage or a revoked approval.
      await writeCheck(
        input.client,
        input.repo,
        sha,
        "action_required",
        "evaluating",
        "SOBECK is re-evaluating this commit.",
      );
      const defaultBranch = String(asRecord(payload.repository).default_branch ?? "main");
      const judged: Judged[] = [];
      for (const p of open) judged.push(await evaluate(input, p.number, defaultBranch));

      // The files and reviews must belong to the commit being judged.
      for (const { pull } of judged) {
        const now = await input.client.rest<GhPull>(
          "GET",
          `/repos/${input.repo}/pulls/${pull.number}`,
        );
        if (now.head.sha !== sha || pull.head.sha !== sha) {
          log(`PR #${pull.number} moved from ${sha} while judging; the new head gets its own run`);
          return 0;
        }
      }

      if (judged.length > 1) {
        // One check run serves every PR with this head, so no single verdict may speak
        // for the others. Hold them all.
        const numbers = judged.map((j) => `#${j.pull.number}`).join(", ");
        await writeCheck(
          input.client,
          input.repo,
          sha,
          "action_required",
          "held: several PRs share this commit",
          `Open PRs ${numbers} share head ${sha}. SOBECK holds all of them. Close all but one.`,
        );
        for (const j of judged)
          await syncLabels(input.client, input.repo, j.pull.number, ["lane:red"]);
        log(`held: ${numbers} share head ${sha}`);
        return 0;
      }
      const [only] = judged;
      if (only) {
        log(`PR #${only.pull.number} @ ${sha}: ${verdictTitle(only.verdict)}`);
        await applyVerdict(input, only);
      }
      return 0;
    }
    throw new Error(`unsupported event "${input.eventName}"`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`error: ${message}`);
    if (headSha !== undefined) {
      try {
        await writeCheck(
          input.client,
          input.repo,
          headSha,
          "failure",
          "gate error",
          `The gate failed, so the PR is held.\n\n${message.slice(0, 1000)}`,
        );
      } catch (inner) {
        log(`error: could not report the failure: ${String(inner)}`);
      }
    }
    return 1;
  }
}
