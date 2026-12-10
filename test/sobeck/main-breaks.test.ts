import assert from "node:assert/strict";
import { test } from "node:test";
import { incidentsFromDemotion } from "../../src/report/facts.ts";
import { computeDemotions, type DemotionFacts } from "../../src/sobeck/demotion.ts";
import { readDemotions } from "../../src/sobeck/demotion-read.ts";
import { GithubError } from "../../src/sobeck/github.ts";
import { BOT, demotionRoutes, fakeClient, WINDOW_START } from "./helpers.ts";

const REPO = "o/r";
const AFTER = "2026-02-01T00:00:00Z";
const sha = (c: string) => c.repeat(40);
const since = `GET /repos/${REPO}/commits?sha=main&since=${encodeURIComponent(WINDOW_START)}`;
const gateOf = (s: string) => `GET /repos/${REPO}/commits/${s}/check-runs?check_name=sobeck`;
const pullsOf = (s: string) => `GET /repos/${REPO}/commits/${s}/pulls`;
const runsPath = (page = 1) =>
  `GET /repos/${REPO}/actions/workflows/checks.yml/runs?branch=main&event=push&created=>=2025-12-31&per_page=100&page=${page}`;

let nextId = 1;
const run = (head: string, status: string, conclusion: string | null, over = {}) => ({
  id: nextId++,
  head_sha: head,
  status,
  conclusion,
  created_at: AFTER,
  run_attempt: 1,
  ...over,
});
const done = (head: string, conclusion: string, over = {}) =>
  run(head, "completed", conclusion, over);
const runs = (...list: unknown[]) => ({
  [runsPath()]: { total_count: list.length, workflow_runs: list },
});
const listed = (s: string, parent: string | undefined, author = BOT) => ({
  sha: s,
  parents: parent ? [{ sha: parent }] : [],
  author: { login: author },
  commit: { message: "x", committer: { date: AFTER } },
});
const pull = (n: number, user = BOT, headSha = sha("9")) => [
  { number: n, merged_at: AFTER, user: { login: user }, head: { sha: headSha } },
];
const verdict = (head: string, title: string) => ({
  [gateOf(head)]: {
    check_runs: [
      { id: 1, external_id: "sobeck-gate", app: { slug: "github-actions" }, output: { title } },
    ],
  },
});

const C1 = sha("1");
const P1 = sha("2");
// A bot commit that failed after a passing parent, merged from PR 7 (green).
const breaking = (over: Record<string, unknown> = {}) => ({
  [since]: [listed(C1, P1)],
  ...runs(done(C1, "failure"), done(P1, "success")),
  [pullsOf(C1)]: pull(7),
  ...verdict(sha("9"), "green: cleared"),
  ...over,
});

async function read(extra: Record<string, unknown>) {
  const { client } = fakeClient({ ...demotionRoutes(REPO), ...extra });
  return readDemotions(client, REPO, "main", ["renonreis"]);
}
const none = { ok: true, green: 0, yellow: 0, reasons: [] };

test("main break: a failing commit after a passing parent, from a bot PR, counts in its lane", async () => {
  const r = await read(breaking());
  assert.deepEqual(r, {
    ok: true,
    green: 1,
    yellow: 0,
    reasons: ["green demoted by 1 (main-break #7 (green))"],
  });
  const yellow = await read(breaking(verdict(sha("9"), "yellow: held")));
  assert.ok(yellow.ok);
  assert.equal(yellow.yellow, 1);
  const red = await read(breaking(verdict(sha("9"), "red: held")));
  assert.deepEqual(red, none, "red has no level to lose");
});

test("main break: a failing commit after a failing parent does not count", async () => {
  assert.deepEqual(await read(breaking(runs(done(C1, "failure"), done(P1, "failure")))), none);
});

test("main break: a passing commit, and a non-failure conclusion, do not count", async () => {
  assert.deepEqual(await read(breaking(runs(done(C1, "success"), done(P1, "success")))), none);
  assert.deepEqual(await read(breaking(runs(done(C1, "cancelled"), done(P1, "success")))), none);
});

test("main break: a PR by anyone but the bot does not count", async () => {
  const r = await read(breaking({ [pullsOf(C1)]: pull(7, "renonreis") }));
  assert.deepEqual(r, none);
  const direct = await read(
    breaking({ [pullsOf(C1)]: [], [since]: [listed(C1, P1, "renonreis")] }),
  );
  assert.deepEqual(direct, none, "a human commit with no PR is skipped");
});

test("main break: a missing or in-progress run is skipped", async () => {
  const ok = done(P1, "success");
  assert.deepEqual(await read(breaking(runs(ok))), none);
  assert.deepEqual(await read(breaking(runs(ok, run(C1, "in_progress", null)))), none);
  assert.deepEqual(await read(breaking(runs(ok, run(C1, "queued", null)))), none);
  // A run of another commit says nothing about this one.
  assert.deepEqual(await read(breaking(runs(ok, done(sha("5"), "failure")))), none);
});

test("main break: the newest run of a SHA decides, by created_at then run_attempt", async () => {
  const ok = done(P1, "success");
  const old = "2026-01-30T00:00:00Z";
  // Failed first, passed on a later run: main is not broken.
  const fixed = runs(ok, done(C1, "failure", { created_at: old }), done(C1, "success"));
  assert.deepEqual(await read(breaking(fixed)), none);
  // Listed in the other order, the result is the same.
  assert.deepEqual(
    await read(breaking(runs(done(C1, "success"), done(C1, "failure", { created_at: old }), ok))),
    none,
  );
  // Same created_at: the higher attempt wins, whatever the list order.
  const retry = runs(ok, done(C1, "success", { run_attempt: 2 }), done(C1, "failure"));
  assert.deepEqual(await read(breaking(retry)), none);
  const worse = runs(ok, done(C1, "failure", { run_attempt: 2 }), done(C1, "success"));
  assert.equal((await read(breaking(worse))).ok && (await read(breaking(worse))).reasons.length, 1);
  // A newer run still going hides the older failure: no verdict yet.
  const rerun = runs(ok, done(C1, "failure", { created_at: old }), run(C1, "in_progress", null));
  assert.deepEqual(await read(breaking(rerun)), none);
});

test("main break: runs come in bulk, from a day before the window start, page by page", async () => {
  const filler = (n: number) =>
    Array.from({ length: n }, (_, i) => done(`${i}`.padStart(40, "f"), "success"));
  const { client, calls } = fakeClient({
    ...demotionRoutes(REPO),
    ...breaking(),
    [runsPath(1)]: { workflow_runs: filler(100) },
    [runsPath(2)]: { workflow_runs: [done(C1, "failure"), done(P1, "success")] },
  });
  const r = await readDemotions(client, REPO, "main", []);
  assert.ok(r.ok);
  assert.equal(r.green, 1);
  const paths = calls.map((c) => c.path);
  assert.equal(paths.filter((p) => p.includes("/actions/")).length, 2);
  assert.equal(paths.filter((p) => p.includes("check_name=checks")).length, 0, "no per-SHA calls");
});

test("main break: a parent just before the window comes from the extended window", async () => {
  // The first commit of the window; its parent is not in the commit list.
  const r = await read(
    breaking(
      runs(done(C1, "failure"), done(P1, "success", { created_at: "2025-12-31T12:00:00Z" })),
    ),
  );
  assert.ok(r.ok);
  assert.equal(r.green, 1);
});

test("main break: a parent with no completed run is skipped, with a reason", async () => {
  for (const list of [[done(C1, "failure")], [done(C1, "failure"), run(P1, "in_progress", null)]]) {
    const r = await read(breaking(runs(...list)));
    assert.ok(r.ok);
    assert.equal(r.green, 0);
    assert.match(r.reasons.join(), /parent of 1111111 has no completed checks run/);
  }
  const root = await read(breaking({ [since]: [listed(C1, undefined)] }));
  assert.ok(root.ok);
  assert.match(root.reasons.join(), /parent of/);
});

test("main break: failures to read fail closed", async () => {
  const boom = () => {
    throw new Error("boom");
  };
  const cases: Record<string, Record<string, unknown>> = {
    runs: { [runsPath()]: boom },
    "runs unreadable": { [runsPath()]: undefined },
    "runs malformed": { [runsPath()]: { workflow_runs: "x" } },
    pulls: { [pullsOf(C1)]: boom },
    "pulls unreadable": { [pullsOf(C1)]: undefined },
    "no verdict lane": verdict(sha("9"), "evaluating"),
    "no gate run": { [gateOf(sha("9"))]: { check_runs: [] } },
    "commit list": { [since]: boom },
  };
  for (const [name, over] of Object.entries(cases)) {
    const r = await read(breaking(over));
    assert.equal(r.ok, false, name);
  }
});

test("main break: a 403 or 404 from the runs endpoint fails closed with a clear reason", async () => {
  for (const status of [403, 404]) {
    const r = await read(
      breaking({
        [runsPath()]: () => {
          throw new GithubError("denied", status);
        },
      }),
    );
    assert.equal(r.ok, false, String(status));
    assert.match(r.reasons.join(), /cannot read Actions runs \(needs actions: read\)/);
  }
  const other = await read(
    breaking({
      [runsPath()]: () => {
        throw new GithubError("down", 500);
      },
    }),
  );
  assert.equal(other.ok, false);
  assert.doesNotMatch(other.reasons.join(), /actions: read/);
});

test("main break: ten full pages of runs may be cut short, so they fail closed", async () => {
  const full = {
    workflow_runs: Array.from({ length: 100 }, (_, i) => done(`${i}`.padStart(40, "f"), "success")),
  };
  const pages = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [runsPath(i + 1), full]));
  const r = await read(breaking(pages));
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(), /pages of workflow runs/);
});

test("main break: a bot commit that maps to no merged PR fails closed", async () => {
  const none = await read(breaking({ [pullsOf(C1)]: [] }));
  assert.equal(none.ok, false);
  assert.match(none.reasons.join(), /maps to no PR/);
  const open = await read(
    breaking({ [pullsOf(C1)]: [{ number: 7, merged_at: null, user: { login: BOT } }] }),
  );
  assert.equal(open.ok, false);
});

test("main break: more than 1000 commits in the window fails closed, 1000 does not", async () => {
  const many = (n: number) => ({
    [since]: Array.from({ length: n }, (_, i) => listed(`${i}`.padStart(40, "0"), undefined)),
    [runsPath()]: { workflow_runs: [] },
  });
  const over = await read(many(1001));
  assert.equal(over.ok, false);
  assert.match(over.reasons.join(), /more than 1000 commits/);
  // 1000 commits with no verdict yet: nothing to attribute.
  assert.equal((await read(many(1000))).ok, true);
});

test("main break: a PR that both reverted and broke main counts once", async () => {
  const revert = listed(sha("3"), C1);
  revert.commit.message = `Revert\n\nThis reverts commit ${C1}.`;
  const r = await read(
    breaking({
      [since]: [revert, listed(C1, P1)],
      ...runs(done(sha("3"), "success"), done(C1, "failure"), done(P1, "success")),
    }),
  );
  assert.ok(r.ok);
  assert.equal(r.green, 1);
  assert.deepEqual(r.reasons, ["green demoted by 1 (revert of PR #7)"]);
});

test("main break: commits at or before the window start are not read", async () => {
  const old = { ...listed(C1, P1), commit: { committer: { date: WINDOW_START } } };
  const { client, calls } = fakeClient({
    ...demotionRoutes(REPO),
    ...runs(done(C1, "failure")),
    [since]: [old],
  });
  const r = await readDemotions(client, REPO, "main", []);
  assert.deepEqual(r, none);
  assert.equal(calls.filter((c) => c.path.includes("/pulls")).length, 0);
});

// ---- the report parses the new reasons ----

const facts = (over: Partial<DemotionFacts>): DemotionFacts => ({
  codeOwners: [],
  windowStart: WINDOW_START,
  revertCommits: [],
  reverted: [],
  escaped: [],
  ...over,
});

test("report: main-break incidents are read as reverts, with the others", () => {
  const result = computeDemotions(
    facts({
      mainBreaks: [
        { date: AFTER, sha: C1, pull: { number: 7, lane: "green" } },
        { date: AFTER, sha: P1, pull: { number: 8, lane: "yellow" } },
      ],
      revertCommits: [{ date: AFTER, target: "x", pull: { number: 4, lane: "green" } }],
      mainBreakNotes: ["main-break skipped: parent of 2222222 has no completed checks run"],
    }),
  );
  assert.ok(result.ok);
  assert.deepEqual(incidentsFromDemotion(result), {
    ok: true,
    green: 2,
    yellow: 1,
    incidents: [
      { lane: "green", kind: "revert", pr: 4 },
      { lane: "green", kind: "revert", pr: 7 },
      { lane: "yellow", kind: "revert", pr: 8 },
    ],
  });
});

test("report: an unparseable main-break item refuses the whole read", () => {
  const bad = incidentsFromDemotion({
    ok: true,
    green: 1,
    yellow: 0,
    reasons: ["green demoted by 1 (main-break #7)"],
  });
  assert.equal(bad.ok, false);
});
