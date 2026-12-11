import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bashReason,
  compressOutput,
  decidePreToolUse,
  type Env,
  type PreContext,
  secretPathReason,
} from "../../src/hooks/decide.ts";
import { parseOwnership } from "../../src/policy/ownership.ts";
import { parsePolicy } from "../../src/policy/policy.ts";
import { fakeGithubToken, realOwnership, realPolicy } from "../helpers.ts";

const ROOT = "/work/run-1";
const HOME = "/Users/eng";
const GAIA: Env = { ZD_RUN_ID: "run-1", ZD_TASK_LANE: "green" };

function ctx(env: Env, extra: Partial<PreContext> = {}): PreContext {
  return {
    env,
    policy: realPolicy,
    ownership: realOwnership,
    root: ROOT,
    realpath: (p) => p,
    home: HOME,
    ...extra,
  };
}
const edit = (file_path: string, new_string = "x") => ({
  tool_name: "Edit",
  tool_input: { file_path, old_string: "a", new_string },
  cwd: ROOT,
});
const bash = (command: string) => ({ tool_name: "Bash", tool_input: { command }, cwd: ROOT });

test("gaia: a green task may edit green files", () => {
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), ctx(GAIA)).action, "allow");
  assert.equal(decidePreToolUse(edit("test/x.test.ts"), ctx(GAIA)).action, "allow");
});

test("gaia: a green task may not edit red files", () => {
  for (const path of [
    ".github/CODEOWNERS",
    "src/sobeck/run.ts",
    ".claude/settings.json",
    "AGENTS.md",
  ]) {
    const d = decidePreToolUse(edit(`${ROOT}/${path}`), ctx(GAIA));
    assert.equal(d.action, "deny", path);
    assert.match(d.reason, /red but this task is green/);
  }
});

test("gaia: a red task may edit red files", () => {
  const d = decidePreToolUse(edit(`${ROOT}/AGENTS.md`), ctx({ ...GAIA, ZD_TASK_LANE: "red" }));
  assert.equal(d.action, "allow");
});

test("gaia: a secret-looking line written into a green file is denied", () => {
  const d = decidePreToolUse(edit(`${ROOT}/docs/a.md`, `token ${fakeGithubToken}`), ctx(GAIA));
  assert.equal(d.action, "deny");
});

test("gaia: paths outside the worktree, and symlinks out of it, are denied", () => {
  assert.equal(decidePreToolUse(edit("/etc/hosts"), ctx(GAIA)).action, "deny");
  assert.equal(decidePreToolUse(edit("../other/x.md"), ctx(GAIA)).action, "deny");
  const viaLink = ctx(GAIA, { realpath: (p) => (p.endsWith("docs/link.md") ? "/tmp/evil.md" : p) });
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/link.md`), viaLink).action, "deny");
});

test("gaia: Write and MultiEdit are judged too", () => {
  const write = {
    tool_name: "Write",
    tool_input: { file_path: `${ROOT}/policy/risk.json`, content: "{}" },
    cwd: ROOT,
  };
  assert.equal(decidePreToolUse(write, ctx(GAIA)).action, "deny");
  const multi = {
    tool_name: "MultiEdit",
    tool_input: {
      file_path: `${ROOT}/docs/a.md`,
      edits: [{ old_string: "a", new_string: fakeGithubToken }],
    },
    cwd: ROOT,
  };
  assert.equal(decidePreToolUse(multi, ctx(GAIA)).action, "deny");
});

test("gaia: missing or invalid task lane fails closed", () => {
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), ctx({ ZD_RUN_ID: "r" })).action, "deny");
  const bad = ctx({ ZD_RUN_ID: "r", ZD_TASK_LANE: "blue" });
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), bad).action, "deny");
});

test("gaia: an unreadable policy makes every file red", () => {
  const broken = ctx(GAIA, { policy: parsePolicy("nope") });
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), broken).action, "deny");
});

const STAGE: Env = { ...GAIA, ZD_FUNCTION: "hephaestus", ZD_STAGE: "develop" };

test("gaia with ZD_FUNCTION: edits inside the function's files pass, others are denied", () => {
  assert.equal(decidePreToolUse(edit(`${ROOT}/src/a.ts`), ctx(STAGE)).action, "allow");
  assert.equal(decidePreToolUse(edit("src/.hidden.ts"), ctx(STAGE)).action, "allow");
  for (const path of ["test/a.test.ts", "docs/guides/g.md", "README.md", "package.json"]) {
    const d = decidePreToolUse(edit(`${ROOT}/${path}`), ctx(STAGE));
    assert.equal(d.action, "deny", path);
    // The reason names the stage the model was told, never the function label, and a next step.
    assert.match(
      d.reason,
      /is not a file the develop stage may write\. Do not write it another way\./,
    );
    assert.match(d.reason, /say so in your final message\.$/);
    assert.doesNotMatch(d.reason, /hephaestus/);
  }
  // With no stage set, the function label is all there is to name.
  const bare = decidePreToolUse(
    edit(`${ROOT}/test/a.test.ts`),
    ctx({ ...STAGE, ZD_STAGE: undefined }),
  );
  assert.match(bare.reason, /is not a file "hephaestus" may write\./);
  const tests = { ...STAGE, ZD_FUNCTION: "artemis" };
  assert.equal(decidePreToolUse(edit(`${ROOT}/test/a.test.ts`), ctx(tests)).action, "allow");
  assert.equal(decidePreToolUse(edit(`${ROOT}/src/a.ts`), ctx(tests)).action, "deny");
  const write = { tool_name: "Write", tool_input: { file_path: `${ROOT}/test/x.ts`, content: "" } };
  assert.equal(decidePreToolUse(write, ctx(STAGE)).action, "deny");
  const note = { tool_name: "NotebookEdit", tool_input: { notebook_path: `${ROOT}/a.ipynb` } };
  assert.equal(decidePreToolUse(note, ctx(STAGE)).action, "deny");
});

test("gaia with ZD_FUNCTION: the lane still applies inside the owned files", () => {
  const d = decidePreToolUse(edit(`${ROOT}/src/sobeck/run.ts`), ctx(STAGE));
  assert.equal(d.action, "deny");
  assert.match(d.reason, /red but this task is green/);
  assert.match(d.reason, /src\/sobeck\/\*\*"\. Do not write it another way\..*final message\.$/);
});

test("gaia with ZD_FUNCTION: an unknown function, an unreadable map and an empty value deny", () => {
  for (const fn of ["nobody", "eleuthia", ""]) {
    const env = { ...STAGE, ZD_FUNCTION: fn };
    assert.equal(decidePreToolUse(edit(`${ROOT}/src/a.ts`), ctx(env)).action, "deny", fn);
  }
  const broken = ctx(STAGE, { ownership: parseOwnership("nope") });
  const d = decidePreToolUse(edit(`${ROOT}/src/a.ts`), broken);
  assert.equal(d.action, "deny");
  assert.match(d.reason, /ownership invalid/);
});

test("gaia without ZD_FUNCTION: ownership is not applied", () => {
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), ctx(GAIA)).action, "allow");
  const broken = ctx(GAIA, { ownership: parseOwnership("nope") });
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), broken).action, "allow");
});

test("interactive: ZD_FUNCTION and the ownership map change nothing", () => {
  const env = { ZD_FUNCTION: "hephaestus" };
  const broken = ctx(env, { ownership: parseOwnership("nope") });
  assert.equal(decidePreToolUse(edit(`${ROOT}/docs/a.md`), broken).action, "allow");
});

test("gaia: garbage input is denied", () => {
  assert.equal(decidePreToolUse({}, ctx(GAIA)).action, "deny");
  assert.equal(decidePreToolUse({ tool_name: "Edit", tool_input: {} }, ctx(GAIA)).action, "deny");
});

test("gaia: risky Bash commands are denied, ordinary ones pass", () => {
  for (const cmd of [
    "git push origin HEAD",
    "git push --force",
    "git commit -m x",
    "git rebase -i main",
    "git reset --hard HEAD~1",
    "git filter-branch --all",
    "git config core.hooksPath /tmp",
    "gh pr merge 1",
    "security find-generic-password -s zero-dawn-bot -w",
    "sudo rm -rf x",
    "rm -rf /",
    "rm -rf ../other",
    "cat ~/.ssh/id_ed25519",
    "cat .env",
  ]) {
    assert.equal(decidePreToolUse(bash(cmd), ctx(GAIA)).action, "deny", cmd);
  }
  for (const cmd of [
    "pnpm test",
    "git status",
    "git diff",
    "rm -rf node_modules",
    "ls docs",
    "node x.ts",
  ]) {
    assert.equal(decidePreToolUse(bash(cmd), ctx(GAIA)).action, "allow", cmd);
  }
});

test("gaia: network and MCP tools are denied, other tools pass", () => {
  for (const tool of ["WebFetch", "WebSearch", "mcp__x__y"]) {
    assert.equal(
      decidePreToolUse({ tool_name: tool, tool_input: {} }, ctx(GAIA)).action,
      "deny",
      tool,
    );
  }
  assert.equal(
    decidePreToolUse({ tool_name: "TodoWrite", tool_input: {} }, ctx(GAIA)).action,
    "allow",
  );
});

test("interactive: edits to red files and git commands pass", () => {
  assert.equal(decidePreToolUse(edit(`${ROOT}/.github/CODEOWNERS`), ctx({})).action, "allow");
  assert.equal(decidePreToolUse(bash("git push"), ctx({})).action, "allow");
});

test("both modes: reading secret paths is denied", () => {
  for (const env of [{}, GAIA]) {
    const read = {
      tool_name: "Read",
      tool_input: { file_path: `${HOME}/.ssh/id_ed25519` },
      cwd: ROOT,
    };
    assert.equal(decidePreToolUse(read, ctx(env)).action, "deny");
    const env2 = { tool_name: "Read", tool_input: { file_path: `${ROOT}/.env.local` }, cwd: ROOT };
    assert.equal(decidePreToolUse(env2, ctx(env)).action, "deny");
  }
});

test("secret paths and bash reasons", () => {
  assert.ok(secretPathReason(`${HOME}/.config/gh/hosts.yml`, HOME));
  assert.ok(secretPathReason(`${HOME}/Library/Keychains/login.keychain-db`, HOME));
  assert.equal(secretPathReason(`${ROOT}/docs/env.md`, HOME), undefined);
  assert.equal(bashReason("echo hello"), undefined);
});

test("compressOutput keeps the tail without repeats", () => {
  const text = ["a", "a", "b", "", ...Array.from({ length: 60 }, (_, i) => `line ${i}`)].join("\n");
  const out = compressOutput(text, 40, 2000);
  assert.equal(out.split("\n").length, 40);
  assert.match(out, /line 59$/);
  assert.ok(compressOutput("x".repeat(5000)).length <= 2000);
});
