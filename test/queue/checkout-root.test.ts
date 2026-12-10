import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The night loop of 2026-12-10 started GAIA from the repository's main checkout, which
// sat on an old branch without src/gaia, so every queued run failed. Runs must start
// from the checkout the queue code itself lives in.
test("queue: runs start GAIA from the queue's own checkout, not the main checkout", () => {
  const src = readFileSync(new URL("../../src/queue/main.ts", import.meta.url), "utf8");
  assert.match(src, /--show-toplevel/);
  assert.match(src, /join\(checkoutRoot\(\), "src\/gaia\/main\.ts"\)/);
  assert.doesNotMatch(src, /join\(repoRoot\(\), "src\/gaia\/main\.ts"\)/);
});
