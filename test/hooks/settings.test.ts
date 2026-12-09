import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { laneOfFile } from "../../src/policy/lane.ts";
import { realPolicy } from "../helpers.ts";

const json = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const project = json(".claude/settings.json");
const runSettings = json("src/gaia/run-settings.json");

test("project settings: the three hooks run from the control copy when GAIA sets one", () => {
  for (const event of ["PreToolUse", "PostToolUse", "Stop"]) {
    const command: string = project.hooks[event][0].hooks[0].command;
    assert.match(command, /\$\{ZD_CONTROL_DIR:-\$CLAUDE_PROJECT_DIR\}\/src\/hooks\//, event);
  }
  assert.equal(project.hooks.PreToolUse[0].matcher, "*");
});

test("run settings: every path edit denied to tasks is red in the policy", () => {
  const edits: string[] = runSettings.permissions.deny
    .filter((r: string) => r.startsWith("Edit(/"))
    .map((r: string) => r.slice(6, -1).replace(/\/\*\*$/, "/x"));
  assert.ok(edits.length >= 10);
  for (const path of edits) {
    assert.equal(laneOfFile(realPolicy, path).lane, "red", path);
  }
});

test("run settings: the gate, hooks and settings can never be edited, by tool or by Bash", () => {
  const deny: string[] = runSettings.permissions.deny;
  const denyWrite: string[] = runSettings.sandbox.filesystem.denyWrite;
  for (const dir of [
    ".claude",
    ".github",
    "policy",
    "src/hooks",
    "src/sobeck",
    "src/gaia",
    "githooks",
  ]) {
    assert.ok(deny.includes(`Edit(/${dir}/**)`), `Edit deny ${dir}`);
    assert.ok(denyWrite.includes(`./${dir}`), `sandbox denyWrite ${dir}`);
  }
  assert.ok(denyWrite.includes("./.git"));
});

test("run settings: network tools and secrets are denied, the sandbox fails closed", () => {
  const deny: string[] = runSettings.permissions.deny;
  for (const rule of [
    "WebFetch",
    "WebSearch",
    "mcp__*",
    "Read(~/.ssh/**)",
    "Read(~/.config/gh/**)",
  ]) {
    assert.ok(deny.includes(rule), rule);
  }
  assert.equal(runSettings.sandbox.enabled, true);
  assert.equal(runSettings.sandbox.failIfUnavailable, true);
  assert.equal(runSettings.sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(runSettings.sandbox.network.allowedDomains, ["registry.npmjs.org"]);
});
