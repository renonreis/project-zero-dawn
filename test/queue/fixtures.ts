import type { Task } from "../../src/gaia/task.ts";
import type { LockDeps } from "../../src/queue/lock.ts";
import type { PrState } from "../../src/queue/state.ts";
import type { TickDeps } from "../../src/queue/tick.ts";
import type { FinalRecord } from "../../src/report/facts.ts";

export const REPO = "renonreis/project-zero-dawn";
export const NOW = new Date("2026-12-10T12:00:00Z");
export const ENTRY = "2026-12-10T08:00:00Z";
export const prUrl = (n: number) => `https://github.com/${REPO}/pull/${n}`;

export function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    function: "hephaestus",
    lane: "green",
    spec: "docs/x.md",
    model: "claude-sonnet-5-5",
    goal: "g",
    effort: "e",
    doneWhen: [{ label: "l", run: "true" }],
    context: [],
    caps: { turns: 10, wallMinutes: 5, outputTokens: 1000, retries: 0 },
    queue: true,
    queueEntry: ENTRY,
    ...over,
  };
}

export function final(taskId: string, over: Partial<FinalRecord> = {}): FinalRecord {
  return {
    task: taskId,
    lane: "green",
    startedAt: "2026-12-10T09:00:00Z",
    outcome: "pr_opened",
    retries: 0,
    outputTokens: 100,
    pr: undefined,
    choices: undefined,
    ...over,
  };
}

export const pr = (number: number, state: PrState["state"], red = false): PrState => ({
  number,
  state,
  red,
});
export const facts = (...list: PrState[]) => new Map(list.map((p) => [p.number, p]));

export function memoryLock(heldBy?: {
  pid: number;
  at: string;
}): LockDeps & { text: () => string | undefined } {
  let text = heldBy ? JSON.stringify(heldBy) : undefined;
  return {
    read: () => text,
    create: (t) => {
      if (text !== undefined) return false;
      text = t;
      return true;
    },
    remove: () => {
      text = undefined;
    },
    isAlive: () => true,
    now: () => NOW,
    pid: 1,
    text: () => text,
  };
}

// Fake deps. `outcomes[taskId]` is the final record a started task leaves in the run log.
export function fakeTick(
  tasks: Task[],
  over: Partial<TickDeps> & {
    outcomes?: Record<string, { outcome: string; tokens?: number }>;
    prs?: Map<number, PrState>;
  } = {},
) {
  const runs: object[] = [];
  const claims: object[] = [];
  const started: string[] = [];
  const written: string[] = [];
  let clock = NOW.getTime();
  const deps: TickDeps = {
    lock: memoryLock(),
    backoff: () => undefined,
    loadTasks: () => tasks,
    readRecords: () => runs,
    readClaims: () => claims,
    appendClaim: (r) => claims.push(r),
    readPrs: async () => over.prs ?? new Map(),
    rebase: async () => [],
    writeState: (j) => written.push(j),
    start: async (t) => {
      started.push(t.id);
      const o = over.outcomes?.[t.id];
      clock += 60_000;
      if (o)
        runs.push({
          phase: "final",
          task: t.id,
          lane: "green",
          startedAt: new Date(clock).toISOString(),
          outcome: o.outcome,
          tokens: { output: o.tokens ?? 0 },
        });
    },
    now: () => new Date(clock),
    log: () => {},
    sleep: async (ms: number) => {
      clock += ms;
    },
    ...over,
  };
  return { deps, runs, claims, started, written, advance: (ms: number) => (clock += ms) };
}
