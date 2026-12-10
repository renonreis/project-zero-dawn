import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveLevel, fileLevel, loadLevelsFile, parseLevels } from "../src/policy/levels.ts";
import { realLevels } from "./helpers.ts";

const load = (repos: unknown, version: unknown = 1) =>
  parseLevels(JSON.stringify({ version, repos }));

test("levels: the real file grants this repo green and yellow N2", () => {
  assert.equal(fileLevel(realLevels, "renonreis/project-zero-dawn", "green"), 2);
  assert.equal(fileLevel(realLevels, "renonreis/project-zero-dawn", "yellow"), 2);
});

test("levels: legal values are read, and the repo name ignores case", () => {
  const l = load({ "O/R": { green: 2, yellow: 3 } });
  assert.equal(fileLevel(l, "o/r", "green"), 2);
  assert.equal(fileLevel(l, "o/r", "yellow"), 3);
  assert.equal(fileLevel(load({ "o/r": { green: 1, yellow: 1 } }), "o/r", "green"), 1);
});

test("levels: illegal values give N1", () => {
  for (const green of [0, 3, -1, 1.5, "2", null, true, [2], Number.NaN]) {
    assert.equal(fileLevel(load({ "o/r": { green } }), "o/r", "green"), 1, JSON.stringify(green));
  }
  for (const yellow of [0, 4, 2.5, "3"]) {
    assert.equal(fileLevel(load({ "o/r": { yellow } }), "o/r", "yellow"), 1, String(yellow));
  }
});

test("levels: a missing repo or lane gives N1", () => {
  const l = load({ "o/r": { green: 2 } });
  assert.equal(fileLevel(l, "o/r", "yellow"), 1);
  assert.equal(fileLevel(l, "other/r", "green"), 1);
});

test("levels: an unreadable or invalid file gives N1 everywhere", () => {
  const missing = loadLevelsFile(new URL("./no-such-levels.json", import.meta.url));
  assert.equal(missing.ok, false);
  assert.equal(fileLevel(missing, "o/r", "green"), 1);
  for (const text of ["", "{", "[]", "null", '{"version":2,"repos":{}}', '{"version":1}']) {
    const parsed = parseLevels(text);
    assert.equal(parsed.ok, false, text);
    assert.equal(fileLevel(parsed, "o/r", "green"), 1);
  }
  assert.equal(parseLevels('{"version":1,"repos":{"o/r":2}}').ok, false);
  assert.equal(
    parseLevels('{"version":1,"repos":{"o/r":{"green":2},"O/R":{"green":2}}}').ok,
    false,
    "a repo named twice is ambiguous",
  );
});

test("effectiveLevel: max(1, file - demotions)", () => {
  assert.equal(effectiveLevel(2, 0), 2);
  assert.equal(effectiveLevel(2, 1), 1);
  assert.equal(effectiveLevel(2, 5), 1, "never below 1");
  assert.equal(effectiveLevel(3, 1), 2);
  assert.equal(effectiveLevel(1, 0), 1);
  assert.equal(effectiveLevel(0, 0), 1);
});

test("effectiveLevel: bad inputs never raise a level", () => {
  assert.equal(effectiveLevel(2, -1), 1);
  assert.equal(effectiveLevel(Number.NaN, 0), 1);
  assert.equal(effectiveLevel(2, Number.NaN), 1);
  assert.equal(effectiveLevel(2.5, 0), 1);
  assert.equal(effectiveLevel(Number.POSITIVE_INFINITY, 0), 1);
});
