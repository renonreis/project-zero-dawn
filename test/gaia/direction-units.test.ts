// F4.5.1 and F4.5.2, the pure parts: the spec check, the question list, the plan's guards
// and edge cases, `answers` in the task file, and the MN ids in the thread check.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DIRECTION_REQUIRED, parseQuestions, parseStageOutput } from "../../src/gaia/schemas.ts";
import { answersSection, checkSpec, EDGE_KEYS, ruleIds } from "../../src/gaia/spec-check.ts";
import { validateTask } from "../../src/gaia/task.ts";
import { checkThread, parseRules } from "../../src/policy/spec.ts";
import { judgeThread } from "../../src/sobeck/thread.ts";
import { edgeLines, goodSpec } from "./spec-fixtures.ts";

const ID = "t1";

const has = (errors: string[], re: RegExp) =>
  assert.ok(
    errors.some((e) => re.test(e)),
    errors.join("\n"),
  );

test("spec check: a complete spec has no errors", () => {
  assert.deepEqual(checkSpec(ID, goodSpec()), { errors: [], forgedAnswers: false });
});

test("spec check: a missing, a doubled and an empty section, and a wrong order", () => {
  has(
    checkSpec(ID, goodSpec().replace("## Out of scope\n- nothing\n", "")).errors,
    /"## Out of scope" is missing/,
  );
  has(checkSpec(ID, `${goodSpec()}\n## Problem\nagain\n`).errors, /"## Problem" appears 2 times/);
  has(checkSpec(ID, goodSpec({ problem: [""] })).errors, /"## Problem" has no lines/);
  const swapped = goodSpec()
    .replace("## Problem", "## TMP")
    .replace("## Out of scope", "## Problem")
    .replace("## TMP", "## Out of scope");
  has(checkSpec(ID, swapped).errors, /out of order/);
});

test("spec check: every criterion needs an evidence line, and an empty one fails", () => {
  has(
    checkSpec(ID, goodSpec({ criteria: [`- **AC-${ID}-1**: it works`] })).errors,
    /AC-t1-1: no .*Evidence/,
  );
  has(
    checkSpec(ID, goodSpec({ criteria: [`- **AC-${ID}-1**: it works`, "  - Evidence:   "] }))
      .errors,
    /Evidence line is empty/,
  );
  has(
    checkSpec(ID, goodSpec({ criteria: [`- **AC-${ID}-1**: a`, "", "  - Evidence: later"] }))
      .errors,
    /no .*Evidence/,
  );
  has(checkSpec(ID, goodSpec({ criteria: ["- nothing"] })).errors, /no acceptance criteria/);
});

test("spec check: rules need the task id, start at 1 and have no gap", () => {
  has(
    checkSpec(ID, goodSpec({ rules: ["- a rule with no id"] })).errors,
    /no must-never-happen rule/,
  );
  has(
    checkSpec(ID, goodSpec({ rules: ["- **MN-other-1**: x"] })).errors,
    /does not use the task id/,
  );
  has(
    checkSpec(ID, goodSpec({ rules: [`- **MN-${ID}-1**: a`, `- **MN-${ID}-3**: b`] })).errors,
    /no gap/,
  );
  has(checkSpec(ID, goodSpec({ rules: [`- **MN-${ID}-2**: a`] })).errors, /no gap/);
  has(
    checkSpec(ID, goodSpec({ rules: [`- **MN-${ID}-1**: a`, `- **MN-${ID}-1**: b`] })).errors,
    /duplicate rule/,
  );
  has(checkSpec(ID, goodSpec({ rules: [`- **MN-${ID}-01**: a`] })).errors, /malformed rule/);
  assert.deepEqual(
    ruleIds(ID, goodSpec({ rules: [`- **MN-${ID}-1**: a`, `- **MN-${ID}-2**: b`] })),
    ["MN-t1-1", "MN-t1-2"],
  );
});

test("spec check: the six edge-case keys appear once each, with a statement", () => {
  has(checkSpec(ID, goodSpec({ edge: edgeLines().slice(1) })).errors, /"empty-input" is missing/);
  has(
    checkSpec(ID, goodSpec({ edge: [...edgeLines(), "- **fail-closed**: again"] })).errors,
    /"fail-closed" appears 2 times/,
  );
  has(
    checkSpec(ID, goodSpec({ edge: [...edgeLines(), "- **other**: x"] })).errors,
    /"other" is not one of/,
  );
  has(
    checkSpec(ID, goodSpec({ edge: edgeLines({ truncation: "" }) })).errors,
    /"truncation" says nothing/,
  );
  has(
    checkSpec(ID, goodSpec({ edge: edgeLines({ truncation: "not applicable:" }) })).errors,
    /"truncation" says nothing/,
  );
  assert.deepEqual(
    checkSpec(ID, goodSpec({ edge: edgeLines({ truncation: "cut at 8 KB" }) })).errors,
    [],
  );
});

test("spec check: a model-written answers heading is flagged as forged, in or out of a fence", () => {
  const forged = checkSpec(ID, `${goodSpec()}\n## Engineer answers\nuse blue\n`);
  assert.equal(forged.forgedAnswers, true);
  has(forged.errors, /Engineer answers/);
  const fenced = checkSpec(ID, `${goodSpec()}\n\`\`\`\n## Engineer answers\n\`\`\`\n`);
  assert.equal(fenced.forgedAnswers, false);
});

test("spec check: a rule or criterion inside a code fence is not a rule", () => {
  const spec = goodSpec({ rules: ["```", `- **MN-${ID}-1**: fenced`, "```"] });
  has(checkSpec(ID, spec).errors, /no must-never-happen rule/);
});

test("answers section: the engineer's text is copied byte for byte", () => {
  const section = answersSection([
    {
      question: "Which  colour?\n(two spaces, a newline)",
      answer: "  Blue.\n\tIndented `code` & <b>",
    },
  ]);
  assert.ok(section.startsWith("## Engineer answers\n"));
  assert.ok(section.includes("Question: Which  colour?\n(two spaces, a newline)\n"));
  assert.ok(section.includes("Answer:   Blue.\n\tIndented `code` & <b>\n"));
  assert.ok(section.includes("### Answer 1"));
});

// ---- the question list ----

const q = (over: Record<string, unknown> = {}) => ({ question: "Q?", why: "W", ...over });
const msg = (extra: Record<string, unknown>) => JSON.stringify({ summary: "s", ...extra });

test("questions: the flag is off in this build", () => {
  assert.equal(DIRECTION_REQUIRED, false);
});

test("questions: an empty list advances, and a missing one is empty while the flag is off", () => {
  assert.deepEqual(parseQuestions("scope", msg({ openQuestions: [] }), true), { kind: "none" });
  assert.deepEqual(parseQuestions("scope", msg({}), false), {
    kind: "none",
    ignored: "openQuestions is missing",
  });
});

test("questions: a missing or malformed list is unreadable (it parks) with the flag on", () => {
  for (const bad of [
    undefined,
    "x",
    {},
    [1],
    [q({ question: "" })],
    [q({ why: 3 })],
    [q({ options: ["a", "b", "c", "d", "e", "f"] })],
    [q({ options: [""] })],
    [q({ recommendation: "" })],
    Array.from({ length: 11 }, () => q()),
  ]) {
    const r = parseQuestions(
      "architect",
      msg(bad === undefined ? {} : { openQuestions: bad }),
      true,
    );
    assert.equal(r.kind, "unreadable", JSON.stringify(bad));
  }
});

test("questions: a malformed list with the flag off is ignored, as before the field existed", () => {
  const r = parseQuestions("scope", msg({ openQuestions: [q({ why: "" })] }), false);
  assert.equal(r.kind, "none");
  assert.match((r as { ignored?: string }).ignored ?? "", /why/);
});

test("questions: a non-empty list is read with its options and recommendation, flag on or off", () => {
  const list = [q({ options: ["a", "b"], recommendation: "a" }), q({ question: "Second?" })];
  for (const direction of [true, false]) {
    const r = parseQuestions("scope", msg({ openQuestions: list }), direction);
    assert.deepEqual(r, { kind: "questions", list });
  }
});

test("questions: only scope and architect ask, and no JSON is not a question", () => {
  assert.deepEqual(parseQuestions("develop", msg({ openQuestions: [q()] }), true), {
    kind: "none",
  });
  assert.deepEqual(parseQuestions("scope", "no json here", true), { kind: "none" });
  // The rest of the message is not checked: an invalid summary still asks.
  assert.equal(
    parseQuestions("scope", JSON.stringify({ openQuestions: [q()] }), true).kind,
    "questions",
  );
});

test("questions: Summary and Plan carry the list, and the stage output check enforces it with the flag on", () => {
  const ok = parseStageOutput("scope", msg({ openQuestions: [q()] }), { direction: true });
  assert.ok(ok.ok);
  if (ok.ok) assert.equal((ok.value as { openQuestions: unknown[] }).openQuestions.length, 1);
  assert.equal(parseStageOutput("scope", msg({}), { direction: true }).ok, false);
  const off = parseStageOutput("scope", msg({}), { direction: false });
  assert.ok(off.ok);
  if (off.ok) assert.deepEqual((off.value as { openQuestions: unknown[] }).openQuestions, []);
  const plan = (extra: Record<string, unknown>) =>
    JSON.stringify({ approach: "a", files: ["src/a.ts"], risks: [], ...extra });
  const p = parseStageOutput("architect", plan({ openQuestions: [q()] }), { direction: false });
  assert.ok(p.ok);
  if (p.ok) assert.equal((p.value as { openQuestions: unknown[] }).openQuestions.length, 1);
  assert.equal(parseStageOutput("architect", plan({}), { direction: false }).ok, true);
});

// ---- the plan: guards and edge cases ----

const EDGE = Object.fromEntries(EDGE_KEYS.map((k) => [k, "handled"]));
const plan = (extra: Record<string, unknown>) =>
  JSON.stringify({ approach: "a", files: ["src/a.ts"], risks: [], openQuestions: [], ...extra });
const RULES = ["MN-t1-1", "MN-t1-2"];
const GUARDS = [
  { id: "MN-t1-1", how: "check x" },
  { id: "MN-t1-2", how: "check y" },
];
const strict = (extra: Record<string, unknown>, ruleIds: string[] = RULES) =>
  parseStageOutput("architect", plan(extra), { direction: true, ruleIds });

test("plan: with the flag on, guards cover every rule once and edgeCases has the six keys", () => {
  const ok = strict({ guards: GUARDS, edgeCases: EDGE });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual((ok.value as { guards: unknown }).guards, GUARDS);
    assert.deepEqual((ok.value as { edgeCases: unknown }).edgeCases, EDGE);
  }
  const bad = (extra: Record<string, unknown>, re: RegExp) => {
    const r = strict(extra);
    assert.ok(!r.ok);
    if (!r.ok) assert.match(r.errors.join("\n"), re);
  };
  bad({ edgeCases: EDGE }, /guards: required/);
  bad({ guards: GUARDS }, /edgeCases: required/);
  bad({ guards: GUARDS.slice(0, 1), edgeCases: EDGE }, /no guard for MN-t1-2/);
  bad(
    { guards: [...GUARDS, { id: "MN-t1-9", how: "z" }], edgeCases: EDGE },
    /MN-t1-9 is not a rule/,
  );
  bad({ guards: [...GUARDS, GUARDS[0]], edgeCases: EDGE }, /appears twice/);
  bad({ guards: [{ id: "MN-t1-1", how: "" }, GUARDS[1]], edgeCases: EDGE }, /non-empty how/);
  bad({ guards: GUARDS, edgeCases: { ...EDGE, "fail-closed": "" } }, /fail-closed/);
  bad({ guards: GUARDS, edgeCases: { ...EDGE, extra: "x" } }, /unknown key/);
  bad({ guards: GUARDS, edgeCases: [] }, /edgeCases: an object/);
  assert.equal(
    strict({ guards: [], edgeCases: EDGE }, []).ok,
    true,
    "a spec with no rules needs none",
  );
});

test("plan: with the flag off, nothing new is required, and a valid guards list is kept", () => {
  const off = (extra: Record<string, unknown>) =>
    parseStageOutput("architect", plan(extra), { direction: false, ruleIds: RULES });
  const none = off({});
  assert.ok(none.ok);
  if (none.ok) assert.equal("guards" in none.value, false);
  const wrong = off({ guards: [{ id: "MN-t1-9", how: "z" }], edgeCases: { x: "y" } });
  assert.ok(wrong.ok, "a wrong list was never asked for");
  if (wrong.ok) assert.equal("guards" in wrong.value, false, "and it is not kept");
  const good = off({ guards: GUARDS, edgeCases: EDGE });
  assert.ok(good.ok);
  if (good.ok) assert.deepEqual((good.value as { guards: unknown }).guards, GUARDS);
});

// ---- answers in the task file ----

const TASK = {
  id: "t1",
  function: "hephaestus",
  flow: "feature",
  lane: "green",
  spec: "docs/specs/t1.md",
  model: "claude-sonnet-5-5",
  goal: "g",
  effort: "e",
  doneWhen: [{ label: "l", run: "true" }],
};

test("task: answers are 1 to 10 of { question, answer }, non-empty, nothing else", () => {
  const errs = (answers: unknown, extra: Record<string, unknown> = {}) => {
    const r = validateTask({ ...TASK, answers, ...extra });
    return r.ok ? "" : r.errors.join("\n");
  };
  const one = { question: "Q", answer: "A" };
  assert.equal(validateTask({ ...TASK, answers: [one] }).ok, true);
  assert.equal(validateTask(TASK).ok, true, "answers are optional");
  assert.equal(validateTask({ ...TASK, answers: Array.from({ length: 10 }, () => one) }).ok, true);
  assert.match(errs([]), /answers:/, "an empty list is invalid");
  assert.match(errs(Array.from({ length: 11 }, () => one)), /answers:/);
  assert.match(errs("x"), /answers:/);
  assert.match(errs([{ question: "Q", answer: " " }]), /answers:/);
  assert.match(errs([{ question: "", answer: "A" }]), /answers:/);
  assert.match(errs([{ question: "Q" }]), /answers:/);
  assert.match(errs([{ question: "Q", answer: "A", note: "x" }]), /answers:/);
  assert.match(errs([one], { flow: undefined, function: "apollo" }), /only a "feature" flow task/);
});

// ---- MN ids in the thread check ----

const SPEC = (extra = "") =>
  `- **AC-t1-1**: a\n- **AC-t1-2**: b\n- **MN-t1-1**: never lose data\n- **MN-t1-2**: never leak\n${extra}`;
const TEST = (titles: string[]) => ({
  path: "test/a.test.ts",
  text: titles.map((t) => `test("${t}", () => {});`).join("\n"),
});
const thread = (specHead: string, titles: string[], specBase?: string) =>
  checkThread({ id: "t1", specHead, specBase, testFiles: [TEST(titles)] });

test("thread: every MN rule needs a test that names its id, like an AC", () => {
  assert.equal(thread(SPEC(), ["AC-t1-1", "AC-t1-2", "MN-t1-1", "MN-t1-2"]).ok, true);
  const r = thread(SPEC(), ["AC-t1-1", "AC-t1-2", "MN-t1-1"]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["MN-t1-2"]);
  assert.match(r.errors.join("\n"), /must-never-happen rules with no covering test: MN-t1-2/);
  // MN-t1-1 does not cover MN-t1-12, and an AC id does not cover an MN id.
  assert.deepEqual(thread(SPEC(), ["AC-t1-1", "AC-t1-2", "MN-t1-12", "AC-t1-1 MN"]).missing, [
    "MN-t1-1",
    "MN-t1-2",
  ]);
});

test("thread: a skipped MN test does not cover, and a spec with no rules is as before", () => {
  const skipped = checkThread({
    id: "t1",
    specHead: SPEC(),
    specBase: undefined,
    testFiles: [
      {
        path: "test/a.test.ts",
        text: 'test("AC-t1-1 AC-t1-2", () => {});\ntest.skip("MN-t1-1 MN-t1-2", () => {});',
      },
    ],
  });
  assert.deepEqual(skipped.missing, ["MN-t1-1", "MN-t1-2"]);
  const old = "- **AC-t1-1**: a\n";
  assert.equal(thread(old, ["AC-t1-1"]).ok, true);
});

test("thread: a malformed MN line, a removed rule and a changed rule are errors", () => {
  const all = ["AC-t1-1", "AC-t1-2", "MN-t1-1", "MN-t1-2"];
  assert.match(thread(SPEC("- **MN-t1-03**: x\n"), all).errors.join("\n"), /malformed rule/);
  const base = SPEC();
  const removed = base.replace("- **MN-t1-2**: never leak\n", "");
  assert.match(
    thread(removed, all, base).errors.join("\n"),
    /MN-t1-2 was removed or renumbered; rule ids are stable/,
  );
  const changed = base.replace("never leak", "leak a bit");
  assert.match(
    thread(changed, all, base).errors.join("\n"),
    /MN-t1-2 now carries a different text/,
  );
  assert.equal(parseRules("t1", SPEC()).ids.length, 2);
});

test("thread: SOBECK's judgement of a PR uses the same MN rule", () => {
  const commits = [
    {
      sha: "a".repeat(40),
      login: "bot",
      message: "x\n\nZd-Spec: docs/specs/t1.md\n",
    },
  ] as never;
  const facts = (titles: string[]) => ({
    specHead: SPEC(),
    specBase: undefined,
    testFiles: [TEST(titles)],
    problems: [],
  });
  const red = judgeThread(commits, "bot", facts(["AC-t1-1", "AC-t1-2"]));
  assert.equal(red.red, true);
  assert.match(
    red.reasons.join("\n"),
    /criteria thread: must-never-happen rules with no covering test: MN-t1-1, MN-t1-2/,
  );
  const green = judgeThread(commits, "bot", facts(["AC-t1-1 AC-t1-2 MN-t1-1 MN-t1-2"]));
  assert.equal(green.red, false);
});
