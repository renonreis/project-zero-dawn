import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { summarize } from "../src/report/runs.ts";

const rec = (o: Record<string, unknown>) => JSON.stringify({ phase: "final", ...o });
const script = new URL("../src/report/runs.ts", import.meta.url).pathname;

test("AC-run-report-b-1: byOutcome counts final records per outcome", () => {
  const r = summarize([
    rec({ outcome: "pr_opened" }),
    rec({ outcome: "pr_opened" }),
    rec({ outcome: "error" }),
  ]);
  assert.deepEqual(r.byOutcome, { pr_opened: 2, error: 1 });
});

test("AC-run-report-b-2: outputTokens sums tokens.output, 0 when missing", () => {
  const r = summarize([
    rec({ tokens: { output: 10 } }),
    rec({ tokens: { output: 5 } }),
    rec({}),
    rec({ tokens: { output: "x" } }),
    rec({ tokens: {} }),
  ]);
  assert.equal(r.outputTokens, 15);
});

test("AC-run-report-b-3: byFunction counts final records per function", () => {
  const r = summarize([
    rec({ function: "hephaestus" }),
    rec({ function: "hephaestus" }),
    rec({ function: "demeter" }),
  ]);
  assert.deepEqual(r.byFunction, { hephaestus: 2, demeter: 1 });
});

test("AC-run-report-b-4: non-final records are ignored", () => {
  const base = [rec({ outcome: "ok", function: "f", tokens: { output: 3 } })];
  const extra = [
    JSON.stringify({ phase: "started", outcome: "ok", function: "f", tokens: { output: 100 } }),
    JSON.stringify({ phase: "stage", outcome: "x", function: "g", tokens: { output: 100 } }),
    JSON.stringify({ outcome: "x", function: "g", tokens: { output: 100 } }),
  ];
  assert.deepEqual(summarize([...base, ...extra]), summarize(base));
});

test("AC-run-report-b-5: blank, non-JSON and non-object lines are skipped", () => {
  const good = [rec({ outcome: "ok", function: "f", tokens: { output: 2 } })];
  const noisy = [
    "",
    "   ",
    "not json",
    "{bad",
    "42",
    "null",
    '"str"',
    "[1,2]",
    "true",
    ...good,
    "",
  ];
  assert.doesNotThrow(() => summarize(noisy));
  assert.deepEqual(summarize(noisy), summarize(good));
});

test("AC-run-report-b-6: empty input gives the empty summary", () => {
  assert.deepEqual(summarize([]), { byOutcome: {}, outputTokens: 0, byFunction: {} });
});

test("AC-run-report-b-7: CLI prints the summary as JSON; no path exits non-zero", () => {
  const lines = [
    rec({ outcome: "pr_opened", function: "hephaestus", tokens: { output: 7 } }),
    "garbage",
    rec({ outcome: "error", function: "demeter" }),
  ];
  const file = join(mkdtempSync(join(tmpdir(), "runs-")), "2026-01.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  const ok = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.deepEqual(JSON.parse(ok.stdout), summarize(lines));
  const bad = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
});
