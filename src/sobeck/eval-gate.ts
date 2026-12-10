// The eval gate (F3.3). A PR that touches a path of the policy's `evalGate` list needs the
// newest commit status with context `eval` on its head SHA to be `success` and to have
// been created by the bot. Anything else holds the PR, even with an approval. The checks
// here are pure; `readEvalStatus` is the only request, and run.ts calls it.

import { type PolicyLoad, touchesEvalGate } from "../policy/policy.ts";
import { type BotStatusFacts, readBotStatus } from "./bot-status.ts";
import { MAX_FILES } from "./config.ts";
import type { GhFile } from "./files.ts";
import type { GithubClient } from "./github.ts";

export const EVAL_CONTEXT = "eval";

export type EvalStatusFacts = BotStatusFacts;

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

// The eval status of the head SHA. Never throws.
export function readEvalStatus(
  client: GithubClient,
  repo: string,
  sha: string,
): Promise<EvalStatusFacts> {
  return readBotStatus(client, repo, sha, EVAL_CONTEXT);
}
