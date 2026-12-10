// Stop: in GAIA runs, refuse to end the session while the repo's checks fail.
// Interactive sessions are not held. GAIA's caps (and Claude Code's own limit on
// repeated Stop blocks) bound the loop.

import { spawnSync } from "node:child_process";
import { compressOutput, isGaiaMode } from "./decide.ts";
import { guard, readInput, rootOf } from "./io.ts";

guard("Stop", () => {
  const input = readInput();
  if (!isGaiaMode(process.env)) return 0;
  // In a flow stage, GAIA's own check and test stages are the gate. Holding a scope or
  // architect session on a failure it did not cause only burns turns.
  if (process.env.ZD_STAGE) return 0;
  const cwd = rootOf(process.env, input);
  for (const script of ["check", "test"]) {
    const run = spawnSync("pnpm", ["-s", script], { cwd, encoding: "utf8" });
    if (run.status !== 0) {
      console.error(
        `pnpm ${script} fails. Fix it before stopping.\n${compressOutput(`${run.stdout}\n${run.stderr}`)}`,
      );
      return 2;
    }
  }
  return 0;
});
