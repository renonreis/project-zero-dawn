// PreToolUse: deny file edits above the task's lane, risky commands and secret reads.

import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { decidePreToolUse, isGaiaMode } from "./decide.ts";
import { guard, ownership, policy, readInput, rootOf } from "./io.ts";

// Resolves symlinks. For a file that does not exist yet, resolves its parent folder.
function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), path.slice(dirname(path).length + 1));
    } catch {
      return path;
    }
  }
}

guard("PreToolUse", () => {
  const input = readInput();
  const env = process.env;
  const decision = decidePreToolUse(input, {
    env,
    policy: policy(),
    ownership: ownership(),
    root: realpath(rootOf(env, input)),
    realpath,
  });
  if (decision.action === "allow") return 0;
  if (isGaiaMode(env)) {
    // Evidence for the run record (F1.8). Outside the worktree and the sandbox.
    const dir = env.ZD_LOG_DIR ?? join(homedir(), ".zero-dawn", "runs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, `${env.ZD_RUN_ID}.denials.jsonl`),
      `${JSON.stringify({ at: new Date().toISOString(), tool: input.tool_name, input: input.tool_input, reason: decision.reason })}\n`,
    );
  }
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: decision.reason,
      },
    }),
  );
  return 0;
});
