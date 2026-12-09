import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

test("yellow: prompts and skills", () => {
  for (const path of ["prompts/a.txt", "skills/review/skill.json", "Prompts/B.txt"]) {
    const result = laneOfFile(realPolicy, path);
    assert.equal(result.lane, "yellow", path);
  }
});

test("yellow: the reason names the glob", () => {
  assert.match(laneOfFile(realPolicy, "prompts/a.txt").reason, /prompts\/\*\*/);
});

test("yellow: a yellow .md file stays yellow, not green", () => {
  assert.equal(laneOfFile(realPolicy, "prompts/readme.md").lane, "yellow");
});
