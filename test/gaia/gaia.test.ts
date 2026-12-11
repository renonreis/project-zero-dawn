import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addedLinesByFile, parseNameStatus } from "../../src/gaia/diff.ts";
import { type Deps, type Exec, type Paths, runTask } from "../../src/gaia/run.ts";
import { scrubbedEnv, seatbeltProfile } from "../../src/gaia/sandbox.ts";
import { emptyStats, foldEvent, isUsageLimit } from "../../src/gaia/stream.ts";
import { buildPrompt, type Task, validateTask } from "../../src/gaia/task.ts";
import { fakeGithubToken } from "../helpers.ts";

const TASK = {
  id: "docs-glossary",
  function: "apollo",
  lane: "green",
  spec: "docs/scope/scope.md#vocabulary",
  model: "claude-sonnet-5-5",
  goal: "Write a glossary.",
  effort: "Low.",
  doneWhen: [{ label: "glossary exists", run: "test -f docs/glossary.md" }],
  context: ["AGENTS.md"],
};

test("task: a valid file passes and gets default caps", () => {
  const r = validateTask(TASK);
  assert.equal(r.ok, true);
  if (r.ok)
    assert.deepEqual(r.task.caps, { turns: 40, wallMinutes: 20, outputTokens: 200000, retries: 2 });
});

test("task: bad fields are all reported", () => {
  const r = validateTask({
    ...TASK,
    id: "Bad Id",
    function: "zeus",
    lane: "blue",
    model: "gpt-5",
    goal: "",
    doneWhen: [],
    context: ["../secret", "/etc/passwd"],
    caps: { turns: 0, retries: 9 },
  });
  assert.equal(r.ok, false);
  if (!r.ok) {
    const all = r.errors.join("\n");
    for (const key of [
      "id:",
      "function:",
      "lane:",
      "model:",
      "goal:",
      "doneWhen:",
      "context:",
      "caps.turns",
      "caps.retries",
    ]) {
      assert.ok(all.includes(key), key);
    }
  }
  assert.equal(validateTask(null).ok, false);
});

test("prompt: goal, effort and done when, then only the declared context", () => {
  const r = validateTask(TASK);
  assert.ok(r.ok);
  const prompt = buildPrompt(r.task, [{ path: "AGENTS.md", text: "rules" }]);
  assert.match(
    prompt,
    /^## Goal\nWrite a glossary\.\n\n## Effort\nLow\.\n\n## Done when\n- \[ \] glossary exists/,
  );
  assert.match(prompt, /do not commit, push or open a PR/);
  assert.match(prompt, /<file path="AGENTS.md">\nrules\n<\/file>/);
});

test("stream: turns, tool calls and usage come from the events", () => {
  let s = emptyStats();
  const assistant = (tools: number, out: number) =>
    JSON.stringify({
      type: "assistant",
      message: {
        content: Array.from({ length: tools }, () => ({ type: "tool_use" })),
        usage: { input_tokens: 10, output_tokens: out },
      },
    });
  for (const line of [assistant(2, 5), "not json", assistant(1, 7)]) s = foldEvent(s, line);
  assert.equal(s.turns, 2);
  assert.equal(s.toolCalls, 3);
  assert.equal(s.usage.output, 12);
  assert.equal(s.usageSource, "estimate");
  s = foldEvent(
    s,
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      usage: { input_tokens: 99, output_tokens: 42, cache_read_input_tokens: 5 },
    }),
  );
  assert.deepEqual(s.usage, { input: 99, output: 42, cacheRead: 5, cacheWrite: 0 });
  assert.equal(s.usageSource, "result");
});

test("stream: a usage-limit signal is recognised in the result or on stderr", () => {
  const limited = foldEvent(
    emptyStats(),
    JSON.stringify({
      type: "result",
      is_error: true,
      result: "You've hit your weekly limit · resets Dec 11",
    }),
  );
  assert.equal(isUsageLimit(limited, ""), true);
  assert.equal(isUsageLimit(emptyStats(), "Claude usage limit reached"), true);
  assert.equal(isUsageLimit(emptyStats(), "ordinary error"), false);
});

test("diff: name-status with renames, and added lines per file", () => {
  const raw = [
    "M",
    "docs/a.md",
    "R100",
    ".github/CODEOWNERS",
    "docs/b.md",
    "D",
    "old.md",
    "A",
    "new.md",
    "",
  ].join("\0");
  assert.deepEqual(parseNameStatus(raw), [
    { path: "docs/a.md", status: "modified" },
    { path: "docs/b.md", previousPath: ".github/CODEOWNERS", status: "renamed" },
    { path: "old.md", status: "removed" },
    { path: "new.md", status: "added" },
  ]);
  const patch =
    "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n+++ b/ignored-not-header\n";
  assert.deepEqual(addedLinesByFile(patch).get("x"), ["new"]);
});

test("sandbox: the profile and the scrubbed environment hold no secrets", () => {
  const profile = seatbeltProfile("/w/run", "/Users/eng");
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\/Users\/eng\/\.ssh/);
  assert.match(profile, /\(subpath "\/w\/run"\)/);
  const env = scrubbedEnv({
    PATH: "/bin",
    HOME: "/h",
    GH_TOKEN: "t",
    ZD_RUN_ID: "r",
    GITHUB_TOKEN: "t",
  });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h" });
});

test("sandbox: seatbelt really blocks writes outside the worktree and the network", (t) => {
  if (process.platform !== "darwin") return t.skip("macOS only");
  let outside: string;
  try {
    outside = realpathSync(mkdtempSync(join(process.env.HOME ?? "/tmp", ".zd-sb-out-")));
  } catch {
    // Already inside a sandbox (a GAIA done-when run): the write above was the proof.
    return t.skip("already sandboxed");
  }
  const wt = realpathSync(mkdtempSync(join(tmpdir(), "zd-sb-")));
  try {
    const sb = (cmd: string) =>
      spawnSync("sandbox-exec", ["-p", seatbeltProfile(wt), "/bin/sh", "-c", cmd], {
        cwd: wt,
        encoding: "utf8",
      });
    assert.equal(sb("echo ok > inside.txt").status, 0);
    assert.notEqual(sb(`echo no > ${outside}/x.txt`).status, 0);
    assert.notEqual(sb("curl -s -m 5 https://example.com > /dev/null").status, 0);
  } finally {
    rmSync(wt, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

// ---- runTask with fakes ----

const PATHS: Paths = {
  repo: "/repo",
  control: "/ctl",
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
  tasks: "/zd/tasks",
  inbox: "/zd/inbox",
};
const CONTROL_POLICY = `${process.cwd()}/policy/risk.json`;

type Fake = {
  deps: Deps;
  calls: string[];
  logs: Record<string, unknown>[];
  files: Map<string, string>;
};

function fake(
  opts: {
    diff?: string;
    patch?: string;
    doneWhen?: number[];
    events?: string[];
    stderr?: string;
  } = {},
): Fake {
  const calls: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const files = new Map<string, string>();
  const doneResults = [...(opts.doneWhen ?? [0])];
  const exec: Exec = (cmd, args) => {
    const line = `${cmd} ${args.join(" ")}`;
    calls.push(line);
    // No branch is left from an earlier run, unless a test says so.
    if (cmd === "git" && args[0] === "show-ref") return { status: 1, stdout: "", stderr: "" };
    if (cmd === "git" && args.includes("--name-status"))
      return { status: 0, stdout: opts.diff ?? "M\0docs/glossary.md\0", stderr: "" };
    if (cmd === "git" && args.includes("-U0"))
      return { status: 0, stdout: opts.patch ?? "+++ b/docs/glossary.md\n+hello\n", stderr: "" };
    if (cmd === "git" && args[0] === "rev-parse")
      return { status: 0, stdout: "abc123\n", stderr: "" };
    if (cmd === "sandbox-exec")
      return { status: doneResults.shift() ?? 0, stdout: "", stderr: "check failed" };
    if (cmd === "gh") return { status: 0, stdout: "https://github.com/o/r/pull/9\n", stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const deps: Deps = {
    exec,
    claude: async ({ args, onLine }) => {
      calls.push(`claude ${args.slice(-2).join(" ").slice(0, 120)}`);
      for (const e of opts.events ?? [
        JSON.stringify({ type: "result", is_error: false, usage: { output_tokens: 3 } }),
      ]) {
        // Like the real runner: a false from onLine kills the process, and `killed` says so.
        if (!onLine(e)) return { exitCode: 0, stderr: opts.stderr ?? "", killed: true };
      }
      return { exitCode: 0, stderr: opts.stderr ?? "", killed: false };
    },
    readFile: (p) => files.get(p) ?? (p.endsWith("policy/risk.json") ? "" : "context text"),
    writeFile: (p, t) => files.set(p, t),
    appendLog: (r) => logs.push(r as Record<string, unknown>),
    exists: (p) => files.has(p) || p === PATHS.control,
    botEnv: async () => ({ env: { GH_TOKEN: "bot" }, revoke: async () => {} }),
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: () => {},
  };
  return { deps, calls, logs, files };
}

const task = (): Task => {
  const r = validateTask(TASK);
  assert.ok(r.ok);
  return r.task;
};
const withPolicy = (paths: Paths): Paths => ({
  ...paths,
  control: CONTROL_POLICY.replace("/policy/risk.json", ""),
});

test("run: a green change that passes opens a PR as the bot, with main's hooks", async () => {
  const f = fake();
  const outcome = await runTask(task(), withPolicy(PATHS), f.deps);
  assert.equal(outcome, "pr_opened");
  const commit = f.calls.find((c) => c.includes(" commit "));
  assert.match(commit ?? "", /core\.hooksPath=.*\/githooks/);
  assert.ok(
    f.calls.some(
      (c) =>
        c.startsWith("gh pr create") &&
        c.includes("--label lane:green") &&
        c.includes("--label zd:apollo"),
    ),
  );
  assert.ok(f.calls.some((c) => c.startsWith("claude")));
  const final = f.logs.find((l) => l.phase === "final");
  assert.equal(final?.outcome, "pr_opened");
  assert.equal(final?.pr, "https://github.com/o/r/pull/9");
  assert.equal(f.logs[0]?.phase, "started");
});

test("run: a yellow PR is reviewed by its own run; a review that throws leaves pr_opened", async () => {
  const yellowTask = (): Task => {
    const r = validateTask({ ...TASK, lane: "yellow" });
    assert.ok(r.ok);
    return r.task;
  };
  const yellow = {
    diff: "M\0prompts/stages/develop.md\0",
    patch: "+++ b/prompts/stages/develop.md\n+x\n",
  };
  const f = fake(yellow);
  const asked: number[] = [];
  f.deps.reviewPr = async (a) => {
    asked.push(a.pr);
    return { outputTokens: 5, usageLimit: false, states: ["review/opus: success"], errors: [] };
  };
  assert.equal(await runTask(yellowTask(), withPolicy(PATHS), f.deps), "pr_opened");
  assert.deepEqual(asked, [9]);
  const final = f.logs.find((l) => l.phase === "final");
  assert.match(String(final?.review), /review of #9/);
  assert.equal(((final?.tokens ?? {}) as { output: number }).output, 3 + 5);

  const broken = fake(yellow);
  broken.deps.reviewPr = async () => {
    throw new Error("boom");
  };
  assert.equal(await runTask(yellowTask(), withPolicy(PATHS), broken.deps), "pr_opened");

  // A green PR is not reviewed.
  const green = fake();
  green.deps.reviewPr = async (a) => {
    asked.push(a.pr);
    return { outputTokens: 0, usageLimit: false, states: [], errors: [] };
  };
  await runTask(task(), withPolicy(PATHS), green.deps);
  assert.deepEqual(asked, [9]);
});

test("run: a change above the task lane stops before any done-when command runs", async () => {
  const f = fake({ diff: "M\0.github/CODEOWNERS\0" });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "lane_exceeded");
  assert.ok(!f.calls.some((c) => c.startsWith("sandbox-exec")));
  assert.ok(!f.calls.some((c) => c.startsWith("gh")));
});

test("run: a secret-looking line in a green file also exceeds the lane", async () => {
  const f = fake({ patch: `+++ b/docs/glossary.md\n+${fakeGithubToken}\n` });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "lane_exceeded");
});

test("run: failing checks retry with the compressed failure, then stop", async () => {
  const f = fake({ doneWhen: [1, 1, 1] });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "done_when_failed");
  const sessions = f.calls.filter((c) => c.startsWith("claude"));
  assert.equal(sessions.length, 3, "first run plus 2 retries");
  assert.match(sessions[1] ?? "", /These done-when checks fail/);
  assert.equal(f.logs.find((l) => l.phase === "final")?.retries, 2);
});

test("run: a retry that fixes the checks opens the PR", async () => {
  const f = fake({ doneWhen: [1, 0] });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "pr_opened");
});

test("run: a usage-limit signal writes the back-off and the next run refuses to start", async () => {
  const f = fake({
    events: [JSON.stringify({ type: "result", is_error: true, result: "usage limit reached" })],
  });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "usage_limit");
  assert.ok(f.files.has(PATHS.backoff));
  const before = f.calls.length;
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "usage_limit");
  assert.equal(f.calls.length, before, "no git, no claude");
});

test("run: an output-token cap kills the session", async () => {
  const big = JSON.stringify({
    type: "assistant",
    message: { content: [], usage: { output_tokens: 300000 } },
  });
  const f = fake({ events: [big] });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "cap_reached");
  // The kill is the cap's, not the wall timer's, so the record names the cap.
  assert.match(String(f.logs.find((l) => l.phase === "final")?.detail), /output tokens/);
});

test("run: no changes means no PR", async () => {
  const f = fake({ diff: "" });
  assert.equal(await runTask(task(), withPolicy(PATHS), f.deps), "no_changes");
});

test("run: the model gets no token and GAIA's run settings", async () => {
  let seen: { args: string[]; env: NodeJS.ProcessEnv } | undefined;
  const f = fake();
  const claude = f.deps.claude;
  f.deps.claude = async (o) => {
    seen = { args: o.args, env: o.env };
    return claude(o);
  };
  await runTask(task(), withPolicy(PATHS), f.deps);
  assert.ok(seen);
  assert.equal(seen.env.GH_TOKEN, undefined);
  assert.equal(seen.env.GITHUB_TOKEN, undefined);
  assert.equal(seen.env.ZD_TASK_LANE, "green");
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
  assert.ok(seen.args.includes("--settings"));
  assert.ok(seen.args.includes("dontAsk"));
  assert.ok(seen.args.includes("40"), "max turns");
});
