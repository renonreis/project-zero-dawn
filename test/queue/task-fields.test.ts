import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTask } from "../../src/gaia/task.ts";

const BASE = {
  id: "q-task",
  function: "hephaestus",
  lane: "green",
  spec: "docs/x.md",
  model: "claude-sonnet-5-5",
  goal: "g",
  effort: "e",
  doneWhen: [{ label: "l", run: "true" }],
};
const QUEUED = { ...BASE, queue: true, queueEntry: "2026-12-10T22:00:00Z" };
const errors = (d: object) => {
  const r = validateTask(d);
  return r.ok ? "" : r.errors.join("\n");
};

test("task fields: a queued task passes, with its dependencies", () => {
  assert.equal(validateTask(QUEUED).ok, true);
  assert.equal(validateTask({ ...QUEUED, dependsOn: ["a-b"], dependsOnPr: [12] }).ok, true);
  assert.equal(validateTask(BASE).ok, true);
});

test("task fields: queueEntry is required and must be an ISO timestamp", () => {
  assert.match(errors({ ...BASE, queue: true }), /queueEntry/);
  assert.match(errors({ ...QUEUED, queueEntry: "yesterday" }), /queueEntry/);
  assert.match(errors({ ...QUEUED, queueEntry: "2026-12-10" }), /queueEntry/);
  assert.match(errors({ ...QUEUED, queueEntry: "2026-13-45T00:00:00Z" }), /queueEntry/);
});

test("task fields: queue must be true, and the other fields need it", () => {
  assert.match(errors({ ...QUEUED, queue: false }), /queue:/);
  assert.match(errors({ ...BASE, dependsOn: ["a"] }), /dependsOn: needs/);
  assert.match(errors({ ...BASE, dependsOnPr: [1] }), /dependsOnPr: needs/);
  assert.match(errors({ ...BASE, queueEntry: "2026-12-10T22:00:00Z" }), /queueEntry: needs/);
});

test("task fields: dependencies are checked", () => {
  assert.match(errors({ ...QUEUED, dependsOn: "a" }), /dependsOn/);
  assert.match(errors({ ...QUEUED, dependsOn: ["Bad Id"] }), /dependsOn/);
  assert.match(errors({ ...QUEUED, dependsOn: ["q-task"] }), /dependsOn/);
  assert.match(errors({ ...QUEUED, dependsOn: ["a", "a"] }), /dependsOn/);
  assert.match(errors({ ...QUEUED, dependsOnPr: [0] }), /dependsOnPr/);
  assert.match(errors({ ...QUEUED, dependsOnPr: [1.5] }), /dependsOnPr/);
  assert.match(errors({ ...QUEUED, dependsOnPr: ["1"] }), /dependsOnPr/);
});

test("task fields: a queued task with a status stays refused", () => {
  assert.match(errors({ ...QUEUED, status: "proposed" }), /status/);
});
