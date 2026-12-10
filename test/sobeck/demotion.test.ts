import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevels } from "../../src/policy/levels.ts";
import { incidentsFromDemotion } from "../../src/report/facts.ts";
import {
  computeDemotions,
  type DemotionFacts,
  type LabelEvent,
  type LabelledPr,
  ownerLabelledAt,
  resolveLevels,
} from "../../src/sobeck/demotion.ts";
import {
  laneOfCheckRuns,
  laneOfTitle,
  parseEscapeOf,
  readDemotions,
} from "../../src/sobeck/demotion-read.ts";
import { demotionRoutes, eventsPath, fakeClient, WINDOW_START } from "./helpers.ts";

const OWNERS = ["renonreis"];
const BEFORE = "2025-12-01T00:00:00Z";
const AFTER = "2026-02-01T00:00:00Z";

function base(over: Partial<DemotionFacts> = {}): DemotionFacts {
  return {
    codeOwners: OWNERS,
    windowStart: WINDOW_START,
    revertCommits: [],
    reverted: [],
    escaped: [],
    ...over,
  };
}
const ev = (event: string, label: string, actor: string, createdAt = AFTER): LabelEvent => ({
  event,
  label,
  actor,
  createdAt,
});
function pr(over: Partial<LabelledPr> = {}): LabelledPr {
  return {
    number: 5,
    createdAt: AFTER,
    mergedAt: undefined,
    events: [],
    target: undefined,
    lane: "green",
    ...over,
  };
}
const green = (r: ReturnType<typeof computeDemotions>) => (r.ok ? r.green : -1);

test("demotion: no incident means no demotion", () => {
  const r = computeDemotions(base());
  assert.deepEqual(r, { ok: true, green: 0, yellow: 0, reasons: [] });
});

test("demotion: a revert commit since the window start counts, one before does not", () => {
  const pull = { number: 4, lane: "green" };
  const since = computeDemotions(base({ revertCommits: [{ date: AFTER, target: "x", pull }] }));
  assert.equal(green(since), 1);
  const before = computeDemotions(base({ revertCommits: [{ date: BEFORE, target: "x", pull }] }));
  assert.equal(green(before), 0);
  const same = computeDemotions(
    base({ revertCommits: [{ date: WINDOW_START, target: "x", pull }] }),
  );
  assert.equal(green(same), 0, "the commit that moved the levels is not an incident");
});

test("demotion: a revert counts in the lane of its PR; red counts for nobody", () => {
  const r = computeDemotions(
    base({
      revertCommits: [
        { date: AFTER, target: "a", pull: { number: 1, lane: "yellow" } },
        { date: AFTER, target: "b", pull: { number: 2, lane: "red" } },
      ],
    }),
  );
  assert.ok(r.ok);
  assert.equal(r.green, 0);
  assert.equal(r.yellow, 1);
});

test("demotion: the same PR reverted twice counts once", () => {
  const pull = { number: 4, lane: "green" };
  const r = computeDemotions(
    base({
      revertCommits: [
        { date: AFTER, target: "a", pull },
        { date: AFTER, target: "b", pull },
      ],
      reverted: [pr({ number: 4, events: [ev("labeled", "reverted", "renonreis")] })],
    }),
  );
  assert.equal(green(r), 1);
});

test("demotion: a PR labelled reverted by a code owner counts", () => {
  const r = computeDemotions(
    base({ reverted: [pr({ events: [ev("labeled", "reverted", "renonreis")] })] }),
  );
  assert.equal(green(r), 1);
});

test("demotion: a label applied before the window start does not count", () => {
  const r = computeDemotions(
    base({ reverted: [pr({ events: [ev("labeled", "reverted", "renonreis", BEFORE)] })] }),
  );
  assert.equal(green(r), 0);
});

test("demotion: a label added by a non-owner is ignored", () => {
  const r = computeDemotions(
    base({ reverted: [pr({ events: [ev("labeled", "reverted", "stranger")] })] }),
  );
  assert.equal(green(r), 0);
  const bot = computeDemotions(
    base({ reverted: [pr({ events: [ev("labeled", "reverted", "zd-factory-bot[bot]")] })] }),
  );
  assert.equal(green(bot), 0);
});

test("demotion: a non-owner removal does not cancel an owner's label", () => {
  const r = computeDemotions(
    base({
      reverted: [
        pr({
          events: [ev("labeled", "reverted", "renonreis"), ev("unlabeled", "reverted", "stranger")],
        }),
      ],
    }),
  );
  assert.equal(green(r), 1);
});

test("demotion: an owner's removal cancels it, and an owner can label again", () => {
  const events = [ev("labeled", "reverted", "renonreis"), ev("unlabeled", "reverted", "RenonReis")];
  assert.equal(green(computeDemotions(base({ reverted: [pr({ events })] }))), 0);
  const again = [...events, ev("labeled", "reverted", "renonreis")];
  assert.equal(green(computeDemotions(base({ reverted: [pr({ events: again })] }))), 1);
});

test("demotion: events of other labels are ignored", () => {
  assert.equal(ownerLabelledAt([ev("labeled", "bug", "renonreis")], "reverted", OWNERS), undefined);
});

test("demotion: an escape maps to the lane of the PR it names", () => {
  const r = computeDemotions(
    base({
      escaped: [
        pr({
          number: 30,
          lane: "green",
          events: [ev("labeled", "escaped-bug", "renonreis")],
          target: { number: 12, lane: "yellow" },
        }),
      ],
    }),
  );
  assert.ok(r.ok);
  assert.equal(r.yellow, 1);
  assert.equal(r.green, 0);
});

test("demotion: an escape needs an owner's label and a date in the window", () => {
  const target = { number: 12, lane: "green" };
  const stranger = pr({ events: [ev("labeled", "escaped-bug", "stranger")], target });
  assert.equal(green(computeDemotions(base({ escaped: [stranger] }))), 0);
  const old = pr({
    createdAt: BEFORE,
    mergedAt: BEFORE,
    events: [ev("labeled", "escaped-bug", "renonreis")],
    target,
  });
  assert.equal(green(computeDemotions(base({ escaped: [old] }))), 0);
  const mergedInWindow = { ...old, mergedAt: AFTER };
  assert.equal(green(computeDemotions(base({ escaped: [mergedInWindow] }))), 1);
});

test("demotion: failures put every lane at N1", () => {
  const owner = [ev("labeled", "escaped-bug", "renonreis")];
  const cases: Partial<DemotionFacts>[] = [
    { windowStart: undefined },
    { windowStart: "not a date" },
    { revertCommits: [{ date: AFTER, target: "abc", pull: undefined }] },
    { revertCommits: [{ date: AFTER, target: "abc", pull: { number: 1, lane: undefined } }] },
    { escaped: [pr({ events: owner, target: undefined, lane: undefined })] },
    { escaped: [pr({ events: owner, target: { number: 1, lane: undefined } })] },
  ];
  for (const c of cases) {
    const r = computeDemotions(base(c));
    assert.equal(r.ok, false, JSON.stringify(c));
    assert.ok(r.reasons.length > 0);
  }
});

test("demotion: a revert since the window start with no PR is not saved by an old one", () => {
  const r = computeDemotions(
    base({ revertCommits: [{ date: BEFORE, target: "abc", pull: undefined }] }),
  );
  assert.equal(r.ok, true, "before the window it is not an incident");
});

test("resolveLevels: file level minus demotions, with the reasons", () => {
  const load = parseLevels('{"version":1,"repos":{"o/r":{"green":2,"yellow":3}}}');
  const r = resolveLevels(load, "o/r", {
    ok: true,
    green: 1,
    yellow: 1,
    reasons: ["green demoted by 1 (x)"],
  });
  assert.deepEqual(r, { green: 1, yellow: 2, reasons: ["green demoted by 1 (x)"] });
});

test("resolveLevels: a failed computation or a bad file gives N1 in both lanes", () => {
  const good = parseLevels('{"version":1,"repos":{"o/r":{"green":2,"yellow":3}}}');
  const failed = resolveLevels(good, "o/r", { ok: false, reasons: ["boom"] });
  assert.deepEqual(failed, { green: 1, yellow: 1, reasons: ["boom"] });
  const bad = resolveLevels(parseLevels("{"), "o/r", {
    ok: true,
    green: 0,
    yellow: 0,
    reasons: [],
  });
  assert.equal(bad.green, 1);
  assert.equal(bad.yellow, 1);
  assert.equal(bad.reasons.length, 1);
});

test("read helpers: lane from a verdict title and Escape-of", () => {
  assert.equal(laneOfTitle("yellow: held"), "yellow");
  assert.equal(laneOfTitle("red: cleared"), "red");
  assert.equal(laneOfTitle("evaluating"), undefined);
  assert.equal(laneOfTitle(undefined), undefined);
  assert.equal(parseEscapeOf("text\nEscape-of: #12\nmore"), 12);
  assert.equal(parseEscapeOf("Escape-of: #1\nEscape-of: #2"), undefined);
  assert.equal(parseEscapeOf("see Escape-of: #12 inline"), undefined);
  assert.equal(parseEscapeOf(null), undefined);
});

const run = (id: number, title: string, over: Record<string, unknown> = {}) => ({
  id,
  external_id: "sobeck-gate",
  app: { slug: "github-actions" },
  output: { title },
  ...over,
});

test("read helpers: only the newest gate-owned run from github-actions gives the lane", () => {
  assert.equal(laneOfCheckRuns([run(1, "green: cleared"), run(2, "yellow: held")]), "yellow");
  assert.equal(laneOfCheckRuns([run(2, "green: cleared"), run(1, "red: held")]), "green");
  const forged = [
    run(1, "red: held"),
    run(9, "green: cleared", { external_id: null }),
    run(8, "green: cleared", { app: { slug: "other" } }),
  ];
  assert.equal(laneOfCheckRuns(forged), "red", "foreign runs are ignored");
  assert.equal(laneOfCheckRuns([run(3, "evaluating")]), undefined);
  assert.equal(laneOfCheckRuns([]), undefined);
});

const REPO = "o/r";
const sha = (c: string) => c.repeat(40);
const checks = (head: string, title: string | null) => ({
  [`GET /repos/${REPO}/commits/${head}/check-runs?check_name=sobeck`]: {
    check_runs: title === null ? [] : [run(1, title)],
  },
});
const ownerEv = (event: string, label: string, issue: number, actor = "renonreis", at = AFTER) => ({
  event,
  created_at: at,
  actor: { login: actor },
  label: { name: label },
  issue: { number: issue, pull_request: {} },
});
const feed = (...events: unknown[]) => ({ [`GET ${eventsPath(REPO)}`]: events });
const prRoute = (n: number, over: Record<string, unknown> = {}) => ({
  [`GET /repos/${REPO}/pulls/${n}`]: {
    number: n,
    created_at: AFTER,
    merged_at: AFTER,
    head: { sha: sha(String(n % 10)) },
    body: "",
    ...over,
  },
});

async function read(extra: Record<string, unknown>) {
  const { client } = fakeClient({ ...demotionRoutes(REPO), ...extra });
  return readDemotions(client, REPO, "main", OWNERS);
}
// The reverting commit has no `checks` verdict yet, which the main-break signal skips.
const noMainRun = {
  [`GET /repos/${REPO}/actions/workflows/checks.yml/runs?branch=main&event=push&created=>=2025-12-31&per_page=100&page=1`]:
    { workflow_runs: [] },
};
const revertsSince = `GET /repos/${REPO}/commits?sha=main&since=${encodeURIComponent(WINDOW_START)}`;

test("read: an empty repo gives no demotion", async () => {
  assert.deepEqual(await read({}), { ok: true, green: 0, yellow: 0, reasons: [] });
});

test("read: a revert commit since the window start takes its lane from the check run", async () => {
  const target = sha("d");
  const r = await read({
    [revertsSince]: [
      {
        sha: sha("e"),
        commit: {
          message: `Revert x\n\nThis reverts commit ${target}.`,
          committer: { date: AFTER },
        },
      },
    ],
    ...noMainRun,
    [`GET /repos/${REPO}/commits/${target}/pulls`]: [
      { number: 9, merged_at: AFTER, head: { sha: sha("9") }, labels: [{ name: "lane:red" }] },
    ],
    ...checks(sha("9"), "green: cleared"),
  });
  assert.ok(r.ok);
  assert.equal(r.green, 1, "a lane:red label does not change the verdict's lane");
});

test("read: a revert whose SHA maps to no PR fails closed", async () => {
  const target = sha("d");
  const r = await read({
    [revertsSince]: [
      {
        sha: sha("e"),
        commit: { message: `This reverts commit ${target}.`, committer: { date: AFTER } },
      },
    ],
    ...noMainRun,
    [`GET /repos/${REPO}/commits/${target}/pulls`]: [],
  });
  assert.equal(r.ok, false);
});

test("read: a non-owner removal of an owner's label still counts the incident", async () => {
  const r = await read({
    ...feed(
      ownerEv("unlabeled", "reverted", 8, "stranger", "2026-03-01T00:00:00Z"),
      ownerEv("labeled", "reverted", 8),
    ),
    ...prRoute(8),
    ...checks(sha("8"), "green: cleared"),
  });
  assert.ok(r.ok);
  assert.equal(r.green, 1);
});

test("read: an owner's removal cancels the label, and a non-owner's label never counts", async () => {
  const cancelled = await read({
    ...feed(
      ownerEv("unlabeled", "reverted", 8, "renonreis", "2026-03-01T00:00:00Z"),
      ownerEv("labeled", "reverted", 8),
    ),
  });
  assert.deepEqual(cancelled, { ok: true, green: 0, yellow: 0, reasons: [] });
  const stranger = await read(feed(ownerEv("labeled", "reverted", 8, "stranger")));
  assert.deepEqual(stranger, { ok: true, green: 0, yellow: 0, reasons: [] });
});

test("read: the lane comes from the check run, not from a lane label", async () => {
  const r = await read({
    ...feed(ownerEv("labeled", "reverted", 8)),
    ...prRoute(8, { labels: [{ name: "lane:red" }] }),
    ...checks(sha("8"), "yellow: held"),
  });
  assert.ok(r.ok);
  assert.equal(r.yellow, 1);
  assert.equal(r.green, 0);
});

test("read: an escape maps to the lane of the PR it names", async () => {
  const r = await read({
    ...feed(ownerEv("labeled", "escaped-bug", 30)),
    ...prRoute(30, { body: "fix\n\nEscape-of: #12" }),
    ...prRoute(12),
    ...checks(sha("0"), "green: cleared"),
    ...checks(sha("2"), "yellow: held"),
  });
  assert.ok(r.ok);
  assert.equal(r.yellow, 1);
  assert.equal(r.green, 0);
});

test("read: a missing or unparsable verdict fails closed", async () => {
  for (const title of [null, "evaluating", "nonsense"]) {
    const r = await read({
      ...feed(ownerEv("labeled", "reverted", 8)),
      ...prRoute(8),
      ...checks(sha("8"), title),
    });
    assert.equal(r.ok, false, String(title));
  }
  const unreadable = await read({
    ...feed(ownerEv("labeled", "reverted", 8)),
    ...prRoute(8),
  });
  assert.equal(unreadable.ok, false, "no check-run response at all");
});

test("read: events older than the window start are not read further", async () => {
  const old = ownerEv("labeled", "reverted", 8, "renonreis", BEFORE);
  const { client, calls } = fakeClient({
    ...demotionRoutes(REPO),
    ...feed(...Array.from({ length: 99 }, () => ownerEv("labeled", "bug", 1)), old),
  });
  const r = await readDemotions(client, REPO, "main", OWNERS);
  assert.ok(r.ok);
  assert.equal(r.green, 0);
  assert.equal(calls.filter((c) => c.path.includes("/issues/events")).length, 1);
});

test("read: a request failure gives every lane N1", async () => {
  const r = await read({
    [`GET ${eventsPath(REPO)}`]: () => {
      throw new Error("boom");
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(" "), /boom/);
  const nothing = await read({
    [`GET /repos/${REPO}/commits?path=policy/levels.json&sha=main&per_page=1`]: undefined,
  });
  assert.equal(nothing.ok, false);
  const noWindow = await read({
    [`GET /repos/${REPO}/commits?path=policy/levels.json&sha=main&per_page=1`]: [],
  });
  assert.equal(noWindow.ok, false);
});

test("read: more than 10 pages of events fails closed", async () => {
  const full = Array.from({ length: 100 }, () => ownerEv("labeled", "bug", 1));
  const pages = Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => [`GET ${eventsPath(REPO, i + 1)}`, full]),
  );
  const r = await read(pages);
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(" "), /10 pages/);
  // Ten full pages that reach the window start are fine.
  const ok = {
    ...pages,
    [`GET ${eventsPath(REPO, 10)}`]: [...full.slice(1), ownerEv("labeled", "bug", 1, "x", BEFORE)],
  };
  assert.equal((await read(ok)).ok, true);
});

test("read: an owner label event that cannot be resolved fails closed", async () => {
  const noIssue = { ...ownerEv("labeled", "reverted", 8), issue: null };
  assert.equal((await read(feed(noIssue))).ok, false);
  const noDate = { ...ownerEv("labeled", "reverted", 8), created_at: "garbage" };
  assert.equal((await read(feed(noDate))).ok, false);
});

test("demotion: an escaped-bug PR that names no Escape-of is the escape of itself", () => {
  const r = computeDemotions(
    base({
      escaped: [
        pr({
          number: 14,
          lane: "yellow",
          events: [ev("labeled", "escaped-bug", "renonreis")],
          target: undefined,
        }),
      ],
    }),
  );
  assert.ok(r.ok);
  assert.equal(r.yellow, 1);
  assert.equal(r.green, 0);
  assert.deepEqual(r.reasons, ["yellow demoted by 1 (escape PR #14 of PR #14)"]);
  // The label text stays readable by the report.
  assert.deepEqual(incidentsFromDemotion(r), {
    ok: true,
    incidents: [{ lane: "yellow", kind: "escape", pr: 14 }],
    green: 0,
    yellow: 1,
  });
  // A self-escape and an escape that names the same PR count once.
  const twice = computeDemotions(
    base({
      escaped: [
        pr({ number: 14, events: [ev("labeled", "escaped-bug", "renonreis")], target: undefined }),
        pr({
          number: 30,
          events: [ev("labeled", "escaped-bug", "renonreis")],
          target: { number: 14, lane: "green" },
        }),
      ],
    }),
  );
  assert.ok(twice.ok);
  assert.equal(twice.green, 1);
});

test("read: an escaped-bug PR with no Escape-of takes its own lane from its check run", async () => {
  const r = await read({
    ...feed(ownerEv("labeled", "escaped-bug", 30)),
    ...prRoute(30, { body: "an unplanned bug" }),
    ...checks(sha("0"), "yellow: held"),
  });
  assert.ok(r.ok);
  assert.equal(r.yellow, 1);
  assert.equal(r.green, 0);
  assert.deepEqual(r.reasons, ["yellow demoted by 1 (escape PR #30 of PR #30)"]);
});

test("read: an Escape-of line that cannot be read fails closed instead of becoming a self-escape", async () => {
  for (const body of [
    "Escape-of: #1\nEscape-of: #2",
    "Escape-of: #x",
    "see Escape-of: #12 inline",
  ]) {
    const r = await read({
      ...feed(ownerEv("labeled", "escaped-bug", 30)),
      ...prRoute(30, { body }),
      ...checks(sha("0"), "green: cleared"),
    });
    assert.equal(r.ok, false, body);
  }
  const noLane = await read({
    ...feed(ownerEv("labeled", "escaped-bug", 30)),
    ...prRoute(30),
  });
  assert.equal(noLane.ok, false, "no verdict lane for the PR itself");
});
