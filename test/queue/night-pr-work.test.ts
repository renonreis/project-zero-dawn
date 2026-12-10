import assert from "node:assert/strict";
import { test } from "node:test";
import { NIGHT_DEFAULTS } from "../../src/queue/config.ts";
import { type NightDeps, night, type PrWorkItem } from "../../src/queue/night.ts";
import { tick } from "../../src/queue/tick.ts";
import { fakeTick, task } from "./fixtures.ts";

const item = (pr: number, kind: "review" | "eval" = "review"): PrWorkItem => ({
  pr,
  head: String(pr).padStart(40, "0"),
  kind,
});

function withWork(
  items: PrWorkItem[],
  done: (i: PrWorkItem) => { outcome: string; outputTokens: number; usageLimit: boolean } = () => ({
    outcome: "success",
    outputTokens: 10,
    usageLimit: false,
  }),
  tasks = [task("t0")],
  over: Parameters<typeof fakeTick>[1] = {},
) {
  const f = fakeTick(tasks, over);
  const ran: PrWorkItem[] = [];
  let planned = 0;
  const deps: NightDeps = {
    ...f.deps,
    planPrWork: async () => {
      planned++;
      return items;
    },
    runPrWork: async (i) => {
      ran.push(i);
      return done(i);
    },
  };
  return { f, deps, ran, planned: () => planned };
}

test("night: after the tasks it reviews, then evaluates, and counts the tokens", async () => {
  const w = withWork([item(1), item(2, "eval")], undefined, [task("t0")], {
    outcomes: { t0: { outcome: "pr_opened", tokens: 100 } },
  });
  const r = await night(w.deps, NIGHT_DEFAULTS);
  assert.deepEqual(w.f.started, ["t0"]);
  assert.deepEqual(
    w.ran.map((i) => [i.pr, i.kind]),
    [
      [1, "review"],
      [2, "eval"],
    ],
  );
  assert.equal(r.stopReason, "no_ready_task");
  assert.equal(r.outputTokens, 120);
  assert.deepEqual(
    r.prWork.map((x) => [x.pr, x.kind, x.outcome, x.outputTokens]),
    [
      [1, "review", "success", 10],
      [2, "eval", "success", 10],
    ],
  );
  assert.equal(w.planned(), 1);
});

test("night: the PR step plans after the last rebase pass, not before", async () => {
  const w = withWork([item(1)]);
  const order: string[] = [];
  const rebase = w.deps.rebase;
  w.deps.rebase = async (n) => {
    order.push("rebase");
    return rebase(n);
  };
  const plan = w.deps.planPrWork;
  w.deps.planPrWork = async () => {
    order.push("plan");
    return plan?.() ?? [];
  };
  await night(w.deps, NIGHT_DEFAULTS);
  assert.equal(order.at(-1), "plan");
  assert.ok(order.includes("rebase"));
});

test("night: the first usage-limit signal stops the PR step", async () => {
  const w = withWork([item(1), item(2), item(3)], (i) => ({
    outcome: "error",
    outputTokens: 5,
    usageLimit: i.pr === 2,
  }));
  const r = await night(w.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "usage_limit");
  assert.deepEqual(
    w.ran.map((i) => i.pr),
    [1, 2],
  );
});

test("night: a back-off that appears during the PR step stops it before the next item", async () => {
  const w = withWork([item(1), item(2)]);
  let backoff = false;
  w.deps.backoff = () => (backoff ? new Date(Date.now() + 1e6) : undefined);
  const run = w.deps.runPrWork;
  w.deps.runPrWork = async (i) => {
    backoff = true;
    return run?.(i) ?? { outcome: "x", outputTokens: 0, usageLimit: false };
  };
  const r = await night(w.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "usage_limit");
  assert.deepEqual(
    w.ran.map((i) => i.pr),
    [1],
  );
});

test("night: reviews and evals count toward the run cap", async () => {
  const w = withWork([item(1), item(2), item(3)]);
  const r = await night(w.deps, { ...NIGHT_DEFAULTS, maxRuns: 3 });
  // One task run plus two PR runs.
  assert.equal(r.stopReason, "run_cap");
  assert.deepEqual(
    w.ran.map((i) => i.pr),
    [1, 2],
  );
});

test("night: reviews and evals count toward the token cap", async () => {
  const w = withWork([item(1), item(2), item(3)], () => ({
    outcome: "success",
    outputTokens: 60,
    usageLimit: false,
  }));
  const r = await night(w.deps, { ...NIGHT_DEFAULTS, maxOutputTokens: 100 });
  assert.equal(r.stopReason, "token_cap");
  assert.deepEqual(
    w.ran.map((i) => i.pr),
    [1, 2],
  );
  assert.equal(r.outputTokens, 120);
});

test("night: reviews and evals count toward the time cap", async () => {
  const w = withWork([item(1), item(2)]);
  const run = w.deps.runPrWork;
  w.deps.runPrWork = async (i) => {
    w.f.advance(2 * 3_600_000);
    return run?.(i) ?? { outcome: "x", outputTokens: 0, usageLimit: false };
  };
  const r = await night(w.deps, { ...NIGHT_DEFAULTS, maxHours: 1 });
  assert.equal(r.stopReason, "time_cap");
  assert.deepEqual(
    w.ran.map((i) => i.pr),
    [1],
  );
});

test("night: a loop stopped by a cap or a usage limit starts no review", async () => {
  const capped = withWork([item(1)], undefined, [task("t0"), task("t1")], {
    outcomes: { t0: { outcome: "pr_opened" }, t1: { outcome: "pr_opened" } },
  });
  const r = await night(capped.deps, { ...NIGHT_DEFAULTS, maxRuns: 1 });
  assert.equal(r.stopReason, "run_cap");
  assert.equal(capped.ran.length, 0);
  assert.equal(capped.planned(), 0);
  const limited = withWork([item(1)], undefined, [task("t0")], {
    outcomes: { t0: { outcome: "usage_limit" } },
  });
  assert.equal((await night(limited.deps, NIGHT_DEFAULTS)).stopReason, "usage_limit");
  assert.equal(limited.ran.length, 0);
});

test("night: a PR step that cannot plan, or a run that throws, does not stop the night", async () => {
  const w = withWork([item(1), item(2)]);
  w.deps.planPrWork = async () => {
    throw new Error("502");
  };
  const r = await night(w.deps, NIGHT_DEFAULTS);
  assert.equal(r.stopReason, "no_ready_task");
  assert.deepEqual(r.prWork, []);
  const t = withWork([item(1), item(2)]);
  t.deps.runPrWork = async () => {
    throw new Error("boom");
  };
  const r2 = await night(t.deps, NIGHT_DEFAULTS);
  assert.deepEqual(
    r2.prWork.map((x) => x.outcome),
    ["error", "error"],
  );
});

test("tick: the 5-minute tick never plans, reviews or evaluates", async () => {
  for (const now of [false, true]) {
    const w = withWork([item(1), item(2, "eval")]);
    await tick(w.deps, { now });
    assert.equal(w.planned(), 0, `now=${now}`);
    assert.equal(w.ran.length, 0, `now=${now}`);
  }
});
