// The eval gate (F3.3). A PR that touches a path of the policy's `evalGate` list needs the
// newest commit status with context `eval` on its head SHA to be `success` and to have
// been created by the bot. Anything else holds the PR, even with an approval. The checks
// here are pure; `readEvalStatus` is the only request, and run.ts calls it.

import { type PolicyLoad, touchesEvalGate } from "../policy/policy.ts";
import { MAX_FILES } from "./config.ts";
import type { GhFile } from "./files.ts";
import type { GithubClient } from "./github.ts";

export const EVAL_CONTEXT = "eval";

// What the statuses of the head SHA say. `read: false` is a request that failed.
export type EvalStatusFacts =
  | { read: true; found: false }
  | { read: true; found: true; state: string; creator: string | undefined }
  | { read: false; error: string };

// Does this PR need the eval status? Fails closed: a file list that is not whole, a
// file entry that cannot be read, or a policy that did not load all count as touching.
export function evalGateRequired(
  policy: PolicyLoad,
  files: readonly GhFile[],
  changedFiles: number,
): boolean {
  if (!Array.isArray(files)) return true;
  if (files.length >= MAX_FILES || files.length !== changedFiles) return true;
  const paths: string[] = [];
  for (const file of files) {
    if (typeof file !== "object" || file === null || typeof file.filename !== "string") return true;
    paths.push(file.filename);
    if (file.previous_filename !== undefined) {
      if (typeof file.previous_filename !== "string") return true;
      paths.push(file.previous_filename);
    }
  }
  return touchesEvalGate(policy, paths);
}

// Why the PR is held, or undefined when the eval status clears the gate.
export function evalGateHold(
  status: EvalStatusFacts | undefined,
  botLogin: string,
): string | undefined {
  if (status === undefined) return "eval gate: the eval status was not read";
  if (!status.read) return `eval gate: the eval status could not be read (${status.error})`;
  if (!status.found) return "eval gate: no eval status on the head commit";
  if (status.state !== "success") return `eval gate: the newest eval status is ${status.state}`;
  if (status.creator?.toLowerCase() !== botLogin.toLowerCase()) {
    return `eval gate: the eval status was created by ${status.creator ?? "an unknown account"}, not the bot`;
  }
  return undefined;
}

type GhStatus = {
  id?: number;
  context?: string;
  state?: string;
  creator?: { login?: string } | null;
};

// `GET /commits/{sha}/statuses`: every status of the head SHA, newest first. Never throws.
export async function readEvalStatus(
  client: GithubClient,
  repo: string,
  sha: string,
): Promise<EvalStatusFacts> {
  try {
    const list = await client.paginate<GhStatus>(`/repos/${repo}/commits/${sha}/statuses`);
    if (!Array.isArray(list)) return { read: false, error: "the statuses are not a list" };
    const evals = list.filter((s) => s?.context === EVAL_CONTEXT);
    const first = evals[0];
    if (first === undefined) return { read: true, found: false };
    // The newest is the highest id; with no usable ids, the list order (newest first).
    const idOf = (s: GhStatus) => (typeof s.id === "number" ? s.id : -1);
    const newest = evals.reduce((a, b) => (idOf(b) > idOf(a) ? b : a), first);
    const login = newest.creator?.login;
    return {
      read: true,
      found: true,
      state: String(newest.state),
      creator: typeof login === "string" ? login : undefined,
    };
  } catch (error) {
    return { read: false, error: error instanceof Error ? error.message : String(error) };
  }
}
