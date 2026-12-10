import assert from "node:assert/strict";
import { test } from "node:test";
import { addedLinesByFile, parseNameStatus, withAddedLines } from "../../src/gaia/diff.ts";

test("diff edges: file names with spaces survive name-status and patch parsing", () => {
  const raw = ["A", "docs/my file.md", ""].join("\0");
  assert.deepEqual(parseNameStatus(raw), [{ path: "docs/my file.md", status: "added" }]);
  const patch = "+++ b/docs/my file.md\n@@ -0,0 +1 @@\n+hello world\n";
  assert.deepEqual(addedLinesByFile(patch).get("docs/my file.md"), ["hello world"]);
});

test("diff edges: a copy (C status) is reported as renamed with its source", () => {
  const raw = ["C075", "src/a.ts", "src/b.ts", ""].join("\0");
  assert.deepEqual(parseNameStatus(raw), [
    { path: "src/b.ts", previousPath: "src/a.ts", status: "renamed" },
  ]);
});

test("diff edges: an empty diff gives no entries and no added lines", () => {
  assert.deepEqual(parseNameStatus(""), []);
  assert.equal(addedLinesByFile("").size, 0);
  assert.deepEqual(withAddedLines([], new Map()), []);
});

test("diff edges: a patch with several files keeps each file's lines apart", () => {
  const patch = [
    "diff --git a/one b/one",
    "--- a/one",
    "+++ b/one",
    "@@ -0,0 +1 @@",
    "+first",
    "diff --git a/two b/two",
    "--- a/two",
    "+++ b/two",
    "@@ -0,0 +2 @@",
    "+second",
    "+third",
    "",
  ].join("\n");
  const byFile = addedLinesByFile(patch);
  assert.deepEqual([...byFile.keys()], ["one", "two"]);
  assert.deepEqual(byFile.get("one"), ["first"]);
  assert.deepEqual(byFile.get("two"), ["second", "third"]);
});

test("diff edges: a deleted file has no added lines and keeps no addedLines field", () => {
  const patch = [
    "diff --git a/gone.md b/gone.md",
    "deleted file mode 100644",
    "--- a/gone.md",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "",
  ].join("\n");
  const byFile = addedLinesByFile(patch);
  assert.equal(byFile.size, 0);
  const entries = withAddedLines(parseNameStatus(["D", "gone.md", ""].join("\0")), byFile);
  assert.deepEqual(entries, [{ path: "gone.md", status: "removed" }]);
});

test("diff edges: an added line starting with '+++' but no space stays a content line", () => {
  const patch = "+++ b/x\n@@ -0,0 +1 @@\n++++counter\n";
  assert.deepEqual(addedLinesByFile(patch).get("x"), ["+++counter"]);
});

test("diff edges: a '+++ ' line inside a hunk is read as a header, ending the file", () => {
  const patch = "+++ b/x\n@@ -0,0 +2 @@\n+kept\n+++ not-a-b-path\n+lost\n";
  assert.deepEqual(addedLinesByFile(patch).get("x"), ["kept"]);
});

test("diff edges: files without added lines get an empty list", () => {
  const entries = withAddedLines(
    [{ path: "m.md", status: "modified" }],
    new Map<string, string[]>(),
  );
  assert.deepEqual(entries, [{ path: "m.md", status: "modified", addedLines: [] }]);
});
