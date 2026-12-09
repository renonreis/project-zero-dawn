import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlob, matchGlob, normalizePath } from "../src/policy/glob.ts";
import { laneOfFile } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

const m = (glob: string, path: string) => matchGlob(compileGlob(glob), path);

test("glob: * stays inside one directory and matches dot-names", () => {
  assert.equal(m("a/*", "a/b"), true);
  assert.equal(m("a/*", "a/.b"), true);
  assert.equal(m("a/*", "a/b/c"), false);
});

test("glob: ** crosses directories, including none", () => {
  assert.equal(m("**/x.md", "x.md"), true);
  assert.equal(m("**/x.md", "a/b/x.md"), true);
  assert.equal(m("a/**", "a/b/c"), true);
  assert.equal(m("a/**", "a/.b/c"), true);
});

test("glob: ? matches one character, not a slash", () => {
  assert.equal(m("a?c", "abc"), true);
  assert.equal(m("a?c", "a/c"), false);
});

test("glob: regex characters are literal and matching is anchored", () => {
  assert.equal(m("a.b", "axb"), false);
  assert.equal(m("a.b", "A.B"), true);
  assert.equal(m("package.json", "x/package.json"), false);
});

test("normalizePath: separators, leading ./, rejects", () => {
  assert.deepEqual(normalizePath(".\\a\\b"), { ok: true, path: "a/b" });
  assert.equal(normalizePath("a/../b").ok, false);
  assert.equal(normalizePath("/a").ok, false);
  assert.equal(normalizePath("").ok, false);
});

test("normalize: `.` and empty segments cannot hide a red path", () => {
  for (const path of [
    "src/./hooks/x.ts",
    "src//hooks/x.ts",
    "./src/hooks/x.ts",
    "src/hooks/./x.ts",
  ]) {
    assert.equal(laneOfFile(realPolicy, path).lane, "red", path);
  }
});
