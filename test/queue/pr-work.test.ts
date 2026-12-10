import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planPrWork, readPrWork } from "../../src/queue/pr-work.ts";
import type { OpenPr } from "../../src/queue/rebase.ts";
import { BOT, botMessage, fakeClient, OWNER } from "../sobeck/helpers.ts";

const REPO = "o/r";
const POLICY = readFileSync(new URL("../../policy/risk.json", import.meta.url), "utf8");
const head = (n: number) => String(n).padStart(40, "a");
const pr = (n: number, over: Partial<OpenPr> = {}): OpenPr => ({
  number: n,
  headRef: `zd/hephaestus/x${n}`,
  headSha: head(n),
  headRepo: REPO,
  base: "main",
  author: BOT,
  title: `pr ${n}`,
  url: "",
  ...over,
});
const gate = (title: string) => ({
  check_runs: [
    {
      id: 1,
      external_id: "sobeck-gate",
      app: { slug: "github-actions" },
      output: { title },
    },
  ],
});
const st = (context: string, login: string, state = "success") => ({
  id: 1,
  context,
  state,
  creator: { login },
});

// Routes for PR `n`: SOBECK's verdict, commits, statuses and files.
function routes(
  n: number,
  o: {
    title?: string;
    model?: string;
    statuses?: unknown[];
    files?: string[];
    commitLogin?: string;
  } = {},
): Record<string, unknown> {
  const files = o.files ?? ["docs/guides/a.md"];
  return {
    [`GET /repos/${REPO}/commits/${head(n)}/check-runs?check_name=sobeck`]: o.title
      ? gate(o.title)
      : { check_runs: [] },
    [`GET /repos/${REPO}/pulls/${n}/commits`]: [
      {
        author: { login: o.commitLogin ?? BOT },
        commit: {
          message: botMessage("hephaestus").replace(
            "claude-sonnet-5-5",
            o.model ?? "claude-sonnet-5-5",
          ),
        },
      },
    ],
    [`GET /repos/${REPO}/commits/${head(n)}/statuses`]: o.statuses ?? [],
    [`GET /repos/${REPO}/pulls/${n}`]: { changed_files: files.length },
    [`GET /repos/${REPO}/pulls/${n}/files`]: files.map((filename) => ({ filename })),
  };
}

const plan = async (
  prs: OpenPr[],
  r: Record<string, unknown>,
  policy: string | undefined = POLICY,
) => {
  const { client } = fakeClient(r);
  return planPrWork(client, REPO, prs, async () => policy);
};

test("plan: a yellow PR with no review status is reviewed; one with the bot's status is not", async () => {
  const a = await plan([pr(1)], routes(1, { title: "yellow: held" }));
  assert.deepEqual(
    a.items.map((i) => [i.pr, i.kind]),
    [[1, "review"]],
  );
  const have = await plan(
    [pr(1)],
    routes(1, { title: "yellow: held", statuses: [st("review/opus", BOT, "failure")] }),
  );
  assert.deepEqual(have.items, [], "a failure status is a status: no re-roll");
});

test("plan: a status by someone else does not count as the bot's", async () => {
  const forged = await plan(
    [pr(1)],
    routes(1, { title: "yellow: held", statuses: [st("review/opus", OWNER)] }),
  );
  assert.equal(forged.items.length, 1);
});

test("plan: mixed authors need both reviewers, and one missing is enough", async () => {
  const r = routes(1, { title: "yellow: held", statuses: [st("review/opus", BOT)] });
  r[`GET /repos/${REPO}/pulls/1/commits`] = [
    { author: { login: BOT }, commit: { message: botMessage("hephaestus") } },
    {
      author: { login: BOT },
      commit: { message: botMessage("hephaestus").replace("claude-sonnet-5-5", "claude-opus-5-5") },
    },
  ];
  assert.equal((await plan([pr(1)], r)).items.length, 1);
});

test("plan: green, red and PRs without a SOBECK verdict are not reviewed", async () => {
  for (const title of ["green: cleared", "red: held"]) {
    assert.deepEqual((await plan([pr(1)], routes(1, { title }))).items, [], title);
  }
  const none = await plan([pr(1)], routes(1));
  assert.deepEqual(none.items, []);
  assert.match(none.notes.join("\n"), /#1: no SOBECK verdict/);
});

test("plan: a PR by someone else is ignored", async () => {
  const p = await plan([pr(1, { author: OWNER })], routes(1, { title: "yellow: held" }));
  assert.deepEqual(p.items, []);
});

test("plan: a PR touching evalGate paths with no bot eval status is evaluated, after the reviews", async () => {
  const r = { ...routes(1, { title: "green: cleared", files: ["src/gaia/flow.ts"] }) };
  Object.assign(r, routes(2, { title: "yellow: held", files: ["prompts/stages/develop.md"] }));
  const p = await plan([pr(1), pr(2)], r);
  assert.deepEqual(
    p.items.map((i) => [i.pr, i.kind]),
    [
      [2, "review"],
      [1, "eval"],
      [2, "eval"],
    ],
  );
});

test("plan: an eval status by the bot, any state, means no new eval; a forged one does not", async () => {
  const files = ["prompts/stages/develop.md"];
  const mine = await plan(
    [pr(1)],
    routes(1, { title: "red: held", files, statuses: [st("eval", BOT, "failure")] }),
  );
  assert.deepEqual(mine.items, []);
  const forged = await plan(
    [pr(1)],
    routes(1, { title: "red: held", files, statuses: [st("eval", OWNER)] }),
  );
  assert.deepEqual(
    forged.items.map((i) => i.kind),
    ["eval"],
  );
});

test("plan: a truncated file list counts as touching, an unreadable policy plans no eval", async () => {
  const r = routes(1, { title: "red: held", files: ["docs/a.md"] });
  r[`GET /repos/${REPO}/pulls/1`] = { changed_files: 5 };
  assert.deepEqual(
    (await plan([pr(1)], r)).items.map((i) => i.kind),
    ["eval"],
  );
  const bad = await plan(
    [pr(1)],
    routes(1, { title: "red: held", files: ["src/gaia/flow.ts"] }),
    "not json",
  );
  assert.deepEqual(bad.items, []);
  assert.match(bad.notes.join("\n"), /policy could not be read/);
});

test("plan: a read that fails skips that PR and keeps the others", async () => {
  const r = { ...routes(2, { title: "yellow: held" }) };
  r[`GET /repos/${REPO}/commits/${head(1)}/check-runs?check_name=sobeck`] = () => {
    throw new Error("502");
  };
  const p = await plan([pr(1), pr(2)], r);
  assert.deepEqual(
    p.items.map((i) => i.pr),
    [2],
  );
  assert.match(p.notes.join("\n"), /#1: skipped \(502\)/);
});

test("readPrWork: tokens, outcome and the usage-limit signal of each command's JSON", () => {
  assert.deepEqual(
    readPrWork("review", {
      results: [{ state: "success" }, { state: "failure" }],
      outputTokens: 42,
      usageLimit: false,
      errors: [],
    }),
    { outcome: "success+failure", outputTokens: 42, usageLimit: false },
  );
  assert.deepEqual(
    readPrWork("review", { results: [], errors: ["usage limit"], usageLimit: true }),
    {
      outcome: "error",
      outputTokens: 0,
      usageLimit: true,
    },
  );
  assert.equal(readPrWork("review", { results: [], errors: [] }).outcome, "skipped");
  assert.deepEqual(
    readPrWork("eval", {
      state: "failure",
      errors: [],
      comparisons: [
        { result: { outputTokens: 7 } },
        { result: { outputTokens: 5, outcome: "usage_limit" } },
      ],
    }),
    { outcome: "failure", outputTokens: 12, usageLimit: true },
  );
  assert.equal(readPrWork("eval", "garbage").outcome, "error");
});
