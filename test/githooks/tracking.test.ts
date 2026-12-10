import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPush, ensureTrailers } from "../../src/githooks/tracking.ts";

const FULL = [
  "Zd-Function: hephaestus",
  "Zd-Run: manual-2026-12-09",
  "Zd-Spec: docs/scope/scope.md",
  "Zd-Lane: red",
  "Zd-Model: claude-opus-5-5",
].join("\n");

const ENV = {
  ZD_FUNCTION: "apollo",
  ZD_RUN_ID: "run-1",
  ZD_SPEC: "docs/x.md",
  ZD_TASK_LANE: "green",
  ZD_MODEL: "claude-sonnet-5-5",
};

test("trailers: a message that already has all five passes unchanged in content", () => {
  const result = ensureTrailers(`feat: x\n\nBody.\n\n${FULL}\n`, {});
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.message, `feat: x\n\nBody.\n\n${FULL}\n`);
});

test("trailers: missing ones are filled from the environment", () => {
  const result = ensureTrailers("docs: y\n", ENV);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.match(result.message, /\n\nZd-Function: apollo\nZd-Run: run-1\n/);
    assert.match(result.message, /Zd-Model: claude-sonnet-5-5\n$/);
  }
});

test("trailers: hand-written ones win over the environment", () => {
  const result = ensureTrailers(`feat: x\n\n${FULL}\n`, ENV);
  assert.equal(result.ok, true);
  if (result.ok) assert.doesNotMatch(result.message, /apollo/);
});

test("trailers: a missing one with no environment rejects the commit", () => {
  const result = ensureTrailers("feat: x\n\nZd-Function: hephaestus\n", {});
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((e) => e.includes("Zd-Run")));
});

test("trailers: bad values and duplicates are rejected", () => {
  const bad = FULL.replace("hephaestus", "zeus")
    .replace("red", "purple")
    .replace("claude-opus-5-5", "gpt-5");
  const result = ensureTrailers(`feat: x\n\n${bad}\nZd-Run: again\n`, {});
  assert.equal(result.ok, false);
  if (!result.ok) {
    const all = result.errors.join("\n");
    assert.match(all, /invalid Zd-Function/);
    assert.match(all, /invalid Zd-Lane/);
    assert.match(all, /invalid Zd-Model/);
    assert.match(all, /Zd-Run appears 2 times/);
  }
});

test("trailers: comment lines from the editor are dropped, empty messages rejected", () => {
  const result = ensureTrailers("feat: x\n# Please enter the commit message\n", ENV);
  assert.equal(result.ok, true);
  if (result.ok) assert.doesNotMatch(result.message, /Please enter/);
  assert.equal(ensureTrailers("# only a comment\n", ENV).ok, false);
});

test("trailers: a Key: value line in the body is not a trailer block", () => {
  const result = ensureTrailers("feat: x\nNote: this is the subject paragraph\n", ENV);
  assert.equal(result.ok, true);
  if (result.ok)
    assert.match(result.message, /^feat: x\nNote: this is the subject paragraph\n\nZd-/);
});

const BOT_ENV = { GIT_AUTHOR_NAME: "zd-factory-bot[bot]" };
const line = (ref: string) => `refs/heads/x ${"a".repeat(40)} ${ref} ${"0".repeat(40)}`;

test("pre-push: the bot may push agent branches only", () => {
  assert.deepEqual(checkPush([line("refs/heads/zd/apollo/docs-x")], BOT_ENV), []);
  assert.equal(checkPush([line("refs/heads/main")], BOT_ENV).length, 1);
  assert.equal(checkPush([line("refs/heads/feature/x")], BOT_ENV).length, 1);
  assert.equal(checkPush([line("refs/tags/v1")], BOT_ENV).length, 1);
  assert.equal(checkPush([line("refs/heads/zd/zeus/x")], BOT_ENV).length, 1);
});

test("pre-push: pushes by anyone else are not limited here", () => {
  assert.deepEqual(checkPush([line("refs/heads/main")], { GIT_AUTHOR_NAME: "Renon" }), []);
});

test("hooks: the real git hooks reject and fill commits in a scratch repo", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "zd-hooks-"));
  try {
    const git = (args: string[], env: Record<string, string> = {}) =>
      spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ZD_"))),
          ...env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      });
    git(["init", "-q"]);
    git(["config", "core.hooksPath", join(root, "githooks")]);
    const rejected = git(["commit", "-q", "--allow-empty", "-m", "feat: no trailers"], {
      ZD_FUNCTION: "",
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /missing Zd-Function/);
    const accepted = git(["commit", "-q", "--allow-empty", "-m", "feat: filled"], ENV);
    assert.equal(accepted.status, 0, accepted.stderr);
    const message = execFileSync("git", ["log", "-1", "--format=%B"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.match(message, /Zd-Lane: green/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
