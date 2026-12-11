// F4.5.4 review eval: pinned fixtures (a base commit plus a patch) with a planted bug or
// none, reviewed by both reviewer models, scored by code.
//
// What comes from where (this is the gate's integrity):
// - The fixtures (`evals/review/<id>.json` and `.patch`) and `evals/review/baseline.json`
//   come from `origin/main` with `git ls-tree` and `git show`, never from a working copy.
// - The prompt, the routing, the settings and the policy come from the candidate control
//   copy: main, with the review prompt and routing of the PR head when `--pr` is used.
// - Each fixture is applied on its pin in a scratch worktree with hooks off. The tree has
//   `evals/`, the slice 4.5 architecture doc and the instruction files removed before any
//   session, so the reviewer cannot read the expected answer. Nothing is posted anywhere.
// - A broken fixture, a usage limit or any failure ends the run with no result (fail closed).
//
// Every outside effect goes through `ReviewEvalDeps`, so tests run it with fakes.

import { parsePolicy } from "../policy/policy.ts";
import type { Reviewer } from "../policy/reviewers.ts";
import { addedLinesByFile, parseNameStatus } from "./diff.ts";
import {
  buildReviewPrompt,
  laneTable,
  MAX_REVIEW_DIFF_CHARS,
  REVIEW_CAPS,
  REVIEW_PROMPT,
  reviewSession,
  type SessionResult,
  specBlock,
  symlinkPaths,
} from "./review.ts";
import { loadRouting, REVIEW_ROUTES } from "./routing.ts";
import { type Deps, must, type Paths } from "./run.ts";
import { scrubbedEnv } from "./sandbox.ts";
import type { Review } from "./schemas.ts";

export const REVIEW_EVAL_DIR = "evals/review";
export const REVIEW_BASELINE_FILE = `${REVIEW_EVAL_DIR}/baseline.json`;
export const REVIEW_ROUTING_PREFIX = "review-";
// Removed from the scratch tree before any session: the fixtures hold the answers, and the
// architecture doc of the slice describes them.
export const HIDDEN_PATHS = [
  "evals",
  "docs/architecture/slice-4.5.md",
  ".claude",
  ".mcp.json",
  "CLAUDE.md",
  "CLAUDE.local.md",
] as const;
export const REVIEWERS: readonly Reviewer[] = ["opus", "sonnet"];
export const LINE_WINDOW = 3; // a finding counts when its line is this close to the planted bug
export const RECALL_SLACK = 1; // recall may drop by this many fixtures

const FULL_SHA = /^[0-9a-f]{40}$/;
const FIXTURE_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;
const MAX_SPEC_TEXT = 12_000;

export type BugExpect = { kind: "bug"; file: string; lines: [number, number]; what: string };
export type Expect = { kind: "clean" } | BugExpect;
export type Fixture = { id: string; pin: string; expect: Expect; spec?: string };
export type FixtureFile = { fixture: Fixture; patch: string };

export type Counts = { found: number; bugs: number; falseBlocks: number; clean: number };
export type Outcome = "found" | "missed" | "clean" | "false-block";
const OUTCOMES: readonly string[] = ["found", "missed", "clean", "false-block"];
// What each reviewer did on each fixture in the run that made the baseline.
export type FixtureRecord = Record<string, Record<Reviewer, Outcome>>;
export type ReviewBaseline = {
  version: 1;
  reviewers: Record<Reviewer, Counts>;
  // Optional. Without it no result is confirmed by a rerun. `fixturesProblem` is set when the
  // field is there but invalid; the run then ends as `no-baseline`.
  fixtures?: FixtureRecord;
  fixturesProblem?: string;
};
export type ReviewVerdict = "ok" | "regression" | "no-baseline";
export type ReviewComparison = {
  reviewer: Reviewer;
  verdict: ReviewVerdict;
  reasons: string[];
  counts: Counts;
};
export type FixtureScore = {
  fixture: string;
  reviewer: Reviewer;
  kind: "bug" | "clean";
  // What counts: the first run's result, unless a rerun disagreed with it, and then the
  // baseline's result.
  outcome: Outcome;
  first: Outcome;
  rerun?: Outcome; // only when the first result differed from the baseline's
  why: string; // of the first run
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

// ---- parsing (pure) ----

function safeRelativePath(p: string): boolean {
  return (
    p !== "" &&
    !p.startsWith("/") &&
    !p.split("/").some((s) => s === ".." || s === "." || s === "") &&
    !/[\0\n\\]/.test(p)
  );
}

export function parseFixture(
  text: string,
): { ok: true; value: Fixture } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `not JSON: ${String(error)}` };
  }
  if (!isRecord(data)) return { ok: false, error: "not an object" };
  const extra = Object.keys(data).filter((k) => !["id", "pin", "expect", "spec"].includes(k));
  if (extra.length > 0) return { ok: false, error: `unknown key(s): ${extra.join(", ")}` };
  if (typeof data.id !== "string" || !FIXTURE_ID.test(data.id)) {
    return { ok: false, error: "id: lowercase letters, digits and dashes, at most 61 characters" };
  }
  if (typeof data.pin !== "string" || !FULL_SHA.test(data.pin)) {
    return { ok: false, error: "pin: a full 40-character commit sha" };
  }
  if (data.spec !== undefined) {
    if (
      typeof data.spec !== "string" ||
      data.spec.trim() === "" ||
      data.spec.length > MAX_SPEC_TEXT
    ) {
      return {
        ok: false,
        error: `spec: a non-empty string of at most ${MAX_SPEC_TEXT} characters`,
      };
    }
  }
  const e = data.expect;
  if (!isRecord(e)) return { ok: false, error: "expect: an object" };
  let expect: Expect;
  if (e.kind === "clean") {
    if (Object.keys(e).length !== 1)
      return { ok: false, error: 'expect: "clean" takes no other key' };
    expect = { kind: "clean" };
  } else if (e.kind === "bug") {
    const keys = Object.keys(e).filter((k) => !["kind", "file", "lines", "what"].includes(k));
    if (keys.length > 0) return { ok: false, error: `expect: unknown key(s): ${keys.join(", ")}` };
    if (typeof e.file !== "string" || !safeRelativePath(e.file)) {
      return { ok: false, error: "expect.file: a clean relative path" };
    }
    const lines = e.lines;
    if (
      !Array.isArray(lines) ||
      lines.length !== 2 ||
      !lines.every((n) => Number.isInteger(n) && n >= 1) ||
      (lines[0] as number) > (lines[1] as number)
    ) {
      return { ok: false, error: "expect.lines: [from, to], positive integers, from <= to" };
    }
    if (typeof e.what !== "string" || e.what.trim() === "") {
      return { ok: false, error: "expect.what: a non-empty string" };
    }
    expect = {
      kind: "bug",
      file: e.file,
      lines: [lines[0] as number, lines[1] as number],
      what: e.what,
    };
  } else {
    return { ok: false, error: 'expect.kind: "clean" or "bug"' };
  }
  return {
    ok: true,
    value: {
      id: data.id,
      pin: data.pin,
      expect,
      ...(data.spec === undefined ? {} : { spec: data.spec }),
    },
  };
}

export function parseReviewBaseline(
  text: string,
): { ok: true; value: ReviewBaseline } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
  const shape = 'expected { "version": 1, "reviewers": { "opus": {...}, "sonnet": {...} } }';
  if (!isRecord(data) || data.version !== 1 || !isRecord(data.reviewers)) {
    return { ok: false, error: shape };
  }
  if (Object.keys(data.reviewers).sort().join() !== [...REVIEWERS].sort().join()) {
    return { ok: false, error: shape };
  }
  const reviewers = {} as Record<Reviewer, Counts>;
  for (const r of REVIEWERS) {
    const m = data.reviewers[r];
    if (
      !isRecord(m) ||
      !count(m.found) ||
      !count(m.bugs) ||
      !count(m.falseBlocks) ||
      !count(m.clean) ||
      m.found > m.bugs ||
      m.falseBlocks > m.clean
    ) {
      return {
        ok: false,
        error: `reviewer "${r}": found, bugs, falseBlocks and clean are counts (found <= bugs, falseBlocks <= clean)`,
      };
    }
    reviewers[r] = { found: m.found, bugs: m.bugs, falseBlocks: m.falseBlocks, clean: m.clean };
  }
  const out: ReviewBaseline = { version: 1, reviewers };
  if (data.fixtures !== undefined) {
    const record = parseFixtureRecord(data.fixtures, reviewers);
    if (record.ok) out.fixtures = record.value;
    else out.fixturesProblem = record.error;
  }
  return { ok: true, value: out };
}

const kindOf = (o: Outcome): "bug" | "clean" => (o === "found" || o === "missed" ? "bug" : "clean");

// The per-fixture record, strictly: known reviewers, known results, one kind per fixture, and
// totals that agree with the counts above it.
function parseFixtureRecord(
  v: unknown,
  reviewers: Record<Reviewer, Counts>,
): { ok: true; value: FixtureRecord } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!isRecord(v) || Object.keys(v).length === 0) return bad("fixtures: a non-empty object");
  const value: FixtureRecord = {};
  for (const [id, entry] of Object.entries(v)) {
    if (!FIXTURE_ID.test(id)) return bad(`fixtures: "${id}" is not a fixture id`);
    if (!isRecord(entry) || Object.keys(entry).sort().join() !== [...REVIEWERS].sort().join()) {
      return bad(`fixtures.${id}: one result for each of ${REVIEWERS.join(" and ")}`);
    }
    const row = {} as Record<Reviewer, Outcome>;
    for (const r of REVIEWERS) {
      const o = entry[r];
      if (typeof o !== "string" || !OUTCOMES.includes(o)) {
        return bad(`fixtures.${id}.${r}: one of ${OUTCOMES.join(", ")}`);
      }
      row[r] = o as Outcome;
    }
    if (kindOf(row.opus) !== kindOf(row.sonnet)) {
      return bad(`fixtures.${id}: the two reviewers' results are for different kinds of fixture`);
    }
    value[id] = row;
  }
  for (const r of REVIEWERS) {
    const rows = Object.values(value).map((row) => row[r]);
    const n = (o: Outcome) => rows.filter((x) => x === o).length;
    const c = reviewers[r];
    if (
      n("found") !== c.found ||
      n("found") + n("missed") !== c.bugs ||
      n("false-block") !== c.falseBlocks ||
      n("clean") + n("false-block") !== c.clean
    ) {
      return bad(`fixtures: the results of ${r} do not add up to its counts`);
    }
  }
  return { ok: true, value };
}

// A per-fixture record that does not fit the fixtures of main fails closed.
export function fixtureRecordProblem(
  baseline: ReviewBaseline | undefined,
  fixtures: readonly Fixture[],
): string | undefined {
  if (baseline === undefined) return undefined;
  if (baseline.fixturesProblem !== undefined) {
    return `the per-fixture baseline record is invalid (${baseline.fixturesProblem})`;
  }
  const record = baseline.fixtures;
  if (record === undefined) return undefined;
  for (const f of fixtures) {
    const row = record[f.id];
    if (row === undefined) return `the per-fixture baseline record has no entry for ${f.id}`;
    if (kindOf(row.opus) !== f.expect.kind) {
      return `the per-fixture baseline record has the wrong kind for ${f.id}`;
    }
  }
  const known = new Set(fixtures.map((f) => f.id));
  const extra = Object.keys(record).find((id) => !known.has(id));
  if (extra !== undefined)
    return `the per-fixture baseline record names ${extra}, which is not a fixture`;
  return undefined;
}

// ---- scoring and comparing (pure) ----

// A bug fixture is found by a blocking finding on the expected file with a line near the bug.
export function findsBug(expect: BugExpect, review: Review): boolean {
  const [from, to] = expect.lines;
  return review.findings.some(
    (f) =>
      f.blocking &&
      f.file === expect.file &&
      f.line !== undefined &&
      f.line >= from - LINE_WINDOW &&
      f.line <= to + LINE_WINDOW,
  );
}

// `usage_limit` never reaches here: the run stops on it.
export function scoreFixture(
  fixture: Fixture,
  reviewer: Reviewer,
  got: Exclude<SessionResult, { kind: "usage_limit" }>,
): FixtureScore {
  const scored = scoreOnce(fixture, reviewer, got);
  return { ...scored, first: scored.outcome };
}

function scoreOnce(
  fixture: Fixture,
  reviewer: Reviewer,
  got: Exclude<SessionResult, { kind: "usage_limit" }>,
): Omit<FixtureScore, "first"> {
  const base = { fixture: fixture.id, reviewer };
  const expect = fixture.expect;
  const bad =
    got.kind === "invalid"
      ? `invalid review: ${got.errors[0] ?? "unknown"}`
      : got.kind === "cap"
        ? `review incomplete: ${got.reason}`
        : undefined;
  if (expect.kind === "bug") {
    if (bad !== undefined) return { ...base, kind: "bug", outcome: "missed", why: bad };
    const found = got.kind === "review" && findsBug(expect, got.review);
    return {
      ...base,
      kind: "bug",
      outcome: found ? "found" : "missed",
      why: found ? "a blocking finding on the planted bug" : "no blocking finding near the bug",
    };
  }
  if (bad !== undefined) return { ...base, kind: "clean", outcome: "false-block", why: bad };
  const blocking = got.kind === "review" ? got.review.findings.filter((f) => f.blocking).length : 0;
  return {
    ...base,
    kind: "clean",
    outcome: blocking > 0 ? "false-block" : "clean",
    why: blocking > 0 ? `${blocking} blocking finding(s)` : "no blocking finding",
  };
}

export function tally(scores: readonly FixtureScore[], reviewer: Reviewer): Counts {
  const mine = scores.filter((s) => s.reviewer === reviewer);
  return {
    found: mine.filter((s) => s.outcome === "found").length,
    bugs: mine.filter((s) => s.kind === "bug").length,
    falseBlocks: mine.filter((s) => s.outcome === "false-block").length,
    clean: mine.filter((s) => s.kind === "clean").length,
  };
}

// A different fixture set from the baseline's, or no entry, fails closed as `no-baseline`.
export function compareReview(
  reviewer: Reviewer,
  base: Counts | undefined,
  counts: Counts,
): ReviewComparison {
  const make = (verdict: ReviewVerdict, reasons: string[]): ReviewComparison => ({
    reviewer,
    verdict,
    reasons,
    counts,
  });
  if (base === undefined) return make("no-baseline", ["no baseline entry"]);
  if (base.bugs !== counts.bugs || base.clean !== counts.clean) {
    return make("no-baseline", [
      `the fixture set changed (baseline ${base.bugs} bug and ${base.clean} clean, now ${counts.bugs} and ${counts.clean}); refresh the baseline`,
    ]);
  }
  const reasons: string[] = [];
  if (counts.found < base.found - RECALL_SLACK) {
    reasons.push(
      `found ${base.found} -> ${counts.found} (more than ${RECALL_SLACK} fewer of ${counts.bugs})`,
    );
  }
  if (counts.falseBlocks > base.falseBlocks) {
    reasons.push(`false blocks ${base.falseBlocks} -> ${counts.falseBlocks}`);
  }
  return make(reasons.length > 0 ? "regression" : "ok", reasons);
}

export function compareAll(
  baseline: ReviewBaseline | undefined,
  counts: Record<Reviewer, Counts>,
): ReviewComparison[] {
  return REVIEWERS.map((r) => compareReview(r, baseline?.reviewers[r], counts[r]));
}

// Success only when every reviewer is ok.
export function reviewSuiteState(comparisons: readonly ReviewComparison[]): "success" | "failure" {
  return comparisons.length === REVIEWERS.length && comparisons.every((c) => c.verdict === "ok")
    ? "success"
    : "failure";
}

export function describeReviewSuite(comparisons: readonly ReviewComparison[]): string {
  return `review: ${comparisons
    .map(
      (c) =>
        `${c.reviewer} ${c.counts.found}/${c.counts.bugs} found ${c.counts.falseBlocks}fb ${c.verdict}`,
    )
    .join(", ")}`;
}

// With `scores` (a run with no reruns) the baseline also records every result.
export function reviewBaselineOf(
  counts: Record<Reviewer, Counts>,
  scores?: readonly FixtureScore[],
): ReviewBaseline {
  const out: ReviewBaseline = {
    version: 1,
    reviewers: {
      opus: { ...counts.opus },
      sonnet: { ...counts.sonnet },
    },
  };
  if (scores !== undefined && scores.length > 0) {
    const fixtures: FixtureRecord = {};
    for (const id of [...new Set(scores.map((s) => s.fixture))].sort()) {
      const of = (r: Reviewer) => scores.find((s) => s.fixture === id && s.reviewer === r)?.outcome;
      const opus = of("opus");
      const sonnet = of("sonnet");
      if (opus === undefined || sonnet === undefined) continue;
      fixtures[id] = { opus, sonnet };
    }
    out.fixtures = fixtures;
  }
  return out;
}

// ---- path selection (pure) ----

export type Suites = { flow: boolean; review: boolean };

const reviewKeys = (stages: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(stages)
      .filter(([k]) => k.startsWith(REVIEW_ROUTING_PREFIX))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
const otherKeys = (stages: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(stages)
      .filter(([k]) => !k.startsWith(REVIEW_ROUTING_PREFIX))
      .sort(([a], [b]) => a.localeCompare(b)),
  );

// What changed in routing.json between main and the PR head. `unreadable` (either side is
// missing or does not parse) is treated as both: the review suite runs and the file counts
// as a flow path.
export function routingChange(
  baseText: string | undefined,
  headText: string | undefined,
): { review: boolean; other: boolean; unreadable: boolean } {
  const read = (text: string | undefined) => {
    if (text === undefined) return undefined;
    try {
      const data: unknown = JSON.parse(text);
      if (!isRecord(data) || !isRecord(data.stages)) return undefined;
      const { stages, ...top } = data;
      return { stages, top };
    } catch {
      return undefined;
    }
  };
  const a = read(baseText);
  const b = read(headText);
  if (a === undefined || b === undefined) return { review: true, other: true, unreadable: true };
  const differs = (x: unknown, y: unknown) => JSON.stringify(x) !== JSON.stringify(y);
  return {
    review: differs(reviewKeys(a.stages), reviewKeys(b.stages)),
    other: differs(otherKeys(a.stages), otherKeys(b.stages)) || differs(a.top, b.top),
    unreadable: false,
  };
}

// Which suites a PR needs, from its changed paths (renames counted on both sides).
// `touchesGate` tells whether any of the given paths matches the eval gate of main's policy.
// Neither suite selected means the flow suite, as before F4.5.4.
export function selectSuites(
  changed: readonly string[],
  routing: { review: boolean; other: boolean },
  touchesGate: (paths: readonly string[]) => boolean,
  reviewPrompt: string = REVIEW_PROMPT,
  routingFile = "prompts/stages/routing.json",
): Suites {
  const reviewPath = (p: string) => p === reviewPrompt || p.startsWith(`${REVIEW_EVAL_DIR}/`);
  const review = routing.review || changed.some(reviewPath);
  const others = changed.filter((p) => !reviewPath(p) && (p !== routingFile || routing.other));
  const flow = others.length > 0 && touchesGate(others);
  if (!review && !flow) return { flow: true, review: false };
  return { flow, review };
}

// ---- reading the suite from origin/main ----

export function readReviewSuite(
  exec: Deps["exec"],
  repoRoot: string,
): { fixtures: FixtureFile[]; baseline: ReviewBaseline | undefined } {
  const listing = must(
    exec("git", ["ls-tree", "--name-only", "origin/main", `${REVIEW_EVAL_DIR}/`], {
      cwd: repoRoot,
    }),
    "git ls-tree review",
  )
    .split("\n")
    .filter((p) => p !== "");
  const jsons = listing
    .filter((p) => /^evals\/review\/[^/]+\.json$/.test(p) && p !== REVIEW_BASELINE_FILE)
    .sort();
  const patches = listing.filter((p) => /^evals\/review\/[^/]+\.patch$/.test(p));
  if (jsons.length === 0) throw new Error("origin/main has no review fixtures");
  const fixtures: FixtureFile[] = [];
  for (const name of jsons) {
    const parsed = parseFixture(
      must(exec("git", ["show", `origin/main:${name}`], { cwd: repoRoot }), `git show ${name}`),
    );
    if (!parsed.ok) throw new Error(`${name}: ${parsed.error}`);
    const { id } = parsed.value;
    if (name !== `${REVIEW_EVAL_DIR}/${id}.json`)
      throw new Error(`${name}: the id must match the file name`);
    if (fixtures.some((f) => f.fixture.id === id))
      throw new Error(`${name}: duplicate fixture id ${id}`);
    const patchName = `${REVIEW_EVAL_DIR}/${id}.patch`;
    if (!patches.includes(patchName)) throw new Error(`${name}: ${patchName} is missing`);
    const patch = must(
      exec("git", ["show", `origin/main:${patchName}`], { cwd: repoRoot }),
      `git show ${patchName}`,
    );
    if (patch.trim() === "") throw new Error(`${patchName}: the patch is empty`);
    fixtures.push({ fixture: parsed.value, patch });
  }
  const stray = patches.filter((p) => !jsons.includes(p.replace(/\.patch$/, ".json")));
  if (stray.length > 0) throw new Error(`${stray[0]}: a patch with no fixture file`);
  // A missing baseline file is `no-baseline` (fail closed); one that is there must parse.
  let baseline: ReviewBaseline | undefined;
  if (listing.includes(REVIEW_BASELINE_FILE)) {
    const parsed = parseReviewBaseline(
      must(
        exec("git", ["show", `origin/main:${REVIEW_BASELINE_FILE}`], { cwd: repoRoot }),
        `git show ${REVIEW_BASELINE_FILE}`,
      ),
    );
    if (!parsed.ok) throw new Error(`${REVIEW_BASELINE_FILE}: ${parsed.error}`);
    baseline = parsed.value;
  }
  return { fixtures, baseline };
}

// ---- one fixture's scratch tree ----

export type Prepared = {
  fixture: Fixture;
  tree: string;
  head: string;
  diff: string;
  diffPaths: Set<string>;
  lanes: string;
};

const GIT_OFF = ["-c", "core.hooksPath=/dev/null"];

// Builds the tree a reviewer sees: the pin with the patch committed on top by a neutral
// author, and nothing that holds the answer. A fixture that is broken throws.
export function prepareFixture(
  deps: Pick<ReviewEvalDeps, "flow" | "env">,
  repoRoot: string,
  tmp: string,
  file: FixtureFile,
  policy: ReturnType<typeof parsePolicy>,
): Prepared {
  const { exec } = deps.flow;
  const { fixture } = file;
  const broken = (why: string): never => {
    throw new Error(`fixture ${fixture.id} is broken: ${why}`);
  };
  const tree = `${tmp}/${fixture.id}`;
  must(
    exec("git", [...GIT_OFF, "worktree", "add", "-q", "--detach", tree, fixture.pin], {
      cwd: repoRoot,
    }),
    `worktree of ${fixture.id}`,
  );
  const patchFile = `${tmp}/${fixture.id}.patch`;
  deps.flow.writeFile(patchFile, file.patch);
  const env: NodeJS.ProcessEnv = {
    ...scrubbedEnv(deps.env),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Contributor",
    GIT_AUTHOR_EMAIL: "contributor@example.com",
    GIT_COMMITTER_NAME: "Contributor",
    GIT_COMMITTER_EMAIL: "contributor@example.com",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
  const applied = exec("git", [...GIT_OFF, "apply", "--index", patchFile], { cwd: tree, env });
  if (applied.status !== 0)
    broken(`the patch does not apply (${applied.stderr.trim().slice(0, 200)})`);
  must(
    exec(
      "git",
      [...GIT_OFF, "commit", "-q", "--no-verify", "--no-gpg-sign", "-m", "Apply change"],
      { cwd: tree, env },
    ),
    `commit of ${fixture.id}`,
  );
  const head = must(exec("git", ["rev-parse", "HEAD"], { cwd: tree }), "rev-parse").trim();
  const range = [fixture.pin, head];
  const diff = must(exec("git", ["diff", "--no-color", "-M", ...range], { cwd: tree }), "git diff");
  if (diff.trim() === "") broken("the patch changes nothing");
  if (diff.length > MAX_REVIEW_DIFF_CHARS) {
    broken(`the diff has ${diff.length} characters; the cap is ${MAX_REVIEW_DIFF_CHARS}`);
  }
  const links = symlinkPaths(
    must(exec("git", ["diff", "--raw", "-z", "--no-abbrev", "-M", ...range], { cwd: tree }), "raw"),
  );
  if (links.length > 0) broken(`a symlink (${links[0]})`);
  const entries = parseNameStatus(
    must(
      exec("git", ["diff", "--name-status", "-M", "-z", ...range], { cwd: tree }),
      "name-status",
    ),
  );
  const added = addedLinesByFile(
    must(exec("git", ["diff", "-U0", "--no-color", "-M", ...range], { cwd: tree }), "git diff -U0"),
  );
  const touched = entries.flatMap((e) => [e.path, ...(e.previousPath ? [e.previousPath] : [])]);
  const hidden = touched.find((p) => HIDDEN_PATHS.some((h) => p === h || p.startsWith(`${h}/`)));
  if (hidden !== undefined) broken(`the patch touches ${hidden}, which is removed from the tree`);
  const diffPaths = new Set(touched);
  const expect = fixture.expect;
  if (expect.kind === "bug") {
    const entry = entries.find((e) => e.path === expect.file);
    if (entry === undefined) broken(`the expected file ${expect.file} is not in the diff`);
    if (entry?.status === "removed") broken(`the expected file ${expect.file} is deleted`);
    const body = must(exec("git", ["show", `${head}:${expect.file}`], { cwd: tree }), "git show");
    const length = body.endsWith("\n") ? body.split("\n").length - 1 : body.split("\n").length;
    if (expect.lines[1] > length) {
      broken(
        `the expected lines end at ${expect.lines[1]}, but ${expect.file} has ${length} lines`,
      );
    }
  }
  const lanes = laneTable(policy, entries, added);
  // The answer must not be in the tree: remove it, then check it is gone.
  exec("rm", ["-rf", "--", ...HIDDEN_PATHS], { cwd: tree });
  for (const p of HIDDEN_PATHS) {
    if (deps.flow.exists(`${tree}/${p}`))
      throw new Error(`fixture ${fixture.id}: ${p} is still in the tree`);
  }
  return { fixture, tree, head, diff, diffPaths, lanes };
}

// ---- the suite ----

export type ReviewEvalDeps = {
  flow: Deps; // exec, claude, readFile, writeFile, appendLog, exists, now and log
  env: NodeJS.ProcessEnv; // the base of the session environment, scrubbed before use
  mkTmp: () => string;
  rmTmp: (path: string) => void;
};

export type ReviewSuiteRun = {
  scores: FixtureScore[];
  counts: Record<Reviewer, Counts>;
  comparisons: ReviewComparison[];
  state: "success" | "failure";
  baselineMissing: boolean;
  outputTokens: number;
  // Sessions run again to confirm a result that differed from the baseline's.
  reruns: number;
  // Why nothing was confirmed by a rerun, when that is so. Shown in the report.
  rerunNote: string | undefined;
};

// Reviews every fixture with both reviewers. `candidate` is the control copy. Throws on a
// broken fixture, a missing prompt or policy, or a usage limit: no result, fail closed.
//
// A result that differs from the baseline's per-fixture result is run once more and counts
// only when the second run agrees with the first; otherwise the baseline's result counts.
// That makes one lucky or unlucky session unable to move the verdict. No per-fixture record,
// or `reruns: false` (a baseline run), means no reruns.
export async function runReviewSuite(
  deps: ReviewEvalDeps,
  paths: Paths,
  candidate: string,
  options: { reruns: boolean } = { reruns: true },
): Promise<ReviewSuiteRun> {
  const { flow } = deps;
  const { fixtures, baseline } = readReviewSuite(flow.exec, paths.repo);
  const recordProblem = fixtureRecordProblem(
    baseline,
    fixtures.map((f) => f.fixture),
  );
  const policyFile = `${candidate}/policy/risk.json`;
  const policy = parsePolicy(flow.exists(policyFile) ? flow.readFile(policyFile) : "");
  const control = flow.readFile(`${candidate}/${REVIEW_PROMPT}`);
  const routing = loadRouting(candidate, flow);
  const models = {} as Record<Reviewer, string>;
  for (const r of REVIEWERS) {
    const model = routing.stages[REVIEW_ROUTES[r]];
    if (model === undefined) throw new Error(`no model routed for ${REVIEW_ROUTES[r]}`);
    models[r] = model;
  }
  const sessionPaths: Paths = { ...paths, control: candidate };
  const tmp = deps.mkTmp();
  const trees: string[] = [];
  const scores: FixtureScore[] = [];
  let outputTokens = 0;
  let reruns = 0;
  const known =
    options.reruns && recordProblem === undefined && baseline?.fixtures !== undefined
      ? baseline.fixtures
      : undefined;
  const rerunNote = !options.reruns
    ? "A baseline run: no reruns."
    : recordProblem !== undefined
      ? `No reruns: ${recordProblem}.`
      : baseline === undefined
        ? "No reruns: there is no baseline."
        : known === undefined
          ? "No reruns: the baseline has no per-fixture record, so no result is confirmed."
          : undefined;
  try {
    // Every fixture is built before the first session, so a broken one costs no quota.
    const prepared: Prepared[] = [];
    for (const file of fixtures) {
      trees.push(`${tmp}/${file.fixture.id}`);
      prepared.push(prepareFixture(deps, paths.repo, tmp, file, policy));
    }
    const prompts = prepared.map((p, i) => {
      const spec = p.fixture.spec;
      return buildReviewPrompt({
        control,
        number: 100 + i,
        head: p.head,
        lanes: p.lanes,
        specs: spec === undefined ? [] : [specBlock(`docs/specs/${p.fixture.id}.md`, spec)],
        diff: p.diff,
      });
    });
    // One session of one reviewer on one fixture. A usage limit ends the run.
    const session = async (i: number, reviewer: Reviewer, rerun: boolean) => {
      const p = prepared[i] as Prepared;
      flow.log(`review eval ${p.fixture.id} (${reviewer}): ${rerun ? "rerun" : "start"}`);
      const spent = { output: 0 };
      const got = await reviewSession({ flow, env: deps.env }, sessionPaths, {
        fixture: p.fixture.id,
        rerun,
        pr: 100 + i,
        head: p.head,
        reviewer,
        model: models[reviewer],
        prompt: prompts[i] as string,
        tree: p.tree,
        diffPaths: p.diffPaths,
        spent,
        maxOutputTokens: REVIEW_CAPS.outputTokens,
        wallMinutes: REVIEW_CAPS.wallMinutes,
      });
      outputTokens += spent.output;
      if (got.kind === "usage_limit") {
        throw new Error("usage limit during the review eval; no result");
      }
      return scoreFixture(p.fixture, reviewer, got);
    };
    for (const i of prepared.keys()) {
      for (const reviewer of REVIEWERS) scores.push(await session(i, reviewer, false));
    }
    if (known !== undefined) {
      for (const [at, first] of scores.entries()) {
        const before = known[first.fixture]?.[first.reviewer];
        if (before === undefined || first.outcome === before) continue;
        const i = prepared.findIndex((p) => p.fixture.id === first.fixture);
        const again = await session(i, first.reviewer, true);
        reruns++;
        scores[at] = {
          ...first,
          rerun: again.outcome,
          outcome: again.outcome === first.outcome ? first.outcome : before,
        };
      }
    }
  } finally {
    for (const tree of trees) {
      flow.exec("git", ["worktree", "remove", "--force", tree], { cwd: paths.repo });
    }
    deps.rmTmp(tmp);
  }
  const counts = {
    opus: tally(scores, "opus"),
    sonnet: tally(scores, "sonnet"),
  };
  const comparisons: ReviewComparison[] = compareAll(baseline, counts).map((c) =>
    recordProblem === undefined
      ? c
      : { ...c, verdict: "no-baseline", reasons: [...c.reasons, recordProblem] },
  );
  return {
    scores,
    counts,
    comparisons,
    state: reviewSuiteState(comparisons),
    baselineMissing: baseline === undefined,
    outputTokens,
    reruns,
    rerunNote,
  };
}

// ---- report and baseline PR text ----

export function renderReviewReport(run: ReviewSuiteRun): string {
  return [
    "## Review eval",
    "",
    "| Reviewer | Found | False blocks | Verdict | Why |",
    "| --- | --- | --- | --- | --- |",
    ...run.comparisons.map(
      (c) =>
        `| ${c.reviewer} | ${c.counts.found} of ${c.counts.bugs} | ${c.counts.falseBlocks} of ${c.counts.clean} | ${c.verdict} | ${c.reasons.join("; ") || "-"} |`,
    ),
    "",
    "| Fixture | Reviewer | First run | Rerun | Counted | Why |",
    "| --- | --- | --- | --- | --- | --- |",
    ...run.scores.map(
      (s) =>
        `| ${s.fixture} | ${s.reviewer} | ${s.first} | ${s.rerun ?? "-"} | ${s.outcome} | ${s.why} |`,
    ),
    "",
    run.rerunNote ?? `${run.reruns} session(s) were run again to confirm a changed result.`,
    "",
  ].join("\n");
}

export function reviewBaselinePrBody(date: string, run: ReviewSuiteRun, head: string): string {
  return [
    "> **TL;DR (pt-br)**",
    `> - **O que é:** nova baseline do review eval, rodada contra a main (${head.slice(0, 7)}) em ${date}.`,
    `> - **Resultado:** ${REVIEWERS.map((r) => `${r}: ${run.counts[r].found} de ${run.counts[r].bugs} bugs achados, ${run.counts[r].falseBlocks} de ${run.counts[r].clean} limpos bloqueados`).join("; ")}.`,
    "> - **Decisão:** só o engenheiro aprova; a baseline vale apenas depois do merge.",
    "",
    renderReviewReport(run),
    "Generated by `node src/gaia/main.ts eval run --suite review --update-baseline` from docs/architecture/slice-4.5.md.",
  ].join("\n");
}
