import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfDiff } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

test("check definitions: every file that changes what check or test does is red", () => {
  const files = [
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".pnpmfile.cjs",
    "tsconfig.json",
    "biome.json",
    ".npmrc",
    ".nvmrc",
    ".node-version",
  ];
  for (const path of files) {
    const result = laneOfDiff(realPolicy, [{ path, status: "modified" }]);
    assert.equal(result.lane, "red", path);
  }
});
