// The queue's states (F2.6), derived from the task files, the final run records and the
// state of the PRs. Pure: no clock, no network and no files, so tests feed it plain data.

import type { Task } from "../gaia/task.ts";
import { type FinalRecord, parsePrUrl } from "../report/facts.ts";

export type PrState = { number: number; state: "open" | "merged" | "closed"; red: boolean };

export type Wait =
  | { kind: "pr"; number: number; red: boolean; task?: string }
  | { kind: "task"; task: string } // the task has no PR yet
  | { kind: "time"; at: string }; // the queue entry lies in the future

export type StateName = "waiting" | "ready" | "blocked" | "done" | "needs-engineer";

export type QueueState = {
  task: string;
  state: StateName;
  queueEntry: string;
  waitingOn: Wait[]; // `waiting` only
  blockedBy: number[]; // `blocked` only: PRs closed without a merge
  outcome?: string; // `done` and `needs-engineer`
  pr?: string; // the PR url of the run, when it has one
};

const at = (iso: string | undefined): number => (iso === undefined ? Number.NaN : Date.parse(iso));

// The record with the latest start. A later item wins a tie.
function latest(records: FinalRecord[]): FinalRecord | undefined {
  let best: FinalRecord | undefined;
  for (const r of records) {
    if (Number.isNaN(at(r.startedAt))) continue;
    if (best === undefined || at(r.startedAt) >= at(best.startedAt)) best = r;
  }
  return best;
}

export const queuedTasks = (tasks: Task[]): Task[] =>
  tasks
    .filter((t) => t.queue === true)
    .sort((a, b) => at(a.queueEntry) - at(b.queueEntry) || a.id.localeCompare(b.id));

type Deps = { waits: Wait[]; blocked: number[]; merged: number[] };

// Where each dependency of `task` stands. A `dependsOn` task is satisfied when the latest
// final record of that task has a PR that is merged.
function resolveDeps(task: Task, finals: FinalRecord[], prs: Map<number, PrState>): Deps {
  const out: Deps = { waits: [], blocked: [], merged: [] };
  const judge = (number: number, from?: string) => {
    const fact = prs.get(number);
    if (fact?.state === "merged") out.merged.push(number);
    else if (fact?.state === "closed") out.blocked.push(number);
    else out.waits.push({ kind: "pr", number, red: fact?.red ?? false, task: from });
  };
  for (const number of task.dependsOnPr ?? []) judge(number);
  for (const id of task.dependsOn ?? []) {
    const record = latest(finals.filter((r) => r.task === id));
    const ref = parsePrUrl(record?.pr);
    if (ref === undefined) out.waits.push({ kind: "task", task: id });
    else judge(ref.number, id);
  }
  return out;
}

// The latest attempt of `task` that started after its queue entry. One attempt per entry:
// a newer `queueEntry` is the only way to run the task again.
function attempt(task: Task, finals: FinalRecord[]): FinalRecord | undefined {
  const entry = at(task.queueEntry);
  return latest(finals.filter((r) => r.task === task.id && at(r.startedAt) > entry));
}

export function deriveStates(
  tasks: Task[],
  finalRecords: FinalRecord[],
  prFacts: Map<number, PrState>,
  now: Date,
): QueueState[] {
  return queuedTasks(tasks).map((task): QueueState => {
    const base = {
      task: task.id,
      queueEntry: task.queueEntry ?? "",
      waitingOn: [] as Wait[],
      blockedBy: [] as number[],
    };
    if (at(task.queueEntry) > now.getTime()) {
      return {
        ...base,
        state: "waiting",
        waitingOn: [{ kind: "time", at: task.queueEntry ?? "" }],
      };
    }
    const own = attempt(task, finalRecords);
    if (own !== undefined) {
      return {
        ...base,
        state: own.outcome === "pr_opened" ? "done" : "needs-engineer",
        outcome: own.outcome ?? "unknown",
        pr: own.pr,
      };
    }
    const deps = resolveDeps(task, finalRecords, prFacts);
    if (deps.blocked.length > 0) return { ...base, state: "blocked", blockedBy: deps.blocked };
    if (deps.waits.length > 0) return { ...base, state: "waiting", waitingOn: deps.waits };
    return { ...base, state: "ready" };
  });
}

// Every PR number the derivation or the rebase needs a state for.
export function neededPrs(tasks: Task[], finals: FinalRecord[]): number[] {
  const numbers = new Set<number>();
  for (const task of queuedTasks(tasks)) {
    for (const n of task.dependsOnPr ?? []) numbers.add(n);
    const records = [
      attempt(task, finals),
      ...(task.dependsOn ?? []).map((id) => latest(finals.filter((r) => r.task === id))),
    ];
    for (const r of records) {
      const ref = parsePrUrl(r?.pr);
      if (ref) numbers.add(ref.number);
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

// Open PRs of queued tasks that wait on nothing any more because a dependency PR merged:
// the stacked PRs that may need a rebase onto the new main.
export function rebaseCandidates(
  tasks: Task[],
  finals: FinalRecord[],
  prs: Map<number, PrState>,
): number[] {
  const out: number[] = [];
  for (const task of queuedTasks(tasks)) {
    const own = parsePrUrl(attempt(task, finals)?.pr);
    if (own === undefined || prs.get(own.number)?.state !== "open") continue;
    if (resolveDeps(task, finals, prs).merged.length > 0) out.push(own.number);
  }
  return out;
}
