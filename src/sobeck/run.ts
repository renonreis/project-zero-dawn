import type { PolicyLoad } from "../policy/policy.ts";
import { parseCodeOwners } from "./codeowners.ts";
import { BOT_LOGIN, CHECK_NAME } from "./config.ts";
import type { GhFile } from "./files.ts";
import type { GithubClient } from "./github.ts";
import { computeVerdict, type GhReview, verdictSummary, verdictTitle } from "./verdict.ts";

export type RunInput = {
  client: GithubClient;
  repo: string; // owner/name
  eventName: string;
  payload: unknown;
  policy: PolicyLoad; // from the checked-out base branch
  codeOwnersText: string | undefined; // `.github/CODEOWNERS` from the checked-out base branch
  log?: (message: string) => void;
};

type GhPull = {
  number: number;
  node_id: string;
  state?: string;
  changed_files: number;
  head: { sha: string; ref: string };
  user: { login: string };
};

type CheckRun = { id: number };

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
  const existing = await client.rest<{ check_runs?: CheckRun[] }>(
    "GET",
    `/repos/${repo}/commits/${headSha}/check-runs?check_name=${CHECK_NAME}`,
  );
  const found = existing?.check_runs?.[0];
  if (found) {
    await client.rest("PATCH", `/repos/${repo}/check-runs/${found.id}`, {
      status: "completed",
      conclusion,
      output,
      ...details,
    });
  } else {
    await client.rest("POST", `/repos/${repo}/check-runs`, {
      name: CHECK_NAME,
      head_sha: headSha,
      status: "completed",
      conclusion,
      output,
      ...details,
    });
  }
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

async function judgePull(input: RunInput, pullNumber: number, setHead: (s: string) => void) {
  const { client, repo } = input;
  const log = input.log ?? (() => {});
  const pull = await client.rest<GhPull>("GET", `/repos/${repo}/pulls/${pullNumber}`);
  setHead(pull.head.sha);

  const files = await client.paginate<GhFile>(`/repos/${repo}/pulls/${pullNumber}/files`);
  const reviews = await client.paginate<GhReview>(`/repos/${repo}/pulls/${pullNumber}/reviews`);

  const verdict = computeVerdict({
    number: pull.number,
    headSha: pull.head.sha,
    author: pull.user.login,
    headBranch: pull.head.ref,
    files,
    changedFiles: pull.changed_files,
    reviews,
    codeOwners: parseCodeOwners(input.codeOwnersText),
    botLogin: BOT_LOGIN,
    policy: input.policy,
  });
  log(`PR #${pull.number} @ ${pull.head.sha}: ${verdictTitle(verdict)}`);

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
      for (const p of open) {
        await judgePull(input, p.number, (s) => {
          headSha = s;
        });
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
