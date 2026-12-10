import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevels } from "../src/policy/levels.ts";
import { type IncidentRead, incidentsFromDemotion, type PrFact } from "../src/report/facts.ts";
import {
  evaluatePromotion,
  PROMOTION_MIN_AGE_DAYS,
  PROMOTION_MIN_PRS,
} from "../src/report/promotion.ts";
import { noSuspects, type Suspect } from "../src/report/suspects.ts";
import { computeDemotions, type DemotionFacts } from "../src/sobeck/demotion.ts";
import { agentPr, daysAgo, NOW, REPO } from "./report-fixtures.ts";

const levels = (green: number, yellow: number) =>
  parseLevels(JSON.stringify({ version: 1, repos: { [REPO]: { green, yellow } } }));
const clean: IncidentRead = { ok: true, incidents: [], green: 0, yellow: 0 };
const LEVELS_AT = daysAgo(60);

// `n` PRs of `lane`, numbered from 1, merged `age` days ago (a day apart).
const batch = (n: number, age = 20, lane = "green"): PrFact[] =>
  Array.from({ length: n }, (_, i) => agentPr(i + 1, { lane, mergedAt: daysAgo(age + i * 0.01) }));

function run(over: Partial<Parameters<typeof evaluatePromotion>[0]> = {}) {
  return evaluatePromotion({
    repo: REPO,
    now: NOW,
    levels: levels(1, 1),
    levelsChangedAt: LEVELS_AT,
    incidents: clean,
    suspects: noSuspects,
    prs: batch(20),
    ...over,
  });
}
const green = (r: ReturnType<typeof run>) => r.find((l) => l.lane === "green");
const yellow = (r: ReturnType<typeof run>) => r.find((l) => l.lane === "yellow");

test("promotion: the thresholds are 20 PRs and 14 days", () => {
  assert.equal(PROMOTION_MIN_PRS, 20);
  assert.equal(PROMOTION_MIN_AGE_DAYS, 14);
});

test("promotion: 19 PRs do not qualify, 20 do", () => {
  assert.equal(green(run({ prs: batch(19) }))?.qualifies, false);
  const ok = green(run({ prs: batch(20) }));
  assert.equal(ok?.qualifies, true);
  assert.equal(ok?.target, 2);
  assert.equal(ok?.prs.length, 20);
});

test("promotion: a PR merged 13 days ago does not count, 15 days ago does", () => {
  const young = [...batch(19), agentPr(99, { mergedAt: daysAgo(13) })];
  const old = [...batch(19), agentPr(99, { mergedAt: daysAgo(15) })];
  assert.equal(green(run({ prs: young }))?.qualifies, false);
  assert.equal(green(run({ prs: old }))?.qualifies, true);
  // Exactly 14 days is old enough.
  const edge = [...batch(19), agentPr(99, { mergedAt: daysAgo(14) })];
  assert.equal(green(run({ prs: edge }))?.qualifies, true);
});

test("promotion: a PR merged before the last levels change does not count", () => {
  const prs = [...batch(19), agentPr(99, { mergedAt: daysAgo(70) })];
  assert.equal(green(run({ prs }))?.qualifies, false);
  // One merged exactly at the change is not after it.
  const same = [...batch(19), agentPr(99, { mergedAt: LEVELS_AT })];
  assert.equal(green(run({ prs: same }))?.qualifies, false);
});

test("promotion: non-agent PRs and other lanes do not count", () => {
  const human = agentPr(98, { author: "renonreis" });
  const yel = agentPr(97, { lane: "yellow" });
  const unknown = agentPr(96, { lane: undefined });
  assert.equal(green(run({ prs: [...batch(19), human, yel, unknown] }))?.qualifies, false);
});

// A revert of PR 3 (merged 20 days ago), `daysAfter` days after the merge, read through
// SOBECK's demotion code like the real command does.
function revertAt(daysAfter: number): IncidentRead {
  const merged = Date.parse(daysAgo(20));
  const facts: DemotionFacts = {
    codeOwners: ["renonreis"],
    windowStart: LEVELS_AT,
    revertCommits: [
      {
        date: new Date(merged + daysAfter * 86_400_000).toISOString(),
        target: "abc1234",
        pull: { number: 3, lane: "green" },
      },
    ],
    reverted: [],
    escaped: [],
  };
  return incidentsFromDemotion(computeDemotions(facts));
}

test("promotion: a revert blocks, whether it came on day 13 or day 15 after the merge", () => {
  // Late reverts are not forgiven: the 14 days only say when a PR may count.
  for (const day of [13, 15]) {
    const r = green(run({ incidents: revertAt(day) }));
    assert.equal(r?.qualifies, false, `revert on day ${day}`);
    assert.match(r?.reasons.join() ?? "", /#3/);
  }
});

test("promotion: an escape outside the levels window is not an incident, one inside blocks", () => {
  const escapeFacts = (createdAt: string): DemotionFacts => ({
    codeOwners: ["renonreis"],
    windowStart: LEVELS_AT,
    revertCommits: [],
    reverted: [],
    escaped: [
      {
        number: 50,
        createdAt,
        mergedAt: createdAt,
        events: [{ event: "labeled", label: "escaped-bug", actor: "renonreis", createdAt }],
        target: { number: 3, lane: "green" },
        lane: "green",
      },
    ],
  });
  const outside = incidentsFromDemotion(computeDemotions(escapeFacts(daysAgo(90))));
  assert.deepEqual(outside, { ok: true, incidents: [], green: 0, yellow: 0 });
  assert.equal(green(run({ incidents: outside }))?.qualifies, true);
  const inside = incidentsFromDemotion(computeDemotions(escapeFacts(daysAgo(5))));
  assert.equal(inside.ok && inside.incidents[0]?.kind, "escape");
  assert.equal(green(run({ incidents: inside }))?.qualifies, false);
});

test("promotion: after a demotion the proposal is effective + 1, never file + 1", () => {
  // File 2, one demotion: effective 1, so the target is 2 (file + 1 would be 3).
  const demoted: IncidentRead = {
    ok: true,
    incidents: [{ lane: "green", kind: "revert", pr: 500 }], // a PR outside the set
    green: 1,
    yellow: 0,
  };
  const r = green(run({ levels: levels(2, 2), incidents: demoted }));
  assert.equal(r?.fileLevel, 2);
  assert.equal(r?.effectiveLevel, 1);
  assert.equal(r?.target, 2);
  assert.equal(r?.qualifies, true);
  assert.equal(r?.noop, true, "the file already says 2, so a PR would change nothing");
  // Yellow at file 3 with two demotions: effective 1, target 2 (file + 1 would be 4).
  const y = yellow(
    run({
      levels: levels(2, 3),
      prs: batch(20, 20, "yellow"),
      incidents: { ok: true, incidents: [], green: 0, yellow: 2 },
    }),
  );
  assert.equal(y?.effectiveLevel, 1);
  assert.equal(y?.target, 2);
  // A file level of 1 and a demotion stay at effective 1, target 2.
  assert.equal(
    green(run({ incidents: { ok: true, incidents: [], green: 3, yellow: 0 } }))?.target,
    2,
  );
});

test("promotion: green never moves past 2, with or without the yellow switch", () => {
  for (const yellowAutoEnabled of [true, false]) {
    const r = run({
      levels: levels(2, 2),
      prs: [...batch(40, 20, "green"), ...batch(40, 20, "yellow")],
      yellowAutoEnabled,
    });
    assert.equal(green(r)?.qualifies, false);
    assert.equal(green(r)?.target, undefined);
    assert.match(green(r)?.reasons.join(";") ?? "", /effective level is 2: no legal move up/);
  }
});

test("promotion: yellow 2 to 3 needs 20 mature yellow PRs, and the switch on", () => {
  const at2 = { levels: levels(2, 2), yellowAutoEnabled: true };
  const no19 = yellow(run({ ...at2, prs: batch(19, 20, "yellow") }));
  assert.equal(no19?.qualifies, false);
  assert.match(no19?.reasons.join(";") ?? "", /19 agent PR/);
  const ok = yellow(run({ ...at2, prs: batch(20, 20, "yellow") }));
  assert.equal(ok?.qualifies, true);
  assert.equal(ok?.effectiveLevel, 2);
  assert.equal(ok?.target, 3);
  assert.equal(ok?.noop, false);
  // The real switch is on, so the default offers the move too.
  assert.equal(yellow(run({ levels: levels(2, 2), prs: batch(20, 20, "yellow") }))?.target, 3);
});

test("promotion: yellow 2 to 3 is not offered while the switch is off", () => {
  const r = yellow(
    run({ levels: levels(2, 2), prs: batch(40, 20, "yellow"), yellowAutoEnabled: false }),
  );
  assert.equal(r?.qualifies, false);
  assert.equal(r?.target, undefined);
  assert.match(r?.reasons.join(";") ?? "", /switched off/);
});

test("promotion: yellow 2 to 3 keeps the revert, escape and suspect blocks, and the green PRs do not count", () => {
  const at2 = { levels: levels(2, 2), yellowAutoEnabled: true };
  const mixed = run({ ...at2, prs: [...batch(40, 20, "green"), ...batch(10, 20, "yellow")] });
  assert.equal(yellow(mixed)?.qualifies, false);
  const reverted = run({
    ...at2,
    prs: batch(20, 20, "yellow"),
    incidents: {
      ok: true,
      incidents: [{ lane: "yellow", kind: "revert", pr: 3 }],
      green: 0,
      yellow: 0,
    },
  });
  assert.equal(yellow(reverted)?.qualifies, false);
  assert.match(yellow(reverted)?.reasons.join(";") ?? "", /#3/);
});

test("promotion: yellow at 3 has no move up, and a yellow demoted to 2 offers 3 as a no-op", () => {
  const at3 = yellow(
    run({ levels: levels(2, 3), prs: batch(40, 20, "yellow"), yellowAutoEnabled: true }),
  );
  assert.equal(at3?.qualifies, false);
  const demoted = yellow(
    run({
      levels: levels(2, 3),
      prs: batch(20, 20, "yellow"),
      incidents: { ok: true, incidents: [], green: 0, yellow: 1 },
      yellowAutoEnabled: true,
    }),
  );
  assert.equal(demoted?.effectiveLevel, 2);
  assert.equal(demoted?.target, 3);
  assert.equal(demoted?.noop, true);
});

test("promotion: yellow 1 to 2 is proposed", () => {
  const r = yellow(run({ prs: batch(20, 20, "yellow") }));
  assert.equal(r?.qualifies, true);
  assert.equal(r?.target, 2);
});

test("promotion: a read error proposes nothing", () => {
  const prs = [...batch(30, 20, "green"), ...batch(30, 20, "yellow")];
  const failed = run({ prs, incidents: { ok: false, reasons: ["events unreadable"] } });
  assert.ok(failed.every((l) => !l.qualifies && l.target === undefined));
  assert.match(failed[0]?.reasons.join() ?? "", /unreadable/);
  const badLevels = run({ prs, levels: parseLevels("{nope") });
  assert.ok(badLevels.every((l) => !l.qualifies));
  const noRepo = run({ prs, levels: parseLevels('{"version":1,"repos":{}}') });
  assert.ok(noRepo.every((l) => !l.qualifies));
  const noDate = run({ prs, levelsChangedAt: undefined });
  assert.ok(noDate.every((l) => !l.qualifies));
});

test("promotion: incidents are read back from SOBECK's demotion reasons, or refused", () => {
  const ok = incidentsFromDemotion({
    ok: true,
    green: 3,
    yellow: 0,
    reasons: ["green demoted by 3 (revert of PR #4, reverted PR #5, escape PR #9 of PR #4)"],
  });
  assert.deepEqual(ok.ok && ok.incidents, [
    { lane: "green", kind: "revert", pr: 4 },
    { lane: "green", kind: "revert", pr: 5 },
    { lane: "green", kind: "escape", pr: 4 },
  ]);
  const mismatch = incidentsFromDemotion({ ok: true, green: 2, yellow: 0, reasons: [] });
  assert.equal(mismatch.ok, false);
  const garbled = incidentsFromDemotion({
    ok: true,
    green: 1,
    yellow: 0,
    reasons: ["green demoted by 1 (something new)"],
  });
  assert.equal(garbled.ok, false);
  assert.equal(incidentsFromDemotion({ ok: false, reasons: ["x"] }).ok, false);
});

const suspect = (pr: number, over: Partial<Suspect> = {}): Suspect => ({
  pr,
  lane: "green",
  kind: "rework",
  detail: "d",
  at: daysAgo(3),
  ...over,
});
const open = (...suspects: Suspect[]) => ({
  ok: true as const,
  suspects,
  dismissed: 0,
  confirmed: 0,
  notes: [],
});

test("promotion: an open suspect on a PR of the lane blocks, and says how to resolve it", () => {
  const r = green(run({ suspects: open(suspect(3, { kind: "criterion" })) }));
  assert.equal(r?.qualifies, false);
  assert.match(
    r?.reasons.join() ?? "",
    /open suspect on #3 \(criterion\) — label it not-escape or escaped-bug/,
  );
});

test("promotion: a suspect of another lane, or on a PR outside the lane's set, does not block", () => {
  const elsewhere = open(suspect(3, { lane: "yellow" }), suspect(999));
  assert.equal(green(run({ suspects: elsewhere }))?.qualifies, true);
  // The yellow lane has no PRs here, so the yellow suspect there changes nothing about green.
  assert.equal(yellow(run({ suspects: open(suspect(3, { lane: "yellow" })) }))?.qualifies, false);
});

test("promotion: unreadable suspects block both lanes", () => {
  const r = run({ suspects: { ok: false, reasons: ["git blame failed"] } });
  for (const lane of [green(r), yellow(r)]) {
    assert.equal(lane?.qualifies, false);
    assert.match(lane?.reasons.join() ?? "", /suspects unreadable: git blame failed/);
  }
});
