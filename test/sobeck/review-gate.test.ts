import assert from "node:assert/strict";
import { test } from "node:test";
import { fileLevel } from "../../src/policy/levels.ts";
import { readBotStatus } from "../../src/sobeck/bot-status.ts";
import { YELLOW_AUTO_ENABLED } from "../../src/sobeck/config.ts";
import { readEvalStatus } from "../../src/sobeck/eval-gate.ts";
import { reviewGateHolds } from "../../src/sobeck/review-gate.ts";
import { computeVerdict, type PrFacts } from "../../src/sobeck/verdict.ts";
import { realLevels } from "../helpers.ts";
import {
  BOT,
  botCommit,
  botMessage,
  evalStatus,
  facts,
  fakeClient,
  file,
  HEAD,
  OWNER,
  review,
} from "./helpers.ts";

const REPO = "o/r";
const STATUSES = `/repos/${REPO}/commits/${HEAD}/statuses`;
const st = (id: number, context: string, state: string, login: string) => ({
  id,
  context,
  state,
  creator: { login },
});
const ok = (creator: string | undefined | null = BOT, state = "success") => ({
  read: true as const,
  found: true as const,
  state,
  creator: creator ?? undefined,
});

// ---- readBotStatus ----

test("readBotStatus: newest id of the asked context wins, any list order", async () => {
  const { client } = fakeClient({
    [`GET ${STATUSES}`]: [
      st(3, "review/opus", "failure", BOT),
      st(9, "review/opus", "success", BOT),
      st(99, "review/sonnet", "failure", BOT),
    ],
  });
  assert.deepEqual(await readBotStatus(client, REPO, HEAD, "review/opus"), ok());
  assert.deepEqual(await readBotStatus(client, REPO, HEAD, "review/haiku"), {
    read: true,
    found: false,
  });
});

test("readBotStatus: a late failure after a success wins; failures never throw", async () => {
  const { client } = fakeClient({
    [`GET ${STATUSES}`]: [
      st(5, "review/opus", "success", BOT),
      st(6, "review/opus", "failure", BOT),
    ],
  });
  const got = await readBotStatus(client, REPO, HEAD, "review/opus");
  assert.equal(got.read && got.found && got.state, "failure");
  const bad = fakeClient({
    [`GET ${STATUSES}`]: () => {
      throw new Error("502");
    },
  });
  assert.equal((await readBotStatus(bad.client, REPO, HEAD, "review/opus")).read, false);
  // readEvalStatus is the same read with the `eval` context.
  const evals = fakeClient({ [`GET ${STATUSES}`]: [st(1, "eval", "success", BOT)] });
  assert.deepEqual(await readEvalStatus(evals.client, REPO, HEAD), ok());
});

// ---- reviewGateHolds ----

test("reviewGateHolds: one reason per reviewer that does not pass", () => {
  assert.deepEqual(reviewGateHolds(["opus"], { "review/opus": ok() }, BOT), []);
  const cases: [Parameters<typeof reviewGateHolds>[1], RegExp][] = [
    [undefined, /review\/opus: the status was not read/],
    [{}, /review\/opus: the status was not read/],
    [{ "review/opus": { read: false, error: "502" } }, /could not be read \(502\)/],
    [{ "review/opus": { read: true, found: false } }, /no status on the head commit/],
    [{ "review/opus": ok(BOT, "failure") }, /newest status is failure/],
    [{ "review/opus": ok(BOT, "pending") }, /newest status is pending/],
    [{ "review/opus": ok(OWNER) }, /created by renonreis, not the bot/],
    [{ "review/opus": ok(null) }, /unknown account/],
  ];
  for (const [statuses, re] of cases) {
    const holds = reviewGateHolds(["opus"], statuses, BOT);
    assert.equal(holds.length, 1);
    assert.match(holds[0] ?? "", re);
  }
  assert.equal(reviewGateHolds(["opus", "sonnet"], { "review/opus": ok() }, BOT).length, 1);
  assert.equal(reviewGateHolds([], {}, BOT).length, 1, "an empty set never passes");
  assert.deepEqual(reviewGateHolds(["opus"], { "review/opus": ok(BOT.toUpperCase()) }, BOT), []);
});

// ---- the verdict ----

const YELLOW = [file("prompts/x.md")];
const ON = { yellowAutoEnabled: true };
const yellowFacts = (over: Partial<PrFacts> = {}): PrFacts =>
  facts({
    files: YELLOW,
    levels: { green: 2, yellow: 3, reasons: [] },
    reviewStatuses: { "review/opus": ok() },
    evalStatus: evalStatus(), // every yellow path of this repo is an evalGate path too
    ...over,
  });

test("yellow: clears without approval only when all six conditions hold", () => {
  const v = computeVerdict(yellowFacts(), ON);
  assert.equal(v.lane, "yellow");
  assert.equal(v.cleared, true);
  assert.match(v.reasons.join("\n"), /yellow: cleared by its autonomy level and the review gate/);
});

test("yellow: the real switch is on, so N3 with passing reviews clears", () => {
  assert.equal(YELLOW_AUTO_ENABLED, true);
  const v = computeVerdict(yellowFacts());
  assert.equal(v.cleared, true);
});

test("yellow: policy/levels.json says yellow N2, so nothing auto-clears yet", () => {
  assert.equal(fileLevel(realLevels, "renonreis/project-zero-dawn", "yellow"), 2);
});

test("yellow: at N2 (the level in policy/levels.json) passing reviews do not clear it", () => {
  const v = computeVerdict(yellowFacts({ levels: { green: 2, yellow: 2, reasons: [] } }));
  assert.equal(v.lane, "yellow");
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /yellow at N2/);
  const approved = computeVerdict(
    yellowFacts({
      levels: { green: 2, yellow: 2, reasons: [] },
      reviews: [review(OWNER, "APPROVED")],
    }),
  );
  assert.equal(approved.cleared, true);
});

test("yellow: each missing condition holds it, with its reason", () => {
  const cases: [string, PrFacts, RegExp, typeof ON][] = [
    ["level 2", yellowFacts({ levels: { green: 2, yellow: 2, reasons: [] } }), /yellow at N2/, ON],
    ["switch off", yellowFacts(), /switched off/, { yellowAutoEnabled: false }],
    ["fork", yellowFacts({ headRepo: "evil/project-zero-dawn" }), /untrusted author or a fork/, ON],
    [
      "PR author is not the bot or an owner",
      yellowFacts({
        author: "stranger",
        commits: [{ sha: HEAD, login: OWNER, message: "x" }],
      }),
      /untrusted author or a fork/,
      ON,
    ],
    ["no review status", yellowFacts({ reviewStatuses: {} }), /review gate: review\/opus/, ON],
    [
      "failing review",
      yellowFacts({ reviewStatuses: { "review/opus": ok(BOT, "failure") } }),
      /review\/opus: the newest status is failure/,
      ON,
    ],
    [
      "forged review",
      yellowFacts({ reviewStatuses: { "review/opus": ok(OWNER) } }),
      /not the bot/,
      ON,
    ],
    [
      "second reviewer missing",
      yellowFacts({
        author: BOT,
        headBranch: "zd/artemis/x",
        commits: [
          {
            ...botCommit("artemis", ["test/x.ts"]),
            message: botMessage("artemis").replace("claude-sonnet-5-5", "claude-opus-4-7"),
          },
          { sha: "c".repeat(40), login: OWNER, message: "x" },
        ],
        reviewStatuses: { "review/opus": ok() },
      }),
      /review\/sonnet/,
      ON,
    ],
    [
      "eval gate missing",
      yellowFacts({ evalStatus: undefined }),
      /eval gate: the eval status was not read/,
      ON,
    ],
  ];
  for (const [name, f, re, options] of cases) {
    const v = computeVerdict(f, options);
    assert.equal(v.lane, "yellow", `${name}: ${v.reasons.join(" / ")}`);
    assert.equal(v.cleared, false, name);
    assert.match(v.reasons.join("\n"), re, name);
  }
});

test("yellow: a failing eval gate holds it even when everything else passes", () => {
  const v = computeVerdict(yellowFacts({ evalStatus: evalStatus({ state: "failure" }) }), ON);
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /eval gate: the newest eval status is failure/);
});

test("yellow: an approval clears even with a failing review, and the verdict lists it", () => {
  for (const options of [ON, {}]) {
    const v = computeVerdict(
      yellowFacts({
        levels: { green: 2, yellow: 2, reasons: [] },
        reviewStatuses: { "review/opus": ok(BOT, "failure") },
        reviews: [review(OWNER, "APPROVED")],
      }),
      options,
    );
    assert.equal(v.cleared, true);
    assert.match(v.reasons.join("\n"), /review gate: review\/opus: the newest status is failure/);
    assert.match(v.reasons.join("\n"), /approved on the current head/);
  }
  // An approval of an older head does not count.
  const stale = computeVerdict(
    yellowFacts({
      reviewStatuses: { "review/opus": ok(BOT, "failure") },
      reviews: [review(OWNER, "APPROVED", "d".repeat(40))],
    }),
  );
  assert.equal(stale.cleared, false);
});

test("yellow: the review gate does not hold a green or red PR, and reads no statuses", () => {
  const green = computeVerdict(facts(), ON);
  assert.equal(green.cleared, true);
  assert.ok(!green.reasons.some((r) => r.startsWith("review gate")));
  const red = computeVerdict(
    facts({ files: [file("src/sobeck/run.ts")], reviews: [review(OWNER, "APPROVED")] }),
    ON,
  );
  assert.equal(red.cleared, true);
  assert.ok(!red.reasons.some((r) => r.startsWith("review gate")));
});

test("review set error: a bot commit with an unreadable Zd-Model makes the PR red", () => {
  const bad = botCommit("apollo", ["docs/guides/a.md"]);
  bad.message = bad.message.replace("Zd-Model: claude-sonnet-5-5", "Zd-Model: gpt-5");
  const v = computeVerdict(
    facts({ author: BOT, commits: [bad], reviews: [review(OWNER, "APPROVED")] }),
  );
  assert.equal(v.lane, "red");
  assert.match(v.reasons.join("\n"), /review gate: required reviewers cannot be computed: .*gpt-5/);
  const missing = botCommit("apollo", ["docs/guides/a.md"]);
  missing.message = missing.message.replace(/Zd-Model: .*\n?/, "");
  const w = computeVerdict(facts({ author: BOT, commits: [missing] }));
  assert.equal(w.lane, "red");
  assert.equal(w.cleared, false);
});
