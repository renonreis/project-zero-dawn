import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfDiff } from "../src/policy/lane.ts";
import { fakeGithubToken, realPolicy } from "./helpers.ts";

test("diff: the highest lane wins", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/a.md", status: "modified" },
    { path: "prompts/p.txt", status: "added" },
    { path: ".github/CODEOWNERS", status: "modified" },
  ]);
  assert.equal(result.lane, "red");
  assert.match(result.reason, /CODEOWNERS/);
});

test("diff: green plus yellow is yellow", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/a.md", status: "modified" },
    { path: "skills/s.json", status: "modified" },
  ]);
  assert.equal(result.lane, "yellow");
});

test("diff: only unmatched files is green", () => {
  const result = laneOfDiff(realPolicy, [{ path: "src/app.ts", status: "modified" }]);
  assert.equal(result.lane, "green");
});

test("diff: an empty diff is green", () => {
  assert.equal(laneOfDiff(realPolicy, []).lane, "green");
});

test("diff: renaming a file out of a red path is red", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/CODEOWNERS.txt", previousPath: ".github/CODEOWNERS", status: "renamed" },
  ]);
  assert.equal(result.lane, "red");
});

test("diff: renaming a file into a red path is red", () => {
  const result = laneOfDiff(realPolicy, [
    { path: ".github/x", previousPath: "docs/x", status: "renamed" },
  ]);
  assert.equal(result.lane, "red");
});

test("diff: a removed red file is red", () => {
  const result = laneOfDiff(realPolicy, [{ path: "policy/risk.json", status: "removed" }]);
  assert.equal(result.lane, "red");
});

test("diff: a removed file counts its path only, not its lines", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/a.md", status: "removed", addedLines: [fakeGithubToken] },
  ]);
  assert.equal(result.lane, "green");
});

test("diff: added lines with a secret make a green file red", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/a.md", status: "added", addedLines: [fakeGithubToken] },
  ]);
  assert.equal(result.lane, "red");
});

test("diff: a bad path in one entry makes the diff red", () => {
  const result = laneOfDiff(realPolicy, [
    { path: "docs/a.md", status: "modified" },
    { path: "../x", status: "modified" },
  ]);
  assert.equal(result.lane, "red");
});

test("diff: a rename with no previous path fails closed", () => {
  const result = laneOfDiff(realPolicy, [{ path: "docs/x.md", status: "renamed" }]);
  assert.equal(result.lane, "red");
});
