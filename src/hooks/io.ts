// Shared plumbing for the hook entry points: read stdin JSON, load the policy from the
// checkout this code lives in (in GAIA runs, the pinned copy of main), and pick the root.

import { readFileSync } from "node:fs";
import { loadOwnershipFile } from "../policy/ownership.ts";
import { loadPolicyFile } from "../policy/policy.ts";
import { type Env, isGaiaMode } from "./decide.ts";

export function readInput(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(0, "utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("hook input is not an object");
  return parsed as Record<string, unknown>;
}

export const policy = () => loadPolicyFile(new URL("../../policy/risk.json", import.meta.url));

export const ownership = () =>
  loadOwnershipFile(new URL("../../policy/ownership.json", import.meta.url));

// The tree the agent works in: GAIA's worktree, else the project the session started in.
export function rootOf(env: Env, input: Record<string, unknown>): string {
  return env.ZD_WORKTREE ?? env.CLAUDE_PROJECT_DIR ?? String(input.cwd ?? process.cwd());
}

// Runs a hook body. Any error blocks in GAIA mode (exit 2) and passes in interactive
// mode, so a broken hook can never lock the engineer out of their own session.
export function guard(name: string, body: () => number): void {
  try {
    process.exitCode = body();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${name} hook error: ${message}`);
    process.exitCode = isGaiaMode(process.env) ? 2 : 0;
  }
}
