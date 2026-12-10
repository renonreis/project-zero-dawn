import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const hook = (name: string) => join(ROOT, "src", "hooks", `${name}.ts`);

function run(name: string, input: string, env: Record<string, string> = {}) {
  // A clean environment: no ZD_* from a GAIA run this test may itself be running in.
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ZD_")),
  );
  return spawnSync("node", [hook(name)], {
    input,
    encoding: "utf8",
    env: { ...base, CLAUDE_PROJECT_DIR: ROOT, ...env },
  });
}

const editInput = (file: string) =>
  JSON.stringify({
    tool_name: "Edit",
    tool_input: { file_path: join(ROOT, file), new_string: "x" },
    cwd: ROOT,
  });

test("pre-tool-use: GAIA mode denies a red edit with JSON and logs the denial", () => {
  const logs = mkdtempSync(join(tmpdir(), "zd-denials-"));
  try {
    const out = run("pre-tool-use", editInput(".github/CODEOWNERS"), {
      ZD_RUN_ID: "t1",
      ZD_TASK_LANE: "green",
      ZD_WORKTREE: ROOT,
      ZD_LOG_DIR: logs,
    });
    assert.equal(out.status, 0, out.stderr);
    const decision = JSON.parse(out.stdout).hookSpecificOutput;
    assert.equal(decision.hookEventName, "PreToolUse");
    assert.equal(decision.permissionDecision, "deny");
    const logged = readFileSync(join(logs, "t1.denials.jsonl"), "utf8");
    assert.match(logged, /red but this task is green/);
  } finally {
    rmSync(logs, { recursive: true, force: true });
  }
});

test("pre-tool-use: an allowed edit prints nothing", () => {
  const out = run("pre-tool-use", editInput("docs/a.md"), {
    ZD_RUN_ID: "t2",
    ZD_TASK_LANE: "green",
  });
  assert.equal(out.status, 0);
  assert.equal(out.stdout, "");
});

test("pre-tool-use: garbage input blocks in GAIA mode and passes interactively", () => {
  assert.equal(
    run("pre-tool-use", "not json", { ZD_RUN_ID: "t3", ZD_TASK_LANE: "green" }).status,
    2,
  );
  assert.equal(run("pre-tool-use", "not json").status, 0);
});

test("pre-tool-use: interactive mode lets red edits through", () => {
  const out = run("pre-tool-use", editInput(".github/CODEOWNERS"));
  assert.equal(out.status, 0);
  assert.equal(out.stdout, "");
});

test("stop: interactive sessions are never held", () => {
  assert.equal(run("stop", JSON.stringify({ stop_hook_active: false, cwd: ROOT })).status, 0);
});

test("stop: in GAIA mode a failing check holds the session with exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "zd-stop-"));
  try {
    // A tree whose `pnpm check` fails at once.
    spawnSync(
      "sh",
      [
        "-c",
        `printf '{"scripts":{"check":"echo broken-check >&2; exit 1","test":"exit 0"}}' > package.json`,
      ],
      { cwd: dir },
    );
    const out = run("stop", JSON.stringify({ cwd: dir }), {
      ZD_RUN_ID: "t4",
      ZD_TASK_LANE: "green",
      ZD_WORKTREE: dir,
    });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /pnpm check fails/);
    assert.match(out.stderr, /broken-check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post-tool-use: never blocks, even on bad input", () => {
  assert.equal(run("post-tool-use", "{}").status, 0);
  assert.equal(run("post-tool-use", "garbage").status, 0);
});

test("stop: a flow stage (ZD_STAGE set) is never held by the Stop hook", () => {
  const dir = mkdtempSync(join(tmpdir(), "zd-stop-flow-"));
  try {
    spawnSync(
      "sh",
      ["-c", `printf '{"scripts":{"check":"exit 1","test":"exit 1"}}' > package.json`],
      {
        cwd: dir,
      },
    );
    const out = run("stop", JSON.stringify({ cwd: dir }), {
      ZD_RUN_ID: "t5",
      ZD_TASK_LANE: "green",
      ZD_WORKTREE: dir,
      ZD_STAGE: "scope",
    });
    assert.equal(out.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
