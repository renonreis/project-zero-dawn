import assert from "node:assert/strict";
import { test } from "node:test";
import { NIGHT_DEFAULTS, parseConfig } from "../../src/queue/config.ts";
import { caffeinateCommand, night } from "../../src/queue/night.ts";
import type { PrState } from "../../src/queue/state.ts";
import { fakeTick, memoryLock, NOW, task } from "./fixtures.ts";

const many = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    task(`t${i}`, {
      queueEntry: new Date(Date.parse("2026-12-10T08:00:00Z") + i * 1000).toISOString(),
    }),
  );
const outcomes = (n: number, outcome: string, tokens = 10) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, { outcome, tokens }]));

test("night: it runs ready tasks one at a time until none is left", async () => {
  const f = fakeTick(many(3), { outcomes: outcomes(3, "pr_opened") });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.deepEqual(f.started, ["t0", "t1", "t2"]);
  assert.equal(r.stopReason, "no_ready_task");
  assert.equal(r.outputTokens, 30);
  assert.equal(r.runs.length, 3);
});

test("night: a usage-limit outcome stops it", async () => {
  const f = fakeTick(many(3), {
    outcomes: { t0: { outcome: "pr_opened" }, t1: { outcome: "usage_limit" } },
  });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "usage_limit");
  assert.deepEqual(f.started, ["t0", "t1"]);
});

test("night: a back-off in force stops it before it starts anything", async () => {
  const f = fakeTick(many(2), { backoff: () => new Date(NOW.getTime() + 1e6) });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "usage_limit");
  assert.deepEqual(f.started, []);
});

test("night: the run cap", async () => {
  const f = fakeTick(many(5), { outcomes: outcomes(5, "pr_opened") });
  const r = await night(f.deps, { ...NIGHT_DEFAULTS, maxRuns: 2 });
  assert.equal(r.stopReason, "run_cap");
  assert.deepEqual(f.started, ["t0", "t1"]);
});

test("night: the token cap sums the final records of this loop", async () => {
  const f = fakeTick(many(5), { outcomes: outcomes(5, "pr_opened", 150) });
  const r = await night(f.deps, { ...NIGHT_DEFAULTS, maxOutputTokens: 400 });
  assert.equal(r.stopReason, "token_cap");
  assert.equal(r.outputTokens, 450);
  assert.deepEqual(f.started, ["t0", "t1", "t2"]);
});

test("night: the time cap stops it before the next run", async () => {
  const f = fakeTick(many(3), { outcomes: outcomes(3, "pr_opened") });
  const real = f.deps.start;
  f.deps.start = async (t) => {
    await real(t);
    f.advance(2 * 3_600_000);
  };
  const r = await night(f.deps, { ...NIGHT_DEFAULTS, maxHours: 3 });
  assert.equal(r.stopReason, "time_cap");
  assert.deepEqual(f.started, ["t0", "t1"]);
});

test("night: 2 failed runs in a row stop it", async () => {
  const f = fakeTick(many(5), { outcomes: outcomes(5, "done_when_failed") });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "consecutive_failures");
  assert.deepEqual(f.started, ["t0", "t1"]);
});

test("night: a run that leaves no record counts as a failure", async () => {
  const f = fakeTick(many(5), { outcomes: {} });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "consecutive_failures");
  assert.equal(r.runs[0]?.outcome, "error");
});

test("night: no_changes and pr_opened reset the failure count", async () => {
  const f = fakeTick(many(5), {
    outcomes: {
      t0: { outcome: "error" },
      t1: { outcome: "no_changes" },
      t2: { outcome: "error" },
      t3: { outcome: "pr_opened" },
      t4: { outcome: "error" },
    },
  });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "no_ready_task");
  assert.equal(f.started.length, 5);
});

test("night: it holds the lock, and leaves quietly when another holder has it", async () => {
  const lock = memoryLock();
  const f = fakeTick(many(1), { lock, outcomes: outcomes(1, "pr_opened") });
  await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(lock.text(), undefined);
  const held = fakeTick(many(1), { lock: memoryLock({ pid: 9, at: NOW.toISOString() }) });
  const r = await night(held.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "locked");
  assert.deepEqual(held.started, []);
});

test("night: a task whose dependency has not merged is not started", async () => {
  const f = fakeTick([task("a", { dependsOnPr: [5] })]);
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "no_ready_task");
  assert.deepEqual(f.started, []);
});

test("config: a missing file gives the defaults", () => {
  assert.deepEqual(parseConfig(undefined), { ok: true, night: NIGHT_DEFAULTS });
  assert.deepEqual(NIGHT_DEFAULTS, {
    maxHours: 5,
    maxRuns: 6,
    maxOutputTokens: 400000,
    maxConsecutiveFailures: 2,
    maxIdleMinutes: 15,
  });
  assert.deepEqual(parseConfig("{}"), { ok: true, night: NIGHT_DEFAULTS });
});

test("config: values override the defaults", () => {
  const r = parseConfig('{"night":{"maxRuns":3,"maxHours":1.5}}');
  assert.deepEqual(r.ok && r.night, { ...NIGHT_DEFAULTS, maxRuns: 3, maxHours: 1.5 });
});

test("config: an invalid file refuses", () => {
  for (const text of [
    "{nope",
    "[]",
    '{"night":3}',
    '{"night":{"maxRuns":0}}',
    '{"night":{"maxRuns":"6"}}',
    '{"night":{"maxRuns":2.5}}',
    '{"night":{"maxRun":2}}',
  ]) {
    assert.equal(parseConfig(text).ok, false, text);
  }
});

test("caffeinate: re-executes once, and not again or when it is missing", () => {
  const first = caffeinateCommand({}, true, "/node", ["q.ts", "night"]);
  assert.deepEqual(first?.args, ["-i", "/node", "q.ts", "night"]);
  assert.equal(first?.cmd, "caffeinate");
  assert.equal(caffeinateCommand(first?.env ?? {}, true, "/node", ["q.ts", "night"]), undefined);
  assert.equal(caffeinateCommand({}, false, "/node", ["q.ts", "night"]), undefined);
});

test("night: waits for open green PRs to merge, then runs the unblocked task", async () => {
  const dep = task("after", { dependsOnPr: [9] });
  const prs = new Map<number, PrState>([[9, { number: 9, state: "open", red: false }]]);
  let sleeps = 0;
  const f = fakeTick([dep], { prs, outcomes: { after: { outcome: "pr_opened", tokens: 5 } } });
  const realSleep = f.deps.sleep;
  f.deps.sleep = async (ms) => {
    sleeps++;
    if (sleeps === 2) prs.set(9, { number: 9, state: "merged", red: false });
    await realSleep?.(ms);
  };
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(sleeps, 2);
  assert.deepEqual(f.started, ["after"]);
  assert.equal(r.stopReason, "no_ready_task");
});

test("night: gives up after maxIdleMinutes when green PRs never merge", async () => {
  const dep = task("after", { dependsOnPr: [9] });
  const prs = new Map<number, PrState>([[9, { number: 9, state: "open", red: false }]]);
  const f = fakeTick([dep], { prs });
  const r = await night(f.deps, { ...NIGHT_DEFAULTS, maxIdleMinutes: 5 });
  assert.equal(r.stopReason, "no_ready_task");
  assert.ok(r.endedAt.getTime() - r.startedAt.getTime() >= 5 * 60_000);
  assert.deepEqual(f.started, []);
});

test("night: a red PR blocker never keeps the loop waiting", async () => {
  const dep = task("after", { dependsOnPr: [9] });
  const prs = new Map<number, PrState>([[9, { number: 9, state: "open", red: true }]]);
  let sleeps = 0;
  const f = fakeTick([dep], { prs });
  f.deps.sleep = async () => {
    sleeps++;
  };
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(sleeps, 0);
  assert.equal(r.stopReason, "no_ready_task");
});

test("night config: maxIdleMinutes defaults to 15 and accepts 0", () => {
  assert.equal(NIGHT_DEFAULTS.maxIdleMinutes, 15);
  const r = parseConfig(JSON.stringify({ night: { maxIdleMinutes: 0 } }));
  assert.ok(r.ok);
});

test("night: needs_answers neither resets nor adds to the failure count", async () => {
  // fail, parked, fail: the parked run does not reset the count, so the second failure stops it.
  const f = fakeTick(many(5), {
    outcomes: {
      t0: { outcome: "error" },
      t1: { outcome: "needs_answers" },
      t2: { outcome: "error" },
      t3: { outcome: "pr_opened" },
    },
  });
  const r = await night(f.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "consecutive_failures");
  assert.deepEqual(f.started, ["t0", "t1", "t2"]);
});

test("night: a run of parked tasks does not stop the night, and does not hide a failure after them", async () => {
  const parked = fakeTick(many(5), { outcomes: outcomes(5, "needs_answers") });
  const a = await night(parked.deps, NIGHT_DEFAULTS);
  assert.equal(a.stopReason, "no_ready_task");
  assert.equal(parked.started.length, 5);
  const mixed = fakeTick(many(4), {
    outcomes: {
      t0: { outcome: "error" },
      t1: { outcome: "needs_answers" },
      t2: { outcome: "needs_answers" },
      t3: { outcome: "error" },
    },
  });
  const b = await night(mixed.deps, NIGHT_DEFAULTS);
  assert.equal(b.stopReason, "consecutive_failures", "parked runs between failures hide nothing");
  assert.deepEqual(mixed.started, ["t0", "t1", "t2", "t3"]);
});
