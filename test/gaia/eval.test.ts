import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  BASELINE_FILE,
  baselineOf,
  compareEval,
  type EvalDeps,
  type EvalResult,
  parseBaseline,
  parseEvalTask,
  runEval,
  suiteState,
} from "../../src/gaia/eval.ts";
import type { FlowOptions } from "../../src/gaia/flow-run.ts";
import { loadRouting } from "../../src/gaia/routing.ts";
import type { Deps, Paths } from "../../src/gaia/run.ts";
import type { Task } from "../../src/gaia/task.ts";
import { fakeClient } from "../sobeck/helpers.ts";

const PIN = "c".repeat(40);
const MAIN = "d".repeat(40);
const HEAD = "e".repeat(40);
const REPO = "o/r";

const taskJson = (id: string) =>
  JSON.stringify({
    id,
    function: "hephaestus",
    flow: "feature",
    lane: "green",
    spec: `docs/specs/${id}.md`,
    model: "claude-sonnet-5-5",
    goal: "Add a tiny function.",
    effort: "Low.",
    doneWhen: [{ label: "gate", run: "pnpm check && pnpm test" }],
    pin: PIN,
  });

const PATHS: Paths = {
  repo: "/repo",
  control: "/zd/control",
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
  tasks: "/zd/tasks",
  inbox: "/zd/inbox",
};

type FakeOpts = {
  ids?: string[];
  baseline?: Record<string, { passed: boolean; retries: number; outputTokens: number }>;
  outcomes?: Record<string, { outcome: string; retries?: number; output?: number }>;
  prHead?: string; // what the API says
  fetched?: string; // what FETCH_HEAD resolves to
  prState?: string;
  baselineSha?: string; // newest commit that touched evals/baseline.json
  changed?: string; // `git diff --name-only` for flow.ts and schemas.ts
  fail?: (cmd: string, args: string[]) => boolean;
};

function fake(opts: FakeOpts = {}) {
  const ids = opts.ids ?? ["eval-a", "eval-b"];
  const calls: { cmd: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }[] = [];
  const written = new Map<string, string>();
  const flowCalls: { task: Task; paths: Paths; options: FlowOptions; deps: Deps }[] = [];
  const logs: Record<string, unknown>[] = [];
  let mints = 0;
  let revokes = 0;
  let tmpN = 0;
  const removed: string[] = [];
  const api = fakeClient({
    [`GET /repos/${REPO}/pulls/5`]: {
      state: opts.prState ?? "open",
      head: { sha: opts.prHead ?? HEAD },
    },
    [`POST /repos/${REPO}/statuses/${HEAD}`]: {},
  });

  const exec: Deps["exec"] = (cmd, args, o) => {
    calls.push({ cmd, args, cwd: o?.cwd, env: o?.env });
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (opts.fail?.(cmd, args)) return { status: 1, stdout: "", stderr: "boom" };
    const line = args.join(" ");
    if (cmd === "git" && line.startsWith("ls-tree"))
      return ok(`${[...ids.map((i) => `evals/${i}.json`), BASELINE_FILE].join("\n")}\n`);
    if (cmd === "git" && line.startsWith("show origin/main:evals/baseline.json"))
      return ok(JSON.stringify({ version: 1, evals: opts.baseline ?? {} }));
    const show = /^show origin\/main:evals\/(.+)\.json$/.exec(line);
    if (cmd === "git" && show) return ok(taskJson(show[1] ?? ""));
    if (cmd === "git" && line === "rev-parse FETCH_HEAD") return ok(`${opts.fetched ?? HEAD}\n`);
    if (cmd === "git" && line.startsWith("log -1 --format=%H origin/main"))
      return ok(opts.baselineSha === undefined ? "" : `${opts.baselineSha}\n`);
    if (cmd === "git" && line === "rev-parse origin/main") return ok(`${MAIN}\n`);
    if (cmd === "git" && line.startsWith("diff --name-only")) return ok(opts.changed ?? "");
    if (cmd === "gh") return ok("https://github.com/o/r/pull/20\n");
    return ok();
  };
  const flow: Deps = {
    exec,
    claude: async () => ({ exitCode: 0, stderr: "", killed: false }),
    readFile: () => "",
    writeFile: (p, t) => written.set(p, t),
    appendLog: (r) => logs.push(r as Record<string, unknown>),
    exists: () => false,
    botEnv: async () => {
      throw new Error("not for the flow");
    },
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: () => {},
  };
  const deps: EvalDeps = {
    flow,
    runFlow: async (task, paths, d, options) => {
      flowCalls.push({ task, paths, options, deps: d });
      const o = opts.outcomes?.[task.id] ?? { outcome: "passed" };
      d.appendLog({
        phase: "final",
        kind: "eval",
        task: task.id,
        retries: o.retries ?? 0,
        tokens: { output: o.output ?? 100 },
        outcome: o.outcome,
      });
      return o.outcome as never;
    },
    github: async () => {
      mints++;
      return {
        client: api.client,
        env: { GH_TOKEN: "bot-token", GIT_AUTHOR_NAME: "zd-factory-bot[bot]" },
        revoke: async () => {
          revokes++;
        },
      };
    },
    mkTmp: () => `/tmp/zd-eval-${++tmpN}`,
    rmTmp: (p) => removed.push(p),
    reportsDir: "/zd/reports",
  };
  const gitLines = () => calls.filter((c) => c.cmd === "git").map((c) => c.args.join(" "));
  return {
    deps,
    calls,
    written,
    flowCalls,
    logs,
    api,
    removed,
    gitLines,
    mints: () => mints,
    revokes: () => revokes,
  };
}

const GOOD = { passed: true, retries: 0, outputTokens: 100 };
const BASE = { "eval-a": GOOD, "eval-b": GOOD };
const statusPosts = (f: ReturnType<typeof fake>) =>
  f.api.calls.filter((c) => c.method === "POST" && c.path.includes("/statuses/"));

const postBody = (f: ReturnType<typeof fake>, i = 0) =>
  (statusPosts(f)[i]?.body ?? {}) as { state: string; description: string };

// ---- parsing ----

test("eval files: every file in evals/ is a valid pinned flow task, and the baseline parses", () => {
  const dir = new URL("../../evals/", import.meta.url);
  const files = readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "baseline.json");
  assert.equal(files.length, 7);
  const ids = new Set<string>();
  for (const name of files) {
    const parsed = parseEvalTask(readFileSync(new URL(name, dir), "utf8"));
    assert.ok(parsed.ok, `${name}: ${parsed.ok ? "" : parsed.error}`);
    if (!parsed.ok) continue;
    const { task, pin } = parsed.value;
    assert.match(pin, /^[0-9a-f]{40}$/);
    assert.equal(task.flow, "feature");
    assert.equal(task.function, "hephaestus");
    assert.equal(task.lane, "green");
    assert.ok(task.doneWhen.some((d) => d.run === "pnpm check && pnpm test"));
    assert.ok(task.doneWhen.some((d) => /^test -f src\/evals-sandbox\/[\w.-]+\.ts$/.test(d.run)));
    ids.add(task.id);
  }
  assert.equal(ids.size, 7);
  // The baseline names only evals in the folder. A new eval has no entry until the next
  // baseline PR; until then `compareEval` gives it `no-baseline`, which fails closed.
  const base = parseBaseline(readFileSync(new URL("baseline.json", dir), "utf8"));
  assert.ok(base.ok);
  if (base.ok) {
    const stale = Object.keys(base.value.evals).filter((id) => !ids.has(id));
    assert.deepEqual(stale, []);
  }
});

test("eval files: a bad pin or baseline is refused", () => {
  assert.equal(parseEvalTask(taskJson("x").replace(PIN, "main")).ok, false);
  assert.equal(parseEvalTask(taskJson("x").replace(`"pin":"${PIN}"`, '"n":1')).ok, false);
  assert.equal(parseEvalTask("{ nope").ok, false);
  assert.equal(parseBaseline('{"version":2,"evals":{}}').ok, false);
  assert.equal(parseBaseline('{"version":1,"evals":{"a":{"passed":1}}}').ok, false);
  assert.equal(parseBaseline("[]").ok, false);
});

// ---- compare ----

const result = (over: Partial<EvalResult> = {}): EvalResult => ({
  id: "eval-a",
  outcome: "passed",
  passed: true,
  retries: 0,
  outputTokens: 100,
  ...over,
});

test("compare: no change is ok, and getting better is ok", () => {
  assert.equal(compareEval(GOOD, result()).verdict, "ok");
  assert.equal(compareEval({ ...GOOD, passed: false }, result()).verdict, "ok");
  assert.equal(compareEval({ ...GOOD, retries: 3 }, result({ retries: 0 })).verdict, "ok");
});

test("compare: pass turning into fail is a regression", () => {
  const c = compareEval(GOOD, result({ passed: false, outcome: "stage_failed" }));
  assert.equal(c.verdict, "regression");
  assert.match(c.reasons.join(), /fails now/);
  // A fail that was already a fail is not a pass-to-fail regression.
  assert.equal(
    compareEval({ ...GOOD, passed: false }, result({ passed: false, outcome: "x" })).verdict,
    "ok",
  );
});

test("compare: retries growing by more than 1 is a regression", () => {
  assert.equal(compareEval(GOOD, result({ retries: 1 })).verdict, "ok");
  assert.equal(compareEval(GOOD, result({ retries: 2 })).verdict, "regression");
  assert.equal(compareEval({ ...GOOD, retries: 2 }, result({ retries: 3 })).verdict, "ok");
  assert.equal(compareEval({ ...GOOD, retries: 2 }, result({ retries: 4 })).verdict, "regression");
});

test("compare: output tokens growing by more than 50% is a regression", () => {
  assert.equal(compareEval(GOOD, result({ outputTokens: 150 })).verdict, "ok");
  assert.equal(compareEval(GOOD, result({ outputTokens: 151 })).verdict, "regression");
  assert.equal(compareEval(GOOD, result({ outputTokens: 10 })).verdict, "ok");
});

test("compare: an eval with no baseline entry is no-baseline, and fails the suite", () => {
  const c = compareEval(undefined, result());
  assert.equal(c.verdict, "no-baseline");
  assert.equal(suiteState([c]), "failure");
  assert.equal(suiteState([compareEval(GOOD, result())]), "success");
  assert.equal(suiteState([compareEval(GOOD, result()), c]), "failure");
  assert.equal(suiteState([]), "failure", "an empty suite never passes");
});

test("compare: a run that stopped on the usage limit is no-result, never a regression or a pass", () => {
  const stopped = result({ passed: false, outcome: "usage_limit", outputTokens: 0 });
  const c = compareEval(GOOD, stopped);
  assert.equal(c.verdict, "no-result");
  assert.match(c.reasons.join(), /usage limit/);
  // It measured nothing, so the baseline entry does not matter: none, or one that failed.
  assert.equal(compareEval(undefined, stopped).verdict, "no-result");
  assert.equal(compareEval({ ...GOOD, passed: false }, stopped).verdict, "no-result");
  // Fail closed: one no-result fails the suite, alone or next to an ok.
  assert.equal(suiteState([c]), "failure");
  assert.equal(suiteState([compareEval(GOOD, result()), c]), "failure");
  // Only the usage limit is no-result. Any other stop is still measured against the baseline.
  assert.equal(
    compareEval(GOOD, result({ passed: false, outcome: "cap_reached" })).verdict,
    "regression",
  );
});

// ---- the runner ----

test("candidate control: with --pr only the three path groups come from the PR head", async () => {
  const f = fake({ baseline: BASE });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.deepEqual(out.errors, []);
  const git = f.gitLines();
  const checkouts = git.filter((l) => l.includes(" checkout "));
  assert.deepEqual(checkouts, [
    `-c core.hooksPath=/dev/null checkout ${HEAD} -- prompts src/gaia/flow.ts src/gaia/schemas.ts`,
  ]);
  assert.ok(
    git.includes(
      "-c core.hooksPath=/dev/null worktree add -q --detach /tmp/zd-eval-1/candidate origin/main",
    ),
    "the candidate is a scratch worktree of origin/main with hooks off",
  );
  // The evals and the baseline come from main's objects, never the PR or a working copy.
  const shows = git.filter((l) => l.startsWith("show "));
  assert.ok(shows.length === 3 && shows.every((l) => l.startsWith("show origin/main:evals/")));
  assert.ok(git.includes("ls-tree --name-only origin/main evals/"));
  assert.ok(!git.some((l) => l.includes(HEAD) && l.startsWith("show")));
  assert.equal(
    git
      .filter((l) => l.includes(HEAD))
      .every(
        (l) => l.includes("checkout") || l.includes("diff --name-only") || l.includes("pull/"),
      ),
    true,
  );
  // Each eval runs as a dry run on the candidate, from its pin.
  assert.equal(f.flowCalls.length, 2);
  for (const c of f.flowCalls) {
    assert.equal(c.paths.control, "/tmp/zd-eval-1/candidate");
    assert.deepEqual(c.options, { dryRun: true, baseRef: PIN, kind: "eval" });
    assert.equal("pin" in c.task, false);
  }
  // The candidate is removed.
  assert.ok(git.includes("worktree remove --force /tmp/zd-eval-1/candidate"));
});

test("candidate control: without --pr the candidate is plain main and nothing is overwritten", async () => {
  const f = fake({ baseline: BASE });
  await runEval({ repo: REPO, updateBaseline: false }, PATHS, f.deps);
  assert.ok(!f.gitLines().some((l) => l.includes(" checkout ") || l.includes(" rm ")));
  assert.ok(!f.gitLines().some((l) => l.includes("pull/")));
});

test("candidate control: the head sha is the API's, and a head that moved evaluates nothing", async () => {
  const moved = fake({ baseline: BASE, fetched: "f".repeat(40) });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, moved.deps);
  assert.match(out.errors.join(), /moved/);
  assert.equal(moved.flowCalls.length, 0);
  assert.equal(statusPosts(moved).length, 0, "no status for a commit that was not run");
  const closed = fake({ prState: "closed" });
  const out2 = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, closed.deps);
  assert.match(out2.errors.join(), /not open/);
  assert.equal(closed.flowCalls.length, 0);
});

test("status: posted as the bot on the head sha, success only with no regression", async () => {
  const f = fake({ baseline: BASE });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.state, "success");
  const [post] = statusPosts(f);
  assert.equal(post?.path, `/repos/${REPO}/statuses/${HEAD}`);
  const body = post?.body as { state: string; context: string; description: string };
  assert.equal(body.state, "success");
  assert.equal(body.context, "eval");
  assert.ok(body.description.length > 0 && body.description.length <= 140);
  assert.equal(f.mints(), f.revokes(), "every token is revoked");
  assert.equal(statusPosts(f).length, 1);
});

test("status: a regression, a no-baseline eval or an empty baseline posts failure", async () => {
  const regress = fake({
    baseline: BASE,
    outcomes: { "eval-b": { outcome: "stage_failed" } },
  });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, regress.deps);
  assert.equal(postBody(regress).state, "failure");
  assert.match(postBody(regress).description, /1 regression/);

  const partial = fake({ baseline: { "eval-a": GOOD } });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, partial.deps);
  assert.equal(postBody(partial).state, "failure");
  assert.match(postBody(partial).description, /1 no-baseline/);

  const empty = fake();
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, empty.deps);
  assert.equal(out.state, "failure");
  assert.equal(postBody(empty).state, "failure");
});

test("status: nothing is posted, and no token is minted, without --pr", async () => {
  const f = fake({ baseline: BASE });
  const out = await runEval({ repo: REPO, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.state, "success");
  assert.equal(out.statusPosted, false);
  assert.equal(f.api.calls.length, 0, "no GitHub call at all");
  assert.equal(f.mints(), 0);
  // The flow itself can never mint a token.
  for (const c of f.flowCalls) await assert.rejects(c.deps.botEnv(), /may not mint/);
  assert.ok([...f.written.keys()].includes("/zd/reports/eval-2026-12-10.md"));
});

test("status: a runner that breaks after the head is known posts failure, never a stale pass", async () => {
  const f = fake({
    baseline: BASE,
    fail: (cmd, args) => cmd === "git" && args.includes("checkout"),
  });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.ok(out.errors.length > 0);
  const [post] = statusPosts(f);
  assert.equal(postBody(f).state, "failure");
  assert.equal(post?.path, `/repos/${REPO}/statuses/${HEAD}`);
});

test("status: the description says when flow.ts or schemas.ts changes are not exercised", async () => {
  const f = fake({ baseline: BASE, changed: "src/gaia/flow.ts\n" });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.match(postBody(f).description, /not exercised/);
});

test("report: written to the reports folder with one row per eval", async () => {
  const f = fake({ baseline: BASE, outcomes: { "eval-a": { outcome: "stage_failed" } } });
  const out = await runEval({ repo: REPO, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.report, "/zd/reports/eval-2026-12-10.md");
  const text = f.written.get(out.report ?? "") ?? "";
  assert.match(text, /eval-a \| fail \(stage_failed\) \| regression/);
  assert.match(text, /eval-b \| pass \| ok/);
});

test("baseline PR: built as artemis on a scratch branch from origin/main, never on main", async () => {
  const f = fake({ outcomes: { "eval-a": { outcome: "passed", retries: 2, output: 777 } } });
  const out = await runEval({ repo: REPO, updateBaseline: true }, PATHS, f.deps);
  assert.deepEqual(out.errors, []);
  assert.equal(out.baselinePr, "https://github.com/o/r/pull/20");
  assert.equal(f.flowCalls.length, 2);
  const git = f.gitLines();
  const branch = "zd/artemis/eval-baseline-2026-12-10";
  assert.ok(git.some((l) => l === `worktree add -q -b ${branch} /tmp/zd-eval-2/wt origin/main`));
  const written = f.written.get(`/tmp/zd-eval-2/wt/${BASELINE_FILE}`);
  assert.deepEqual(JSON.parse(written ?? "{}"), {
    version: 1,
    evals: {
      "eval-a": { passed: true, retries: 2, outputTokens: 777 },
      "eval-b": { passed: true, retries: 0, outputTokens: 100 },
    },
  });
  // Nothing is written to main's checkout or pushed to main.
  assert.ok(!f.written.has(`/repo/${BASELINE_FILE}`));
  const pushes = f.calls.filter((c) => c.cmd === "git" && c.args.includes("push"));
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0]?.args.slice(-4), ["-q", "-u", "origin", branch]);
  assert.ok(!git.some((l) => /push .* main\b/.test(l)));
  const commit = f.calls.find((c) => c.cmd === "git" && c.args.includes("commit"));
  assert.equal(commit?.cwd, "/tmp/zd-eval-2/wt");
  assert.equal(commit?.env?.ZD_FUNCTION, "artemis");
  assert.equal(commit?.env?.ZD_TASK_LANE, "red");
  assert.match(String(commit?.env?.ZD_MODEL), /^claude-/);
  assert.ok(commit?.args.includes("core.hooksPath=/tmp/zd-eval-1/candidate/githooks"));
  const gh = f.calls.find((c) => c.cmd === "gh");
  const args = gh?.args ?? [];
  assert.ok(args.includes("lane:red") && args.includes("zd:artemis"));
  assert.equal(args[args.indexOf("--head") + 1], branch);
  assert.equal(args[args.indexOf("--base") + 1], "main");
  const body = args[args.indexOf("--body") + 1] ?? "";
  assert.ok(body.startsWith("> **TL;DR (pt-br)**"));
  assert.match(body, /eval-a \| yes \| 2 \| 777/);
  assert.equal(f.mints(), f.revokes());
  assert.ok(
    !f.api.calls.some((c) => c.path.includes("/statuses/")),
    "no status for a baseline run",
  );
  assert.ok(git.includes(`branch -D ${branch}`));
});

test("baseline PR: --update-baseline with --pr is refused and runs nothing", async () => {
  const f = fake();
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: true }, PATHS, f.deps);
  assert.match(out.errors.join(), /do not go together/);
  assert.equal(f.flowCalls.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.mints(), 0);
});

test("baseline PR: a failed eval is recorded as failed, and a broken run opens no PR", async () => {
  const f = fake({ outcomes: { "eval-b": { outcome: "stage_failed" } } });
  await runEval({ repo: REPO, updateBaseline: true }, PATHS, f.deps);
  const written = JSON.parse(f.written.get(`/tmp/zd-eval-2/wt/${BASELINE_FILE}`) ?? "{}");
  assert.equal(written.evals["eval-b"].passed, false);
  assert.deepEqual(baselineOf([result({ id: "x" })]).evals.x, GOOD);

  const broken = fake({ fail: (cmd, args) => cmd === "git" && args[0] === "ls-tree" });
  const out = await runEval({ repo: REPO, updateBaseline: true }, PATHS, broken.deps);
  assert.ok(out.errors.length > 0);
  assert.equal(broken.calls.filter((c) => c.cmd === "gh").length, 0);
});

// ---- routing through a real candidate (real git, fake flow) ----

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const routingWith = (develop: string) =>
  JSON.stringify({
    version: 1,
    stages: {
      scope: "claude-opus-5-5",
      architect: "claude-opus-5-5",
      develop,
      test: "claude-sonnet-5-5",
      document: "claude-haiku-5-5",
      diagnose: "claude-opus-5-5",
      "review-opus": "claude-opus-5-5",
      "review-sonnet": "claude-sonnet-5-5",
    },
  });

// A remote with main, and a PR head at refs/pull/5/head that changes the given files.
function realRepo(prFiles: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "zd-eval-test-"));
  const remote = join(root, "remote.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "clone", "-q", remote, repo);
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  };
  put("prompts/stages/routing.json", routingWith("claude-sonnet-5-5"));
  put("prompts/stages/develop.md", "main develop prompt\n");
  put("src/gaia/flow.ts", "// main flow\n");
  put("src/gaia/schemas.ts", "// main schemas\n");
  put("evals/eval-a.json", taskJson("eval-a"));
  put(BASELINE_FILE, JSON.stringify({ version: 1, evals: { "eval-a": GOOD } }));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  git(repo, "push", "-q", "origin", "HEAD:main");
  git(repo, "checkout", "-q", "-b", "pr");
  for (const [rel, text] of Object.entries(prFiles)) put(rel, text);
  put("evals/eval-a.json", "PR copy of an eval, never read");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "pr");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-q", "origin", `${head}:refs/pull/5/head`);
  git(repo, "checkout", "-q", "main");
  return { root, repo, head };
}

async function realEval(prFiles: Record<string, string>) {
  const { root, repo, head } = realRepo(prFiles);
  try {
    const f = fake({ ids: ["eval-a"], prHead: head });
    f.deps.flow.exec = (cmd, args, o) => {
      const r = spawnSync(cmd, args, { cwd: o?.cwd, encoding: "utf8" });
      return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    f.deps.flow.readFile = (p) => readFileSync(p, "utf8");
    f.deps.flow.exists = existsSync;
    f.deps.mkTmp = () => mkdtempSync(join(root, "tmp-"));
    f.deps.rmTmp = () => {};
    const seen: { model?: string; flow?: string; develop?: string; eval?: string }[] = [];
    f.deps.runFlow = async (_task, paths, d) => {
      seen.push({
        model: loadRouting(paths.control, d).stages.develop,
        flow: readFileSync(join(paths.control, "src/gaia/flow.ts"), "utf8"),
        develop: readFileSync(join(paths.control, "prompts/stages/develop.md"), "utf8"),
        eval: existsSync(join(paths.control, "evals/eval-a.json"))
          ? readFileSync(join(paths.control, "evals/eval-a.json"), "utf8")
          : undefined,
      });
      d.appendLog({ phase: "final", retries: 0, tokens: { output: 100 } });
      return "passed";
    };
    const out = await runEval(
      { repo: REPO, pr: 5, updateBaseline: false },
      { ...PATHS, repo },
      f.deps,
    );
    return { out, seen, post: postBody(f), f };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("routing in the candidate: a PR that changes routing.json runs with the PR's model", async () => {
  const { out, seen, post } = await realEval({
    "prompts/stages/routing.json": routingWith("claude-model-pr"),
  });
  assert.deepEqual(out.errors, []);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.model, "claude-model-pr");
  assert.equal(seen[0]?.flow, "// main flow\n", "flow.ts is main's unless the PR changes it");
  assert.equal(seen[0]?.eval, taskJson("eval-a"), "the eval file is main's, never the PR's");
  assert.equal(post.state, "success");
  assert.doesNotMatch(
    post.description,
    /not exercised/,
    "a prompts-only change is fully exercised",
  );
});

test("routing in the candidate: without a routing change the model is main's", async () => {
  const { seen } = await realEval({ "prompts/stages/develop.md": "pr develop prompt\n" });
  assert.equal(seen[0]?.model, "claude-sonnet-5-5");
  assert.equal(seen[0]?.develop, "pr develop prompt\n");
});

test("routing in the candidate: a flow.ts or schemas.ts change keeps the note", async () => {
  const { seen, post } = await realEval({ "src/gaia/schemas.ts": "// pr schemas\n" });
  assert.equal(seen[0]?.flow, "// main flow\n");
  assert.match(post.description, /not exercised/);
});

test("suite record: a run against main appends one structured record through the run log", async () => {
  const f = fake({
    baseline: BASE,
    baselineSha: "9".repeat(40),
    outcomes: { "eval-b": { outcome: "stage_failed" } },
  });
  await runEval({ repo: REPO, updateBaseline: false }, PATHS, f.deps);
  const suites = f.logs.filter((r) => r.phase === "suite");
  assert.equal(suites.length, 1);
  assert.deepEqual(suites[0], {
    kind: "eval",
    phase: "suite",
    subject: "main",
    sha: MAIN,
    baselineSha: "9".repeat(40),
    at: "2026-12-10T10:00:00.000Z",
    comparisons: [
      { id: "eval-a", verdict: "ok" },
      { id: "eval-b", verdict: "regression" },
    ],
  });
  assert.ok(f.gitLines().includes("log -1 --format=%H origin/main -- evals/baseline.json"));
  // Without a baseline commit the field is left out; the record is still written.
  const bare = fake({ baseline: BASE });
  await runEval({ repo: REPO, updateBaseline: false }, PATHS, bare.deps);
  assert.equal(bare.logs.find((r) => r.phase === "suite")?.baselineSha, undefined);
});

test("status: a usage-limit stop posts failure and says no-result, not regression", async () => {
  const f = fake({ baseline: BASE, outcomes: { "eval-b": { outcome: "usage_limit" } } });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.state, "failure");
  assert.equal(postBody(f).state, "failure");
  assert.match(postBody(f).description, /0 regression/);
  assert.match(postBody(f).description, /1 no-result \(usage limit\)/);
  assert.ok(postBody(f).description.length <= 140);
  // The description of a run with no usage-limit stop is as it was.
  const plain = fake({ baseline: BASE, outcomes: { "eval-b": { outcome: "stage_failed" } } });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, plain.deps);
  assert.doesNotMatch(postBody(plain).description, /no-result/);
});

test("suite record: a usage-limit stop on main is recorded as no-result", async () => {
  const f = fake({ baseline: BASE, outcomes: { "eval-b": { outcome: "usage_limit" } } });
  await runEval({ repo: REPO, updateBaseline: false }, PATHS, f.deps);
  assert.deepEqual(f.logs.find((r) => r.phase === "suite")?.comparisons, [
    { id: "eval-a", verdict: "ok" },
    { id: "eval-b", verdict: "no-result" },
  ]);
});

test("suite record: a run against a PR writes none", async () => {
  const f = fake({ baseline: BASE });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.equal(f.logs.filter((r) => r.phase === "suite").length, 0);
});

test("flow eval: a task that ends in needs_answers has not passed", async () => {
  const f = fake({ baseline: BASE, outcomes: { "eval-b": { outcome: "needs_answers" } } });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.state, "failure");
  assert.equal(postBody(f).state, "failure");
  assert.match(postBody(f).description, /1 regression/);
});
