// `queue tick` (F2.6). It never calls a model itself. Without `--now` it starts nothing: it
// takes the lock, honors the back-off, derives the states, rebases stacked PRs and writes
// the states. With `--now`, which only the engineer uses, it also starts one ready task.

import type { Task } from "../gaia/task.ts";
import { type FinalRecord, toFinal } from "../report/facts.ts";
import { acquire, type LockDeps } from "./lock.ts";
import type { RebaseResult } from "./rebase.ts";
import {
  deriveStates,
  neededPrs,
  type PrState,
  type QueueState,
  queuedTasks,
  rebaseCandidates,
} from "./state.ts";

export type TickDeps = {
  lock: LockDeps;
  backoff: () => Date | undefined;
  loadTasks: () => Task[];
  readRecords: () => unknown[]; // ~/.zero-dawn/runs/*.jsonl
  readClaims: () => unknown[]; // ~/.zero-dawn/queue/claims.jsonl
  appendClaim: (record: object) => void;
  readPrs: (numbers: number[]) => Promise<Map<number, PrState>>;
  rebase: (numbers: number[]) => Promise<RebaseResult[]>;
  // Every open PR by the bot. Any of them that fell behind main gets the same safe
  // rebase, because a green PR that is behind never merges under the strict ruleset.
  openBotPrs?: () => Promise<number[]>;
  // Deletes the zd/* head branches of merged bot PRs; returns the names deleted.
  cleanBranches?: () => Promise<string[]>;
  writeState: (json: string) => void;
  start: (task: Task) => Promise<void>; // runs one GAIA task to its end
  now: () => Date;
  log: (message: string) => void;
  sleep?: (ms: number) => Promise<void>; // defaults to a real timer
};

export type TickResult =
  | { status: "locked" }
  | { status: "backoff"; until: Date }
  | { status: "done"; states: QueueState[]; rebases: RebaseResult[]; started?: string };

// The final records the states are derived from: real runs, plus one claim for every
// attempt the queue began. A claim counts as an attempt that ended in `error` until a real
// final record, which starts later, replaces it. So a run that dies without a record
// still uses up its one attempt.
export function finalsOf(deps: Pick<TickDeps, "readRecords" | "readClaims">): FinalRecord[] {
  const claims = deps.readClaims().flatMap((c) => toFinal(c) ?? []);
  const runs = deps.readRecords().flatMap((r) => toFinal(r) ?? []);
  return [...claims, ...runs];
}

// Claims a task (one attempt per queue entry), runs it, and returns how it ended.
export async function startOne(deps: TickDeps, task: Task): Promise<FinalRecord> {
  const t0 = deps.now();
  deps.appendClaim({
    phase: "final",
    task: task.id,
    startedAt: t0.toISOString(),
    outcome: "error",
    detail: "claimed by the queue; no final record yet",
    tokens: { output: 0 },
  });
  try {
    await deps.start(task);
  } catch (error) {
    deps.log(`start of ${task.id} failed: ${error instanceof Error ? error.message : error}`);
  }
  const mine = finalsOf(deps).filter(
    (r) => r.task === task.id && Date.parse(r.startedAt ?? "") >= t0.getTime(),
  );
  // The last one wins; a claim comes first in the list, so a real record beats it.
  return mine.at(-1) ?? ({ task: task.id, outcome: "error", outputTokens: 0 } as FinalRecord);
}

// One pass without the lock. The caller (tick or night) holds it.
export async function runTick(deps: TickDeps, options: { now: boolean }): Promise<TickResult> {
  const until = deps.backoff();
  if (until !== undefined) {
    deps.log(`backing off until ${until.toISOString()}`);
    return { status: "backoff", until };
  }
  const tasks = deps.loadTasks();
  const finals = finalsOf(deps);
  const prs = await deps.readPrs(neededPrs(tasks, finals));
  const states = deriveStates(tasks, finals, prs, deps.now());

  let rebases: RebaseResult[] = [];
  try {
    const extra = deps.openBotPrs ? await deps.openBotPrs() : [];
    const candidates = [...new Set([...rebaseCandidates(tasks, finals, prs), ...extra])];
    rebases = await deps.rebase(candidates);
  } catch (error) {
    deps.log(`rebase step failed: ${error instanceof Error ? error.message : error}`);
  }
  let deletedBranches: string[] = [];
  try {
    deletedBranches = deps.cleanBranches ? await deps.cleanBranches() : [];
  } catch (error) {
    deps.log(`branch cleanup failed: ${error instanceof Error ? error.message : error}`);
  }
  deps.writeState(
    `${JSON.stringify({ generatedAt: deps.now().toISOString(), states, rebases, deletedBranches }, null, 2)}\n`,
  );

  const result: TickResult = { status: "done", states, rebases };
  if (!options.now) return result;
  const ready = states.find((s) => s.state === "ready");
  const task = ready && queuedTasks(tasks).find((t) => t.id === ready.task);
  if (task === undefined) {
    deps.log("no ready task");
    return result;
  }
  await startOne(deps, task);
  return { ...result, started: task.id };
}

export async function tick(deps: TickDeps, options: { now: boolean }): Promise<TickResult> {
  const lock = acquire(deps.lock);
  if (!lock.ok) return { status: "locked" }; // another holder: exit quietly
  try {
    return await runTick(deps, options);
  } finally {
    lock.release();
  }
}
