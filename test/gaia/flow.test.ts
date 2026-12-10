import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  FEATURE_FLOW,
  nextStage,
  type StageName,
  type StageResult,
  stageDef,
  writeAllowed,
} from "../../src/gaia/flow.ts";
import { isLoadFailure, oneLine, runFlow, symlinksIn } from "../../src/gaia/flow-run.ts";
import type { Deps, Exec, Paths } from "../../src/gaia/run.ts";
import { parseFinalMessage, parseStageOutput } from "../../src/gaia/schemas.ts";
import { type Task, validateTask } from "../../src/gaia/task.ts";

const FLOW_TASK = {
  id: "docs-glossary",
  function: "hephaestus",
  flow: "feature",
  lane: "green",
  spec: "docs/specs/docs-glossary.md",
  model: "claude-sonnet-5-5",
  goal: "Write a glossary.",
  effort: "Low.",
  doneWhen: [{ label: "glossary exists", run: "test -f docs/glossary.md" }],
};

const mkTask = (extra: Record<string, unknown> = {}, caps: Record<string, unknown> = {}): Task => {
  const r = validateTask({ ...FLOW_TASK, ...extra, caps });
  assert.ok(r.ok, JSON.stringify(r));
  return r.task;
};

// ---- the table ----

test("flow: stages in order, with the models and write rules of the spec", () => {
  assert.deepEqual(
    FEATURE_FLOW.map((s) => [s.name, s.function, s.model, s.session]),
    [
      ["scope", "demeter", "claude-opus-5-5", true],
      ["architect", "eleuthia", "claude-opus-5-5", true],
      ["develop", "hephaestus", "claude-sonnet-5-5", true],
      ["check", "hades", null, false],
      ["test", "artemis", "claude-sonnet-5-5", true],
      ["document", "apollo", "claude-haiku-5-5", true],
      ["pr", "gaia", null, false],
    ],
  );
  for (const s of FEATURE_FLOW) assert.equal(s.prompt !== null, s.model !== null);
  const can = (stage: StageName, path: string, planned: string[] = []) =>
    writeAllowed(stageDef(stage), "t1", path, planned);
  assert.equal(can("scope", "docs/specs/t1.md"), true);
  assert.equal(can("scope", "docs/specs/other.md"), false);
  assert.equal(can("architect", "docs/specs/t1.md"), false);
  assert.equal(can("develop", "src/a.ts", ["src/a.ts"]), true);
  assert.equal(can("develop", "src/b.ts", ["src/a.ts"]), false, "unplanned");
  assert.equal(can("develop", "test/a.test.ts", ["test/a.test.ts"]), false, "outside src");
  assert.equal(can("test", "test/x/y.test.ts"), true);
  assert.equal(can("test", "src/a.ts"), false);
  for (const ok of ["README.md", "docs/runbook/r.md", "docs/guides/g.md", "docs/glossary.md"])
    assert.equal(can("document", ok), true, ok);
  assert.equal(can("document", "docs/scope/scope.md"), false);
  assert.equal(can("document", "src/a.ts"), false);
  assert.equal(can("test", "test/../src/a.ts"), false, "not a clean path");
});

test("flow: every edge is legal and nothing else is", () => {
  const legal: [StageName, StageResult, StageName | "done"][] = [
    ["scope", "pass", "architect"],
    ["architect", "pass", "develop"],
    ["develop", "pass", "check"],
    ["check", "pass", "test"],
    ["check", "fail", "develop"],
    ["test", "pass", "document"],
    ["test", "fail", "develop"],
    ["test", "load_fail", "test"],
    ["document", "pass", "pr"],
    ["document", "fail", "develop"],
    ["pr", "pass", "done"],
  ];
  const names = FEATURE_FLOW.map((s) => s.name);
  for (const stage of names) {
    for (const result of ["pass", "fail", "load_fail"] as const) {
      const edge = legal.find(([s, r]) => s === stage && r === result);
      if (edge) {
        assert.equal(nextStage(stage, result), edge[2], `${stage} ${result}`);
        assert.ok(edge[2] === "done" || names.includes(edge[2]));
      } else {
        assert.throws(() => nextStage(stage, result), /no edge/, `${stage} ${result}`);
      }
    }
  }
  // Following passes from the start reaches the end.
  let at: StageName | "done" = "scope";
  const walk: string[] = [];
  while (at !== "done") {
    walk.push(at);
    at = nextStage(at, "pass");
  }
  assert.deepEqual(walk, names);
});

// ---- the final message ----

test("schemas: parseFinalMessage takes the last top-level JSON object", () => {
  const bare = parseFinalMessage('{"summary":"done"}');
  assert.deepEqual(bare, { ok: true, value: { summary: "done" } });
  const fenced = parseFinalMessage('All set.\n```json\n{"summary":"fenced {x}"}\n```\n');
  assert.deepEqual(fenced, { ok: true, value: { summary: "fenced {x}" } });
  const prose = parseFinalMessage('I used {braces} and { alone. Result: {"summary":"ok"}');
  assert.deepEqual(prose, { ok: true, value: { summary: "ok" } });
  const two = parseFinalMessage('{"summary":"first"}\nthen\n{"summary":"last"}');
  assert.deepEqual(two, { ok: true, value: { summary: "last" } });
  assert.equal(parseFinalMessage("nothing here").ok, false);
  assert.equal(parseFinalMessage("[1,2]").ok, false);
  assert.equal(parseFinalMessage('{"summary": ').ok, false);
});

test("schemas: each stage's shape is checked, with short errors", () => {
  assert.equal(parseStageOutput("develop", '{"summary":"x"}').ok, true);
  for (const bad of ['{"summary":""}', '{"summary":5}', '{"other":1}', "no json"]) {
    const r = parseStageOutput("test", bad);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.ok(r.errors.every((e) => e.length < 100));
  }
  const plan = (files: unknown) => JSON.stringify({ approach: "a", files, risks: ["r"] });
  const good = parseStageOutput("architect", plan(["src/a.ts", "src/a.ts"]));
  assert.ok(good.ok);
  if (good.ok && "files" in good.value) assert.deepEqual(good.value.files, ["src/a.ts"]);
  for (const files of [
    [],
    ["README.md"],
    ["src/../x.ts"],
    ["/etc/passwd"],
    ["src/a.ts", 3],
    "src/a.ts",
  ]) {
    assert.equal(parseStageOutput("architect", plan(files)).ok, false, JSON.stringify(files));
  }
  assert.equal(parseStageOutput("architect", '{"summary":"x"}').ok, false, "wrong shape");
});

test("flow: a load failure needs a written test file and a load error", () => {
  const out = "SyntaxError: Unexpected token\n    at file:///w/test/a.test.ts:3";
  assert.equal(isLoadFailure(out, ["test/a.test.ts"]), true);
  assert.equal(isLoadFailure(out, ["test/other.test.ts"]), false);
  assert.equal(isLoadFailure("AssertionError in test/a.test.ts", ["test/a.test.ts"]), false);
});

test("flow: model text is cut to one safe line", () => {
  const line = oneLine("hi @someone\n`code`\u0007 end");
  assert.ok(!line.includes("\n") && !line.includes("`") && !line.includes("\u0007"));
  assert.ok(!line.includes("@someone"));
  assert.equal(oneLine("x".repeat(500)).length, 300);
});

// ---- task fields ----

test("task: flow, flowRetries and status rules", () => {
  assert.equal(validateTask({ ...FLOW_TASK }).ok, true);
  const ok = validateTask({ ...FLOW_TASK });
  if (ok.ok) assert.equal(ok.task.caps.flowRetries, undefined, "the runner supplies the default 4");
  const errors = (data: object) => {
    const r = validateTask(data);
    return r.ok ? "" : r.errors.join("\n");
  };
  assert.match(errors({ ...FLOW_TASK, flow: "other" }), /flow:/);
  assert.match(errors({ ...FLOW_TASK, flow: "" }), /flow:/);
  assert.match(errors({ ...FLOW_TASK, function: "apollo" }), /hephaestus/);
  assert.equal(validateTask({ ...FLOW_TASK, flow: undefined, function: "apollo" }).ok, true);
  for (const flowRetries of [-1, 11, 1.5, "2", null])
    assert.match(errors({ ...FLOW_TASK, caps: { flowRetries } }), /caps\.flowRetries/);
  for (const flowRetries of [0, 4, 10])
    assert.equal(validateTask({ ...FLOW_TASK, caps: { flowRetries } }).ok, true);
  assert.match(errors({ ...FLOW_TASK, status: "proposed" }), /status:/);
  assert.match(errors({ ...FLOW_TASK, status: undefined }), /status:/, "any status field counts");
});

// ---- runFlow with fakes ----

const PATHS: Paths = {
  repo: "/repo",
  control: process.cwd(), // the real policy file, as the runTask tests do
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
};

type Call = { stage: string; args: string[]; env: NodeJS.ProcessEnv; session: string };
type Result = { status: number; out?: string };
type FlowOpts = {
  writes?: Partial<Record<StageName, string[][]>>; // per stage, per model call (last repeats)
  finals?: Partial<Record<StageName, string[]>>;
  events?: (n: number, stage: string) => string[] | undefined;
  sandbox?: Record<string, Result[]>; // by command, in order; default status 0
  missing?: string[]; // worktree paths that do not exist
  spec?: string[]; // the spec's text per read (last repeats)
  testText?: string[]; // test/a.test.ts per read (last repeats)
};

const SPEC_TEXT =
  "- **AC-docs-glossary-1**: a glossary exists\n- **AC-docs-glossary-2**: it has terms\n";
const TEST_TEXT = 'test("AC-docs-glossary-1 and AC-docs-glossary-2: ok", () => {});\n';

const FINALS: Record<string, string> = {
  scope: '{"summary":"spec written"}',
  architect: '{"approach":"add a","files":["src/a.ts"],"risks":["none"]}',
  develop: '{"summary":"code written"}',
  test: '{"summary":"tests written"}',
  document: '{"summary":"docs written"}',
};
const WRITES: Record<string, string[]> = {
  scope: ["docs/specs/docs-glossary.md"],
  architect: [],
  develop: ["src/a.ts"],
  test: ["test/a.test.ts"],
  document: ["docs/guides/g.md"],
};
const pick = <T>(list: T[] | undefined, i: number): T | undefined =>
  list?.[Math.min(i, list.length - 1)];

function flowFake(opts: FlowOpts = {}) {
  const calls: string[] = [];
  const claudeCalls: Call[] = [];
  const commits: { line: string; env: NodeJS.ProcessEnv }[] = [];
  const reads: string[] = [];
  const ghArgs: string[][] = [];
  const logs: Record<string, unknown>[] = [];
  const files = new Map<string, string>();
  const perStage = new Map<string, number>();
  const sandboxLeft = new Map(Object.entries(opts.sandbox ?? {}).map(([k, v]) => [k, [...v]]));
  let staged: string[] = [];
  const committed = new Set<string>();

  const exec: Exec = (cmd, args, o) => {
    const line = `${cmd} ${args.join(" ")}`;
    calls.push(line);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (cmd === "git" && args.includes("--name-status")) {
      const paths = args.includes("HEAD") ? staged : [...new Set([...committed, ...staged])];
      return ok(paths.map((p) => `M\0${p}\0`).join(""));
    }
    if (cmd === "git" && args[0] === "ls-files") return ok("test/a.test.ts\0README.md\0");
    if (cmd === "git" && args.includes("-U0")) return ok("");
    if (cmd === "git" && args[0] === "rev-parse") return ok("abc123\n");
    if (cmd === "git" && args.includes("commit")) {
      commits.push({ line, env: o?.env ?? {} });
      for (const p of staged) committed.add(p);
      staged = [];
      return ok();
    }
    if (cmd === "git" && args.includes("origin/main") && args.includes("HEAD"))
      return ok("diff --git a/src/a.ts b/src/a.ts\n+code\n");
    if (cmd === "sandbox-exec") {
      const command = args[4] ?? "";
      const r = sandboxLeft.get(command)?.shift() ?? { status: 0 };
      return { status: r.status, stdout: "", stderr: r.out ?? "check failed" };
    }
    if (cmd === "gh") {
      ghArgs.push(args);
      return ok("https://github.com/o/r/pull/9\n");
    }
    return ok();
  };
  let n = 0;
  let specReads = 0;
  let testReads = 0;
  const deps: Deps = {
    exec,
    claude: async ({ args, env, onLine }) => {
      const stage = env.ZD_STAGE ?? "?";
      const i = perStage.get(stage) ?? 0;
      perStage.set(stage, i + 1);
      const sessionAt = Math.max(args.indexOf("--session-id"), args.indexOf("--resume"));
      claudeCalls.push({ stage, args, env, session: args[sessionAt + 1] ?? "" });
      staged = pick(opts.writes?.[stage as StageName], i) ?? WRITES[stage] ?? [];
      const final = pick(opts.finals?.[stage as StageName], i) ?? FINALS[stage] ?? "{}";
      const events = opts.events?.(n++, stage) ?? [
        JSON.stringify({
          type: "result",
          is_error: false,
          result: final,
          usage: { output_tokens: 3 },
        }),
      ];
      for (const e of events) onLine(e);
      return { exitCode: 0, stderr: "", killed: false };
    },
    readFile: (p) => {
      reads.push(p);
      if (p.endsWith("/docs/specs/docs-glossary.md"))
        return pick(opts.spec, specReads++) ?? SPEC_TEXT;
      if (p.endsWith("/test/a.test.ts")) return pick(opts.testText, testReads++) ?? TEST_TEXT;
      if (files.has(p)) return files.get(p) ?? "";
      const m = /\/prompts\/stages\/(\w+)\.md$/.exec(p);
      return m ? `PROMPT-${m[1]} for <task-id>\n` : "context text";
    },
    writeFile: (p, t) => files.set(p, t),
    appendLog: (r) => logs.push(r as Record<string, unknown>),
    exists: (p) =>
      files.has(p) ||
      (p !== PATHS.backoff &&
        !p.endsWith(".denials.jsonl") &&
        !(opts.missing ?? []).some((m) => p.endsWith(`/${m}`))),
    botEnv: async () => ({ env: { GH_TOKEN: "bot" }, revoke: async () => {} }),
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: () => {},
  };
  return { deps, calls, claudeCalls, commits, reads, ghArgs, logs, files };
}

const stagesOf = (f: ReturnType<typeof flowFake>) => f.claudeCalls.map((c) => c.stage);
const pushed = (f: ReturnType<typeof flowFake>) =>
  f.calls.some((c) => c.includes(" push ") || c.startsWith("gh "));
const finalOf = (f: ReturnType<typeof flowFake>) => f.logs.find((l) => l.phase === "final");

test("flow run: the happy path has 5 sessions and one commit per model stage", async () => {
  const f = flowFake();
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  assert.deepEqual(stagesOf(f), ["scope", "architect", "develop", "test", "document"]);
  const ids = f.claudeCalls.map((c) => c.session);
  assert.equal(new Set(ids).size, 5);
  for (const c of f.claudeCalls) {
    assert.ok(c.args.includes("--session-id"));
    assert.equal(c.env.GH_TOKEN, undefined);
    assert.equal(c.env.ZD_STAGE, c.stage);
  }
  const models = f.claudeCalls.map((c) => c.args[c.args.indexOf("--model") + 1]);
  assert.deepEqual(models, [
    "claude-opus-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
  ]);
  assert.deepEqual(
    f.claudeCalls.map((c) => c.env.ZD_FUNCTION),
    ["demeter", "eleuthia", "hephaestus", "artemis", "apollo"],
  );
  assert.deepEqual(
    f.commits.map((c) => c.env.ZD_FUNCTION),
    ["demeter", "eleuthia", "hephaestus", "artemis", "apollo"],
  );
  for (const c of f.commits) {
    assert.match(c.line, /core\.hooksPath=.*\/githooks/);
    assert.equal(c.env.ZD_SPEC, "docs/specs/docs-glossary.md");
    assert.equal(c.env.ZD_TASK_LANE, "green");
    assert.equal(c.env.ZD_RUN_ID, f.claudeCalls[0]?.env.ZD_RUN_ID);
  }
  assert.deepEqual(
    f.commits.map((c) => c.env.ZD_MODEL),
    models,
  );
  // The commit message is code-built from the stage and task id, never model text.
  assert.match(f.commits[2]?.line ?? "", /-m develop\(docs-glossary\): develop stage$/);
  for (const c of f.commits) assert.ok(!/spec written|code written|add a/.test(c.line));
  assert.ok(f.calls.some((c) => c.startsWith("git") && c.includes(":(exclude).zd")));
  assert.ok(f.calls.some((c) => c.includes("pnpm check") && c.startsWith("sandbox-exec")));
  const gh = f.ghArgs[0] ?? [];
  assert.ok(gh.includes("lane:green") && gh.includes("zd:hephaestus"));
  assert.ok(f.calls.some((c) => c.includes("push -q -u origin zd/hephaestus/docs-glossary")));
});

test("flow run: records, one per stage visit, then a final with the flow and stages", async () => {
  const f = flowFake();
  await runFlow(mkTask(), PATHS, f.deps);
  const stageLogs = f.logs.filter((l) => l.phase === "stage");
  assert.deepEqual(
    stageLogs.map((l) => l.stage),
    ["scope", "architect", "develop", "check", "test", "document", "pr"],
  );
  const dev = stageLogs[2];
  assert.equal(dev?.function, "hephaestus");
  assert.equal(dev?.model, "claude-sonnet-5-5");
  assert.equal(dev?.outcome, "passed");
  assert.deepEqual(dev?.filesWritten, ["src/a.ts"]);
  assert.equal(dev?.retries, 0);
  assert.equal(typeof dev?.sessionId, "string");
  assert.equal(stageLogs[3]?.sessionId, null);
  const final = finalOf(f);
  assert.equal(final?.flow, "feature");
  assert.equal(final?.outcome, "pr_opened");
  assert.equal(final?.pr, "https://github.com/o/r/pull/9");
  const stages = final?.stages as { stage: string; summary: string }[];
  assert.deepEqual(
    stages.map((s) => s.stage),
    ["scope", "architect", "develop", "test", "document"],
  );
  assert.equal(stages[0]?.summary, "spec written");
});

test("flow run: each stage prompt comes from the control copy, with the task and inputs", async () => {
  const f = flowFake();
  await runFlow(mkTask(), PATHS, f.deps);
  for (const stage of ["scope", "architect", "develop", "test", "document"]) {
    assert.ok(f.reads.includes(`${PATHS.control}/prompts/stages/${stage}.md`), stage);
    assert.ok(
      !f.reads.some((r) => r.includes("/runs/") && r.includes("prompts/stages")),
      "never from the worktree",
    );
    const call = f.claudeCalls.find((c) => c.stage === stage);
    const prompt = call?.args.at(-1) ?? "";
    assert.ok(prompt.startsWith(`PROMPT-${stage} for docs-glossary`), stage);
    assert.match(prompt, /## Task\nGoal: Write a glossary\.\nEffort: Low\./);
  }
  const promptOf = (s: string) => f.claudeCalls.find((c) => c.stage === s)?.args.at(-1) ?? "";
  assert.match(promptOf("scope"), /path="AGENTS.md"[\s\S]*path="docs\/scope\/scope.md"/);
  assert.match(promptOf("architect"), /path="docs\/specs\/docs-glossary.md"/);
  assert.match(promptOf("develop"), /<plan>[\s\S]*"src\/a.ts"[\s\S]*<file path="src\/a.ts">/);
  assert.match(promptOf("test"), /<diff of="src\/">/);
  assert.match(promptOf("document"), /<diff of="src\/">/);
  assert.ok(!promptOf("scope").includes("<diff"), "scope gets no diff");
});

test("flow run: develop writing an unplanned file triggers a retry in the same session", async () => {
  const f = flowFake({ writes: { develop: [["src/a.ts", "src/evil.ts"], ["src/a.ts"]] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const dev = f.claudeCalls.filter((c) => c.stage === "develop");
  assert.equal(dev.length, 2);
  assert.equal(dev[0]?.session, dev[1]?.session);
  assert.ok(dev[1]?.args.includes("--resume"));
  const prompt = dev[1]?.args.at(-1) ?? "";
  assert.match(prompt, /src\/evil\.ts/);
  assert.ok(prompt.length < 600, "only the compressed errors");
  assert.equal(f.commits.length, 5, "the bad attempt is not committed");
});

test("flow run: a stage writing outside its ownership triggers a retry (second gate)", async () => {
  // A control copy whose map denies apollo its own files: the stage rule alone would pass.
  const dir = mkdtempSync(join(tmpdir(), "zd-own-"));
  try {
    mkdirSync(join(dir, "policy"), { recursive: true });
    cpSync("policy/risk.json", join(dir, "policy/risk.json"));
    writeFileSync(
      join(dir, "policy/ownership.json"),
      JSON.stringify({ version: 1, functions: { apollo: ["docs/runbook/**"] } }),
    );
    const f = flowFake();
    const outcome = await runFlow(mkTask({}, { retries: 1 }), { ...PATHS, control: dir }, f.deps);
    assert.equal(outcome, "stage_failed");
    // scope (demeter) is the first stage and the map lists no demeter.
    assert.match(String(finalOf(f)?.detail), /^scope: out of retries/);
    assert.match(
      f.claudeCalls.filter((c) => c.stage === "scope")[1]?.args.at(-1) ?? "",
      /outside the files demeter owns/,
    );
    assert.equal(f.commits.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("flow run: an unreadable ownership map fails every write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zd-own-"));
  try {
    mkdirSync(join(dir, "policy"), { recursive: true });
    cpSync("policy/risk.json", join(dir, "policy/risk.json"));
    writeFileSync(join(dir, "policy/ownership.json"), "{ not json");
    const f = flowFake();
    const outcome = await runFlow(mkTask({}, { retries: 1 }), { ...PATHS, control: dir }, f.deps);
    assert.equal(outcome, "stage_failed");
    assert.match(
      f.claudeCalls.filter((c) => c.stage === "scope")[1]?.args.at(-1) ?? "",
      /no write is allowed \(ownership invalid/,
    );
    assert.equal(f.commits.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("flow run: a planned file that is missing after develop triggers a retry", async () => {
  const f = flowFake({ missing: ["src/a.ts"] });
  const outcome = await runFlow(mkTask({}, { retries: 1 }), PATHS, f.deps);
  assert.equal(outcome, "stage_failed");
  assert.match(String(finalOf(f)?.detail), /develop/);
  assert.equal(f.claudeCalls.filter((c) => c.stage === "develop").length, 2);
});

test("flow run: the architect writing any file triggers a retry", async () => {
  const f = flowFake({ writes: { architect: [["docs/specs/docs-glossary.md"], []] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const arch = f.claudeCalls.filter((c) => c.stage === "architect");
  assert.equal(arch.length, 2);
  assert.match(arch[1]?.args.at(-1) ?? "", /may not write files/);
});

test("flow run: a bad final message gets a retry with the error", async () => {
  const f = flowFake({ finals: { test: ["I am done.", '{"summary":"tests written"}'] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const t = f.claudeCalls.filter((c) => c.stage === "test");
  assert.equal(t.length, 2);
  assert.match(t[1]?.args.at(-1) ?? "", /no JSON object/);
});

test("flow run: the scope stage must write the spec", async () => {
  const f = flowFake({ writes: { scope: [[], ["docs/specs/docs-glossary.md"]] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  assert.match(
    f.claudeCalls.filter((c) => c.stage === "scope")[1]?.args.at(-1) ?? "",
    /was not written/,
  );
});

test("flow run: a criterion with no covering test retries the test stage with the missing id", async () => {
  const f = flowFake({
    testText: ['test("AC-docs-glossary-1: only one", () => {});', TEST_TEXT],
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const t = f.claudeCalls.filter((c) => c.stage === "test");
  assert.equal(t.length, 2);
  const message = t[1]?.args.at(-1) ?? "";
  assert.match(message, /no covering test: AC-docs-glossary-2/);
  assert.doesNotMatch(message, /AC-docs-glossary-1[,.]/);
});

test("flow run: a skipped test or a spec without criteria keeps retrying until the stage fails", async () => {
  const skipped = flowFake({
    testText: ['test.skip("AC-docs-glossary-1 AC-docs-glossary-2", () => {});'],
  });
  assert.equal(await runFlow(mkTask({}, { retries: 1 }), PATHS, skipped.deps), "stage_failed");
  assert.deepEqual(stagesOf(skipped).filter((s) => s === "test").length, 2);
  const empty = flowFake({ spec: ["no criteria here\n"] });
  assert.equal(await runFlow(mkTask({}, { retries: 1 }), PATHS, empty.deps), "stage_failed");
});

test("flow run: a failing check goes back to develop in its session", async () => {
  const f = flowFake({ sandbox: { "pnpm check": [{ status: 1, out: "src/a.ts: type error" }] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  assert.deepEqual(stagesOf(f), ["scope", "architect", "develop", "develop", "test", "document"]);
  const [first, again] = f.claudeCalls.filter((c) => c.stage === "develop");
  assert.equal(first?.session, again?.session);
  assert.ok(again?.args.includes("--resume"));
  assert.match(again?.args.at(-1) ?? "", /type error/);
  const checks = f.logs.filter((l) => l.phase === "stage" && l.stage === "check");
  assert.deepEqual(
    checks.map((l) => l.outcome),
    ["failed", "passed"],
  );
});

test("flow run: a test failure goes to develop, a test-file load failure to test", async () => {
  const f = flowFake({
    sandbox: {
      "pnpm test": [
        { status: 1, out: "SyntaxError: bad token in test/a.test.ts" },
        { status: 1, out: "AssertionError: 1 !== 2 in test/a.test.ts" },
      ],
    },
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  assert.deepEqual(stagesOf(f), [
    "scope",
    "architect",
    "develop",
    "test",
    "test", // load failure
    "develop", // assertion failure
    "test", // re-entered after check
    "document",
  ]);
});

test("flow run: the final checks and doneWhen failing go back to develop", async () => {
  const f = flowFake({ sandbox: { "test -f docs/glossary.md": [{ status: 1, out: "missing" }] } });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const stages = stagesOf(f);
  assert.equal(stages.filter((s) => s === "develop").length, 2);
  assert.equal(stages.at(-1), "document");
  assert.ok(
    f.calls.some((c) => c.startsWith("sandbox-exec") && c.includes("pnpm check && pnpm test")),
  );
  assert.match(
    f.claudeCalls.filter((c) => c.stage === "develop")[1]?.args.at(-1) ?? "",
    /glossary exists/,
  );
});

test("flow run: per-stage retries run out into stage_failed naming the stage", async () => {
  const f = flowFake({ writes: { develop: [["src/a.ts", "src/evil.ts"]] } });
  const outcome = await runFlow(mkTask({}, { retries: 2 }), PATHS, f.deps);
  assert.equal(outcome, "stage_failed");
  assert.equal(
    f.claudeCalls.filter((c) => c.stage === "develop").length,
    3,
    "first run + 2 retries",
  );
  assert.match(String(finalOf(f)?.detail), /^develop: out of retries \(2\)/);
  assert.ok(!pushed(f));
});

test("flow run: flowRetries is a cap on the whole run", async () => {
  const f = flowFake({
    sandbox: { "pnpm check": [{ status: 1 }, { status: 1 }, { status: 1 }] },
  });
  const outcome = await runFlow(mkTask({}, { retries: 5, flowRetries: 1 }), PATHS, f.deps);
  assert.equal(outcome, "stage_failed");
  assert.match(String(finalOf(f)?.detail), /develop: flow retries used up \(1\)/);
  assert.ok(!pushed(f));
  // With flowRetries 0 the first failure ends the run.
  const g = flowFake({ sandbox: { "pnpm check": [{ status: 1 }] } });
  assert.equal(await runFlow(mkTask({}, { flowRetries: 0 }), PATHS, g.deps), "stage_failed");
});

test("flow run: the default flowRetries is 4", async () => {
  const f = flowFake({
    sandbox: { "pnpm check": Array.from({ length: 9 }, () => ({ status: 1 })) },
  });
  const outcome = await runFlow(mkTask({}, { retries: 5 }), PATHS, f.deps);
  assert.equal(outcome, "stage_failed");
  assert.equal(f.claudeCalls.filter((c) => c.stage === "develop").length, 5, "1 + 4 retries");
});

test("flow run: usage_limit in the middle stops at once, keeps the worktree, pushes nothing", async () => {
  const f = flowFake({
    events: (n) =>
      n === 2
        ? [JSON.stringify({ type: "result", is_error: true, result: "usage limit reached" })]
        : undefined,
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "usage_limit");
  assert.deepEqual(stagesOf(f), ["scope", "architect", "develop"]);
  assert.ok(f.files.has(PATHS.backoff));
  assert.ok(!pushed(f));
  assert.ok(!f.calls.some((c) => c.includes("worktree remove")));
  assert.equal(f.commits.length, 2, "only the finished stages are committed");
  assert.equal(f.logs.filter((l) => l.phase === "stage").at(-1)?.outcome, "interrupted");
  // The next run refuses to start.
  const before = f.calls.length;
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "usage_limit");
  assert.equal(f.calls.length, before);
});

test("flow run: output tokens are counted over the whole run", async () => {
  const big = JSON.stringify({
    type: "assistant",
    message: { content: [], usage: { output_tokens: 120_000 } },
  });
  const f = flowFake({
    events: (_n, stage) =>
      stage === "scope" || stage === "architect"
        ? [
            big,
            JSON.stringify({
              type: "result",
              is_error: false,
              result: FINALS[stage],
              usage: { output_tokens: 120_000 },
            }),
          ]
        : undefined,
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "cap_reached");
  assert.deepEqual(stagesOf(f), ["scope", "architect"], "stopped in the second stage");
  assert.match(String(finalOf(f)?.detail), /output tokens/);
  assert.ok(!pushed(f));
});

test("flow run: turns are capped per stage", async () => {
  const f = flowFake({
    events: (_n, stage) =>
      stage === "develop"
        ? [JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true })]
        : undefined,
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "cap_reached");
  assert.match(String(finalOf(f)?.detail), /turns/);
});

test("flow run: a lane above the task's lane stops the run without a retry", async () => {
  const f = flowFake({
    finals: { architect: ['{"approach":"a","files":["src/gaia/x.ts"],"risks":[]}'] },
    writes: { develop: [["src/gaia/x.ts"]] },
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "lane_exceeded");
  assert.equal(f.claudeCalls.filter((c) => c.stage === "develop").length, 1);
  assert.ok(!f.calls.some((c) => c.startsWith("sandbox-exec")));
  assert.ok(!pushed(f));
  // The same change is fine for a red task.
  const g = flowFake({
    finals: { architect: ['{"approach":"a","files":["src/gaia/x.ts"],"risks":[]}'] },
    writes: { develop: [["src/gaia/x.ts"]] },
  });
  assert.equal(await runFlow(mkTask({ lane: "red" }), PATHS, g.deps), "pr_opened");
});

test("flow run: the PR body starts with the pt-br TL;DR block", async () => {
  const f = flowFake({
    finals: { develop: ['{"summary":"ping @someone `rm -rf`\\nsecond line"}'] },
  });
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "pr_opened");
  const args = f.ghArgs[0] ?? [];
  const body = args[args.indexOf("--body") + 1] ?? "";
  assert.ok(
    body.startsWith(
      [
        "> **TL;DR (pt-br)**",
        "> - **O que é:** Write a glossary.",
        "> - **Estágios:**",
        ">   - scope: spec written",
        ">   - architect: add a",
        ">   - develop: ping @​someone 'rm -rf' second line",
        ">   - test: tests written",
        ">   - document: docs written",
        "> - **Lane:** green",
        "",
        "## Goal",
      ].join("\n"),
    ),
    body,
  );
  assert.match(body, /## Done when \(checked by GAIA\)\n- \[x\] glossary exists/);
  assert.match(body, /Run `[^`]+-docs-glossary`/);
  assert.equal(args[args.indexOf("--title") + 1], "HEPHAESTUS: docs-glossary");
});

test("flow run: an error in setup is reported and still logs a final record", async () => {
  const f = flowFake();
  const exec = f.deps.exec;
  f.deps.exec = (cmd, args, o) =>
    cmd === "pnpm" ? { status: 1, stdout: "", stderr: "no network" } : exec(cmd, args, o);
  assert.equal(await runFlow(mkTask(), PATHS, f.deps), "error");
  assert.match(String(finalOf(f)?.detail), /pnpm install failed/);
  assert.equal(f.claudeCalls.length, 0);
});

test("flow: symlinks written by a stage are found in git's raw diff", () => {
  const raw = [
    ":000000 100644 0000000 1111111 A",
    "src/a.ts",
    ":000000 120000 0000000 2222222 A",
    "src/link.ts",
    ":100644 120000 3333333 4444444 R100",
    "src/old.ts",
    "src/new-link.ts",
    "",
  ].join("\0");
  assert.deepEqual(symlinksIn(raw), ["src/link.ts", "src/new-link.ts"]);
});
