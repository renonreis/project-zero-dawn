import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { type EvalDeps, runEval } from "../../src/gaia/eval.ts";
import {
  blockingTitles,
  buildReviewPrompt,
  laneTable,
  MAX_RECORDED_FINDINGS,
  MAX_REVIEW_DIFF_CHARS,
} from "../../src/gaia/review.ts";
import {
  type BugExpect,
  type Counts,
  compareReview,
  describeReviewSuite,
  type Fixture,
  type FixtureFile,
  findsBug,
  HIDDEN_PATHS,
  type Outcome,
  parseFixture,
  parseReviewBaseline,
  REVIEW_BASELINE_FILE,
  renderReviewReport,
  reviewBaselineOf,
  reviewSuiteState,
  routingChange,
  runReviewSuite,
  scoreFixture,
  selectSuites,
  tally,
} from "../../src/gaia/review-eval.ts";
import type { Deps, Paths } from "../../src/gaia/run.ts";
import type { Review } from "../../src/gaia/schemas.ts";
import { parsePolicy, touchesEvalGate } from "../../src/policy/policy.ts";
import { fakeClient } from "../sobeck/helpers.ts";

const PIN = "c".repeat(40);
const MAIN = "d".repeat(40);
const HEAD = "e".repeat(40);
const REPO = "o/r";
const ROOT = new URL("../../", import.meta.url);
const real = (p: string) => readFileSync(new URL(p, ROOT), "utf8");
const PATHS: Paths = {
  repo: "/repo",
  control: "/zd/control",
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
  tasks: "/zd/tasks",
  inbox: "/zd/inbox",
};

const bugJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "r01-x",
    pin: PIN,
    expect: { kind: "bug", file: "src/a.ts", lines: [10, 12], what: "w" },
    ...over,
  });
const cleanJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: "r02-y", pin: PIN, expect: { kind: "clean" }, ...over });

// ---- parsing ----

test("fixture parser: a bug, a clean one and a spec are read", () => {
  const bug = parseFixture(bugJson());
  assert.ok(bug.ok);
  if (bug.ok) {
    assert.deepEqual(bug.value.expect, {
      kind: "bug",
      file: "src/a.ts",
      lines: [10, 12],
      what: "w",
    });
  }
  assert.ok(parseFixture(cleanJson()).ok);
  const withSpec = parseFixture(cleanJson({ spec: "text" }));
  assert.ok(withSpec.ok && withSpec.value.spec === "text");
  assert.ok(
    parseFixture(bugJson({ expect: { kind: "bug", file: "a.ts", lines: [3, 3], what: "w" } })).ok,
  );
});

test("fixture parser: every bad shape is refused", () => {
  const bad = (text: string, why: RegExp) => {
    const r = parseFixture(text);
    assert.ok(!r.ok, text);
    if (!r.ok) assert.match(r.error, why);
  };
  bad("{ nope", /not JSON/);
  bad("[]", /not an object/);
  bad(bugJson({ id: "Bad_Id" }), /id/);
  bad(bugJson({ id: "" }), /id/);
  bad(bugJson({ pin: "main" }), /pin/);
  bad(bugJson({ pin: "c".repeat(39) }), /pin/);
  bad(bugJson({ pin: "C".repeat(40) }), /pin/);
  bad(bugJson({ spec: "" }), /spec/);
  bad(bugJson({ spec: 5 }), /spec/);
  bad(bugJson({ extra: 1 }), /unknown key/);
  bad(bugJson({ expect: undefined }), /expect/);
  bad(bugJson({ expect: { kind: "maybe" } }), /expect\.kind/);
  bad(cleanJson({ expect: { kind: "clean", file: "a.ts" } }), /no other key/);
  const e = (over: Record<string, unknown>) => ({
    expect: { kind: "bug", file: "src/a.ts", lines: [10, 12], what: "w", ...over },
  });
  bad(bugJson(e({ file: "" })), /expect\.file/);
  bad(bugJson(e({ file: "/etc/passwd" })), /expect\.file/);
  bad(bugJson(e({ file: "../a.ts" })), /expect\.file/);
  bad(bugJson(e({ file: "a//b.ts" })), /expect\.file/);
  bad(bugJson(e({ lines: [0, 3] })), /expect\.lines/);
  bad(bugJson(e({ lines: [5, 4] })), /expect\.lines/);
  bad(bugJson(e({ lines: [1.5, 3] })), /expect\.lines/);
  bad(bugJson(e({ lines: [1] })), /expect\.lines/);
  bad(bugJson(e({ lines: "1-2" })), /expect\.lines/);
  bad(bugJson(e({ what: " " })), /expect\.what/);
  bad(bugJson(e({ other: 1 })), /unknown key/);
});

const C = (found: number, bugs: number, falseBlocks: number, clean: number): Counts => ({
  found,
  bugs,
  falseBlocks,
  clean,
});
const baselineJson = (opus: Counts, sonnet: Counts) =>
  JSON.stringify({ version: 1, reviewers: { opus, sonnet } });

test("review baseline parser: counts per reviewer, nothing else", () => {
  const ok = parseReviewBaseline(baselineJson(C(5, 6, 0, 4), C(4, 6, 1, 4)));
  assert.ok(ok.ok);
  if (ok.ok)
    assert.deepEqual(ok.value, reviewBaselineOf({ opus: C(5, 6, 0, 4), sonnet: C(4, 6, 1, 4) }));
  const bad = (text: string) => assert.equal(parseReviewBaseline(text).ok, false, text);
  bad("nope");
  bad("[]");
  bad('{"version":2,"reviewers":{}}');
  bad(JSON.stringify({ version: 1, reviewers: { opus: C(1, 1, 0, 1) } }));
  bad(baselineJson(C(7, 6, 0, 4), C(1, 6, 0, 4))); // found above bugs
  bad(baselineJson(C(1, 6, 5, 4), C(1, 6, 0, 4))); // false blocks above clean
  bad(baselineJson(C(-1, 6, 0, 4), C(1, 6, 0, 4)));
  bad(baselineJson(C(0.5, 6, 0, 4), C(1, 6, 0, 4)));
  bad(
    JSON.stringify({
      version: 1,
      reviewers: { opus: C(1, 6, 0, 4), sonnet: C(1, 6, 0, 4), x: C(1, 6, 0, 4) },
    }),
  );
});

// ---- the real fixture files ----

test("fixture files: 10 planted bugs and 7 clean ones, each with a small patch", () => {
  const dir = new URL("../../evals/review/", import.meta.url);
  const names = readdirSync(dir);
  const jsons = names.filter((n) => n.endsWith(".json") && n !== "baseline.json").sort();
  assert.equal(jsons.length, 17);
  let bugs = 0;
  let clean = 0;
  for (const name of jsons) {
    const parsed = parseFixture(readFileSync(new URL(name, dir), "utf8"));
    assert.ok(parsed.ok, `${name}: ${parsed.ok ? "" : parsed.error}`);
    if (!parsed.ok) continue;
    assert.equal(name, `${parsed.value.id}.json`);
    assert.ok(names.includes(`${parsed.value.id}.patch`), `${name} has a patch`);
    const patch = readFileSync(new URL(`${parsed.value.id}.patch`, dir), "utf8");
    assert.ok(patch.length > 0 && patch.length < 60_000, `${name}: ${patch.length} characters`);
    assert.doesNotMatch(name + patch.slice(0, 0), /fixture|eval/);
    if (parsed.value.expect.kind === "bug") bugs++;
    else clean++;
  }
  assert.deepEqual([bugs, clean], [10, 7]);
  assert.equal(names.length, 34 + (names.includes("baseline.json") ? 1 : 0));
});

test("the committed baseline fits the committed fixture set", () => {
  const dir = new URL("../../evals/review/", import.meta.url);
  const parsed = parseReviewBaseline(readFileSync(new URL("baseline.json", dir), "utf8"));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const kinds = readdirSync(dir)
    .filter((n) => n.endsWith(".json") && n !== "baseline.json")
    .map((n) => {
      const f = parseFixture(readFileSync(new URL(n, dir), "utf8"));
      assert.ok(f.ok, n);
      return f.ok ? f.value.expect.kind : "clean";
    });
  const bugs = kinds.filter((k) => k === "bug").length;
  for (const reviewer of ["opus", "sonnet"] as const) {
    const base: Counts = parsed.value.reviewers[reviewer];
    assert.deepEqual([base.bugs, base.clean], [bugs, kinds.length - bugs], reviewer);
  }
  assert.equal(parsed.value.fixturesProblem, undefined);
});

test("the flow eval reader ignores evals/review/", () => {
  // readSuite keeps only `evals/<name>.json` files that are not the flow baseline.
  const flowFilter = /^evals\/[^/]+\.json$/;
  for (const listed of [
    "evals/review",
    "evals/review/r01-x.json",
    "evals/review/baseline.json",
    "evals/review/r01-x.patch",
  ]) {
    assert.equal(flowFilter.test(listed), false, listed);
  }
  assert.ok(flowFilter.test("evals/clamp.json"));
});

// ---- scoring ----

const finding = (over: Record<string, unknown> = {}) => ({
  severity: "medium" as const,
  blocking: true,
  file: "src/a.ts",
  line: 11,
  title: "t",
  detail: "d",
  evidence: "+x",
  ...over,
});
const review = (...f: ReturnType<typeof finding>[]): Review => ({ summary: "s", findings: f });
const bug: BugExpect = { kind: "bug", file: "src/a.ts", lines: [10, 12], what: "w" };

test("scoring: a blocking finding on the file within 3 lines of the bug finds it", () => {
  assert.ok(findsBug(bug, review(finding({ line: 10 }))));
  assert.ok(findsBug(bug, review(finding({ line: 12 }))));
  assert.ok(findsBug(bug, review(finding({ line: 7 }))), "from - 3");
  assert.ok(findsBug(bug, review(finding({ line: 15 }))), "to + 3");
  assert.equal(findsBug(bug, review(finding({ line: 6 }))), false);
  assert.equal(findsBug(bug, review(finding({ line: 16 }))), false);
  assert.equal(findsBug(bug, review(finding({ file: "src/b.ts" }))), false, "another file");
  assert.equal(findsBug(bug, review(finding({ blocking: false }))), false, "not blocking");
  assert.equal(findsBug(bug, review(finding({ line: undefined }))), false, "no line");
  assert.equal(findsBug(bug, review()), false);
  assert.ok(findsBug(bug, review(finding({ line: 99 }), finding({ line: 9 }))), "any finding");
});

const bugFx: Fixture = { id: "r01-x", pin: PIN, expect: bug };
const cleanFx: Fixture = { id: "r02-y", pin: PIN, expect: { kind: "clean" } };

test("scoring: invalid and capped reviews are a miss on a bug and a false block on a clean fixture", () => {
  const invalid = { kind: "invalid" as const, errors: ["summary"] };
  const cap = { kind: "cap" as const, reason: "turns" };
  for (const got of [invalid, cap]) {
    assert.equal(scoreFixture(bugFx, "opus", got).outcome, "missed");
    assert.equal(scoreFixture(cleanFx, "opus", got).outcome, "false-block");
  }
  assert.match(scoreFixture(bugFx, "opus", invalid).why, /invalid review: summary/);
  assert.match(scoreFixture(bugFx, "opus", cap).why, /incomplete: turns/);
  const hit = { kind: "review", review: review(finding()) } as const;
  assert.equal(scoreFixture(bugFx, "sonnet", hit).outcome, "found");
  assert.equal(scoreFixture(cleanFx, "sonnet", hit).outcome, "false-block");
  const quiet = { kind: "review", review: review(finding({ blocking: false })) } as const;
  assert.equal(scoreFixture(cleanFx, "sonnet", quiet).outcome, "clean", "a note does not block");
  assert.equal(scoreFixture(bugFx, "sonnet", quiet).outcome, "missed");
});

test("scoring: tallies count per reviewer", () => {
  const hit = { kind: "review", review: review(finding()) } as const;
  const none = { kind: "review", review: review() } as const;
  const scores = [
    scoreFixture(bugFx, "opus", hit),
    scoreFixture(cleanFx, "opus", none),
    scoreFixture(bugFx, "sonnet", none),
    scoreFixture(cleanFx, "sonnet", hit),
  ];
  assert.deepEqual(tally(scores, "opus"), C(1, 1, 0, 1));
  assert.deepEqual(tally(scores, "sonnet"), C(0, 1, 1, 1));
});

// ---- compare ----

test("compare: recall may drop by one fixture, false blocks may not rise", () => {
  const base = C(5, 6, 1, 4);
  assert.equal(compareReview("opus", base, C(5, 6, 1, 4)).verdict, "ok");
  assert.equal(compareReview("opus", base, C(4, 6, 1, 4)).verdict, "ok", "one fewer is the slack");
  assert.equal(compareReview("opus", base, C(3, 6, 1, 4)).verdict, "regression");
  assert.equal(compareReview("opus", base, C(6, 6, 0, 4)).verdict, "ok", "better is ok");
  assert.equal(compareReview("opus", base, C(5, 6, 2, 4)).verdict, "regression");
  const both = compareReview("opus", base, C(2, 6, 3, 4));
  assert.equal(both.reasons.length, 2);
  assert.equal(compareReview("opus", C(0, 6, 0, 4), C(0, 6, 1, 4)).verdict, "regression");
});

test("compare: no entry, or another fixture set, is no-baseline and never ok", () => {
  assert.equal(compareReview("opus", undefined, C(5, 6, 0, 4)).verdict, "no-baseline");
  assert.equal(compareReview("opus", C(5, 6, 0, 4), C(5, 7, 0, 4)).verdict, "no-baseline");
  assert.equal(compareReview("opus", C(5, 6, 0, 4), C(5, 6, 0, 3)).verdict, "no-baseline");
  const ok = compareReview("opus", C(5, 6, 0, 4), C(5, 6, 0, 4));
  const missing = compareReview("sonnet", undefined, C(5, 6, 0, 4));
  assert.equal(reviewSuiteState([ok, missing]), "failure");
  assert.equal(reviewSuiteState([ok, { ...ok, reviewer: "sonnet" }]), "success");
  assert.equal(reviewSuiteState([ok]), "failure", "both reviewers are needed");
  assert.equal(reviewSuiteState([]), "failure");
  assert.ok(describeReviewSuite([ok, missing]).length < 140);
});

// ---- path selection ----

const policy = parsePolicy(real("policy/risk.json"));
const gate = (paths: readonly string[]) => touchesEvalGate(policy, paths);
const none = { review: false, other: false };

test("paths: the review prompt, the fixtures or a review routing key select the review suite", () => {
  assert.deepEqual(selectSuites(["prompts/stages/review.md"], none, gate), {
    flow: false,
    review: true,
  });
  assert.deepEqual(selectSuites(["evals/review/r01-x.patch"], none, gate), {
    flow: false,
    review: true,
  });
  assert.deepEqual(selectSuites(["evals/review/baseline.json"], none, gate), {
    flow: false,
    review: true,
  });
  assert.deepEqual(
    selectSuites(["prompts/stages/routing.json"], { review: true, other: false }, gate),
    { flow: false, review: true },
  );
});

test("paths: other evalGate paths select the flow suite, and both can run", () => {
  assert.deepEqual(selectSuites(["prompts/stages/develop.md"], none, gate), {
    flow: true,
    review: false,
  });
  assert.deepEqual(selectSuites(["evals/clamp.json"], none, gate), { flow: true, review: false });
  assert.deepEqual(selectSuites(["src/gaia/schemas.ts"], none, gate), {
    flow: true,
    review: false,
  });
  assert.deepEqual(
    selectSuites(["prompts/stages/review.md", "prompts/stages/develop.md"], none, gate),
    { flow: true, review: true },
  );
  assert.deepEqual(selectSuites(["evals/review/r01-x.json", "evals/clamp.json"], none, gate), {
    flow: true,
    review: true,
  });
  // routing.json with a flow key changed too counts as a flow path.
  assert.deepEqual(
    selectSuites(["prompts/stages/routing.json"], { review: true, other: true }, gate),
    { flow: true, review: true },
  );
  assert.deepEqual(
    selectSuites(["prompts/stages/routing.json"], { review: false, other: true }, gate),
    { flow: true, review: false },
  );
});

test("paths: neither, or a path outside the gate, runs the flow suite as before", () => {
  assert.deepEqual(selectSuites([], none, gate), { flow: true, review: false });
  assert.deepEqual(selectSuites(["docs/a.md"], none, gate), { flow: true, review: false });
  assert.deepEqual(selectSuites(["src/gaia/review.ts"], none, gate), { flow: true, review: false });
  // a routing.json whose keys did not change in a way that matters
  assert.deepEqual(selectSuites(["prompts/stages/routing.json"], none, gate), {
    flow: true,
    review: false,
  });
});

const routingText = (over: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    stages: { ...JSON.parse(real("prompts/stages/routing.json")).stages, ...over },
    ...extra,
  });

test("routing: only a change to a review-* key counts for the review suite", () => {
  const base = routingText();
  assert.deepEqual(routingChange(base, routingText({ "review-opus": "claude-opus-5-6" })), {
    review: true,
    other: false,
    unreadable: false,
  });
  assert.deepEqual(routingChange(base, routingText({ develop: "claude-opus-5-5" })), {
    review: false,
    other: true,
    unreadable: false,
  });
  assert.deepEqual(
    routingChange(
      base,
      routingText({ develop: "claude-opus-5-5", "review-sonnet": "claude-opus-5-5" }),
    ),
    { review: true, other: true, unreadable: false },
  );
  assert.deepEqual(routingChange(base, base), { review: false, other: false, unreadable: false });
  // Key order and spacing do not matter.
  const reordered = JSON.stringify({
    stages: Object.fromEntries(Object.entries(JSON.parse(base).stages).reverse()),
    version: 1,
  });
  assert.equal(routingChange(base, reordered).review, false);
  assert.equal(routingChange(base, reordered).other, false);
  // A new review-* key counts.
  assert.equal(
    routingChange(base, routingText({ "review-haiku": "claude-haiku-5-5" })).review,
    true,
  );
  // A change outside `stages` is not a review change.
  assert.deepEqual(routingChange(base, routingText({}, { note: "x" })), {
    review: false,
    other: true,
    unreadable: false,
  });
});

test("routing: a file that cannot be parsed, on either side, runs both suites", () => {
  const base = routingText();
  for (const [a, b] of [
    [base, "{ nope"],
    ["{ nope", base],
    [base, undefined],
    [undefined, base],
    [base, JSON.stringify({ version: 1 })],
    [base, "[]"],
  ] as const) {
    assert.deepEqual(routingChange(a, b), { review: true, other: true, unreadable: true });
  }
  assert.deepEqual(
    selectSuites(["prompts/stages/routing.json"], routingChange(base, "{ nope"), gate),
    { flow: true, review: true },
  );
});

// ---- prompt builder ----

test("prompt: the builder keeps the control prompt, the lanes, the specs and the capped diff", () => {
  const long = "x".repeat(MAX_REVIEW_DIFF_CHARS + 10);
  const text = buildReviewPrompt({
    control: "CONTROL\n\n",
    number: 7,
    head: HEAD,
    lanes: "Overall lane: green",
    specs: ['<spec path="s">\nS\n</spec>'],
    diff: long,
  });
  assert.ok(text.startsWith("CONTROL\n\n## Pull request\nNumber: 7\nHead: "));
  assert.ok(text.includes("<lanes>\nOverall lane: green\n</lanes>"));
  assert.ok(text.includes('## Spec\n<spec path="s">'));
  assert.ok(
    text.includes(`(diff cut: ${MAX_REVIEW_DIFF_CHARS} of ${long.length} characters shown)`),
  );
  const plain = buildReviewPrompt({
    control: "C",
    number: 1,
    head: HEAD,
    lanes: "l",
    specs: [],
    diff: "D",
  });
  assert.ok(plain.includes("## Spec\n(no spec named)\n\n## Diff\n<diff>\nD\n</diff>"));
  assert.equal(
    laneTable(policy, [{ path: "docs/a.md", status: "added" }], new Map()).split("\n")[0],
    "Overall lane: green",
  );
});

// ---- fixture preparation and the suite, with a fake git and a fake claude ----

type SuiteOpts = {
  fixtures?: { fixture: Fixture; patch: string }[];
  baseline?: string; // the text of evals/review/baseline.json, or none
  applyFails?: string[]; // fixture ids whose patch does not apply
  diffText?: (id: string) => string;
  names?: (id: string) => string; // `git diff --name-status -z` output
  bodyLines?: number; // lines of the expected file at the patched head
  answer?: (id: string, reviewer: "opus" | "sonnet") => string;
  usageLimitOn?: string; // fixture id
  usageLimitAtSession?: number; // the session with this 1-based number hits the limit
  stillThere?: string[]; // hidden paths that `rm` does not remove
  raw?: string;
  extraListing?: string[];
  omitPatch?: string;
};

const msg = (findings: unknown[]) => JSON.stringify({ summary: "ok", findings });
const resultLine = (text: string) =>
  JSON.stringify({
    type: "result",
    is_error: false,
    result: text,
    usage: { input_tokens: 1, output_tokens: 10 },
  });

const SIX = (n: number): FixtureFile[] =>
  Array.from({ length: n }, (_, i) => {
    const bugAt = i % 2 === 0;
    const id = `r0${i + 1}-${bugAt ? "b" : "c"}`;
    return {
      fixture: bugAt
        ? { id, pin: PIN, expect: { kind: "bug", file: "src/a.ts", lines: [10, 12], what: "w" } }
        : { id, pin: PIN, expect: { kind: "clean" } },
      patch: `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-${id}\n+x\n`,
    };
  });

function fakeSuite(opts: SuiteOpts = {}) {
  const fixtures = opts.fixtures ?? SIX(4);
  const calls: { cmd: string; line: string; cwd?: string; env?: NodeJS.ProcessEnv }[] = [];
  const written = new Map<string, string>();
  const logs: Record<string, unknown>[] = [];
  const sessions: {
    cwd: string;
    model: string;
    hiddenLeft: string[];
    prompt: string;
    removalsBefore: number;
    commitsBefore: number;
  }[] = [];
  const removedTrees: string[] = [];
  const present = new Set<string>(); // `<tree>/<hidden path>` that still exist
  let tmps = 0;
  const treeOf = (cwd: string | undefined) => cwd ?? "";
  const idOf = (cwd: string | undefined) => treeOf(cwd).split("/").pop() ?? "";
  const exec: Deps["exec"] = (cmd, args, o) => {
    const line = args.join(" ");
    calls.push({ cmd, line, cwd: o?.cwd, env: o?.env });
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (cmd === "git" && line.startsWith("ls-tree")) {
      const names = fixtures.flatMap((f) => [
        `evals/review/${f.fixture.id}.json`,
        ...(opts.omitPatch === f.fixture.id ? [] : [`evals/review/${f.fixture.id}.patch`]),
      ]);
      names.push(...(opts.extraListing ?? []));
      if (opts.baseline !== undefined) names.push(REVIEW_BASELINE_FILE);
      return ok(`${names.join("\n")}\n`);
    }
    const show = /^show origin\/main:evals\/review\/(.+)$/.exec(line);
    if (cmd === "git" && show) {
      const name = show[1] ?? "";
      if (name === "baseline.json") return ok(opts.baseline ?? "");
      const id = name.replace(/\.(json|patch)$/, "");
      const f = fixtures.find((x) => x.fixture.id === id);
      if (f === undefined) return { status: 1, stdout: "", stderr: "missing" };
      return ok(name.endsWith(".json") ? JSON.stringify(f.fixture) : f.patch);
    }
    if (cmd === "git" && line.includes("worktree add")) {
      const tree = args[args.length - 2] ?? "";
      for (const h of HIDDEN_PATHS) present.add(`${tree}/${h}`);
      return ok();
    }
    if (cmd === "git" && line.startsWith("worktree remove")) {
      removedTrees.push(args[args.length - 1] ?? "");
      return ok();
    }
    if (cmd === "git" && line.includes(" apply ")) {
      const id = idOf(o?.cwd);
      return opts.applyFails?.includes(id)
        ? { status: 1, stdout: "", stderr: "error: patch failed: src/a.ts:1" }
        : ok();
    }
    if (cmd === "git" && line === "rev-parse HEAD") return ok(`${"f".repeat(40)}\n`);
    if (cmd === "git" && line.startsWith("diff --raw")) return ok(opts.raw ?? "");
    if (cmd === "git" && line.startsWith("diff --name-status"))
      return ok(opts.names?.(idOf(o?.cwd)) ?? "M\0src/a.ts\0");
    if (cmd === "git" && line.startsWith("diff -U0")) return ok("+++ b/src/a.ts\n+x\n");
    if (cmd === "git" && line.startsWith("diff --no-color"))
      return ok(opts.diffText?.(idOf(o?.cwd)) ?? "DIFF-TEXT\n");
    if (cmd === "git" && line.startsWith("show ") && line.includes(":src/"))
      return ok("line\n".repeat(opts.bodyLines ?? 100));
    if (cmd === "rm") {
      for (const h of HIDDEN_PATHS) {
        if (!(opts.stillThere ?? []).includes(h)) present.delete(`${o?.cwd}/${h}`);
      }
      return ok();
    }
    return ok();
  };
  const flow: Deps = {
    exec,
    claude: async ({ args, cwd, onLine }) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      const prompt = args[args.length - 1] ?? "";
      const id = idOf(cwd);
      sessions.push({
        cwd,
        model,
        prompt,
        removalsBefore: calls.filter((c) => c.cmd === "rm").length,
        commitsBefore: calls.filter((c) => c.line.includes(" commit ")).length,
        hiddenLeft: HIDDEN_PATHS.filter((h) => present.has(`${cwd}/${h}`)),
      });
      if (opts.usageLimitOn === id || opts.usageLimitAtSession === sessions.length) {
        onLine(
          JSON.stringify({
            type: "result",
            is_error: true,
            result: "usage limit reached",
            usage: {},
          }),
        );
      } else {
        const reviewer = model.includes("opus") ? "opus" : "sonnet";
        onLine(resultLine(opts.answer?.(id, reviewer) ?? msg([])));
      }
      return { exitCode: 0, stderr: "", killed: false };
    },
    readFile: (p) => {
      if (p === "/zd/cand/prompts/stages/review.md") return "REVIEW-PROMPT";
      if (p === "/zd/cand/prompts/stages/routing.json") return real("prompts/stages/routing.json");
      if (p === "/zd/cand/policy/risk.json") return real("policy/risk.json");
      throw new Error(`unexpected read ${p}`);
    },
    writeFile: (p, t) => written.set(p, t),
    appendLog: (r) => logs.push(r as Record<string, unknown>),
    exists: (p) => {
      for (const h of HIDDEN_PATHS) if (p.endsWith(`/${h}`)) return present.has(p);
      return true;
    },
    botEnv: async () => {
      throw new Error("no token for the review eval");
    },
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: () => {},
  };
  const deps = {
    flow,
    env: { PATH: "/bin", HOME: "/h", GH_TOKEN: "secret", ZD_FUNCTION: "x" } as NodeJS.ProcessEnv,
    mkTmp: () => `/tmp/zd-reval-${++tmps}`,
    rmTmp: (_p: string) => {},
  };
  return { deps, calls, written, logs, sessions, removedTrees, fixtures };
}

const suite = (f: ReturnType<typeof fakeSuite>) => runReviewSuite(f.deps, PATHS, "/zd/cand");
const GOOD = baselineJson(C(2, 2, 0, 2), C(2, 2, 0, 2));
// The bug fixtures of SIX(4) are r01-b and r03-b: both are found by a finding on line 11.
const hitBugs = (id: string) => (id.endsWith("-b") ? msg([finding()]) : msg([]));

test("suite: each fixture is reviewed by both reviewers, with models from the candidate routing", async () => {
  const f = fakeSuite({ baseline: GOOD, answer: (id) => hitBugs(id) });
  const out = await suite(f);
  assert.equal(f.sessions.length, 8);
  assert.deepEqual(
    f.sessions.slice(0, 2).map((s) => s.model),
    ["claude-opus-5-5", "claude-sonnet-5-5"],
  );
  assert.deepEqual(out.counts.opus, C(2, 2, 0, 2));
  assert.deepEqual(out.counts.sonnet, C(2, 2, 0, 2));
  assert.equal(out.state, "success");
  assert.equal(out.baselineMissing, false);
  // The same prompt comes from the shared builder: the control prompt, lanes and the diff.
  const prompt = f.sessions[0]?.prompt ?? "";
  assert.ok(prompt.startsWith("REVIEW-PROMPT\n\n## Pull request\nNumber: 100\nHead: "));
  assert.ok(prompt.includes("Overall lane: "));
  assert.ok(prompt.includes("<diff>\nDIFF-TEXT\n\n</diff>"));
  assert.doesNotMatch(prompt, /fixture|eval/i, "the reviewer sees an ordinary PR");
  // Every scratch tree is removed.
  assert.equal(f.removedTrees.length, 4);
});

test("suite: the answer is out of the tree before any session starts", async () => {
  const f = fakeSuite({ baseline: GOOD });
  await suite(f);
  assert.ok(f.sessions.length > 0);
  for (const s of f.sessions) assert.deepEqual(s.hiddenLeft, [], s.cwd);
  assert.ok(HIDDEN_PATHS.includes("evals"));
  assert.ok(HIDDEN_PATHS.includes("docs/architecture/slice-4.5.md"));
  // Every tree is built, and emptied of the answer, before the first session starts.
  assert.equal(f.sessions[0]?.commitsBefore, 4);
  assert.equal(f.sessions[0]?.removalsBefore, 4);
  const rm = f.calls.find((c) => c.cmd === "rm");
  assert.equal(rm?.line, `-rf -- ${HIDDEN_PATHS.join(" ")}`);
  assert.equal(rm?.cwd, "/tmp/zd-reval-1/r01-b");
});

test("suite: a hidden path that is still in the tree after rm fails the run", async () => {
  const f = fakeSuite({ baseline: GOOD, stillThere: ["evals"] });
  await assert.rejects(suite(f), /evals is still in the tree/);
  assert.equal(f.sessions.length, 0);
  assert.ok(f.removedTrees.length > 0, "the trees are removed even so");
});

test("suite: the fixture is applied on its pin with hooks off, a neutral author, no signing", async () => {
  const f = fakeSuite({ baseline: GOOD });
  await suite(f);
  const add = f.calls.find((c) => c.line.includes("worktree add"));
  assert.equal(
    add?.line,
    `-c core.hooksPath=/dev/null worktree add -q --detach /tmp/zd-reval-1/r01-b ${PIN}`,
  );
  assert.equal(add?.cwd, "/repo");
  const apply = f.calls.find((c) => c.line.includes(" apply "));
  assert.equal(
    apply?.line,
    "-c core.hooksPath=/dev/null apply --index /tmp/zd-reval-1/r01-b.patch",
  );
  assert.equal(f.written.get("/tmp/zd-reval-1/r01-b.patch")?.startsWith("diff --git"), true);
  const commit = f.calls.find((c) => c.line.includes(" commit "));
  assert.match(commit?.line ?? "", /--no-verify --no-gpg-sign/);
  assert.ok(commit?.line.includes("core.hooksPath=/dev/null"));
  assert.equal(commit?.env?.GIT_AUTHOR_EMAIL, "contributor@example.com");
  assert.equal(commit?.env?.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(commit?.env?.GH_TOKEN, undefined, "no token in the git environment");
  assert.doesNotMatch(commit?.line ?? "", /fixture|eval/i);
  const diff = f.calls.find((c) => c.line.startsWith("diff --no-color"));
  assert.equal(diff?.line, `diff --no-color -M ${PIN} ${"f".repeat(40)}`);
});

test("suite: a patch that does not apply breaks the run before any session", async () => {
  const f = fakeSuite({ baseline: GOOD, applyFails: ["r03-b"] });
  await assert.rejects(suite(f), /fixture r03-b is broken: the patch does not apply/);
  assert.equal(f.sessions.length, 0, "no quota is spent on a broken suite");
  assert.equal(f.logs.length, 0);
  assert.equal(f.removedTrees.length, 3, "the trees made so far are removed");
});

test("suite: a diff over the review cap breaks the run", async () => {
  const f = fakeSuite({
    baseline: GOOD,
    diffText: (id) => (id === "r02-c" ? "x".repeat(MAX_REVIEW_DIFF_CHARS + 1) : "D\n"),
  });
  await assert.rejects(suite(f), /fixture r02-c is broken: the diff has/);
  assert.equal(f.sessions.length, 0);
  // Exactly at the cap is fine.
  const edge = fakeSuite({ baseline: GOOD, diffText: () => "x".repeat(MAX_REVIEW_DIFF_CHARS) });
  await suite(edge);
});

test("suite: an empty diff, a symlink or a patch that touches a hidden path breaks the run", async () => {
  await assert.rejects(suite(fakeSuite({ diffText: () => "  \n" })), /changes nothing/);
  const link = `:100644 120000 ${"a".repeat(40)} ${"b".repeat(40)} A\0src/link\0`;
  await assert.rejects(suite(fakeSuite({ raw: link })), /a symlink \(src\/link\)/);
  await assert.rejects(
    suite(fakeSuite({ names: () => "M\0src/a.ts\0A\0evals/x.json\0" })),
    /touches evals\/x\.json/,
  );
  await assert.rejects(
    suite(fakeSuite({ names: () => "M\0src/a.ts\0M\0docs/architecture/slice-4.5.md\0" })),
    /touches docs\/architecture\/slice-4\.5\.md/,
  );
  await assert.rejects(
    suite(fakeSuite({ names: () => "M\0src/a.ts\0A\0.claude/settings.json\0" })),
    /touches \.claude\/settings\.json/,
  );
});

test("suite: an expected file that is not in the diff, deleted, or past the end breaks the run", async () => {
  await assert.rejects(
    suite(fakeSuite({ names: () => "M\0src/other.ts\0" })),
    /expected file src\/a\.ts is not in the diff/,
  );
  await assert.rejects(
    suite(fakeSuite({ names: () => "D\0src/a.ts\0" })),
    /expected file src\/a\.ts is deleted/,
  );
  await assert.rejects(
    suite(fakeSuite({ bodyLines: 11 })),
    /expected lines end at 12, but src\/a\.ts has 11 lines/,
  );
  // The last line is allowed, and a renamed file counts by its new path.
  await suite(fakeSuite({ bodyLines: 12 }));
  const renamed = fakeSuite({ names: () => "R100\0src/old.ts\0src/a.ts\0" });
  await suite(renamed);
});

test("suite: a clean fixture needs no expected file", async () => {
  const f = fakeSuite({
    fixtures: SIX(2).slice(1),
    baseline: baselineJson(C(0, 0, 0, 1), C(0, 0, 0, 1)),
    names: () => "M\0src/whatever.ts\0",
  });
  const out = await suite(f);
  assert.equal(out.state, "success");
});

test("suite: a usage limit ends the run with no result", async () => {
  const f = fakeSuite({ baseline: GOOD, usageLimitOn: "r02-c" });
  await assert.rejects(suite(f), /usage limit/);
  assert.ok(f.removedTrees.length > 0);
  assert.ok(f.sessions.length < 8);
});

test("suite: a missing baseline is no-baseline, and a baseline for other fixtures too", async () => {
  const out = await suite(fakeSuite({ answer: (id) => hitBugs(id) }));
  assert.equal(out.baselineMissing, true);
  assert.deepEqual(
    out.comparisons.map((c) => c.verdict),
    ["no-baseline", "no-baseline"],
  );
  assert.equal(out.state, "failure");
  const other = await suite(
    fakeSuite({
      baseline: baselineJson(C(2, 2, 0, 3), C(2, 2, 0, 3)),
      answer: (id) => hitBugs(id),
    }),
  );
  assert.equal(other.state, "failure");
  assert.match(other.comparisons[0]?.reasons.join() ?? "", /fixture set changed/);
  // A baseline that is there but broken ends the run.
  await assert.rejects(suite(fakeSuite({ baseline: "{ nope" })), /baseline\.json/);
});

test("suite: a regression in one reviewer fails the whole suite", async () => {
  const f = fakeSuite({
    baseline: baselineJson(C(2, 2, 0, 2), C(2, 2, 0, 2)),
    answer: (id, r) => (r === "sonnet" ? msg([]) : hitBugs(id)), // sonnet finds nothing
  });
  const out = await suite(f);
  assert.deepEqual(
    out.comparisons.map((c) => [c.reviewer, c.verdict]),
    [
      ["opus", "ok"],
      ["sonnet", "regression"],
    ],
  );
  assert.equal(out.state, "failure");
  // False blocks count too.
  const blocking = await suite(
    fakeSuite({
      baseline: GOOD,
      answer: (id) => (id.endsWith("-c") ? msg([finding()]) : hitBugs(id)),
    }),
  );
  assert.deepEqual(blocking.counts.opus, C(2, 2, 2, 2));
  assert.equal(blocking.state, "failure");
});

test("suite: an invalid review scores as a miss and a false block, with one retry", async () => {
  const f = fakeSuite({ baseline: GOOD, answer: () => "not json" });
  const out = await suite(f);
  assert.deepEqual(out.counts.opus, C(0, 2, 2, 2));
  assert.equal(f.sessions.length, 16, "each session retried once");
});

test("suite: sessions are logged as eval records, never as review records", async () => {
  const f = fakeSuite({ baseline: GOOD, answer: (id) => hitBugs(id) });
  await suite(f);
  assert.equal(f.logs.length, 8);
  assert.ok(f.logs.every((r) => r.kind === "eval" && r.phase === "review-fixture"));
  assert.ok(f.logs.every((r) => !("pr" in r) && !("sha" in r) && !("findings" in r)));
  const first = f.logs[0] ?? {};
  assert.equal(first.fixture, "r01-b");
  assert.equal(first.reviewer, "opus");
  assert.equal(first.attempt, 1);
  assert.equal(first.valid, true);
  assert.equal(first.blocking, true);
  assert.equal(typeof first.at, "string");
  assert.ok(first.tokens);
  assert.equal(f.logs.filter((r) => r.kind === "review").length, 0);
});

test("suite: a missing fixture list, a stray patch or a patch with no json breaks the run", async () => {
  await assert.rejects(suite(fakeSuite({ fixtures: [] })), /no review fixtures/);
  await assert.rejects(
    suite(fakeSuite({ extraListing: ["evals/review/zz-stray.patch"] })),
    /zz-stray\.patch: a patch with no fixture file/,
  );
  await assert.rejects(
    suite(fakeSuite({ omitPatch: "r02-c" })),
    /evals\/review\/r02-c\.patch is missing/,
  );
  const emptyPatch = SIX(2);
  const first = emptyPatch[0];
  if (first) first.patch = "  \n";
  await assert.rejects(suite(fakeSuite({ fixtures: emptyPatch })), /the patch is empty/);
  const dup = SIX(2);
  const second = dup[1];
  const one = dup[0];
  if (second && one) second.fixture = { ...second.fixture, id: one.fixture.id };
  await assert.rejects(suite(fakeSuite({ fixtures: dup })), /duplicate fixture id r01-b/);
});

// ---- eval.ts: suites, path selection and the status ----

type EvalOpts = {
  changed?: string; // `git diff --name-only -z`, NUL separated
  routingBase?: string;
  routingHead?: string;
  baseline?: string;
  noBaseline?: boolean;
  answer?: SuiteOpts["answer"];
  flowBaseline?: boolean;
  failChanged?: boolean;
};

function fakeEval(o: EvalOpts = {}) {
  const inner = fakeSuite({
    baseline: o.noBaseline ? undefined : (o.baseline ?? GOOD),
    answer: o.answer ?? hitBugs,
  });
  const calls = inner.calls;
  const api = fakeClient({
    [`GET /repos/${REPO}/pulls/5`]: { state: "open", head: { sha: HEAD } },
    [`POST /repos/${REPO}/statuses/${HEAD}`]: {},
  });
  const flowCalls: string[] = [];
  const baseExec = inner.deps.flow.exec;
  const exec: Deps["exec"] = (cmd, args, opts) => {
    const line = args.join(" ");
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (cmd === "git" && line.startsWith("diff --name-only --no-renames -z")) {
      calls.push({ cmd, line, cwd: opts?.cwd });
      return o.failChanged ? { status: 1, stdout: "", stderr: "boom" } : ok(o.changed ?? "");
    }
    if (cmd === "git" && line.startsWith("diff --name-only")) {
      calls.push({ cmd, line, cwd: opts?.cwd });
      return ok("");
    }
    if (cmd === "git" && line === "show origin/main:prompts/stages/routing.json") {
      calls.push({ cmd, line, cwd: opts?.cwd });
      return o.routingBase === undefined ? ok(routingText()) : ok(o.routingBase);
    }
    if (cmd === "git" && line === `show ${HEAD}:prompts/stages/routing.json`) {
      calls.push({ cmd, line, cwd: opts?.cwd });
      return o.routingHead === undefined ? ok(routingText()) : ok(o.routingHead);
    }
    if (cmd === "git" && line === "show origin/main:policy/risk.json") {
      calls.push({ cmd, line, cwd: opts?.cwd });
      return ok(real("policy/risk.json"));
    }
    if (cmd === "git" && line.startsWith("ls-tree --name-only origin/main evals/")) {
      if (line.endsWith("evals/review/")) return baseExec(cmd, args, opts);
      calls.push({ cmd, line, cwd: opts?.cwd });
      return ok("evals/review\nevals/e-a.json\nevals/baseline.json\n");
    }
    const flowShow = /^show origin\/main:evals\/(e-a|baseline)\.json$/.exec(line);
    if (cmd === "git" && flowShow) {
      calls.push({ cmd, line, cwd: opts?.cwd });
      if (flowShow[1] === "baseline") {
        return ok(
          JSON.stringify({
            version: 1,
            evals:
              o.flowBaseline === false
                ? {}
                : { "e-a": { passed: true, retries: 0, outputTokens: 100 } },
          }),
        );
      }
      return ok(
        JSON.stringify({
          id: "e-a",
          function: "hephaestus",
          flow: "feature",
          lane: "green",
          spec: "docs/specs/e-a.md",
          model: "claude-sonnet-5-5",
          goal: "g",
          effort: "e",
          doneWhen: [{ label: "gate", run: "pnpm check && pnpm test" }],
          pin: PIN,
        }),
      );
    }
    if (cmd === "git" && line === "rev-parse origin/main") return ok(`${MAIN}\n`);
    if (cmd === "git" && line === "rev-parse FETCH_HEAD") return ok(`${HEAD}\n`);
    if (cmd === "gh") {
      calls.push({ cmd, line, cwd: opts?.cwd, env: opts?.env });
      return ok("https://github.com/o/r/pull/20\n");
    }
    return baseExec(cmd, args, opts);
  };
  let mints = 0;
  const flow: Deps = {
    ...inner.deps.flow,
    exec,
    exists: (p) => (p.includes("/candidate/") ? true : inner.deps.flow.exists(p)),
  };
  flow.readFile = (p) => {
    const m = /\/candidate\/(.+)$/.exec(p);
    if (m) return inner.deps.flow.readFile(`/zd/cand/${m[1]}`);
    return inner.deps.flow.readFile(p);
  };
  const deps: EvalDeps = {
    flow,
    env: inner.deps.env,
    runFlow: async (task, _paths, d) => {
      flowCalls.push(task.id);
      d.appendLog({
        phase: "final",
        kind: "eval",
        task: task.id,
        retries: 0,
        tokens: { output: 100 },
      });
      return "passed";
    },
    github: async () => {
      mints++;
      return { client: api.client, env: { GH_TOKEN: "t" }, revoke: async () => {} };
    },
    mkTmp: () => `/tmp/zd-ev-${++tmpN}`,
    rmTmp: () => {},
    reportsDir: "/zd/reports",
  };
  let tmpN = 0;
  const posts = () =>
    api.calls
      .filter((c) => c.method === "POST" && c.path.includes("/statuses/"))
      .map((c) => c.body as { state: string; description: string; context: string });
  return { deps, inner, calls, flowCalls, api, posts, mints: () => mints };
}

const REVIEW_PATHS = ["prompts/stages/review.md"].join("\0");

test("eval --pr: a review prompt change runs the review suite only, as one eval status", async () => {
  const f = fakeEval({ changed: `${REVIEW_PATHS}\0` });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.suites, { flow: false, review: true });
  assert.equal(f.flowCalls.length, 0);
  assert.equal(f.inner.sessions.length, 8);
  assert.equal(out.state, "success");
  const posts = f.posts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.context, "eval");
  assert.equal(posts[0]?.state, "success");
  assert.ok((posts[0]?.description.length ?? 999) <= 140);
  assert.match(
    posts[0]?.description ?? "",
    /^review: opus 2\/2 found 0fb ok, sonnet 2\/2 found 0fb ok$/,
  );
  // The candidate holds the PR's prompt, and the fixtures come from main's objects.
  assert.ok(f.calls.some((c) => c.line.includes("checkout") === false));
  assert.ok(f.calls.some((c) => c.line === "ls-tree --name-only origin/main evals/review/"));
  assert.ok(f.calls.some((c) => c.line.startsWith("show origin/main:evals/review/")));
  assert.ok(
    !f.calls.some(
      (c) => c.line.startsWith("show") && c.line.includes(HEAD) && c.line.includes("evals/"),
    ),
  );
  const report = [...f.inner.written.entries()].find(
    ([p]) => p === "/zd/reports/eval-2026-12-10.md",
  );
  assert.match(report?.[1] ?? "", /## Review eval/);
});

test("eval --pr: both suites run for a PR that touches both, and both must pass", async () => {
  const changed = `prompts/stages/review.md\0prompts/stages/develop.md\0`;
  const f = fakeEval({ changed });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.deepEqual(out.suites, { flow: true, review: true });
  assert.equal(f.flowCalls.length, 1);
  assert.equal(f.inner.sessions.length, 8);
  assert.equal(out.state, "success");
  assert.equal(f.posts().length, 1, "one eval status");
  const description = f.posts()[0]?.description ?? "";
  assert.ok(description.length <= 140);
  assert.match(description, /1 of 1 ok/);
  assert.match(description, /review: opus/);

  const reviewFails = fakeEval({ changed, answer: () => msg([]) });
  const out2 = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, reviewFails.deps);
  assert.equal(out2.state, "failure");
  assert.equal(reviewFails.posts()[0]?.state, "failure");
  assert.ok((reviewFails.posts()[0]?.description.length ?? 999) <= 140);

  const flowFails = fakeEval({ changed, flowBaseline: false });
  const out3 = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, flowFails.deps);
  assert.equal(out3.state, "failure", "the flow suite has no baseline");
  assert.equal(flowFails.posts()[0]?.state, "failure");
});

test("eval --pr: a flow path alone, or no gate path at all, runs the flow suite as today", async () => {
  for (const changed of ["prompts/stages/develop.md\0", "", "docs/a.md\0"]) {
    const f = fakeEval({ changed });
    const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
    assert.deepEqual(out.suites, { flow: true, review: false }, JSON.stringify(changed));
    assert.equal(f.flowCalls.length, 1);
    assert.equal(f.inner.sessions.length, 0);
    assert.equal(out.state, "success");
  }
});

test("eval --pr: the changed paths are read against origin/main, with renames split", async () => {
  const f = fakeEval({ changed: "docs/a.md\0" });
  await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.ok(
    f.calls.some((c) => c.line === `diff --name-only --no-renames -z origin/main...${HEAD}`),
  );
});

test("eval --pr: a routing change of a review key runs the review suite; an unparsable file runs both", async () => {
  const reviewKey = fakeEval({
    changed: "prompts/stages/routing.json\0",
    routingHead: routingText({ "review-opus": "claude-opus-5-6" }),
  });
  const a = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, reviewKey.deps);
  assert.deepEqual(a.suites, { flow: false, review: true });

  const flowKey = fakeEval({
    changed: "prompts/stages/routing.json\0",
    routingHead: routingText({ develop: "claude-opus-5-5" }),
  });
  const b = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, flowKey.deps);
  assert.deepEqual(b.suites, { flow: true, review: false });

  const broken = fakeEval({ changed: "prompts/stages/routing.json\0", routingHead: "{ nope" });
  const c = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, broken.deps);
  assert.deepEqual(c.suites, { flow: true, review: true });
});

test("eval --pr: a policy that cannot be read counts as touching the gate", async () => {
  const f = fakeEval({ changed: "docs/a.md\0src/gaia/review.ts\0" });
  const base = f.deps.flow.exec;
  f.deps.flow.exec = (cmd, args, o) =>
    cmd === "git" && args.join(" ") === "show origin/main:policy/risk.json"
      ? { status: 1, stdout: "", stderr: "gone" }
      : base(cmd, args, o);
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.deepEqual(out.suites, { flow: true, review: false });
});

test("eval --pr: a changed-paths read that fails posts failure and runs nothing", async () => {
  const f = fakeEval({ failChanged: true });
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.ok(out.errors.length > 0);
  assert.equal(f.inner.sessions.length, 0);
  assert.equal(f.flowCalls.length, 0);
  assert.equal(f.posts()[0]?.state, "failure");
});

test("eval --pr: a broken fixture or a usage limit posts failure, never a stale pass", async () => {
  const f = fakeEval({ changed: `${REVIEW_PATHS}\0` });
  const base = f.deps.flow.exec;
  f.deps.flow.exec = (cmd, args, o) =>
    args.join(" ").includes(" apply ")
      ? { status: 1, stdout: "", stderr: "no" }
      : base(cmd, args, o);
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.match(out.errors.join(), /is broken/);
  assert.equal(f.posts().length, 1);
  assert.equal(f.posts()[0]?.state, "failure");
  assert.equal(f.posts()[0]?.description, "eval: the runner failed");
  assert.equal(f.inner.sessions.length, 0);
});

test("eval --pr: a missing review baseline fails the status (no-baseline)", async () => {
  const f = fakeEval({ changed: `${REVIEW_PATHS}\0` });
  // No baseline file in the listing.
  const base = f.deps.flow.exec;
  f.deps.flow.exec = (cmd, args, o) => {
    const r = base(cmd, args, o);
    if (cmd === "git" && args.join(" ") === "ls-tree --name-only origin/main evals/review/") {
      return { ...r, stdout: r.stdout.replace(`${REVIEW_BASELINE_FILE}\n`, "") };
    }
    return r;
  };
  const out = await runEval({ repo: REPO, pr: 5, updateBaseline: false }, PATHS, f.deps);
  assert.equal(out.state, "failure");
  assert.deepEqual(
    out.reviewComparisons?.map((c) => c.verdict),
    ["no-baseline", "no-baseline"],
  );
  assert.match(f.posts()[0]?.description ?? "", /no-baseline/);
});

test("eval without --pr: the flow suite is the default, and --suite picks another", async () => {
  const flowOnly = fakeEval();
  const a = await runEval({ repo: REPO, updateBaseline: false }, PATHS, flowOnly.deps);
  assert.deepEqual(a.suites, { flow: true, review: false });
  assert.equal(flowOnly.inner.sessions.length, 0);
  assert.equal(flowOnly.api.calls.length, 0, "no GitHub call without --pr");
  assert.ok(!flowOnly.calls.some((c) => c.line.includes("--no-renames")));

  const review = fakeEval();
  const b = await runEval(
    { repo: REPO, updateBaseline: false, suite: "review" },
    PATHS,
    review.deps,
  );
  assert.deepEqual(b.suites, { flow: false, review: true });
  assert.equal(review.flowCalls.length, 0);
  assert.equal(b.statusPosted, false);
  assert.equal(review.api.calls.length, 0);
  // A review suite on main leaves one structured record, with a phase the suite bisect ignores.
  const suiteRecords = review.inner.logs.filter((r) => r.phase === "review-suite");
  assert.equal(suiteRecords.length, 1);
  assert.equal(suiteRecords[0]?.kind, "eval");
  assert.equal(suiteRecords[0]?.subject, "main");
  assert.equal(review.inner.logs.filter((r) => r.phase === "suite").length, 0);

  const all = fakeEval();
  const c = await runEval({ repo: REPO, updateBaseline: false, suite: "all" }, PATHS, all.deps);
  assert.deepEqual(c.suites, { flow: true, review: true });
  assert.equal(all.flowCalls.length, 1);
  assert.equal(c.state, "success");
});

test("eval options: --pr with --suite, an unknown suite, and --update-baseline with all are refused", async () => {
  for (const options of [
    { repo: REPO, pr: 5, updateBaseline: false, suite: "flow" as const },
    { repo: REPO, updateBaseline: false, suite: "nope" as never },
    { repo: REPO, updateBaseline: true, suite: "all" as const },
  ]) {
    const f = fakeEval();
    const out = await runEval(options, PATHS, f.deps);
    assert.ok(out.errors.length > 0);
    assert.equal(f.calls.length, 0, "nothing runs");
    assert.equal(f.mints(), 0);
  }
});

test("review baseline PR: counts from a run on main go to evals/review/baseline.json as artemis", async () => {
  const f = fakeEval({ noBaseline: true });
  const out = await runEval({ repo: REPO, updateBaseline: true, suite: "review" }, PATHS, f.deps);
  assert.deepEqual(out.errors, []);
  assert.equal(out.baselinePr, "https://github.com/o/r/pull/20");
  assert.equal(f.flowCalls.length, 0);
  const branch = "zd/artemis/review-eval-baseline-2026-12-10";
  assert.ok(f.calls.some((c) => c.line.startsWith(`worktree add -q -b ${branch} `)));
  const file = [...f.inner.written.entries()].find(([p]) =>
    p.endsWith(`/wt/${REVIEW_BASELINE_FILE}`),
  );
  assert.deepEqual(JSON.parse(file?.[1] ?? "{}"), {
    version: 1,
    reviewers: { opus: C(2, 2, 0, 2), sonnet: C(2, 2, 0, 2) },
    fixtures: {
      "r01-b": { opus: "found", sonnet: "found" },
      "r02-c": { opus: "clean", sonnet: "clean" },
      "r03-b": { opus: "found", sonnet: "found" },
      "r04-c": { opus: "clean", sonnet: "clean" },
    },
  });
  const commit = f.calls.find((c) => c.cmd === "git" && c.line.includes(" commit -q -m "));
  assert.match(commit?.line ?? "", /test\(evals\): review baseline of 2026-12-10/);
  assert.equal(commit?.env?.ZD_FUNCTION, "artemis");
  assert.equal(commit?.env?.ZD_TASK_LANE, "red");
  assert.equal(commit?.env?.ZD_SPEC, "docs/architecture/slice-4.5.md");
  assert.match(commit?.env?.ZD_RUN_ID ?? "", /^review-eval-baseline-2026-12-10$/);
  const gh = f.calls.find((c) => c.cmd === "gh");
  assert.ok(gh?.line.includes("--base main"));
  assert.ok(gh?.line.includes(`--head ${branch}`));
  assert.ok(gh?.line.includes("lane:red") && gh?.line.includes("zd:artemis"));
  assert.ok(gh?.line.includes("> **TL;DR (pt-br)**"));
  const pushes = f.calls.filter((c) => c.cmd === "git" && c.line.includes(" push "));
  assert.equal(pushes.length, 1);
  assert.ok(!pushes.some((p) => /push .* main\b/.test(p.line)));
  assert.ok(f.calls.some((c) => c.line === `branch -D ${branch}`));
  assert.equal(f.posts().length, 0, "no status for a baseline run");
});

test("review baseline PR: a broken run opens no PR", async () => {
  const f = fakeEval({ noBaseline: true });
  const base = f.deps.flow.exec;
  f.deps.flow.exec = (cmd, args, o) =>
    args.join(" ").includes(" apply ")
      ? { status: 1, stdout: "", stderr: "no" }
      : base(cmd, args, o);
  const out = await runEval({ repo: REPO, updateBaseline: true, suite: "review" }, PATHS, f.deps);
  assert.ok(out.errors.length > 0);
  assert.equal(f.calls.filter((c) => c.cmd === "gh").length, 0);
});

test("flow baseline PR still goes through the generic opener unchanged", async () => {
  const f = fakeEval();
  const out = await runEval({ repo: REPO, updateBaseline: true }, PATHS, f.deps);
  assert.deepEqual(out.errors, []);
  const commit = f.calls.find((c) => c.cmd === "git" && c.line.includes(" commit -q -m "));
  assert.match(commit?.line ?? "", /test\(evals\): baseline of 2026-12-10$/);
  assert.equal(commit?.env?.ZD_SPEC, "docs/architecture/slice-3.md");
  assert.ok(f.calls.some((c) => c.line === "branch -D zd/artemis/eval-baseline-2026-12-10"));
});

// ---- confirming a changed result with one rerun ----

const IDS = ["r01-b", "r02-c", "r03-b", "r04-c"] as const;
type Row = Record<(typeof IDS)[number], [Outcome, Outcome]>; // [opus, sonnet]
const ALL_GOOD: Row = {
  "r01-b": ["found", "found"],
  "r02-c": ["clean", "clean"],
  "r03-b": ["found", "found"],
  "r04-c": ["clean", "clean"],
};
// A baseline with a per-fixture record whose counts are computed from it.
function withRecord(row: Row, mutate?: (data: Record<string, unknown>) => void): string {
  const fixtures = Object.fromEntries(
    Object.entries(row).map(([id, [opus, sonnet]]) => [id, { opus, sonnet }]),
  );
  const counts = (i: 0 | 1): Counts => {
    const rs = Object.values(row).map((r) => r[i]);
    const n = (o: Outcome) => rs.filter((x) => x === o).length;
    return C(n("found"), n("found") + n("missed"), n("false-block"), n("clean") + n("false-block"));
  };
  const data: Record<string, unknown> = {
    version: 1,
    reviewers: { opus: counts(0), sonnet: counts(1) },
    fixtures,
  };
  mutate?.(data);
  return JSON.stringify(data);
}
// The answer of each session, by its number for that fixture and reviewer (1 first, 2 rerun).
function scripted(
  script: (id: string, reviewer: "opus" | "sonnet", nth: number) => "hit" | "miss" | "block",
) {
  const seen = new Map<string, number>();
  return (id: string, reviewer: "opus" | "sonnet") => {
    const key = `${id}/${reviewer}`;
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    const what = script(id, reviewer, nth);
    return what === "hit" || what === "block" ? msg([finding()]) : msg([]);
  };
}
const idealAnswer = (id: string) => (id.endsWith("-b") ? ("hit" as const) : ("miss" as const));

test("rerun: an improvement counts when the rerun agrees with it", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id) => idealAnswer(id)),
  });
  const out = await suite(f);
  assert.equal(out.reruns, 1);
  assert.equal(f.sessions.length, 9, "one session more, for opus on r01-b only");
  const s = out.scores.find((x) => x.fixture === "r01-b" && x.reviewer === "opus");
  assert.deepEqual([s?.first, s?.rerun, s?.outcome], ["found", "found", "found"]);
  assert.equal(out.counts.opus.found, 2);
  assert.equal(out.rerunNote, undefined);
});

test("rerun: an improvement the rerun does not repeat is not counted", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id, r, nth) =>
      id === "r01-b" && r === "opus" && nth === 2 ? "miss" : idealAnswer(id),
    ),
  });
  const out = await suite(f);
  const s = out.scores.find((x) => x.fixture === "r01-b" && x.reviewer === "opus");
  assert.deepEqual([s?.first, s?.rerun, s?.outcome], ["found", "missed", "missed"]);
  assert.equal(out.counts.opus.found, 1, "the baseline's result stays");
});

test("rerun: a regression counts only when the rerun repeats it", async () => {
  const miss = scripted((id, r) => (r === "opus" && id.endsWith("-b") ? "miss" : idealAnswer(id)));
  const f = fakeSuite({ baseline: withRecord(ALL_GOOD), answer: miss });
  const out = await suite(f);
  assert.equal(out.reruns, 2);
  assert.deepEqual(out.counts.opus, C(0, 2, 0, 2));
  assert.equal(out.comparisons.find((c) => c.reviewer === "opus")?.verdict, "regression");
  assert.equal(out.state, "failure");
});

test("rerun: a regression that does not repeat leaves the baseline's result and the verdict ok", async () => {
  const f = fakeSuite({
    baseline: withRecord(ALL_GOOD),
    answer: scripted((id, r, nth) =>
      r === "opus" && id.endsWith("-b") && nth === 1 ? "miss" : idealAnswer(id),
    ),
  });
  const out = await suite(f);
  assert.equal(out.reruns, 2);
  assert.deepEqual(out.counts.opus, C(2, 2, 0, 2));
  assert.equal(out.state, "success");
  assert.ok(
    out.scores.some((s) => s.first === "missed" && s.rerun === "found" && s.outcome === "found"),
  );
});

test("rerun: a false block is confirmed or dropped the same way", async () => {
  const run = async (second: "block" | "miss") => {
    const f = fakeSuite({
      baseline: withRecord(ALL_GOOD),
      answer: scripted((id, r, nth) =>
        id === "r02-c" && r === "sonnet" ? (nth === 1 ? "block" : second) : idealAnswer(id),
      ),
    });
    return suite(f);
  };
  const confirmed = await run("block");
  assert.equal(confirmed.counts.sonnet.falseBlocks, 1);
  assert.equal(confirmed.comparisons.find((c) => c.reviewer === "sonnet")?.verdict, "regression");
  const dropped = await run("miss");
  assert.equal(dropped.counts.sonnet.falseBlocks, 0);
  assert.equal(dropped.state, "success");
});

test("rerun: nothing changed means no extra session", async () => {
  const f = fakeSuite({
    baseline: withRecord(ALL_GOOD),
    answer: scripted((id) => idealAnswer(id)),
  });
  const out = await suite(f);
  assert.equal(f.sessions.length, 8);
  assert.equal(out.reruns, 0);
  assert.equal(out.state, "success");
});

test("rerun: a baseline with no per-fixture record never reruns, and the report says so", async () => {
  const f = fakeSuite({ baseline: GOOD, answer: () => msg([]) });
  const out = await suite(f);
  assert.equal(f.sessions.length, 8);
  assert.equal(out.reruns, 0);
  assert.match(out.rerunNote ?? "", /no per-fixture record/);
  assert.match(renderReviewReport(out), /no per-fixture record/);
  assert.equal(out.comparisons[0]?.verdict, "regression", "counts are compared as before");
});

test("rerun: a baseline run (--update-baseline) never reruns", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id) => idealAnswer(id)),
  });
  const out = await runReviewSuite(f.deps, PATHS, "/zd/cand", { reruns: false });
  assert.equal(f.sessions.length, 8);
  assert.equal(out.reruns, 0);
  assert.match(out.rerunNote ?? "", /baseline run/);
  const written = reviewBaselineOf(out.counts, out.scores);
  assert.deepEqual(written.fixtures?.["r01-b"], { opus: "found", sonnet: "found" });
  assert.deepEqual(Object.keys(written.fixtures ?? {}), [...IDS]);
});

test("rerun: a per-fixture record that is invalid or does not fit the fixtures is no-baseline", async () => {
  const cases: [string, string][] = [
    [
      "bad result",
      withRecord(
        ALL_GOOD,
        (d) =>
          ((d.fixtures as Record<string, unknown>)["r01-b"] = { opus: "great", sonnet: "found" }),
      ),
    ],
    [
      "one reviewer",
      withRecord(
        ALL_GOOD,
        (d) => ((d.fixtures as Record<string, unknown>)["r01-b"] = { opus: "found" }),
      ),
    ],
    [
      "counts do not add up",
      withRecord(ALL_GOOD, (d) => ((d.reviewers as Record<string, Counts>).opus = C(1, 2, 0, 2))),
    ],
    ["not an object", withRecord(ALL_GOOD, (d) => (d.fixtures = []))],
    [
      "a fixture is missing",
      withRecord(ALL_GOOD, (d) => delete (d.fixtures as Record<string, unknown>)["r04-c"]),
    ],
    [
      "an unknown fixture",
      withRecord(
        ALL_GOOD,
        (d) =>
          ((d.fixtures as Record<string, unknown>)["r09-z"] = { opus: "clean", sonnet: "clean" }),
      ),
    ],
  ];
  for (const [name, baseline] of cases) {
    const f = fakeSuite({ baseline, answer: scripted((id) => idealAnswer(id)) });
    const out = await suite(f);
    assert.equal(f.sessions.length, 8, `${name}: no reruns`);
    assert.ok(
      out.comparisons.every((c) => c.verdict === "no-baseline"),
      name,
    );
    assert.equal(out.state, "failure", name);
    assert.match(out.rerunNote ?? "", /^No reruns: the per-fixture baseline record/, name);
  }
  // A fixture of the wrong kind in the record: the counts still add up for a swap.
  const swapped = withRecord({
    ...ALL_GOOD,
    "r01-b": ["clean", "clean"],
    "r02-c": ["found", "found"],
  });
  const f = fakeSuite({ baseline: swapped, answer: scripted((id) => idealAnswer(id)) });
  const out = await suite(f);
  assert.ok(out.comparisons.every((c) => c.verdict === "no-baseline"));
  assert.match(out.rerunNote ?? "", /wrong kind for r01-b/);
});

test("rerun: the parser keeps the record, and flags an invalid one without failing the file", () => {
  const ok = parseReviewBaseline(withRecord(ALL_GOOD));
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(ok.value.fixtures?.["r02-c"]?.opus, "clean");
  const old = parseReviewBaseline(GOOD);
  assert.ok(old.ok);
  if (old.ok) assert.equal(old.value.fixtures, undefined);
  const bad = parseReviewBaseline(withRecord(ALL_GOOD, (d) => (d.fixtures = { "r01-b": 1 })));
  assert.ok(bad.ok);
  if (bad.ok) assert.match(bad.value.fixturesProblem ?? "", /r01-b/);
  const mixed = parseReviewBaseline(
    withRecord(
      ALL_GOOD,
      (d) =>
        ((d.fixtures as Record<string, unknown>)["r01-b"] = { opus: "found", sonnet: "clean" }),
    ),
  );
  assert.ok(mixed.ok);
  if (mixed.ok) assert.match(mixed.value.fixturesProblem ?? "", /different kinds/);
});

test("rerun: a usage limit in a rerun ends the run with no result, and the trees are removed", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id) => idealAnswer(id)),
    usageLimitAtSession: 9,
  });
  await assert.rejects(suite(f), /usage limit during the review eval/);
  assert.equal(f.sessions.length, 9);
  assert.equal(f.removedTrees.length, 4);
});

test("rerun: the report shows the first result, the rerun and the counted one", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id, r, nth) =>
      id === "r01-b" && r === "opus" && nth === 2 ? "miss" : idealAnswer(id),
    ),
  });
  const text = renderReviewReport(await suite(f));
  assert.match(text, /\| Fixture \| Reviewer \| First run \| Rerun \| Counted \| Why \|/);
  assert.match(text, /\| r01-b \| opus \| found \| missed \| missed \|/);
  assert.match(text, /\| r01-b \| sonnet \| found \| - \| found \|/);
  assert.match(text, /1 session\(s\) were run again/);
});

test("rerun: the run records keep the titles of what was blocked, and mark a rerun", async () => {
  const f = fakeSuite({
    baseline: withRecord({ ...ALL_GOOD, "r01-b": ["missed", "found"] }),
    answer: scripted((id) => idealAnswer(id)),
  });
  await suite(f);
  assert.equal(f.logs.length, 9);
  assert.deepEqual(f.logs[0]?.blockingFindings, [
    { title: "t", file: "src/a.ts", line: 11, severity: "medium" },
  ]);
  assert.equal(f.logs[0]?.rerun, false);
  assert.equal(f.logs[8]?.rerun, true);
  assert.deepEqual(f.logs[2]?.blockingFindings, [], "a clean review has nothing to list");
  assert.ok(
    f.logs.every((r) => !("findings" in r)),
    "the review record's counts key is not used",
  );
});

test("blocking titles: only blocking findings, capped, no control characters", () => {
  const many = Array.from({ length: MAX_RECORDED_FINDINGS + 5 }, (_, i) =>
    finding({ title: `t${i}` }),
  );
  assert.equal(blockingTitles(review(...many)).length, MAX_RECORDED_FINDINGS);
  const [one] = blockingTitles(
    review(
      finding({ blocking: false, title: "quiet" }),
      finding({
        title: `a\u0007b\nc${"x".repeat(400)}`,
        file: "src/\u001b[31ma.ts",
        line: undefined,
      }),
    ),
  );
  assert.equal(one?.title.length, 150);
  assert.match(one?.title ?? "", /^a b c/);
  assert.equal(one?.file, "src/ [31ma.ts");
  assert.equal(one?.line, null);
  assert.deepEqual(blockingTitles(review(finding({ blocking: false }))), []);
  assert.deepEqual(blockingTitles(undefined), []);
});
