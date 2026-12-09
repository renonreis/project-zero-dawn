import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfDiff, laneOfFile } from "../src/policy/lane.ts";
import { loadPolicyFile, parsePolicy } from "../src/policy/policy.ts";
import { realPolicy } from "./helpers.ts";

const lane = (extra: object = {}) => ({ paths: [], content: [], ...extra });
const goodLanes = { red: lane(), yellow: lane(), green: lane() };

function assertRed(load: ReturnType<typeof parsePolicy>, why: RegExp) {
  assert.equal(load.ok, false);
  const file = laneOfFile(load, "docs/a.md");
  assert.equal(file.lane, "red");
  assert.match(file.reason, why);
  assert.equal(laneOfDiff(load, []).lane, "red");
}

test("fail closed: unreadable policy file", () => {
  assertRed(loadPolicyFile("/no/such/policy.json"), /cannot read/);
});

test("fail closed: bad JSON", () => {
  assertRed(parsePolicy("{ nope"), /policy invalid/);
});

test("fail closed: not an object", () => {
  assertRed(parsePolicy("[]"), /object/);
});

test("fail closed: unknown version", () => {
  assertRed(parsePolicy(JSON.stringify({ version: 2, lanes: goodLanes })), /version/);
  assertRed(parsePolicy(JSON.stringify({ lanes: goodLanes })), /version/);
});

test("fail closed: bad shape", () => {
  assertRed(parsePolicy(JSON.stringify({ version: 1 })), /lanes/);
  assertRed(parsePolicy(JSON.stringify({ version: 1, lanes: { red: lane() } })), /yellow/);
  const bad = { ...goodLanes, red: lane({ paths: "policy/**" }) };
  assertRed(parsePolicy(JSON.stringify({ version: 1, lanes: bad })), /paths/);
  const bad2 = { ...goodLanes, green: lane({ content: [1] }) };
  assertRed(parsePolicy(JSON.stringify({ version: 1, lanes: bad2 })), /content/);
});

test("fail closed: bad regex", () => {
  const bad = { ...goodLanes, red: lane({ content: ["(unclosed"] }) };
  assertRed(parsePolicy(JSON.stringify({ version: 1, lanes: bad })), /policy invalid/);
});

test("fail closed: malformed diff entries are red and never throw", () => {
  const bad = [
    { path: 5, status: "modified" },
    { path: "docs/a.md", status: "weird" },
    { path: "docs/a.md", status: "modified", addedLines: [1] },
    null,
  ];
  for (const entry of bad) {
    const result = laneOfDiff(realPolicy, [entry as never]);
    assert.equal(result.lane, "red");
  }
  assert.equal(laneOfDiff(realPolicy, "nope" as never).lane, "red");
});

test("fail closed: a non-string path is red and does not throw", () => {
  assert.equal(laneOfFile(realPolicy, undefined as never).lane, "red");
});
