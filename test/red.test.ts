import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { realPolicy } from "./helpers.ts";

const redPaths = [
  "policy/risk.json",
  "src/policy/lane.ts",
  "src/sobeck/main.ts",
  "src/hooks/pre-tool-use.ts",
  "src/githooks/commit-msg.ts",
  "src/gaia/run.ts",
  "src/report/runs.ts",
  "src/queue/tick.ts",
  "evals/baseline.json",
  "policy/levels.json",
  "githooks/commit-msg",
  ".claude/settings.json",
  "sub/.claude/settings.json",
  ".github/workflows/sobeck.yml",
  "AGENTS.md",
  "packages/x/CLAUDE.md",
  "app/auth/login.ts",
  "app/billing/invoice.ts",
  "db/migrations/001.sql",
  ".env",
  "config/.env.local",
  ".gitattributes",
];

test("red: control surface and standard risk areas", () => {
  for (const path of redPaths) {
    assert.equal(laneOfFile(realPolicy, path).lane, "red", path);
  }
});

test("red: the reason names the matching glob", () => {
  assert.match(laneOfFile(realPolicy, ".github/CODEOWNERS").reason, /\.github\/\*\*/);
});

test("red: dot-folders are matched by * and **", () => {
  assert.equal(laneOfFile(realPolicy, ".config/secrets/k").lane, "red");
  assert.equal(laneOfFile(realPolicy, ".github/x").lane, "red");
});

test("red: names differing only by case are still red", () => {
  assert.equal(laneOfFile(realPolicy, "Agents.md").lane, "red");
  assert.equal(laneOfFile(realPolicy, "POLICY/risk.json").lane, "red");
  assert.equal(laneOfFile(realPolicy, ".GitHub/Workflows/a.yml").lane, "red");
});

test("red: path separators and a leading ./ are normalised", () => {
  assert.equal(laneOfFile(realPolicy, ".\\.github\\x").lane, "red");
  assert.equal(laneOfFile(realPolicy, "./policy/risk.json").lane, "red");
});

test("red: .. segments and absolute paths", () => {
  assert.equal(laneOfFile(realPolicy, "docs/../x.md").lane, "red");
  assert.equal(laneOfFile(realPolicy, "../outside.md").lane, "red");
  assert.equal(laneOfFile(realPolicy, "/etc/hosts").lane, "red");
  assert.equal(laneOfFile(realPolicy, "\\windows\\x").lane, "red");
  assert.equal(laneOfFile(realPolicy, "C:/x.md").lane, "red");
});

test("red: every check-definition file is red", () => {
  const files = [
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".pnpmfile.cjs",
    "tsconfig.json",
    "tsconfig.build.json",
    "biome.json",
    "biome.jsonc",
    ".npmrc",
    ".nvmrc",
    ".node-version",
  ];
  for (const file of files) {
    assert.equal(laneOfFile(realPolicy, file).lane, "red", file);
  }
});
