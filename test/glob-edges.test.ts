import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlob, matchGlob } from "../src/policy/glob.ts";
import { laneOfFile } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

const m = (glob: string, path: string) => matchGlob(compileGlob(glob), path);

test("edge: ? matches exactly one character", () => {
  assert.equal(m("a?c", "ac"), false);
  assert.equal(m("a?c", "abbc"), false);
  assert.equal(m("a?c", "abc"), true);
});

test("edge: * does not cross /, even in the middle", () => {
  assert.equal(m("a/*/c", "a/b/c"), true);
  assert.equal(m("a/*/c", "a/b/d/c"), false);
  assert.equal(m("*.ts", "src/x.ts"), false);
});

test("edge: ** at the start matches any depth", () => {
  assert.equal(m("**/x.ts", "a/b/c/x.ts"), true);
  assert.equal(m("**/x.ts", "x.ts"), true);
  assert.equal(m("**/x.ts", "a/y.ts"), false);
});

test("edge: ** in the middle matches zero or more directories", () => {
  assert.equal(m("a/**/z", "a/z"), true);
  assert.equal(m("a/**/z", "a/b/c/z"), true);
  assert.equal(m("a/**/z", "b/z"), false);
});

test("edge: ** at the end matches everything below", () => {
  assert.equal(m("a/**", "a/b/c/d"), true);
  assert.equal(m("a/**", "b/a/c"), false);
});

test("edge: dot and plus in globs are literal", () => {
  assert.equal(m("a+b.txt", "a+b.txt"), true);
  assert.equal(m("a+b.txt", "aab.txt"), false);
  assert.equal(m("a+b.txt", "a+bxtxt"), false);
});

test("edge: parentheses and brackets in globs are literal", () => {
  assert.equal(m("f(1).txt", "f(1).txt"), true);
  assert.equal(m("f(1).txt", "f1.txt"), false);
  assert.equal(m("[x]/y", "[x]/y"), true);
  assert.equal(m("[x]/y", "x/y"), false);
});

test("edge: trailing slash must match exactly", () => {
  assert.equal(m("a/", "a/"), true);
  assert.equal(m("a/", "a"), false);
  assert.equal(m("a", "a/"), false);
});

test("edge: unicode file names match with * and ?", () => {
  assert.equal(m("docs/*.md", "docs/résumé.md"), true);
  assert.equal(m("docs/日?.md", "docs/日本.md"), true);
  assert.equal(m("docs/日?.md", "docs/日本語.md"), false);
});

test("edge: lane of a unicode file under red and green dirs", () => {
  assert.equal(laneOfFile(realPolicy, "src/hooks/ключ.ts").lane, "red");
  assert.equal(laneOfFile(realPolicy, "docs/日本語.md").lane, "green");
});

test("edge: lane of a file with regex characters in its name", () => {
  assert.equal(laneOfFile(realPolicy, "test/a+b(1).ts").lane, "green");
  assert.equal(laneOfFile(realPolicy, "src/policy/a+b(1).ts").lane, "red");
});
