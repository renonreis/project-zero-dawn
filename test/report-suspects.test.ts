import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlob } from "../src/policy/glob.ts";
import type { PrFact } from "../src/report/facts.ts";
import { type GitExec, readSuspects } from "../src/report/read.ts";
import {
  type CommitFact,
  criterionIds,
  criterionSuspects,
  type EvalSuite,
  evalSuites,
  evalSuspect,
  gateCommits,
  namedCauses,
  parseBlame,
  parseDiff,
  resolveSuspects,
  reworkSuspects,
  specsOf,
  standingOf,
  suspectsByLane,
} from "../src/report/suspects.ts";
import { BOT_LOGIN } from "../src/sobeck/config.ts";
import type { LabelEvent } from "../src/sobeck/demotion.ts";
import { agentPr, botMessage, daysAgo, finalRecord, NOW, REPO } from "./report-fixtures.ts";
import { fakeClient } from "./sobeck/helpers.ts";

const SHA = (c: string) => c.repeat(40);
const SPEC_MSG = botMessage().replace("Zd-Spec: s.md", "Zd-Spec: docs/specs/x.md#top");
const commit = (over: Partial<CommitFact> = {}): CommitFact => ({
  sha: SHA("c"),
  date: daysAgo(1),
  message: "feat: later",
  pr: 9,
  blamedPrs: [],
  removedCriteria: [],
  ...over,
});
const b64 = (s: string) => ({ encoding: "base64", content: Buffer.from(s).toString("base64") });

// ---- git output ----

const diffOf = (file: string, start: number, removed: string[], added = 1) =>
  `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n@@ -${start},${removed.length} +${start},${added} @@\n${removed.map((l) => `-${l}`).join("\n")}\n${"+new\n".repeat(added)}`;

test("parseDiff: removed lines with their place; pure insertions are left out", () => {
  const text = `${diffOf("src/a.ts", 3, ["one", "two"])}diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -5,0 +6,2 @@\n+x\n+y\n`;
  assert.deepEqual(parseDiff(text), [
    { file: "src/a.ts", oldStart: 3, oldCount: 2, removed: ["one", "two"] },
  ]);
});

test("parseDiff: a deleted file, a removed line that looks like a header, a missing count", () => {
  const del = "diff --git a/f b/f\n--- a/f\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n--- not a header\n";
  assert.deepEqual(parseDiff(del), [
    { file: "f", oldStart: 1, oldCount: 2, removed: ["a", "-- not a header"] },
  ]);
  const one = "--- a/g\n+++ b/g\n@@ -7 +7 @@\n-x\n+y\n\\ No newline at end of file\n";
  assert.deepEqual(parseDiff(one), [{ file: "g", oldStart: 7, oldCount: 1, removed: ["x"] }]);
  assert.deepEqual(parseDiff("--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n"), []);
});

test("parseDiff: a cut hunk throws", () => {
  assert.throws(() => parseDiff("--- a/f\n+++ b/f\n@@ -1,3 +1 @@\n-a\n"), /hunk/);
});

const porcelain = (rows: [string, number][]) =>
  rows
    .map(
      ([sha, time], i) =>
        `${sha} ${i + 1} ${i + 1}${i === 0 ? " 1" : ""}\nauthor x\ncommitter-time ${time}\nfilename f\n\tline ${i}`,
    )
    .join("\n");

test("parseBlame: one entry per line, with the committer time", () => {
  const out = parseBlame(`${porcelain([[SHA("a"), 100]])}\n`);
  assert.deepEqual(out, [{ sha: SHA("a"), time: 100 }]);
  const two = `${SHA("a")} 1 1 2\ncommitter-time 5\n\tx\n${SHA("a")} 2 2\n\ty\n${SHA("b")} 3 3 1\ncommitter-time 9\n\tz\n`;
  assert.deepEqual(
    parseBlame(two).map((b) => [b.sha[0], b.time]),
    [
      ["a", 5],
      ["a", 5],
      ["b", 9],
    ],
  );
});

test("criterionIds and specsOf", () => {
  assert.deepEqual(criterionIds("- **AC-run-report-b-1**: x, **AC-0003-2**."), [
    "AC-run-report-b-1",
    "AC-0003-2",
  ]);
  assert.deepEqual(criterionIds("no ids, ACTION-1"), []);
  const pr = agentPr(5, {
    commits: [
      { login: BOT_LOGIN, message: SPEC_MSG },
      { login: BOT_LOGIN, message: botMessage() }, // docs/scope is not a spec file
    ],
  });
  assert.deepEqual(specsOf(pr), ["docs/specs/x.md"]);
});

// ---- rework ----

const P = agentPr(5, { mergedAt: daysAgo(3) });

test("rework: a later commit of another PR that changed the PR's lines is a suspect", () => {
  const got = reworkSuspects([P], [commit({ blamedPrs: [5] })]);
  assert.deepEqual(got, [
    {
      pr: 5,
      lane: "green",
      kind: "rework",
      detail: "lines changed by ccccccc (PR #9) 2 days later",
      at: daysAgo(1),
    },
  ]);
  assert.match(
    reworkSuspects([P], [commit({ blamedPrs: [5], pr: undefined })])[0]?.detail ?? "",
    /\(no PR\)/,
  );
});

test("rework: misses (same PR, revert, too late, before the merge, not an agent PR, no hit)", () => {
  const miss = (c: Partial<CommitFact>, prs = [P]) =>
    assert.deepEqual(
      reworkSuspects(prs, [commit({ blamedPrs: [5], ...c })]),
      [],
      JSON.stringify(c),
    );
  miss({ pr: 5 });
  miss({ message: 'Revert "feat: x"' });
  miss({ date: daysAgo(10) }, [agentPr(5, { mergedAt: daysAgo(30) })]); // 20 days after the merge
  miss({ date: daysAgo(5) }); // before the merge (3 days ago)
  miss({}, [agentPr(5, { mergedAt: daysAgo(3), author: "renonreis" })]);
  miss({ blamedPrs: [] });
});

test("rework: the 14th day counts, the earliest commit names the suspect", () => {
  const prs = [agentPr(5, { mergedAt: daysAgo(15) })];
  const got = reworkSuspects(prs, [
    commit({ sha: SHA("d"), date: daysAgo(2), blamedPrs: [5] }),
    commit({ sha: SHA("e"), date: daysAgo(1), blamedPrs: [5] }),
  ]);
  assert.equal(got.length, 1);
  assert.match(got[0]?.detail ?? "", /ddddddd .* 13 days later/);
});

// ---- criterion ----

test("criterion: a removed criterion line of the PR's spec is a suspect", () => {
  const pr = agentPr(5, {
    mergedAt: daysAgo(3),
    commits: [{ login: BOT_LOGIN, message: SPEC_MSG }],
  });
  const c = commit({ removedCriteria: [{ file: "docs/specs/x.md", ids: ["AC-x-2", "AC-x-1"] }] });
  const [s] = criterionSuspects([pr], [c]);
  assert.equal(s?.kind, "criterion");
  assert.match(
    s?.detail ?? "",
    /^AC-x-1, AC-x-2 of docs\/specs\/x\.md changed by ccccccc \(PR #9\)/,
  );
  // misses: another spec, the PR's own commit, a revert, too late
  const other = commit({ removedCriteria: [{ file: "docs/specs/y.md", ids: ["AC-y-1"] }] });
  assert.deepEqual(criterionSuspects([pr], [other]), []);
  assert.deepEqual(criterionSuspects([pr], [{ ...c, pr: 5 }]), []);
  assert.deepEqual(criterionSuspects([pr], [{ ...c, message: 'Revert "x"' }]), []);
  assert.deepEqual(criterionSuspects([pr], [{ ...c, date: daysAgo(-12) }]), []);
});

// ---- eval ----

const suiteRec = (over: Record<string, unknown> = {}) => ({
  kind: "eval",
  phase: "suite",
  subject: "main",
  sha: SHA("1"),
  baselineSha: SHA("2"),
  at: daysAgo(1),
  comparisons: [
    { id: "eval-a", verdict: "regression" },
    { id: "eval-b", verdict: "ok" },
  ],
  ...over,
});

test("evalSuites: only regressing suite records of main", () => {
  assert.deepEqual(evalSuites([suiteRec()]), [
    { sha: SHA("1"), baselineSha: SHA("2"), at: daysAgo(1), regressed: ["eval-a"] },
  ]);
  const ignored = [
    suiteRec({ comparisons: [{ id: "a", verdict: "ok" }] }),
    suiteRec({ comparisons: [{ id: "a", verdict: "no-result" }] }),
    suiteRec({ subject: "PR #5" }),
    suiteRec({ phase: "final" }),
    suiteRec({ sha: "--output=x" }),
    suiteRec({ comparisons: "x" }),
    null,
    "text",
  ];
  assert.deepEqual(evalSuites(ignored), []);
  assert.equal(evalSuites([suiteRec({ baselineSha: "nope" })])[0]?.baselineSha, undefined);
});

test("gateCommits: gate paths count, a baseline-only commit does not", () => {
  const gate = ["prompts/**", "evals/**"].map(compileGlob);
  const log = `\x1e${SHA("a")}\n\nprompts/p.md\n\x1e${SHA("b")}\n\nevals/baseline.json\n\x1e${SHA("c")}\n\nevals/baseline.json\nevals/x.json\n\x1e${SHA("d")}\n\nsrc/z.ts\n\x1e${SHA("e")}\n`;
  assert.deepEqual(gateCommits(log, gate, "evals/baseline.json"), [SHA("a"), SHA("c")]);
});

test("evalSuspect: one agent PR is the suspect; zero or several leave a note", () => {
  const suite = evalSuites([suiteRec()])[0] as EvalSuite;
  const prs = [agentPr(5), agentPr(6), agentPr(7, { author: "renonreis" })];
  const one = evalSuspect(suite, [5, 5, 7, undefined], prs);
  assert.equal(one.note, undefined);
  assert.equal(one.suspect?.pr, 5);
  assert.equal(one.suspect?.kind, "eval");
  assert.match(one.suspect?.detail ?? "", /eval-a.*1111111/);
  assert.equal(one.suspect?.at, daysAgo(1));
  const two = evalSuspect(suite, [5, 6], prs);
  assert.equal(two.suspect, undefined);
  assert.match(two.note ?? "", /2 agent PRs \(#5, #6\).*ambiguous/);
  const none = evalSuspect(suite, [7, undefined], prs);
  assert.equal(none.suspect, undefined);
  assert.match(none.note ?? "", /no agent PR/);
});

// ---- resolution ----

const ev = (event: string, label: string, actor: string, createdAt = "2026-12-01"): LabelEvent => ({
  event,
  label,
  actor,
  createdAt,
});
const OWNERS = ["renonreis"];

test("standingOf: owners decide, others are ignored, an owner's unlabel restores", () => {
  assert.equal(standingOf([], OWNERS), "open");
  assert.equal(standingOf([ev("labeled", "not-escape", "renonreis")], OWNERS), "dismissed");
  assert.equal(standingOf([ev("labeled", "escaped-bug", "renonreis")], OWNERS), "confirmed");
  assert.equal(standingOf([ev("labeled", "not-escape", "stranger")], OWNERS), "open");
  const removedByStranger = [
    ev("labeled", "not-escape", "renonreis"),
    ev("unlabeled", "not-escape", "stranger"),
  ];
  assert.equal(standingOf(removedByStranger, OWNERS), "dismissed");
  const removedByOwner = [
    ev("labeled", "not-escape", "renonreis"),
    ev("unlabeled", "not-escape", "renonreis"),
  ];
  assert.equal(standingOf(removedByOwner, OWNERS), "open");
  const both = [
    ev("labeled", "not-escape", "renonreis"),
    ev("labeled", "escaped-bug", "renonreis"),
  ];
  assert.equal(standingOf(both, OWNERS), "confirmed");
});

test("resolveSuspects: open ones stay, dismissed and confirmed are counted", () => {
  const s = (pr: number) => ({
    pr,
    lane: "green" as const,
    kind: "rework" as const,
    detail: "d",
    at: "x",
  });
  const r = resolveSuspects(
    [s(3), s(1), s(2), s(4)],
    (n) => (n === 1 ? "dismissed" : n === 2 ? "confirmed" : "open"),
    ["n"],
  );
  assert.deepEqual(
    r.suspects.map((x) => x.pr),
    [3, 4],
  );
  assert.equal(r.dismissed, 1);
  assert.equal(r.confirmed, 1);
  assert.deepEqual(suspectsByLane(r.suspects), { green: 2, yellow: 0, red: 0, unknown: 0 });
});

// ---- the reader, with a fake git and a fake GitHub ----

type World = {
  log?: string; // the first-parent log, in the reader's format
  diffs?: Record<string, string>; // by commit sha
  blames?: Record<string, string>; // by file
  evalLog?: string;
  risk?: string;
  fail?: (args: string[]) => boolean;
};
const logOf = (rows: { sha: string; date: string; message: string }[]) =>
  rows.map((r) => `${r.sha}\x1f${r.date}\x1f${r.message}\n\x1e\n`).join("");

function git(world: World) {
  const calls: string[][] = [];
  const exec: GitExec = (_cmd, args) => {
    calls.push(args);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (world.fail?.(args)) return { status: 1, stdout: "", stderr: "boom\n" };
    const name = args[0] === "-c" ? args[2] : args[0];
    if (name === "log") return ok(args.includes("--name-only") ? world.evalLog : world.log);
    if (name === "diff") return ok(world.diffs?.[args.at(-1) ?? ""] ?? "");
    if (name === "blame") return ok(world.blames?.[args.at(-1) ?? ""] ?? "");
    if (name === "show")
      return ok(
        world.risk ??
          '{"version":1,"lanes":{"red":{"paths":[],"content":[]},"yellow":{"paths":[],"content":[]},"green":{"paths":[],"content":[]}},"evalGate":{"paths":["prompts/**","evals/**"]}}',
      );
    return ok();
  };
  return { exec, calls };
}

const PR_OF: Record<string, number | undefined> = {
  [SHA("a")]: 5, // a commit of PR 5 on main
  [SHA("c")]: 9, // the later commit
  [SHA("f")]: 6,
};

function client(extra: Record<string, unknown> = {}, owners = "policy/** @renonreis\n") {
  const routes: Record<string, unknown> = {
    [`GET /repos/${REPO}/contents/.github/CODEOWNERS?ref=main`]: b64(owners),
    ...extra,
  };
  for (const sha of Object.keys(PR_OF)) {
    const number = PR_OF[sha];
    routes[`GET /repos/${REPO}/commits/${sha}/pulls`] =
      number === undefined ? [] : [{ number, merged_at: daysAgo(3), base: { ref: "main" } }];
  }
  return fakeClient(routes);
}

const read = (
  w: World,
  c: ReturnType<typeof client>,
  prs: PrFact[] = [P],
  records: unknown[] = [],
) => readSuspects(c.client, REPO, prs, { git: git(w).exec, cwd: "/repo", now: NOW, records });

const LATER = { sha: SHA("c"), date: daysAgo(1), message: "feat: later" };
const REWORK_WORLD: World = {
  log: logOf([LATER]),
  diffs: { [SHA("c")]: diffOf("src/a.ts", 3, ["old1", "old2"]) },
  blames: { "src/a.ts": porcelain([[SHA("a"), Math.floor(Date.parse(daysAgo(3)) / 1000)]]) },
};

test("readSuspects: a rework hit, fetching origin/main first", async () => {
  const c = client();
  const g = git(REWORK_WORLD);
  const r = await readSuspects(c.client, REPO, [P], {
    git: g.exec,
    cwd: "/repo",
    now: NOW,
    records: [],
  });
  assert.ok(r.ok);
  assert.deepEqual(g.calls[0], ["fetch", "-q", "origin", "main"]);
  assert.deepEqual(
    r.suspects.map((s) => [s.pr, s.kind, s.lane]),
    [[5, "rework", "green"]],
  );
  assert.match(r.suspects[0]?.detail ?? "", /ccccccc \(PR #9\)/);
  const blame = g.calls.find((a) => a[0] === "blame");
  assert.deepEqual(blame?.slice(0, 4), ["blame", "--porcelain", "-L", "3,+2"]);
  assert.ok(blame?.includes(`${SHA("c")}^`));
});

test("readSuspects: Markdown, reverts, late commits and the PR's own commits are not rework", async () => {
  const md = { ...REWORK_WORLD, diffs: { [SHA("c")]: diffOf("docs/a.md", 3, ["x"]) } };
  const mdRun = git(md);
  const r1 = await readSuspects(client().client, REPO, [P], {
    git: mdRun.exec,
    cwd: "/repo",
    now: NOW,
    records: [],
  });
  assert.ok(r1.ok && r1.suspects.length === 0);
  assert.ok(!mdRun.calls.some((a) => a[0] === "blame"), "no blame for Markdown");

  const revert = { ...REWORK_WORLD, log: logOf([{ ...LATER, message: 'Revert "feat: x"' }]) };
  const revertRun = git(revert);
  const r2 = await readSuspects(client().client, REPO, [P], {
    git: revertRun.exec,
    cwd: "/repo",
    now: NOW,
    records: [],
  });
  assert.ok(r2.ok && r2.suspects.length === 0);
  assert.ok(!revertRun.calls.some((a) => a[0] === "diff"), "a revert is not even diffed");

  const old = agentPr(5, { mergedAt: daysAgo(30) }); // the commit is 29 days after the merge
  const r3 = await read(REWORK_WORLD, client(), [old]);
  assert.ok(r3.ok && r3.suspects.length === 0);

  const own = { ...LATER, sha: SHA("a") }; // a commit of PR 5 itself, rewriting its own lines
  const r4 = await read(
    { ...REWORK_WORLD, log: logOf([own]), diffs: { [SHA("a")]: diffOf("src/a.ts", 3, ["x"]) } },
    client(),
  );
  assert.ok(r4.ok && r4.suspects.length === 0);
});

test("readSuspects: lines older than every candidate PR are not looked up", async () => {
  const old = { ...REWORK_WORLD, blames: { "src/a.ts": porcelain([[SHA("e"), 1000]]) } };
  const c = client();
  const r = await read(old, c);
  assert.ok(r.ok && r.suspects.length === 0);
  assert.ok(!c.calls.some((x) => x.path.includes(SHA("e"))));
});

test("readSuspects: a criterion hit on the PR's spec", async () => {
  const pr = agentPr(5, {
    mergedAt: daysAgo(3),
    commits: [{ login: BOT_LOGIN, message: SPEC_MSG }],
  });
  const world = {
    log: logOf([LATER]),
    diffs: { [SHA("c")]: diffOf("docs/specs/x.md", 4, ["- **AC-x-2**: foo", "text"]) },
  };
  const r = await read(world, client(), [pr]);
  assert.ok(r.ok);
  assert.deepEqual(
    r.suspects.map((s) => [s.pr, s.kind]),
    [[5, "criterion"]],
  );
  assert.match(r.suspects[0]?.detail ?? "", /AC-x-2 of docs\/specs\/x\.md/);
  // another spec file: no hit
  const other = {
    ...world,
    diffs: { [SHA("c")]: diffOf("docs/specs/y.md", 4, ["- **AC-y-2**: foo"]) },
  };
  const r2 = await read(other, client(), [pr]);
  assert.ok(r2.ok && r2.suspects.length === 0);
});

const SUITE = suiteRec({ sha: SHA("1"), baselineSha: SHA("2") });
const evalWorld = (shas: string[], extra: Partial<World> = {}): World => ({
  evalLog: shas.map((s) => `\x1e${s}\n\nprompts/p.md\n`).join(""),
  ...extra,
});

test("readSuspects: an eval regression bisected to exactly one agent PR", async () => {
  const g = git(evalWorld([SHA("a")]));
  const r = await readSuspects(client().client, REPO, [P], {
    git: g.exec,
    cwd: "/repo",
    now: NOW,
    records: [SUITE],
  });
  assert.ok(r.ok);
  assert.deepEqual(
    r.suspects.map((s) => [s.pr, s.kind]),
    [[5, "eval"]],
  );
  const log = g.calls.find((a) => a.includes("--name-only"));
  assert.ok(log?.includes(`${SHA("2")}..${SHA("1")}`));
  assert.ok(g.calls.some((a) => a[0] === "show" && a[1] === "origin/main:policy/risk.json"));
});

test("readSuspects: two candidate PRs, none, or a baseline-only commit give a note, not a suspect", async () => {
  const six = agentPr(6, { mergedAt: daysAgo(3) });
  const two = await read(evalWorld([SHA("a"), SHA("f")]), client(), [P, six], [SUITE]);
  assert.ok(two.ok);
  assert.equal(two.suspects.length, 0);
  assert.match(two.notes[0] ?? "", /2 agent PRs.*ambiguous/);

  const none = await read(evalWorld([]), client(), [P], [SUITE]);
  assert.ok(none.ok);
  assert.equal(none.suspects.length, 0);
  assert.match(none.notes[0] ?? "", /no agent PR/);

  const baselineOnly = await read(
    { evalLog: `\x1e${SHA("a")}\n\nevals/baseline.json\n` },
    client(),
    [P],
    [SUITE],
  );
  assert.ok(baselineOnly.ok);
  assert.equal(baselineOnly.suspects.length, 0);
  assert.match(baselineOnly.notes[0] ?? "", /no agent PR/);

  const noBase = await read({}, client(), [P], [suiteRec({ baselineSha: undefined })]);
  assert.ok(noBase.ok);
  assert.match(noBase.notes[0] ?? "", /no baseline commit/);
  // an old suite is not bisected again
  const stale = await read(evalWorld([SHA("a")]), client(), [P], [suiteRec({ at: daysAgo(40) })]);
  assert.ok(stale.ok && stale.suspects.length === 0 && stale.notes.length === 0);
});

const eventsRoute = (...events: object[]) => ({
  [`GET /repos/${REPO}/issues/5/events`]: events,
});
const labelEvent = (event: string, label: string, actor: string) => ({
  event,
  label: { name: label },
  actor: { login: actor },
  created_at: "2026-12-09T00:00:00Z",
});

test("readSuspects: owner labels on the suspected PR resolve it", async () => {
  const state = async (...events: object[]) => {
    const r = await read(REWORK_WORLD, client(eventsRoute(...events)));
    assert.ok(r.ok);
    return r;
  };
  const open = await state();
  assert.equal(open.suspects.length, 1);
  const dismissed = await state(labelEvent("labeled", "not-escape", "renonreis"));
  assert.deepEqual(
    [dismissed.suspects.length, dismissed.dismissed, dismissed.confirmed],
    [0, 1, 0],
  );
  const confirmed = await state(labelEvent("labeled", "escaped-bug", "renonreis"));
  assert.deepEqual(
    [confirmed.suspects.length, confirmed.dismissed, confirmed.confirmed],
    [0, 0, 1],
  );
  const stranger = await state(labelEvent("labeled", "not-escape", "stranger"));
  assert.equal(stranger.suspects.length, 1, "a non-owner's label does nothing");
  const undone = await state(
    labelEvent("labeled", "not-escape", "renonreis"),
    labelEvent("unlabeled", "not-escape", "renonreis"),
  );
  assert.equal(undone.suspects.length, 1, "an owner's unlabel restores the suspect");
  const nonOwnerUnlabel = await state(
    labelEvent("labeled", "not-escape", "renonreis"),
    labelEvent("unlabeled", "not-escape", "stranger"),
  );
  assert.equal(nonOwnerUnlabel.suspects.length, 0);
});

test("readSuspects: every read error is ok:false", async () => {
  const cases: [string, World, ReturnType<typeof client>][] = [
    ["fetch", { ...REWORK_WORLD, fail: (a) => a[0] === "fetch" }, client()],
    ["diff", { ...REWORK_WORLD, fail: (a) => a.includes("diff") }, client()],
    ["blame", { ...REWORK_WORLD, fail: (a) => a[0] === "blame" }, client()],
    ["log", { ...REWORK_WORLD, fail: (a) => a[0] === "log" }, client()],
    [
      "too many commits",
      {
        log: logOf(
          Array.from({ length: 1001 }, (_, i) => ({ ...LATER, sha: `${i}`.padStart(40, "0") })),
        ),
      },
      client(),
    ],
    [
      "bad diff",
      { ...REWORK_WORLD, diffs: { [SHA("c")]: "--- a/f\n+++ b/f\n@@ -1,3 +1 @@\n-a\n" } },
      client(),
    ],
    [
      "commit pulls",
      REWORK_WORLD,
      fakeClient({
        [`GET /repos/${REPO}/contents/.github/CODEOWNERS?ref=main`]: b64("x @a\n"),
      }) as never,
    ],
  ];
  for (const [name, world, c] of cases) {
    const r = await read(world, c);
    assert.equal(r.ok, false, name);
    if (!r.ok) assert.match(r.reasons[0] ?? "", /\S/);
  }
  const risk = await read(evalWorld([SHA("a")], { risk: "{bad" }), client(), [P], [SUITE]);
  assert.equal(risk.ok, false);
  const events = await read(
    REWORK_WORLD,
    fakeClient({
      [`GET /repos/${REPO}/contents/.github/CODEOWNERS?ref=main`]: b64("x @a\n"),
      [`GET /repos/${REPO}/commits/${SHA("a")}/pulls`]: [
        { number: 5, merged_at: "x", base: { ref: "main" } },
      ],
      [`GET /repos/${REPO}/commits/${SHA("c")}/pulls`]: [
        { number: 9, merged_at: "x", base: { ref: "main" } },
      ],
    }) as never,
  );
  assert.ok(events.ok, "paginate answers an empty list by default");
});

// ---- lanes without a level ----

test("readSuspects: red and lane-less PRs get no suspect (no level to protect)", async () => {
  for (const lane of ["red", undefined]) {
    const r = await read(REWORK_WORLD, client(), [agentPr(5, { mergedAt: daysAgo(3), lane })]);
    assert.ok(r.ok);
    assert.deepEqual(r.suspects, []);
  }
});

test("evalSuspect: the only agent PR is red, so a note and no suspect", () => {
  const suite = evalSuites([suiteRec()])[0] as EvalSuite;
  const got = evalSuspect(suite, [5], [agentPr(5, { lane: "red" })]);
  assert.equal(got.suspect, undefined);
  assert.match(got.note ?? "", /#5, is red, so no suspect/);
});

// ---- diagnosis ----

const diagRec = (over: Record<string, unknown> = {}, cause: unknown = SHA("a")) =>
  finalRecord({
    task: "t-1",
    startedAt: daysAgo(2),
    diagnosis: { route: "engineer", causeCommit: cause },
    ...over,
  });

test("namedCauses: final records with a full sha inside the window, earliest first", () => {
  const out = namedCauses(
    [
      diagRec({ startedAt: daysAgo(1) }, SHA("b")),
      diagRec({ startedAt: daysAgo(5) }),
      diagRec({ startedAt: daysAgo(40) }, SHA("c")), // outside the window
      diagRec({ phase: "stage" }, SHA("c")),
      diagRec({ kind: "eval" }, SHA("c")),
      diagRec({}, "abc1234"), // short
      diagRec({}, SHA("A")), // not lowercase
      diagRec({ startedAt: "nope" }, SHA("c")),
      finalRecord({ diagnosis: { route: "drop" } }),
      finalRecord(),
      null,
      "text",
    ],
    NOW,
  );
  assert.deepEqual(
    out.map((c) => [c.sha[0], c.task]),
    [
      ["a", "t-1"],
      ["b", "t-1"],
    ],
  );
});

const diagWorld: World = {};
const DIAG_PRS = (lane: string) => [
  agentPr(5, { mergedAt: daysAgo(3), lane: lane as PrFact["lane"] }),
];

test("readSuspects: a commit named by MINERVA makes its green agent PR a diagnosis suspect, once", async () => {
  const r = await read(diagWorld, client(), DIAG_PRS("green"), [
    diagRec({ startedAt: daysAgo(4) }),
    diagRec({ startedAt: daysAgo(1) }),
  ]);
  assert.ok(r.ok);
  assert.deepEqual(
    r.suspects.map((s) => [s.pr, s.kind, s.lane, s.at]),
    [[5, "diagnosis", "green", daysAgo(4)]],
  );
  assert.match(
    r.suspects[0]?.detail ?? "",
    /MINERVA named aaaaaaa as the cause of task t-1's failure/,
  );
});

test("readSuspects: a diagnosis sha of a red PR, an unmapped commit or a non-agent PR is ignored", async () => {
  const red = await read(diagWorld, client(), DIAG_PRS("red"), [diagRec()]);
  assert.ok(red.ok && red.suspects.length === 0);
  const unmapped = await read(
    diagWorld,
    client({ [`GET /repos/${REPO}/commits/${SHA("e")}/pulls`]: [] }),
    DIAG_PRS("green"),
    [diagRec({}, SHA("e"))],
  );
  assert.ok(unmapped.ok && unmapped.suspects.length === 0);
  const human = [agentPr(5, { mergedAt: daysAgo(3), author: "someone" })];
  const notAgent = await read(diagWorld, client(), human, [diagRec()]);
  assert.ok(notAgent.ok && notAgent.suspects.length === 0);
});

test("readSuspects: an owner label resolves a diagnosis suspect like any other", async () => {
  const c = client(eventsRoute(labelEvent("labeled", "not-escape", "renonreis")));
  const r = await read(diagWorld, c, DIAG_PRS("yellow"), [diagRec()]);
  assert.ok(r.ok);
  assert.deepEqual([r.suspects.length, r.dismissed], [0, 1]);
});
