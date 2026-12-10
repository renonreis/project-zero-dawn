import type { LevelsLoad } from "../policy/levels.ts";
import type { OwnershipLoad } from "../policy/ownership.ts";
import type { PolicyLoad } from "../policy/policy.ts";
import { requiredReviewers } from "../policy/reviewers.ts";
import { parseCodeOwners } from "./codeowners.ts";
import type { CommitFacts, CommitFile } from "./commits.ts";
import {
  BOT_LOGIN,
  BRANCH_PATTERN,
  CHECK_NAME,
  GATE_EXTERNAL_ID,
  MAX_COMMITS,
  MAX_TEST_FILES,
  MAX_THREAD_FILE_BYTES,
} from "./config.ts";
import { type EffectiveLevels, failedLevels, resolveLevels } from "./demotion.ts";
import { readDemotions } from "./demotion-read.ts";
import { EVAL_CONTEXT, evalGateRequired, readEvalStatus } from "./eval-gate.ts";
import type { GhFile } from "./files.ts";
import { type GithubClient, GithubError } from "./github.ts";
import { readReviewStatuses } from "./review-gate.ts";
import { isTestFile, selectSpec, type ThreadFacts } from "./thread.ts";
import { type ManifestReads, type ManifestText, manifestTargets } from "./triggers.ts";
import {
  computeVerdict,
  type GhReview,
  type PrFacts,
  verdictSummary,
  verdictTitle,
} from "./verdict.ts";

export type RunInput = {
  client: GithubClient;
  repo: string; // owner/name
  eventName: string;
  payload: unknown;
  policy: PolicyLoad; // from the checked-out base branch
  ownership: OwnershipLoad; // from the checked-out base branch
  levels: LevelsLoad; // `policy/levels.json` from the checked-out base branch
  codeOwnersText: string | undefined; // `.github/CODEOWNERS` from the checked-out base branch
  log?: (message: string) => void;
};

type GhPull = {
  number: number;
  node_id: string;
  state?: string;
  changed_files: number;
  head: { sha: string; ref: string; repo?: { full_name?: string } | null };
  base: { ref: string; sha?: string };
  user: { login: string };
};

// Marks the check runs this gate owns, so a run named `sobeck` from another source is
// never mistaken for ours.
const EXTERNAL_ID = GATE_EXTERNAL_ID;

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

type GhContent = { type?: string; encoding?: string; content?: string; size?: number };
type GhTree = {
  truncated?: boolean;
  tree?: { path?: string; type?: string; sha?: string; size?: number }[];
};

const decode = (content: GhContent): string | undefined =>
  content.encoding === "base64" && typeof content.content === "string"
    ? Buffer.from(content.content, "base64").toString("utf8")
    : undefined;

// One file at a ref through the contents API; undefined when it does not exist there.
// `null` means it exists but cannot be read as text.
async function readFileAt(
  client: GithubClient,
  repo: string,
  path: string,
  ref: string,
): Promise<string | undefined | null> {
  try {
    const got = await client.rest<GhContent | undefined>(
      "GET",
      `/repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
    );
    if (got === undefined || got.type !== "file") return null;
    if ((got.size ?? 0) > MAX_THREAD_FILE_BYTES) return null;
    return decode(got) ?? null;
  } catch (error) {
    if (error instanceof GithubError && error.status === 404) return undefined;
    throw error;
  }
}

// The thread's files (F2.3), read as data only: the spec at the head and at the base, and
// every test file at the head from the recursive tree. Nothing is read unless the bot
// commits name a docs/specs/<id>.md.
async function readThread(
  client: GithubClient,
  repo: string,
  commits: CommitFacts[],
  headSha: string,
  baseRef: string,
): Promise<ThreadFacts | undefined> {
  const selected = selectSpec(commits, BOT_LOGIN);
  if (selected.kind !== "spec") return undefined;
  const facts: ThreadFacts = {
    specHead: undefined,
    specBase: undefined,
    testFiles: [],
    problems: [],
  };
  const head = await readFileAt(client, repo, selected.path, headSha);
  if (head === null) facts.problems.push(`${selected.path} cannot be read at the head`);
  else facts.specHead = head;
  const base = await readFileAt(client, repo, selected.path, baseRef);
  if (base === null) facts.problems.push(`${selected.path} cannot be read at the base`);
  else facts.specBase = base;

  const tree = await client.rest<GhTree | undefined>(
    "GET",
    `/repos/${repo}/git/trees/${headSha}?recursive=1`,
  );
  if (!tree || !Array.isArray(tree.tree)) {
    facts.problems.push("the file tree could not be read");
    return facts;
  }
  if (tree.truncated === true) {
    facts.problems.push("the file tree is truncated, so the tests cannot all be read");
    return facts;
  }
  const tests = tree.tree.filter(
    (e) => e.type === "blob" && typeof e.path === "string" && isTestFile(e.path),
  );
  if (tests.length > MAX_TEST_FILES) {
    facts.problems.push(
      `${tests.length} test files (more than ${MAX_TEST_FILES}); they are not read`,
    );
    return facts;
  }
  for (const entry of tests) {
    const path = String(entry.path);
    if ((entry.size ?? 0) > MAX_THREAD_FILE_BYTES) {
      facts.problems.push(`${path} is too large to read`);
      continue;
    }
    const blob = await client.rest<GhContent | undefined>(
      "GET",
      `/repos/${repo}/git/blobs/${entry.sha}`,
    );
    const text = blob === undefined ? undefined : decode(blob);
    if (text === undefined) facts.problems.push(`${path} cannot be read`);
    else facts.testFiles.push({ path, text });
  }
  return facts;
}

// The manifests the PR adds, changes or renames, at the base and at the head (F4.3). Reads
// nothing, and returns undefined, when no changed file matches a manifest glob. A file
// that cannot be read is `null`, which the check fails closed on.
async function readManifests(
  client: GithubClient,
  repo: string,
  policy: PolicyLoad,
  files: GhFile[],
  baseRef: string,
  headSha: string,
): Promise<ManifestReads | undefined> {
  const targets = manifestTargets(policy, files);
  if (targets.length === 0) return undefined;
  const reads: ManifestReads = {};
  const at = async (path: string, ref: string): Promise<ManifestText> => {
    try {
      const text = await readFileAt(client, repo, path, ref);
      return text === undefined ? null : text; // absent where it must exist: unreadable
    } catch {
      return null;
    }
  };
  for (const t of targets) {
    if (t.problem !== undefined) continue;
    reads[t.path] = {
      base: t.added || t.basePath === undefined ? undefined : await at(t.basePath, baseRef),
      head: await at(t.path, headSha),
    };
  }
  return reads;
}

// Effective levels from the base branch. Never throws: any problem gives N1 in every lane.
async function readLevels(input: RunInput, baseRef: string): Promise<EffectiveLevels> {
  try {
    const owners = parseCodeOwners(input.codeOwnersText);
    const result = await readDemotions(input.client, input.repo, baseRef, owners);
    return resolveLevels(input.levels, input.repo, result);
  } catch (error) {
    return failedLevels(`levels error: ${String(error)}: every lane at N1`);
  }
}

type Judged = { pull: GhPull; verdict: ReturnType<typeof computeVerdict> };

// Reads one PR and computes its verdict. No writes.
async function evaluate(
  input: RunInput,
  pullNumber: number,
  defaultBranch: string,
  levels: EffectiveLevels,
): Promise<Judged> {
  const { client, repo } = input;
  const pull = await client.rest<GhPull>("GET", `/repos/${repo}/pulls/${pullNumber}`);
  const files = await client.paginate<GhFile>(`/repos/${repo}/pulls/${pullNumber}/files`);
  const reviews = await client.paginate<GhReview>(`/repos/${repo}/pulls/${pullNumber}/reviews`);
  const commits = await readCommits(client, repo, pullNumber);
  const thread = await readThread(
    client,
    repo,
    commits,
    pull.head.sha,
    pull.base?.sha ?? pull.base?.ref ?? "",
  );
  // Fetched here, so computeVerdict stays pure. Only a PR that touches an evalGate path
  // reads the statuses; a read that fails is a hold, not an error.
  const evalStatus = evalGateRequired(input.policy, files, pull.changed_files)
    ? await readEvalStatus(client, repo, pull.head.sha)
    : undefined;
  const manifests = await readManifests(
    client,
    repo,
    input.policy,
    files,
    pull.base?.sha ?? pull.base?.ref ?? "",
    pull.head.sha,
  );
  const base: PrFacts = {
    number: pull.number,
    headSha: pull.head.sha,
    author: pull.user.login,
    headBranch: pull.head.ref,
    files,
    changedFiles: pull.changed_files,
    reviews,
    commits,
    thread,
    ownership: input.ownership,
    codeOwners: parseCodeOwners(input.codeOwnersText),
    botLogin: BOT_LOGIN,
    policy: input.policy,
    baseRef: pull.base?.ref ?? "",
    defaultBranch,
    headRepo: pull.head.repo?.full_name ?? "",
    repo,
    levels,
    evalStatus,
    manifests,
  };
  let verdict = computeVerdict(base);
  // Review statuses matter only to a yellow PR, so green and red read none.
  if (verdict.lane === "yellow") {
    const required = requiredReviewers(
      commits.map((c) => ({ login: c.login, message: c.message })),
      BOT_LOGIN,
    );
    if (required.ok) {
      const reviewStatuses = await readReviewStatuses(
        client,
        repo,
        pull.head.sha,
        required.reviewers,
      );
      verdict = computeVerdict({ ...base, reviewStatuses });
    }
  }
  return { pull, verdict };
}

// API merges do not trigger GitHub's auto-delete, so SOBECK removes the head branch of
// its own merge, but only a zd/<function>/<slug> branch of this repo. A failure only warns.
async function deleteBranch(input: RunInput, pull: GhPull): Promise<void> {
  const log = input.log ?? (() => {});
  const ref = pull.head.ref;
  const sameRepo = pull.head.repo?.full_name?.toLowerCase() === input.repo.toLowerCase();
  if (!sameRepo || !BRANCH_PATTERN.test(ref)) return;
  try {
    await input.client.rest("DELETE", `/repos/${input.repo}/git/refs/heads/${ref}`);
    log(`deleted branch ${ref}`);
  } catch (error) {
    log(`warning: could not delete branch ${ref}: ${String(error)}`);
  }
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
        await deleteBranch(input, pull);
      } catch (mergeError) {
        log(`warning: could not merge a clean green PR: ${String(mergeError)}`);
      }
    } else if (autoMerge) log(`warning: could not enable auto-merge: ${message}`);
    else log(`note: could not disable auto-merge (probably not enabled): ${message}`);
  }
}

// Returns the process exit code. The gate runs on workflow_run (after `checks` and
// `sobeck-review`) and on `status` (an `eval` or `review/*` status), which always run from
// the default branch. It finds the open PR by the triggering head SHA.
export async function run(input: RunInput): Promise<number> {
  const log = input.log ?? (() => {});
  let headSha: string | undefined;
  try {
    const payload = asRecord(input.payload);
    let sha: string;
    if (input.eventName === "workflow_run") {
      const value = asRecord(payload.workflow_run).head_sha;
      if (typeof value !== "string" || value === "") throw new Error("event has no head_sha");
      sha = value;
    } else if (input.eventName === "status") {
      // A commit status. Only the contexts the gate reads can change a verdict.
      const context = payload.context;
      if (
        typeof context !== "string" ||
        (context !== EVAL_CONTEXT && !context.startsWith("review/"))
      ) {
        log(`status context ${JSON.stringify(context)} is not read by the gate; nothing to do`);
        return 0;
      }
      const value = payload.sha;
      if (typeof value !== "string" || value === "") throw new Error("event has no sha");
      sha = value;
    } else {
      throw new Error(`unsupported event "${input.eventName}"`);
    }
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
    const levels = await readLevels(input, defaultBranch);
    const judged: Judged[] = [];
    for (const p of open) judged.push(await evaluate(input, p.number, defaultBranch, levels));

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
