import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatDuration } from "../src/report/duration.ts";

const file = new URL("../src/report/duration.ts", import.meta.url);

test("AC-report-duration-1: largest-unit formats", () => {
  assert.equal(formatDuration(3725000), "1h 2m 5s");
  assert.equal(formatDuration(65000), "1m 5s");
  assert.equal(formatDuration(5000), "5s");
});

test("AC-report-duration-2: zero, sub-second and one second", () => {
  assert.equal(formatDuration(0), "0s");
  for (const ms of [1, 500, 999]) assert.equal(formatDuration(ms), "<1s");
  assert.equal(formatDuration(1000), "1s");
});

test("AC-report-duration-3 MN-report-duration-3: leftover ms are floored", () => {
  assert.equal(formatDuration(65999), "1m 5s");
  assert.equal(formatDuration(1999), "1s");
  assert.equal(formatDuration(3599999), "59m 59s");
  assert.equal(formatDuration(59999), "59s");
  assert.equal(formatDuration(1000.9), "1s");
});

test("AC-report-duration-4: every unit after the first non-zero is shown", () => {
  assert.equal(formatDuration(3605000), "1h 0m 5s");
  assert.equal(formatDuration(3600000), "1h 0m 0s");
  assert.equal(formatDuration(60000), "1m 0s");
  assert.equal(formatDuration(90000000), "25h 0m 0s");
});

const invalid = [-1, -1000, Number.NaN, Infinity, -Infinity];

test("AC-report-duration-5: invalid input gives n/a without throwing", () => {
  for (const ms of invalid) {
    assert.doesNotThrow(() => formatDuration(ms));
    assert.equal(formatDuration(ms), "n/a");
  }
});

test("AC-report-duration-6: no imports and runs with plain node", () => {
  const src = readFileSync(file, "utf8");
  assert.doesNotMatch(src, /^\s*import\b/m);
  assert.doesNotMatch(src, /\bimport\s*\(/);
  const r = spawnSync(process.execPath, [file.pathname]);
  assert.equal(r.status, 0);
});

test("MN-report-duration-1: never throws for any number", () => {
  const inputs = [
    ...invalid,
    0,
    -0,
    0.5,
    1e-9,
    1,
    999.999,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    -Number.MAX_VALUE,
    1e21,
  ];
  for (const ms of inputs) assert.doesNotThrow(() => formatDuration(ms));
});

test("MN-report-duration-2: output never leaks NaN, Infinity, - or .", () => {
  const inputs = [
    0,
    0.5,
    1,
    999,
    999.9,
    1000.5,
    59999,
    65999.7,
    3599999,
    3600000,
    90000000,
    Number.MAX_SAFE_INTEGER,
  ];
  for (const ms of inputs) {
    assert.doesNotMatch(formatDuration(ms), /NaN|Infinity|-|\./, String(ms));
  }
  for (const ms of invalid) {
    assert.doesNotMatch(formatDuration(ms), /NaN|Infinity|-|\./, String(ms));
  }
});

test("MN-report-duration-3: never shows more time than the input", () => {
  const unit = { h: 3600000, m: 60000, s: 1000 };
  for (const ms of [1, 999, 1999, 59999, 61999, 3599999, 3661999, 7199999]) {
    const out = formatDuration(ms);
    if (out === "<1s") {
      assert.ok(ms < 1000);
      continue;
    }
    let shown = 0;
    for (const [, n, u] of out.matchAll(/(\d+)([hms])/g)) {
      shown += Number(n) * unit[u as keyof typeof unit];
    }
    assert.ok(shown <= ms, `${ms} -> ${out}`);
  }
});
