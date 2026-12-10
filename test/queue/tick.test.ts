import assert from "node:assert/strict";
import { test } from "node:test";
import { tick } from "../../src/queue/tick.ts";
import { ENTRY, fakeTick, memoryLock, NOW, task } from "./fixtures.ts";

test("tick: without --now it starts nothing, but writes the states", async () => {
  const f = fakeTick([task("a")]);
  const r = await tick(f.deps, { now: false });
  assert.equal(r.status, "done");
  assert.deepEqual(f.started, []);
  assert.deepEqual(f.claims, []);
  assert.equal(JSON.parse(f.written[0] ?? "{}").states[0].state, "ready");
});

test("tick: with --now it starts exactly one ready task", async () => {
  const f = fakeTick([task("a"), task("b", { queueEntry: "2026-12-10T08:30:00Z" })], {
    outcomes: { a: { outcome: "pr_opened" }, b: { outcome: "pr_opened" } },
  });
  const r = await tick(f.deps, { now: true });
  assert.deepEqual(f.started, ["a"]);
  assert.equal(r.status === "done" && r.started, "a");
  assert.equal(f.claims.length, 1);
});

test("tick: --now with nothing ready starts nothing", async () => {
  const f = fakeTick([task("a", { dependsOnPr: [9] })]);
  await tick(f.deps, { now: true });
  assert.deepEqual(f.started, []);
});

test("tick: one attempt per entry, even when the run leaves no record", async () => {
  const f = fakeTick([task("a")], { outcomes: {} });
  await tick(f.deps, { now: true });
  await tick(f.deps, { now: true });
  assert.deepEqual(f.started, ["a"]);
  const states = JSON.parse(f.written.at(-1) ?? "{}").states;
  assert.equal(states[0].state, "needs-engineer");
});

test("tick: a held lock exits quietly", async () => {
  const f = fakeTick([task("a")], {
    lock: memoryLock({ pid: 2, at: NOW.toISOString() }),
  });
  const r = await tick(f.deps, { now: true });
  assert.equal(r.status, "locked");
  assert.deepEqual(f.started, []);
  assert.deepEqual(f.written, []);
});

test("tick: the lock is released afterwards", async () => {
  const lock = memoryLock();
  await tick(fakeTick([task("a")], { lock }).deps, { now: false });
  assert.equal(lock.text(), undefined);
});

test("tick: a back-off is honored, with and without --now", async () => {
  const until = new Date(NOW.getTime() + 3_600_000);
  for (const now of [false, true]) {
    const f = fakeTick([task("a")], { backoff: () => until });
    const r = await tick(f.deps, { now });
    assert.equal(r.status, "backoff");
    assert.deepEqual(f.started, []);
    assert.deepEqual(f.written, []);
  }
});

test("tick: a failing rebase step does not stop the states", async () => {
  const f = fakeTick([task("a")], {
    rebase: async () => {
      throw new Error("boom");
    },
  });
  const r = await tick(f.deps, { now: false });
  assert.equal(r.status, "done");
  assert.equal(f.written.length, 1);
  assert.ok(ENTRY);
});

test("tick: any open bot PR that fell behind main is offered to the safe rebase", async () => {
  let offered: number[] = [];
  const f = fakeTick([], {});
  f.deps.openBotPrs = async () => [45, 46];
  f.deps.rebase = async (numbers) => {
    offered = numbers;
    return [];
  };
  await tick(f.deps, { now: false });
  assert.deepEqual(offered.sort(), [45, 46]);
});

test("tick: merged bot branches are cleaned and recorded in state.json", async () => {
  const f = fakeTick([], {});
  f.deps.cleanBranches = async () => ["zd/apollo/guide"];
  await tick(f.deps, { now: false });
  const state = JSON.parse(f.written.at(-1) ?? "{}");
  assert.deepEqual(state.deletedBranches, ["zd/apollo/guide"]);
});

test("tick: a failing branch cleanup does not stop the tick", async () => {
  const f = fakeTick([], {});
  f.deps.cleanBranches = async () => {
    throw new Error("boom");
  };
  const r = await tick(f.deps, { now: false });
  assert.equal(r.status, "done");
});
