// F4.5.3: the choices list, the final-record field and the report metric.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type Choice,
  MAX_CHOICES,
  mergeChoices,
  parseStageOutput,
  readChoices,
} from "../src/gaia/schemas.ts";
import { type IncidentRead, toFinal } from "../src/report/facts.ts";
import { computeMetrics, renderMarkdown } from "../src/report/metrics.ts";
import { agentPr, daysAgo, finalRecord, NOW, REPO } from "./report-fixtures.ts";

const none: IncidentRead = { ok: true, incidents: [], green: 0, yellow: 0 };
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const b = (text: string): Choice => ({ kind: "behaviour", text });
const i = (text: string): Choice => ({ kind: "implementation", text });

test("choices: a list is read, empty is valid, and every malformed form is refused whole", () => {
  assert.deepEqual(readChoices({ choices: [] }), { ok: true, list: [] });
  assert.deepEqual(readChoices({ choices: [b("a"), i("b")] }), {
    ok: true,
    list: [b("a"), i("b")],
  });
  for (const bad of [
    undefined,
    {},
    "x",
    [null],
    [{ kind: "other", text: "t" }],
    [{ kind: "behaviour", text: " " }],
    [{ kind: "behaviour", text: 3 }],
    [{ kind: "behaviour", text: "t".repeat(301) }],
    Array.from({ length: MAX_CHOICES + 1 }, () => b("t")),
    [b("ok"), { kind: "behaviour" }],
  ]) {
    assert.equal(readChoices({ choices: bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(readChoices({ choices: [b("t".repeat(300))] }).ok, true, "300 is the cap");
  assert.equal(readChoices({ choices: Array.from({ length: 30 }, (_, n) => b(`${n}`)) }).ok, true);
});

test("choices: develop and test must give the list while the flag is on; scope and document need none", () => {
  const msg = (extra: object) => JSON.stringify({ summary: "s", ...extra });
  for (const stage of ["develop", "test"] as const) {
    assert.equal(parseStageOutput(stage, msg({}), { direction: true }).ok, false);
    assert.equal(parseStageOutput(stage, msg({ choices: [b("x")] }), { direction: true }).ok, true);
    const off = parseStageOutput(stage, msg({}), { direction: false });
    assert.ok(off.ok, "the flag off reads a missing list as empty");
    const worse = parseStageOutput(stage, msg({ choices: "x" }), { direction: false });
    assert.ok(worse.ok);
    if (worse.ok) assert.deepEqual((worse.value as { choices: Choice[] }).choices, []);
  }
  const doc = parseStageOutput("document", msg({}), { direction: true });
  assert.ok(doc.ok);
  const bad = parseStageOutput("develop", msg({ choices: [{ kind: "x", text: "t" }] }), {
    direction: true,
  });
  assert.ok(!bad.ok);
  if (!bad.ok) assert.match(bad.errors.join(), /choices\[0\]\.kind/);
});

test("choices: merging drops repeats of the same kind and text, and keeps the first 30", () => {
  assert.deepEqual(mergeChoices([b("a")], [b("a"), i("a"), b("c")]), [b("a"), i("a"), b("c")]);
  const full = Array.from({ length: 29 }, (_, n) => b(`${n}`));
  assert.equal(mergeChoices(full, [b("x"), b("y"), b("z")]).length, 30);
  assert.deepEqual(mergeChoices(full, [b("x"), b("y")]).slice(29), [b("x")]);
});

test("final record: toFinal reads the choices counts, and anything odd reads as no count", () => {
  const f = (choices: unknown) => toFinal(finalRecord({ choices }))?.choices;
  assert.deepEqual(f({ implementation: 2, behaviour: 1 }), { implementation: 2, behaviour: 1 });
  assert.deepEqual(f({ implementation: 0, behaviour: 0 }), { implementation: 0, behaviour: 0 });
  for (const odd of [
    undefined,
    null,
    "x",
    {},
    { behaviour: 1 },
    { implementation: -1, behaviour: 1 },
    { implementation: 1.5, behaviour: 1 },
    { implementation: "1", behaviour: 1 },
  ]) {
    assert.equal(f(odd), undefined, JSON.stringify(odd));
  }
});

const metricsOf = (records: unknown[], prs: ReturnType<typeof agentPr>[]) =>
  computeMetrics(records, prs, none, NOW, 30, { repo: REPO });
const green = (m: ReturnType<typeof metricsOf>) => m.rows.find((r) => r.lane === "green");

test("metrics: behaviour choices per merged agent PR, with the PRs the mean covers", () => {
  const m = metricsOf(
    [
      finalRecord({ pr: url(1), choices: { implementation: 3, behaviour: 2 } }),
      finalRecord({ pr: url(2), choices: { implementation: 0, behaviour: 4 } }),
      finalRecord({ pr: url(3) }), // an older run: no count, so the PR is not covered
    ],
    [1, 2, 3].map((n) => agentPr(n, { mergedAt: daysAgo(1) })),
  );
  assert.equal(green(m)?.agentPrsMerged, 3);
  assert.equal(green(m)?.behaviourChoicesPerPr, 3);
  assert.equal(green(m)?.choicesPrs, 2);
});

test("metrics: the latest run of a PR counts once, and a PR that did not merge as an agent PR does not count", () => {
  const m = metricsOf(
    [
      finalRecord({
        pr: url(1),
        startedAt: daysAgo(3),
        choices: { implementation: 0, behaviour: 9 },
      }),
      finalRecord({
        pr: url(1),
        startedAt: daysAgo(2),
        choices: { implementation: 0, behaviour: 1 },
      }),
      finalRecord({ pr: url(2), choices: { implementation: 0, behaviour: 50 } }), // not merged
      finalRecord({ pr: url(3), choices: { implementation: 0, behaviour: 50 } }), // merged long ago
    ],
    [agentPr(1, { mergedAt: daysAgo(1) }), agentPr(3, { mergedAt: daysAgo(90) })],
  );
  assert.equal(green(m)?.behaviourChoicesPerPr, 1);
  assert.equal(green(m)?.choicesPrs, 1);
});

test("metrics: no counted PR means n/a, not zero; parked runs are counted per lane", () => {
  const m = metricsOf(
    [
      finalRecord({ pr: undefined, outcome: "needs_answers", lane: "green" }),
      finalRecord({ pr: undefined, outcome: "needs_answers", lane: "green" }),
      finalRecord({ pr: undefined, outcome: "needs_answers", lane: "red" }),
      finalRecord({ pr: url(1) }),
    ],
    [agentPr(1, { mergedAt: daysAgo(1) })],
  );
  assert.equal(green(m)?.behaviourChoicesPerPr, null);
  assert.equal(green(m)?.choicesPrs, 0);
  assert.equal(green(m)?.parkedRuns, 2);
  assert.equal(m.rows.find((r) => r.lane === "red")?.parkedRuns, 1);
  const text = renderMarkdown(m);
  assert.match(
    text,
    /\| Repo \| Lane \| Behaviour choices per merged PR \| PRs covered \| Parked runs \|/,
  );
  assert.match(text, /\| green \| n\/a \| 0 \| 2 \|/);
});

test("metrics: the report says hand-built PRs are not counted, and eval records are left out", () => {
  const m = metricsOf(
    [
      finalRecord({ pr: url(1), choices: { implementation: 0, behaviour: 2 } }),
      finalRecord({ kind: "eval", pr: url(1), choices: { implementation: 0, behaviour: 40 } }),
    ],
    [agentPr(1, { mergedAt: daysAgo(1) })],
  );
  assert.equal(green(m)?.behaviourChoicesPerPr, 2);
  const text = renderMarkdown(m);
  assert.match(text, /Only GAIA runs have a final record, so a PR opened by hand is not counted/);
  assert.match(text, /\| green \| 2 \| 1 \| 0 \|/);
});

test("prompts: develop and test ask for the choices list, in the goal and in done-when", () => {
  for (const stage of ["develop", "test"]) {
    const text = readFileSync(new URL(`../prompts/stages/${stage}.md`, import.meta.url), "utf8");
    const [goal = "", rest = ""] = text.split("## Effort");
    assert.match(goal, /`choices`/);
    assert.match(goal, /`behaviour` choice is anything a user, a caller or the gate could notice/);
    assert.match(goal, /safety/);
    assert.match(rest, /## Done when[\s\S]*"choices": \[\{"kind": "implementation" \| "behaviour"/);
    assert.match(rest, /At most 30/);
  }
});
