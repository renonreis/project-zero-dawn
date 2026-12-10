import assert from "node:assert/strict";
import { test } from "node:test";
import { type IncidentRead, isAgentPr, toFinal } from "../src/report/facts.ts";
import { computeMetrics, renderMarkdown } from "../src/report/metrics.ts";
import { readMergedBotPrs } from "../src/report/read.ts";
import { BOT_LOGIN } from "../src/sobeck/config.ts";
import { agentPr, botMessage, daysAgo, finalRecord, NOW, REPO } from "./report-fixtures.ts";
import { fakeClient } from "./sobeck/helpers.ts";

const none: IncidentRead = { ok: true, incidents: [], green: 0, yellow: 0 };
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const rowOf = (m: ReturnType<typeof computeMetrics>, lane: string) =>
  m.rows.find((r) => r.lane === lane);

test("metrics: eval records are excluded", () => {
  const m = computeMetrics(
    [finalRecord(), finalRecord({ kind: "eval", tokens: { output: 5000 }, pr: undefined })],
    [agentPr(1, { mergedAt: daysAgo(1) })],
    none,
    NOW,
    30,
    { repo: REPO },
  );
  assert.equal(rowOf(m, "green")?.runs, 1);
  assert.equal(rowOf(m, "green")?.estimatedQuota.outputTokens, 100);
});

test("metrics: first-pass rate is final records with a PR and no retries over those with a PR", () => {
  const records = [
    finalRecord({ pr: url(1), retries: 0 }),
    finalRecord({ pr: url(2), retries: 2 }),
    finalRecord({ pr: url(3), retries: 0 }),
    finalRecord({ pr: undefined, retries: 0, outcome: "stage_failed" }), // no PR: not counted
  ];
  const prs = [1, 2, 3].map((n) => agentPr(n, { mergedAt: daysAgo(1) }));
  const row = rowOf(computeMetrics(records, prs, none, NOW, 30, { repo: REPO }), "green");
  assert.equal(row?.agentPrsMerged, 3);
  assert.equal(row?.firstPassRate, 2 / 3);
  assert.equal(row?.meanRetries, 0.5); // (0 + 2 + 0 + 0) / 4 runs
});

test("metrics: output tokens per merged PR and the quota estimate", () => {
  const records = [
    finalRecord({ pr: url(1), tokens: { output: 300 } }),
    finalRecord({ pr: undefined, outcome: "usage_limit", tokens: { output: 100 } }),
    finalRecord({ pr: undefined, outcome: "usage_limit", tokens: { output: 0 } }),
  ];
  const prs = [agentPr(1, { mergedAt: daysAgo(1) }), agentPr(2, { mergedAt: daysAgo(1) })];
  const row = rowOf(computeMetrics(records, prs, none, NOW, 30, { repo: REPO }), "green");
  assert.equal(row?.outputTokensPerMergedPr, 200); // 400 / 2
  assert.deepEqual(row?.estimatedQuota, { outputTokens: 400, usageLimitStops: 2 });
});

test("metrics: a PR with no SOBECK lane is listed as unknown, never guessed", () => {
  const prs = [agentPr(1, { mergedAt: daysAgo(1), lane: undefined })];
  const m = computeMetrics([finalRecord({ pr: url(1) })], prs, none, NOW, 30, { repo: REPO });
  assert.equal(rowOf(m, "unknown")?.agentPrsMerged, 1);
  assert.equal(rowOf(m, "unknown")?.runs, 1, "its run follows the PR into unknown");
  assert.equal(rowOf(m, "green"), undefined);
  assert.deepEqual(m.unknownLanePrs, [{ repo: REPO, number: 1 }]);
  assert.match(renderMarkdown(m), /listed as unknown.*#1/);
});

test("metrics: a PR that is not an agent PR is excluded", () => {
  const human = agentPr(1, { mergedAt: daysAgo(1), author: "renonreis" });
  const noTrailer = agentPr(2, {
    mergedAt: daysAgo(1),
    commits: [{ login: BOT_LOGIN, message: "feat: no trailers\n" }],
  });
  const badFunction = agentPr(3, {
    mergedAt: daysAgo(1),
    commits: [{ login: BOT_LOGIN, message: botMessage("zeus") }],
  });
  const noCommits = agentPr(4, { mergedAt: daysAgo(1), commits: [] });
  const good = agentPr(5, { mergedAt: daysAgo(1) });
  const mixed = agentPr(6, {
    mergedAt: daysAgo(1),
    commits: [
      { login: BOT_LOGIN, message: botMessage() },
      { login: BOT_LOGIN, message: "oops\n" },
    ],
  });
  const ownerCommitToo = agentPr(7, {
    mergedAt: daysAgo(1),
    commits: [
      { login: BOT_LOGIN, message: botMessage() },
      { login: "renonreis", message: "fix by hand\n" },
    ],
  });
  assert.deepEqual(
    [human, noTrailer, badFunction, noCommits, good, mixed, ownerCommitToo].map(isAgentPr),
    [false, false, false, false, true, false, true],
  );
  const m = computeMetrics(
    [],
    [human, noTrailer, badFunction, noCommits, good, mixed, ownerCommitToo],
    none,
    NOW,
    30,
    { repo: REPO },
  );
  assert.equal(rowOf(m, "green")?.agentPrsMerged, 2);
});

test("metrics: PRs merged outside the window are not counted", () => {
  const m = computeMetrics([], [agentPr(1, { mergedAt: daysAgo(40) })], none, NOW, 30, {
    repo: REPO,
  });
  assert.deepEqual(m.rows, []);
});

test("metrics: reverts and escapes per lane, and null when they cannot be read", () => {
  const prs = [agentPr(1, { mergedAt: daysAgo(1) })];
  const incidents: IncidentRead = {
    ok: true,
    incidents: [
      { lane: "green", kind: "revert", pr: 1 },
      { lane: "green", kind: "escape", pr: 1 },
    ],
    green: 2,
    yellow: 0,
  };
  const row = rowOf(computeMetrics([], prs, incidents, NOW, 30, { repo: REPO }), "green");
  assert.equal(row?.reverts, 1);
  assert.equal(row?.escapes, 1);
  const broken = computeMetrics([], prs, { ok: false, reasons: ["boom"] }, NOW, 30, { repo: REPO });
  assert.equal(rowOf(broken, "green")?.reverts, null);
  assert.match(renderMarkdown(broken), /could not be read: boom/);
});

test("metrics: with no escapes labelled the report says so, and says it proves nothing", () => {
  const text = renderMarkdown(
    computeMetrics([], [agentPr(1, { mergedAt: daysAgo(1) })], none, NOW, 30, { repo: REPO }),
  );
  assert.match(text, /no escapes labelled in 30 days\. This is not proof that nothing escaped\./);
  assert.match(text, /estimate/);
  const withEscape: IncidentRead = {
    ok: true,
    incidents: [{ lane: "green", kind: "escape", pr: 1 }],
    green: 1,
    yellow: 0,
  };
  const other = renderMarkdown(
    computeMetrics([], [agentPr(1, { mergedAt: daysAgo(1) })], withEscape, NOW, 30, { repo: REPO }),
  );
  assert.doesNotMatch(other, /no escapes labelled/);
});

test("metrics: the reader searches the bot's merged PRs and reads commits and the SOBECK lane", async () => {
  const sha = "a".repeat(40);
  const { client, calls } = fakeClient({
    [`GET /search/issues?q=repo:${REPO}+is:pr+is:merged+author:app/zd-factory-bot+merged:>=2026-11-10&per_page=100&page=1`]:
      { items: [{ number: 4 }, { number: 5 }] },
    [`GET /repos/${REPO}/pulls/4`]: {
      number: 4,
      merged_at: daysAgo(3),
      additions: 7,
      deletions: 1,
      user: { login: BOT_LOGIN },
      head: { sha },
    },
    [`GET /repos/${REPO}/pulls/5`]: { number: 5, merged_at: null, head: { sha } }, // not merged
    [`GET /repos/${REPO}/pulls/4/commits`]: [
      { author: { login: BOT_LOGIN }, commit: { message: botMessage() } },
    ],
    [`GET /repos/${REPO}/commits/${sha}/check-runs?check_name=sobeck`]: {
      check_runs: [
        {
          id: 9,
          external_id: "sobeck-gate",
          app: { slug: "github-actions" },
          output: { title: "yellow: held" },
        },
      ],
    },
  });
  const prs = await readMergedBotPrs(client, REPO, new Date(NOW.getTime() - 30 * 86_400_000));
  assert.equal(prs.length, 1);
  assert.equal(prs[0]?.lane, "yellow");
  assert.equal(prs[0]?.additions, 7);
  assert.ok(isAgentPr(prs[0] as never));
  assert.ok(
    calls.every((c) => c.method === "GET"),
    "read-only",
  );
});

test("metrics: a failed read throws instead of giving a partial list", async () => {
  const { client } = fakeClient({});
  await assert.rejects(readMergedBotPrs(client, REPO, NOW), /cannot be read/);
});

test("metrics: open suspects are counted per lane and listed in JSON and markdown", () => {
  const suspects = {
    ok: true as const,
    suspects: [
      {
        pr: 4,
        lane: "green" as const,
        kind: "rework" as const,
        detail: "lines changed by abc1234",
        at: "x",
      },
      { pr: 6, lane: "yellow" as const, kind: "eval" as const, detail: "eval regression", at: "y" },
    ],
    dismissed: 2,
    confirmed: 1,
    notes: ["eval regression: ambiguous"],
  };
  const m = computeMetrics([], [], none, NOW, 30, { repo: REPO, suspects });
  assert.deepEqual(m.suspects?.openByLane, { green: 1, yellow: 1, red: 0, unknown: 0 });
  assert.equal(m.suspects?.open.length, 2);
  assert.equal(m.suspectsError, undefined);
  const md = renderMarkdown(m);
  assert.match(md, /Open suspect escapes: 2 \(green 1, yellow 1/);
  assert.match(md, /Dismissed: 2, confirmed: 1/);
  assert.match(md, /- #4 \(green, rework\): lines changed by abc1234/);
  assert.match(md, /- note: eval regression: ambiguous/);
});

test("metrics: unreadable suspects are said, and not reading them leaves no section", () => {
  const bad = computeMetrics([], [], none, NOW, 30, {
    repo: REPO,
    suspects: { ok: false, reasons: ["boom"] },
  });
  assert.equal(bad.suspects, null);
  assert.equal(bad.suspectsError, "boom");
  assert.match(renderMarkdown(bad), /Suspect escapes could not be read: boom/);
  const unread = computeMetrics([], [], none, NOW, 30, { repo: REPO });
  assert.equal(unread.suspects, null);
  assert.doesNotMatch(renderMarkdown(unread), /suspect/i);
});

test("toFinal: the suite record of an eval run on main is ignored", () => {
  const suite = {
    kind: "eval",
    phase: "suite",
    subject: "main",
    sha: "a".repeat(40),
    at: daysAgo(1),
    comparisons: [{ id: "e", verdict: "regression" }],
  };
  assert.equal(toFinal(suite), undefined);
  const m = computeMetrics([suite, finalRecord()], [], none, NOW, 30, { repo: REPO });
  assert.equal(
    m.rows.reduce((n, r) => n + r.runs, 0),
    1,
  );
});
