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

test("workflows: the gate runs only on workflow_run and status, from the default branch, with no install", () => {
  const sobeck = workflows.find((w) => w.name === "sobeck.yml");
  assert.ok(sobeck);
  assert.doesNotMatch(sobeck.text, /^\s*pull_request(_target)?:/m);
  assert.match(sobeck.text, /workflow_run:\s*\n\s*workflows: \[checks, sobeck-review\]/);
  assert.match(sobeck.text, /^ {2}status:\s*$/m);
  // Only the statuses the gate reads start a run.
  assert.match(sobeck.text, /github\.event\.context == 'eval'/);
  assert.match(sobeck.text, /startsWith\(github\.event\.context, 'review\/'\)/);
  assert.match(
    sobeck.text,
    /group: sobeck-\$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.event\.sha \}\}/,
  );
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

test("workflows: event data reaches no run step, env or input (script injection)", () => {
  for (const { name, text } of workflows) {
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (t.startsWith("#") || t.startsWith("if:") || t.startsWith("group:")) continue;
      // The default branch name comes from repo settings, not from a PR.
      const rest = t.replace(/\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/g, "");
      assert.doesNotMatch(rest, /\$\{\{\s*github\.(event|head_ref)/, `${name}: ${t}`);
    }
  }
});

test("workflows: no checkout of another repository", () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /^\s*repository:/m, name);
  }
});

test("workflows: the gate job holds exactly its three write scopes and actions read", () => {
  const sobeck = workflows.find((w) => w.name === "sobeck.yml");
  assert.ok(sobeck);
  const block = /\n {4}permissions:\n((?: {6}.+\n)+)/.exec(sobeck.text)?.[1] ?? "";
  const scopes = block
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .sort();
  assert.deepEqual(scopes, [
    "actions: read",
    "checks: write",
    "contents: write",
    "pull-requests: write",
  ]);
});
