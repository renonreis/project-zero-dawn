import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lintPrompt, lintRepo, MAX_BYTES, MAX_LINES } from "../src/policy/prompt-lint.ts";

const GOOD = "# Stage\n\n## Goal\nDo X.\n\n## Effort\nLow.\n\n## Done when\n- [ ] X exists\n";

test("prompt lint: a prompt with the three sections passes", () => {
  assert.deepEqual(lintPrompt(GOOD), []);
});

test("prompt lint: each missing section is reported", () => {
  const errors = lintPrompt("## Goal\nx\n");
  assert.ok(errors.some((e) => e.includes("## Effort")));
  assert.ok(errors.some((e) => e.includes("## Done when")));
});

test("prompt lint: sections out of order are rejected", () => {
  const swapped = "## Effort\nLow.\n\n## Goal\nX.\n\n## Done when\n- [ ] ok\n";
  assert.ok(lintPrompt(swapped).some((e) => e.includes("order")));
});

test("prompt lint: Done when needs a pass/fail check item", () => {
  const noItem = "## Goal\nX.\n\n## Effort\nLow.\n\n## Done when\nWhen it feels right.\n";
  assert.ok(lintPrompt(noItem).some((e) => e.includes("- [ ]")));
  const emptyItem = "## Goal\nX.\n\n## Effort\nLow.\n\n## Done when\n- [ ] \n";
  assert.ok(lintPrompt(emptyItem).length > 0);
});

test("prompt lint: headings inside code fences do not count", () => {
  const fenced = "```\n## Goal\n## Effort\n## Done when\n- [ ] x\n```\n";
  assert.equal(lintPrompt(fenced).length, 3);
});

test("prompt lint: the size limits hold at the edge", () => {
  const atLimit = GOOD + "x\n".repeat(MAX_LINES - GOOD.split("\n").length + 1);
  assert.deepEqual(lintPrompt(atLimit), []);
  assert.ok(lintPrompt(`${atLimit}x\n`).some((e) => e.includes("too long")));
  const big = `${GOOD}${"y".repeat(MAX_BYTES - Buffer.byteLength(GOOD) + 1)}`;
  assert.ok(lintPrompt(big).some((e) => e.includes("too large")));
});

test("prompt lint: every prompt and skill in the repo passes", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.deepEqual(lintRepo(root), []);
});
