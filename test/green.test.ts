import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

test("green: docs, tests and markdown", () => {
  for (const path of ["docs/a.txt", "test/x.test.ts", "notes/readme.md", "README.md"]) {
    const result = laneOfFile(realPolicy, path);
    assert.equal(result.lane, "green", path);
  }
});

test("green: a path that matches nothing is unmatched and counts as green", () => {
  const result = laneOfFile(realPolicy, "src/app/page.ts");
  assert.equal(result.lane, "green");
  assert.match(result.reason, /unmatched/);
});

test("green: harmless added lines stay green", () => {
  assert.equal(laneOfFile(realPolicy, "docs/a.txt", ["hello", "world"]).lane, "green");
});
