import assert from "node:assert/strict";
import { test } from "node:test";
import { checkThread, coveredIds, parseSpec } from "../src/policy/spec.ts";

const F = (text: string, path = "test/a.test.ts") => [{ path, text }];
const covered = (id: string, text: string, path?: string) => [...coveredIds(id, F(text, path))];

test("parseSpec: ordered ids, an id with dashes, and text kept", () => {
  const r = parseSpec(
    "docs-glossary",
    "# S\n- **AC-docs-glossary-2**: b\n- **AC-docs-glossary-1**: a\n",
  );
  assert.deepEqual(r.ids, ["AC-docs-glossary-2", "AC-docs-glossary-1"]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.criteria[1]?.text, "a");
});

test("parseSpec: the id is literal, so a longer id's lines are not this spec's", () => {
  const text = "- **AC-x-1**: a\n- **AC-xy-1**: b\n- **AC-x.y-1**: c\n";
  assert.deepEqual(parseSpec("x", text).ids, ["AC-x-1"]);
  assert.deepEqual(parseSpec("xy", text).ids, ["AC-xy-1"]);
});

test("parseSpec: a longer id with this id as a prefix is malformed here, not hidden", () => {
  const r = parseSpec("x", "- **AC-x-y-1**: a\n");
  assert.deepEqual(r.ids, []);
  assert.equal(r.errors.length, 1);
});

test("parseSpec: duplicates, non-numeric, leading zero, zero and missing colon are errors", () => {
  const r = parseSpec(
    "x",
    [
      "- **AC-x-1**: a",
      "- **AC-x-1**: again",
      "- **AC-x-a**: no",
      "- **AC-x-01**: no",
      "- **AC-x-0**: no",
      "- **AC-x-2** missing colon",
      "- **AC-x-3**:",
      "* **AC-x-4**: wrong bullet",
    ].join("\n"),
  );
  assert.deepEqual(r.ids, ["AC-x-1"]);
  assert.equal(r.errors.length, 7);
  assert.match(r.errors[0] ?? "", /duplicate criterion AC-x-1/);
});

test("parseSpec: prose, other lines and fenced examples are not criteria", () => {
  const r = parseSpec(
    "x",
    "AC-x-1 is mentioned\n```\n- **AC-x-9**: example\n```\n- **AC-x-1**: real\r\n",
  );
  assert.deepEqual(r.ids, ["AC-x-1"]);
  assert.deepEqual(r.errors, []);
});

test("coveredIds: AC-x-1 does not match AC-x-12 and the reverse", () => {
  assert.deepEqual(covered("x", 'test("AC-x-12: a", () => {});'), ["AC-x-12"]);
  assert.deepEqual(covered("x", 'test("AC-x-1: a", () => {});'), ["AC-x-1"]);
  assert.deepEqual(covered("x", 'test("AC-x-1", () => {});'), ["AC-x-1"]);
  assert.deepEqual(covered("x", 'test("AC-x-01 AC-x-0 NOTAC-x-3", () => {});'), []);
});

test("coveredIds: quotes, backticks, it and describe all count", () => {
  const text = [
    "test('AC-x-1: a', () => {});",
    "it(`AC-x-2: b`, () => {});",
    'describe("AC-x-3: c", () => { it("inner", () => {}); });',
    'test ( "AC-x-4: d" , () => {});',
  ].join("\n");
  assert.deepEqual(covered("x", text).sort(), ["AC-x-1", "AC-x-2", "AC-x-3", "AC-x-4"]);
});

test("coveredIds: skip, todo and only calls do not count", () => {
  const text = [
    'test.skip("AC-x-1", () => {});',
    'test.todo("AC-x-2");',
    'it.only("AC-x-3", () => {});',
    'describe.skip("AC-x-4", () => {});',
    'test.each([1])("AC-x-5", () => {});',
    'test("AC-x-6", () => {});',
  ].join("\n");
  assert.deepEqual(covered("x", text), ["AC-x-6"]);
});

test("coveredIds: the skip, todo and only options do not count", () => {
  const text = [
    'test("AC-x-1", { skip: true }, () => {});',
    'test("AC-x-2", { todo: "later" }, () => {});',
    'test("AC-x-3", { timeout: 5, skip }, () => {});',
    'it("AC-x-4", {only: true}, () => {});',
    'test("AC-x-5", { timeout: 5 }, () => {});',
  ].join("\n");
  assert.deepEqual(covered("x", text), ["AC-x-5"]);
});

test("coveredIds: comments, other strings and fixtures do not count", () => {
  const text = [
    '// test("AC-x-1", () => {});',
    '/* test("AC-x-2", () => {}); */',
    "const fixture = 'test(\"AC-x-3\", () => {})';",
    'const t = `test("AC-x-4", () => {})`;',
    'const other = "AC-x-5";',
    'obj.test("AC-x-6", 1);',
    'assert.equal(f("AC-x-7"), 1);',
    'const re = /"/; test("AC-x-8", () => {});',
  ].join("\n");
  assert.deepEqual(covered("x", text), ["AC-x-8"]);
});

test("coveredIds: a title that names several ids covers them all", () => {
  assert.deepEqual(covered("x", 'test("AC-x-1, AC-x-2 and AC-x-10: all", () => {});').sort(), [
    "AC-x-1",
    "AC-x-10",
    "AC-x-2",
  ]);
});

const HOLE = "$" + "{n}";
test("coveredIds: a template hole after the id counts as a digit", () => {
  assert.deepEqual(covered("x", `test(\`AC-x-1${HOLE}: a\`, () => {});`), []);
  assert.deepEqual(covered("x", `test(\`AC-x-1: ${HOLE}\`, () => {});`), ["AC-x-1"]);
});

test("coveredIds: only test/**/*.test.ts files count", () => {
  const t = 'test("AC-x-1", () => {});';
  assert.deepEqual(covered("x", t, "test/sub/deep.test.ts"), ["AC-x-1"]);
  for (const path of [
    "src/a.test.ts",
    "test/helpers.ts",
    "test/a.test.js",
    "docs/test/a.test.ts",
    "tests/a.test.ts",
  ]) {
    assert.deepEqual(covered("x", t, path), [], path);
  }
});

const SPEC = "- **AC-x-1**: one\n- **AC-x-2**: two\n";
const TESTS = F('test("AC-x-1 AC-x-2", () => {});');

test("checkThread: full coverage is ok", () => {
  const r = checkThread({ id: "x", specHead: SPEC, specBase: SPEC, testFiles: TESTS });
  assert.deepEqual(r, { ok: true, missing: [], removed: [], errors: [] });
});

test("checkThread: a missing spec, zero criteria and an unparsable spec are errors", () => {
  assert.equal(
    checkThread({ id: "x", specHead: undefined, specBase: undefined, testFiles: TESTS }).ok,
    false,
  );
  const none = checkThread({
    id: "x",
    specHead: "# nothing\n",
    specBase: undefined,
    testFiles: TESTS,
  });
  assert.equal(none.ok, false);
  assert.match(none.errors.join("\n"), /no acceptance criteria/);
  const bad = checkThread({
    id: "x",
    specHead: "- **AC-x-1**: a\n- **AC-x-a**: b\n",
    specBase: undefined,
    testFiles: TESTS,
  });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join("\n"), /malformed/);
});

test("checkThread: criteria with no test are listed", () => {
  const r = checkThread({
    id: "x",
    specHead: SPEC,
    specBase: undefined,
    testFiles: F('test("AC-x-1", () => {});'),
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["AC-x-2"]);
  assert.match(r.errors.join("\n"), /AC-x-2/);
});

test("checkThread: a base id that is gone is removed, and a new spec has no base", () => {
  const head = "- **AC-x-1**: one\n";
  const r = checkThread({ id: "x", specHead: head, specBase: SPEC, testFiles: TESTS });
  assert.equal(r.ok, false);
  assert.deepEqual(r.removed, ["AC-x-2"]);
  assert.equal(
    checkThread({ id: "x", specHead: head, specBase: undefined, testFiles: TESTS }).ok,
    true,
  );
});

test("checkThread: a renumbered or reworded criterion is an error, an added one is not", () => {
  const renumbered = "- **AC-x-1**: two\n- **AC-x-2**: one\n";
  const r = checkThread({ id: "x", specHead: renumbered, specBase: SPEC, testFiles: TESTS });
  assert.equal(r.ok, false);
  assert.deepEqual(r.removed, ["AC-x-1", "AC-x-2"]);
  const added = `${SPEC}- **AC-x-3**: three\n`;
  const ok = checkThread({
    id: "x",
    specHead: added,
    specBase: SPEC,
    testFiles: F('test("AC-x-1 AC-x-2 AC-x-3", () => {});'),
  });
  assert.equal(ok.ok, true);
  const spaced = checkThread({
    id: "x",
    specHead: "- **AC-x-1**: one  \n- **AC-x-2**: two\n",
    specBase: SPEC,
    testFiles: TESTS,
  });
  assert.equal(spaced.ok, true);
});

test("checkThread: an invalid id is an error", () => {
  assert.equal(
    checkThread({ id: "X/..", specHead: SPEC, specBase: undefined, testFiles: TESTS }).ok,
    false,
  );
});
