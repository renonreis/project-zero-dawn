import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Plain text checks on the workflow files. No YAML parser, so no dependency.
const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }));

test("workflows: there are workflows to check", () => {
  assert.ok(workflows.length >= 3);
});

test("workflows: each one declares top-level permissions", () => {
  for (const { name, text } of workflows) {
    assert.match(text, /^permissions:/m, name);
  }
});

test("workflows: every action is pinned to a full commit SHA", () => {
  for (const { name, text } of workflows) {
    for (const match of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      assert.match(match[1] ?? "", /@[0-9a-f]{40}$/, `${name}: ${match[1]}`);
    }
  }
});

test("workflows: no checkout of the PR head", () => {
  const head =
    /github\.event\.pull_request\.head|github\.head_ref|github\.event\.workflow_run\.head_(branch|sha)/;
  for (const { name, text } of workflows) {
    for (const match of text.matchAll(/^\s*ref:\s*(.+)$/gm)) {
      assert.doesNotMatch(match[1] ?? "", head, `${name}: ${match[0]}`);
    }
  }
});

test("workflows: the gate runs only on workflow_run, from the default branch, with no install", () => {
  const sobeck = workflows.find((w) => w.name === "sobeck.yml");
  assert.ok(sobeck);
  assert.doesNotMatch(sobeck.text, /^\s*pull_request(_target)?:/m);
  assert.match(sobeck.text, /workflow_run:\s*\n\s*workflows: \[checks, sobeck-review\]/);
  assert.match(sobeck.text, /ref:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/);
  assert.doesNotMatch(sobeck.text, /\b(npm|pnpm|yarn) (ci|install|i|add)\b/);
});

test("workflows: no workflow uses pull_request_target", () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /^\s*pull_request_target:/m, name);
  }
});

test("workflows: checks re-runs on every PR change the gate must see", () => {
  const checks = workflows.find((w) => w.name === "checks.yml");
  assert.ok(checks);
  assert.match(checks.text, /types: \[opened, synchronize, reopened, ready_for_review, edited\]/);
});

test("workflows: the review relay has no permissions", () => {
  const relay = workflows.find((w) => w.name === "sobeck-review.yml");
  assert.ok(relay);
  assert.match(relay.text, /^permissions:\s*\{\}/m);
  assert.doesNotMatch(relay.text, /uses:/);
});
