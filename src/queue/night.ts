// The night loop (F3.4). It repeats: tick, start one ready task, wait for it. It stops at
// the first of: a usage limit, the time cap, the run cap, the token cap, N runs in a row
// that end in neither `pr_opened` nor `no_changes`, or no ready task left. It holds the
// queue lock for the whole loop, so the 5-minute tick finds the lock taken and leaves.

import type { Task } from "../gaia/task.ts";
import type { FinalRecord } from "../report/facts.ts";
import type { NightConfig } from "./config.ts";
import { acquire } from "./lock.ts";
import { queuedTasks } from "./state.ts";
import { runTick, startOne, type TickDeps } from "./tick.ts";

export type StopReason =
  | "usage_limit"
  | "time_cap"
  | "run_cap"
  | "token_cap"
  | "consecutive_failures"
  | "no_ready_task"
  | "locked";

export type NightRun = { task: string; outcome: string; outputTokens: number; startedAt: string };

export type NightResult = {
  startedAt: Date;
  endedAt: Date;
  stopReason: StopReason;
  runs: NightRun[];
  outputTokens: number;
};

const GOOD = new Set(["pr_opened", "no_changes"]);

export async function night(deps: TickDeps, config: NightConfig): Promise<NightResult> {
  const startedAt = deps.now();
  const result = (stopReason: StopReason, runs: NightRun[], tokens: number): NightResult => ({
    startedAt,
    endedAt: deps.now(),
    stopReason,
    runs,
    outputTokens: tokens,
  });
  const lock = acquire(deps.lock);
  if (!lock.ok) return result("locked", [], 0);
  const runs: NightRun[] = [];
  let tokens = 0;
  let failures = 0;
  let idleSince: number | undefined;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    for (;;) {
      if (deps.now().getTime() - startedAt.getTime() >= config.maxHours * 3_600_000)
        return result("time_cap", runs, tokens);
      if (runs.length >= config.maxRuns) return result("run_cap", runs, tokens);
      if (tokens >= config.maxOutputTokens) return result("token_cap", runs, tokens);

      const tick = await runTick(deps, { now: false });
      if (tick.status === "backoff") return result("usage_limit", runs, tokens);
      if (tick.status !== "done") return result("no_ready_task", runs, tokens);
      const ready = tick.states.find((s) => s.state === "ready");
      const task: Task | undefined =
        ready && queuedTasks(deps.loadTasks()).find((t) => t.id === ready.task);
      if (task === undefined) {
        // A task that waits only on open, non-red PRs will likely be unblocked as soon as
        // SOBECK merges them, so wait a little before giving up. Red PRs wait on the
        // engineer and never keep the loop alive.
        const pendingGreen = tick.states.some(
          (s) =>
            s.state === "waiting" &&
            s.waitingOn.length > 0 &&
            s.waitingOn.every((w) => w.kind === "pr" && !w.red),
        );
        const now = deps.now().getTime();
        idleSince ??= now;
        if (pendingGreen && now - idleSince < config.maxIdleMinutes * 60_000) {
          deps.log("waiting for green PRs to merge");
          await sleep(60_000);
          continue;
        }
        return result("no_ready_task", runs, tokens);
      }
      idleSince = undefined;

      const final: FinalRecord = await startOne(deps, task);
      const outcome = final.outcome ?? "error";
      runs.push({
        task: task.id,
        outcome,
        outputTokens: final.outputTokens,
        startedAt: final.startedAt ?? deps.now().toISOString(),
      });
      tokens += final.outputTokens;
      if (outcome === "usage_limit") return result("usage_limit", runs, tokens);
      failures = GOOD.has(outcome) ? 0 : failures + 1;
      if (failures >= config.maxConsecutiveFailures)
        return result("consecutive_failures", runs, tokens);
    }
  } finally {
    lock.release();
  }
}

// Re-executing under `caffeinate -i` (idle sleep only; it does not stop lid-close or
// low-power sleep). Returns the command to run, or undefined when the loop should just run:
// it is already under caffeinate (the env flag), or caffeinate is not installed.
export const CAFFEINATE_FLAG = "ZD_NIGHT_CAFFEINATED";
export function caffeinateCommand(
  env: Record<string, string | undefined>,
  hasCaffeinate: boolean,
  node: string,
  args: string[],
): { cmd: string; args: string[]; env: Record<string, string | undefined> } | undefined {
  if (env[CAFFEINATE_FLAG] === "1" || !hasCaffeinate) return undefined;
  return {
    cmd: "caffeinate",
    args: ["-i", node, ...args],
    env: { ...env, [CAFFEINATE_FLAG]: "1" },
  };
}
