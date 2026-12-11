// The night loop (F3.4). It repeats: tick, start one ready task, wait for it. It stops at
// the first of: a usage limit, the time cap, the run cap, the token cap, N runs in a row
// that end in neither `pr_opened` nor `no_changes` (a parked `needs_answers` run does not
// count either way), or no ready task left. It holds the
// queue lock for the whole loop, so the 5-minute tick finds the lock taken and leaves.
// When the tasks are done (and the safe rebase of the last pass is behind it), it reviews
// and evaluates the open bot PRs that need it, under the same caps. Only the night loop
// does this; `tick` never calls a model.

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

// One review or eval of an open bot PR (F4.1), run as `gaia review` or `gaia eval run`.
export type PrWorkItem = { pr: number; head: string; kind: "review" | "eval" };
export type PrWorkRun = PrWorkItem & { outcome: string; outputTokens: number; startedAt: string };

export type NightDeps = TickDeps & {
  // What the open bot PRs need, read fresh (a rebase changes head SHAs): reviews first.
  planPrWork?: () => Promise<PrWorkItem[]>;
  runPrWork?: (
    item: PrWorkItem,
  ) => Promise<{ outcome: string; outputTokens: number; usageLimit: boolean }>;
};

export type NightResult = {
  startedAt: Date;
  endedAt: Date;
  stopReason: StopReason;
  runs: NightRun[];
  prWork: PrWorkRun[];
  outputTokens: number;
};

// `needs_answers` is in neither set: see the loop.
const GOOD = new Set(["pr_opened", "no_changes"]);

export async function night(deps: NightDeps, config: NightConfig): Promise<NightResult> {
  const startedAt = deps.now();
  const work: PrWorkRun[] = [];
  const result = (stopReason: StopReason, runs: NightRun[], tokens: number): NightResult => ({
    startedAt,
    endedAt: deps.now(),
    stopReason,
    runs,
    prWork: work,
    outputTokens: tokens,
  });
  const lock = acquire(deps.lock);
  if (!lock.ok) return result("locked", [], 0);
  const runs: NightRun[] = [];
  let tokens = 0;
  let failures = 0;
  let idleSince: number | undefined;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const loop = async (): Promise<StopReason> => {
    for (;;) {
      if (deps.now().getTime() - startedAt.getTime() >= config.maxHours * 3_600_000)
        return "time_cap";
      if (runs.length >= config.maxRuns) return "run_cap";
      if (tokens >= config.maxOutputTokens) return "token_cap";

      const tick = await runTick(deps, { now: false });
      if (tick.status === "backoff") return "usage_limit";
      if (tick.status !== "done") return "no_ready_task";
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
        return "no_ready_task";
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
      if (outcome === "usage_limit") return "usage_limit";
      // A parked run is a question, not a failure: it neither resets nor adds to the count.
      if (outcome !== "needs_answers") failures = GOOD.has(outcome) ? 0 : failures + 1;
      if (failures >= config.maxConsecutiveFailures) return "consecutive_failures";
    }
  };

  // Reviews and evals of open bot PRs, under the caps of the loop. Each item is one run.
  const prPhase = async (): Promise<StopReason | undefined> => {
    if (!deps.planPrWork || !deps.runPrWork) return undefined;
    let items: PrWorkItem[];
    try {
      items = await deps.planPrWork();
    } catch (error) {
      deps.log(`PR review step failed: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
    for (const item of items) {
      if (deps.backoff() !== undefined) return "usage_limit";
      if (deps.now().getTime() - startedAt.getTime() >= config.maxHours * 3_600_000)
        return "time_cap";
      if (runs.length + work.length >= config.maxRuns) return "run_cap";
      if (tokens >= config.maxOutputTokens) return "token_cap";
      const at = deps.now().toISOString();
      let done: { outcome: string; outputTokens: number; usageLimit: boolean };
      try {
        done = await deps.runPrWork(item);
      } catch (error) {
        deps.log(
          `${item.kind} of #${item.pr} failed: ${error instanceof Error ? error.message : error}`,
        );
        done = { outcome: "error", outputTokens: 0, usageLimit: false };
      }
      work.push({ ...item, outcome: done.outcome, outputTokens: done.outputTokens, startedAt: at });
      tokens += done.outputTokens;
      if (done.usageLimit) return "usage_limit";
    }
    return undefined;
  };

  try {
    const reason = await loop();
    // A usage limit or a spent cap leaves nothing for the PR step.
    if (reason !== "no_ready_task" && reason !== "consecutive_failures") {
      return result(reason, runs, tokens);
    }
    return result((await prPhase()) ?? reason, runs, tokens);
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
