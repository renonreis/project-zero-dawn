import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../../src/sobeck/run.ts";
import { realOwnership, realPolicy } from "../helpers.ts";
import {
  BOT,
  type Call,
  demotionRoutes,
  fakeClient,
  file,
  HEAD,
  OWNER,
  testLevels,
} from "./helpers.ts";

const REPO = "o/r";
const BASE = "e".repeat(40);
const STATUSES = `/repos/${REPO}/commits/${HEAD}/statuses`;
const pull = (number = 7) => ({
  number,
  node_id: `PR_${number}`,
  state: "open",
  changed_files: 1,
  head: { sha: HEAD, ref: "feature/x", repo: { full_name: REPO } },
  base: { ref: "main", sha: BASE },
  user: { login: OWNER },
});
const b64 = (text: string) => ({
  type: "file",
  encoding: "base64",
  content: Buffer.from(text).toString("base64"),
  size: text.length,
});

function routes(filename: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull()],
    [`GET /repos/${REPO}/pulls/7`]: pull(),
    [`GET /repos/${REPO}/pulls/7/files`]: [file(filename)],
    [`GET /repos/${REPO}/pulls/7/commits`]: [
      { sha: HEAD, author: { login: OWNER }, commit: { message: "x" } },
    ],
    [`GET /repos/${REPO}/pulls/7/reviews`]: [],
    [`GET /repos/${REPO}/issues/7/labels`]: [],
    [`GET ${STATUSES}`]: [],
    ...demotionRoutes(REPO),
    ...extra,
  };
}

async function go(eventName: string, payload: unknown, table: Record<string, unknown>) {
  const { client, calls } = fakeClient(table);
  const code = await run({
    client,
    repo: REPO,
    eventName,
    payload,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: `* @${OWNER}`,
  });
  return { code, calls };
}

const checks = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.path === `/repos/${REPO}/check-runs`);
const lastCheck = (calls: Call[]) =>
  checks(calls).at(-1)?.body as { conclusion: string; output: { title: string; summary: string } };
const statusReads = (calls: Call[]) =>
  calls.filter((c) => c.kind === "paginate" && c.path === STATUSES);
const contentReads = (calls: Call[]) => calls.filter((c) => c.path.includes("/contents/"));

// ---- the status event ----

test("status event: eval and review/* contexts are judged like a workflow_run", async () => {
  for (const context of ["eval", "review/opus", "review/sonnet"]) {
    const { code, calls } = await go(
      "status",
      { sha: HEAD, context, state: "success" },
      routes("docs/a.md"),
    );
    assert.equal(code, 0, context);
    assert.equal(checks(calls).length, 2, `${context}: evaluating, then the verdict`);
    assert.equal(lastCheck(calls).conclusion, "success", context);
    assert.equal(
      (checks(calls).at(-1)?.body as { head_sha: string } | undefined)?.head_sha,
      HEAD,
      context,
    );
  }
});

test("status event: any other context does nothing, with no API calls", async () => {
  for (const payload of [
    { sha: HEAD, context: "ci/build" },
    { sha: HEAD, context: "evalx" },
    { sha: HEAD, context: "reviews/opus" },
    { sha: HEAD, context: "" },
    { sha: HEAD },
    { sha: HEAD, context: 5 },
  ]) {
    const { code, calls } = await go("status", payload, routes("docs/a.md"));
    assert.equal(code, 0, JSON.stringify(payload));
    assert.equal(calls.length, 0, JSON.stringify(payload));
  }
});

test("status event: a judged context without a sha is an error, and unknown events still fail", async () => {
  const noSha = await go("status", { context: "eval" }, routes("docs/a.md"));
  assert.equal(noSha.code, 1);
  assert.equal(checks(noSha.calls).length, 0, "no SHA to report on");
  const other = await go("push", { sha: HEAD, context: "eval" }, routes("docs/a.md"));
  assert.equal(other.code, 1);
  const wf = await go("workflow_run", { workflow_run: {} }, routes("docs/a.md"));
  assert.equal(wf.code, 1);
});

test("status event: a SHA with no open PR is nothing to judge", async () => {
  const table = routes("docs/a.md", {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [
      { ...pull(), state: "closed" },
      { ...pull(8), head: { sha: "f".repeat(40), ref: "x", repo: { full_name: REPO } } },
    ],
  });
  const { code, calls } = await go("status", { sha: HEAD, context: "eval" }, table);
  assert.equal(code, 0);
  assert.equal(checks(calls).length, 0);
});

test("status event: PRs that share the head are all held", async () => {
  const table = routes("docs/a.md", {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull(7), pull(8)],
    [`GET /repos/${REPO}/pulls/8`]: pull(8),
    [`GET /repos/${REPO}/pulls/8/files`]: [file("docs/a.md")],
    [`GET /repos/${REPO}/pulls/8/commits`]: [
      { sha: HEAD, author: { login: OWNER }, commit: { message: "x" } },
    ],
    [`GET /repos/${REPO}/pulls/8/reviews`]: [],
    [`GET /repos/${REPO}/issues/8/labels`]: [],
  });
  const { code, calls } = await go("status", { sha: HEAD, context: "review/opus" }, table);
  assert.equal(code, 0);
  assert.match(lastCheck(calls).output.title, /held: several PRs share this commit/);
  assert.equal(lastCheck(calls).conclusion, "action_required");
});

test("status event: a head that moves while judging is left to its own run", async () => {
  const table = routes("docs/a.md");
  let n = 0;
  table[`GET /repos/${REPO}/pulls/7`] = () =>
    n++ === 0
      ? pull()
      : { ...pull(), head: { sha: "f".repeat(40), ref: "x", repo: { full_name: REPO } } };
  const { code, calls } = await go("status", { sha: HEAD, context: "eval" }, table);
  assert.equal(code, 0);
  assert.equal(checks(calls).length, 1, "only the evaluating check");
});

// ---- review statuses are read for yellow PRs only ----

test("run: a yellow PR reads review/opus, a green and a red PR read no review status", async () => {
  const yellow = await go(
    "status",
    { sha: HEAD, context: "review/opus" },
    routes("prompts/x.md", {
      [`GET ${STATUSES}`]: [
        { id: 1, context: "review/opus", state: "success", creator: { login: BOT } },
        { id: 2, context: "eval", state: "success", creator: { login: BOT } },
      ],
    }),
  );
  assert.equal(statusReads(yellow.calls).length, 2, "eval (gate path) and review/opus");
  assert.match(lastCheck(yellow.calls).output.summary, /yellow at N2/);
  assert.equal(lastCheck(yellow.calls).conclusion, "action_required", "approval still needed");
  for (const path of ["docs/a.md", "src/sobeck/run.ts"]) {
    const other = await go("workflow_run", { workflow_run: { head_sha: HEAD } }, routes(path));
    assert.equal(statusReads(other.calls).length, 0, path);
  }
});

test("run: a yellow PR with a failing review is held and the summary names it", async () => {
  const { calls } = await go(
    "workflow_run",
    { workflow_run: { head_sha: HEAD } },
    routes("prompts/x.md", {
      [`GET ${STATUSES}`]: [
        { id: 1, context: "review/opus", state: "failure", creator: { login: BOT } },
      ],
    }),
  );
  assert.match(
    lastCheck(calls).output.summary,
    /review gate: review\/opus: the newest status is failure/,
  );
});

// ---- F4.3 reads ----

test("run: no contents are read when no changed file matches a trigger glob", async () => {
  const { calls } = await go(
    "workflow_run",
    { workflow_run: { head_sha: HEAD } },
    routes("docs/a.md"),
  );
  assert.equal(contentReads(calls).length, 0);
});

test("run: a changed manifest is read at the base and at the head", async () => {
  const path = "docs/pkg/package.json";
  const base = JSON.stringify({ dependencies: { a: "^1" } });
  const head = JSON.stringify({ dependencies: { a: "^1", z: "^1" } });
  const table = routes(path, {
    [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${BASE}`]: b64(base),
    [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${HEAD}`]: b64(head),
  });
  const { code, calls } = await go("workflow_run", { workflow_run: { head_sha: HEAD } }, table);
  assert.equal(code, 0);
  assert.deepEqual(
    contentReads(calls).map((c) => c.path),
    [
      `/repos/${REPO}/contents/docs/pkg/package.json?ref=${BASE}`,
      `/repos/${REPO}/contents/docs/pkg/package.json?ref=${HEAD}`,
    ],
  );
  const body = lastCheck(calls);
  assert.match(
    body.output.summary,
    /yellow trigger: docs\/pkg\/package\.json: new dependencies entry "z"/,
  );
  assert.match(body.output.title, /^yellow: held/);
});

test("run: a manifest version bump is not a trigger, a renamed one reads the old path", async () => {
  const bump = (v: string) => b64(JSON.stringify({ dependencies: { a: v } }));
  const same = await go(
    "workflow_run",
    { workflow_run: { head_sha: HEAD } },
    routes("docs/pkg/package.json", {
      [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${BASE}`]: bump("^1"),
      [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${HEAD}`]: bump("^2"),
    }),
  );
  assert.match(lastCheck(same.calls).output.title, /^green/);
  const renamed = routes("docs/new/package.json", {
    [`GET /repos/${REPO}/pulls/7/files`]: [
      {
        filename: "docs/new/package.json",
        status: "renamed",
        previous_filename: "docs/old/package.json",
        patch: "@@",
      },
    ],
    [`GET /repos/${REPO}/contents/docs/old/package.json?ref=${BASE}`]: bump("^1"),
    [`GET /repos/${REPO}/contents/docs/new/package.json?ref=${HEAD}`]: bump("^1"),
  });
  const r = await go("workflow_run", { workflow_run: { head_sha: HEAD } }, renamed);
  assert.match(lastCheck(r.calls).output.title, /^green/);
  assert.equal(contentReads(r.calls).length, 2);
});

test("run: an unreadable manifest fails closed to yellow", async () => {
  const table = routes("docs/pkg/package.json", {
    [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${HEAD}`]: b64("{}"),
    [`GET /repos/${REPO}/contents/docs/pkg/package.json?ref=${BASE}`]: () => {
      throw new Error("502");
    },
  });
  const { code, calls } = await go("workflow_run", { workflow_run: { head_sha: HEAD } }, table);
  assert.equal(code, 0);
  assert.match(lastCheck(calls).output.title, /^yellow: held/);
  assert.match(lastCheck(calls).output.summary, /cannot be read at the base; failing closed/);
});
