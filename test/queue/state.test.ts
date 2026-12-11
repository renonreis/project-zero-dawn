import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveStates, neededPrs, rebaseCandidates } from "../../src/queue/state.ts";
import { ENTRY, facts, final, NOW, pr, prUrl, task } from "./fixtures.ts";

const one = (...args: Parameters<typeof deriveStates>) => deriveStates(...args)[0];

test("state: no dependencies and no attempt is ready", () => {
  assert.equal(one([task("a")], [], facts(), NOW)?.state, "ready");
});

test("state: only queued tasks are derived", () => {
  assert.deepEqual(deriveStates([task("a", { queue: undefined })], [], facts(), NOW), []);
});

test("state: dependsOnPr waits on an open PR and says whether it is red", () => {
  const s = one([task("a", { dependsOnPr: [7] })], [], facts(pr(7, "open", true)), NOW);
  assert.equal(s?.state, "waiting");
  assert.deepEqual(s?.waitingOn, [{ kind: "pr", number: 7, red: true, task: undefined }]);
});

test("state: a merged dependsOnPr is met", () => {
  assert.equal(
    one([task("a", { dependsOnPr: [7] })], [], facts(pr(7, "merged")), NOW)?.state,
    "ready",
  );
});

test("state: a closed dependency PR blocks", () => {
  const s = one([task("a", { dependsOnPr: [7] })], [], facts(pr(7, "closed")), NOW);
  assert.equal(s?.state, "blocked");
  assert.deepEqual(s?.blockedBy, [7]);
});

test("state: dependsOn is met only by a merged PR of the task's latest record", () => {
  const t = [task("b", { dependsOn: ["a"] })];
  const old = final("a", { startedAt: "2026-12-01T00:00:00Z", pr: prUrl(1) });
  const newer = final("a", { startedAt: "2026-12-05T00:00:00Z", pr: prUrl(2) });
  assert.equal(one(t, [old, newer], facts(pr(1, "merged"), pr(2, "open")), NOW)?.state, "waiting");
  assert.equal(one(t, [old, newer], facts(pr(1, "open"), pr(2, "merged")), NOW)?.state, "ready");
  assert.equal(one(t, [old, newer], facts(pr(2, "closed")), NOW)?.state, "blocked");
});

test("state: dependsOn waits on the task when it has no PR", () => {
  const s = one(
    [task("b", { dependsOn: ["a"] })],
    [final("a", { outcome: "cap_reached" })],
    facts(),
    NOW,
  );
  assert.equal(s?.state, "waiting");
  assert.deepEqual(s?.waitingOn, [{ kind: "task", task: "a" }]);
});

test("state: pr_opened after the entry is done", () => {
  const s = one([task("a")], [final("a", { pr: prUrl(3) })], facts(), NOW);
  assert.equal(s?.state, "done");
  assert.equal(s?.pr, prUrl(3));
});

test("state: any other outcome after the entry needs the engineer", () => {
  for (const outcome of [
    "done_when_failed",
    "usage_limit",
    "cap_reached",
    "error",
    "no_changes",
    "needs_answers",
  ]) {
    const s = one([task("a")], [final("a", { outcome })], facts(), NOW);
    assert.equal(s?.state, "needs-engineer", outcome);
    assert.equal(s?.outcome, outcome);
  }
});

test("state: the latest record after the entry decides", () => {
  const records = [
    final("a", { startedAt: "2026-12-10T09:00:00Z", outcome: "error" }),
    final("a", { startedAt: "2026-12-10T10:00:00Z", outcome: "pr_opened", pr: prUrl(4) }),
  ];
  assert.equal(one([task("a")], records, facts(), NOW)?.state, "done");
});

test("state: a record from before the entry does not count, and a newer entry re-queues", () => {
  const old = final("a", { startedAt: "2026-12-10T07:00:00Z", outcome: "error" });
  assert.equal(one([task("a")], [old], facts(), NOW)?.state, "ready");
  const ran = final("a", { startedAt: "2026-12-10T09:00:00Z", outcome: "error" });
  assert.equal(one([task("a")], [ran], facts(), NOW)?.state, "needs-engineer");
  assert.equal(
    one([task("a", { queueEntry: "2026-12-10T11:00:00Z" })], [ran], facts(), NOW)?.state,
    "ready",
  );
});

test("state: an entry in the future waits for its time", () => {
  const s = one([task("a", { queueEntry: "2026-12-11T00:00:00Z" })], [], facts(), NOW);
  assert.equal(s?.state, "waiting");
  assert.deepEqual(s?.waitingOn, [{ kind: "time", at: "2026-12-11T00:00:00Z" }]);
});

test("state: its own attempt wins over a closed dependency", () => {
  const s = one([task("a", { dependsOnPr: [7] })], [final("a")], facts(pr(7, "closed")), NOW);
  assert.equal(s?.state, "done");
});

test("neededPrs and rebaseCandidates follow the stack", () => {
  const tasks = [task("a"), task("b", { dependsOn: ["a"] })];
  const finals = [
    final("a", { startedAt: "2026-12-09T09:00:00Z", pr: prUrl(1) }),
    final("b", { pr: prUrl(2) }),
  ];
  assert.deepEqual(neededPrs(tasks, finals), [1, 2]);
  assert.deepEqual(rebaseCandidates(tasks, finals, facts(pr(1, "merged"), pr(2, "open"))), [2]);
  assert.deepEqual(rebaseCandidates(tasks, finals, facts(pr(1, "open"), pr(2, "open"))), []);
  assert.deepEqual(rebaseCandidates(tasks, finals, facts(pr(1, "merged"), pr(2, "merged"))), []);
  assert.ok(ENTRY);
});
