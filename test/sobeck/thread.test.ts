import assert from "node:assert/strict";
import { test } from "node:test";
import { GithubError } from "../../src/sobeck/github.ts";
import { run } from "../../src/sobeck/run.ts";
import { selectSpec } from "../../src/sobeck/thread.ts";
import { computeVerdict, type PrFacts } from "../../src/sobeck/verdict.ts";
import { realOwnership, realPolicy } from "../helpers.ts";
import {
  BOT,
  botCommit,
  type Call,
  demotionRoutes,
  facts,
  fakeClient,
  file,
  HEAD,
  testLevels,
} from "./helpers.ts";

const REPO = "o/r";
const BASE_SHA = "c".repeat(40);
const b64 = (text: string) => Buffer.from(text).toString("base64");
const SPEC = "- **AC-x-1**: one\n- **AC-x-2**: two\n";
const TEST = 'test("AC-x-1 AC-x-2: ok", () => {});\n';

const withSpec = (spec: string | undefined, sha = HEAD) => {
  const c = botCommit("hephaestus", ["src/a.ts"], sha);
  if (spec !== undefined) c.message = c.message.replace(/Zd-Spec: .*/, `Zd-Spec: ${spec}`);
  return c;
};
const SPEC_PATH = "docs/specs/x.md";

test("thread: no Zd-Spec of the spec shape means no check", () => {
  assert.deepEqual(selectSpec([botCommit("hephaestus", [])], BOT), { kind: "none" });
  assert.deepEqual(selectSpec([withSpec("docs/specs/X.md"), withSpec("docs/specs/a/b.md")], BOT), {
    kind: "none",
  });
  // a non-bot commit is never read
  const other = { ...withSpec(SPEC_PATH), login: "someone" };
  assert.deepEqual(selectSpec([other], BOT), { kind: "none" });
});

test("thread: one spec-shaped value on every bot commit is selected", () => {
  assert.deepEqual(selectSpec([withSpec(SPEC_PATH, "1".repeat(40)), withSpec(SPEC_PATH)], BOT), {
    kind: "spec",
    path: SPEC_PATH,
    id: "x",
  });
});

test("thread: mixed, missing or repeated Zd-Spec is red", () => {
  const two = selectSpec([withSpec(SPEC_PATH, "1".repeat(40)), withSpec("docs/specs/y.md")], BOT);
  assert.equal(two.kind, "red");
  const other = selectSpec(
    [withSpec(SPEC_PATH, "1".repeat(40)), withSpec("docs/scope/scope.md#x")],
    BOT,
  );
  assert.equal(other.kind, "red");
  const lacking = withSpec(SPEC_PATH, "1".repeat(40));
  lacking.message = "develop(x): stage\n\nZd-Function: hephaestus\n";
  assert.equal(selectSpec([lacking, withSpec(SPEC_PATH)], BOT).kind, "red");
  const twice = withSpec(SPEC_PATH);
  twice.message += `Zd-Spec: ${SPEC_PATH}\n`;
  assert.equal(selectSpec([twice], BOT).kind, "red");
});

const judge = (commits = [withSpec(SPEC_PATH)], thread?: PrFacts["thread"]) =>
  computeVerdict(
    facts({
      author: BOT,
      headBranch: "zd/hephaestus/x",
      files: [file("src/a.ts")],
      commits,
      thread,
    }),
  );

test("thread verdict: a spec-shaped trailer with nothing read is red", () => {
  const v = judge();
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /was not read/);
});

test("thread verdict: full coverage adds a reason and leaves the lane to the files", () => {
  const v = judge(undefined, {
    specHead: SPEC,
    specBase: undefined,
    testFiles: [{ path: "test/a.test.ts", text: TEST }],
    problems: [],
  });
  assert.match(v.reasons.join("\n"), /every criterion of docs\/specs\/x\.md has a covering test/);
  assert.doesNotMatch(v.reasons.join("\n"), /criteria thread: (?!every)/);
});

test("thread verdict: missing spec, missing coverage and removed ids are red with the ids", () => {
  const read = (over: Partial<NonNullable<PrFacts["thread"]>>) =>
    judge(undefined, { specHead: SPEC, specBase: undefined, testFiles: [], problems: [], ...over });
  const none = read({ specHead: undefined });
  assert.equal(none.lane, "red");
  assert.match(none.reasons.join("\n"), /does not exist/);
  const uncovered = read({
    testFiles: [{ path: "test/a.test.ts", text: 'test("AC-x-1", () => {});' }],
  });
  assert.equal(uncovered.lane, "red");
  assert.match(uncovered.reasons.join("\n"), /no covering test: AC-x-2/);
  const removed = read({
    specBase: `${SPEC}- **AC-x-3**: three\n`,
    testFiles: [{ path: "test/a.test.ts", text: TEST }],
  });
  assert.equal(removed.lane, "red");
  assert.match(removed.reasons.join("\n"), /AC-x-3 was removed or renumbered/);
  const trunc = read({ problems: ["the file tree is truncated"] });
  assert.match(trunc.reasons.join("\n"), /truncated/);
  assert.equal(trunc.cleared, false);
});

// ---- through run() with a fake client ----

const pull = {
  number: 7,
  node_id: "PR_7",
  state: "open",
  changed_files: 1,
  head: { sha: HEAD, ref: "zd/hephaestus/x", repo: { full_name: REPO } },
  base: { ref: "main", sha: BASE_SHA },
  user: { login: BOT },
};

type Opt = {
  spec?: string | null; // the head spec; null is a 404
  baseSpec?: string | null;
  tree?: unknown;
  blobs?: Record<string, string>;
  zdSpec?: string;
};

function routes(opt: Opt = {}): Record<string, unknown> {
  const tree = opt.tree ?? {
    truncated: false,
    tree: [
      { path: "test/a.test.ts", type: "blob", sha: "s1", size: 10 },
      { path: "src/a.ts", type: "blob", sha: "s2", size: 10 },
    ],
  };
  const content = (text: string | null | undefined) => () => {
    if (text === null || text === undefined) throw new GithubError("not found", 404);
    return { type: "file", encoding: "base64", content: b64(text), size: text.length };
  };
  const message = `develop(x): stage\n\nZd-Function: hephaestus\nZd-Run: r-1\nZd-Spec: ${opt.zdSpec ?? SPEC_PATH}\nZd-Lane: green\nZd-Model: claude-sonnet-5-5\n`;
  const blobs = opt.blobs ?? { s1: TEST };
  const r: Record<string, unknown> = {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull],
    [`GET /repos/${REPO}/pulls/7`]: pull,
    [`GET /repos/${REPO}/pulls/7/files`]: [file("src/a.ts")],
    [`GET /repos/${REPO}/pulls/7/commits`]: [
      { sha: HEAD, author: { login: BOT }, commit: { message } },
    ],
    [`GET /repos/${REPO}/commits/${HEAD}`]: { sha: HEAD, files: [{ filename: "src/a.ts" }] },
    [`GET /repos/${REPO}/pulls/7/reviews`]: [],
    [`GET /repos/${REPO}/issues/7/labels`]: [],
    ...demotionRoutes(REPO),
    [`GET /repos/${REPO}/contents/${SPEC_PATH}?ref=${HEAD}`]: content(
      opt.spec === undefined ? SPEC : opt.spec,
    ),
    [`GET /repos/${REPO}/contents/${SPEC_PATH}?ref=${BASE_SHA}`]: content(opt.baseSpec ?? null),
    [`GET /repos/${REPO}/git/trees/${HEAD}?recursive=1`]: tree,
  };
  for (const [sha, text] of Object.entries(blobs)) {
    r[`GET /repos/${REPO}/git/blobs/${sha}`] = { encoding: "base64", content: b64(text) };
  }
  return r;
}

async function verdictOf(opt: Opt) {
  const { client, calls } = fakeClient(routes(opt));
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  const check = calls
    .filter((c: Call) => c.method === "POST" && c.path.includes("/check-runs"))
    .pop()?.body as { conclusion: string; output: { summary: string } } | undefined;
  return { code, calls, check, text: check?.output.summary ?? "" };
}

const fetched = (calls: Call[]) =>
  calls.filter((c) => c.path.includes("/contents/") || c.path.includes("/git/"));

test("thread run: no spec-shaped Zd-Spec fetches nothing", async () => {
  const { client, calls } = fakeClient(routes({ zdSpec: "docs/scope/scope.md#x" }));
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.deepEqual(fetched(calls), []);
});

test("thread run: full coverage reads the spec twice and the test files, and stays as before", async () => {
  const r = await verdictOf({});
  assert.equal(r.code, 0);
  assert.match(r.text, /every criterion of docs\/specs\/x\.md has a covering test/);
  assert.equal(r.check?.conclusion, "success"); // the lane is still decided by the files
  const paths = fetched(r.calls).map((c) => c.path);
  assert.ok(paths.includes(`/repos/${REPO}/git/blobs/s1`));
  assert.ok(!paths.includes(`/repos/${REPO}/git/blobs/s2`), "non-test files are not read");
});

test("thread run: a missing head spec is red", async () => {
  const r = await verdictOf({ spec: null });
  assert.match(r.text, /docs\/specs\/x\.md does not exist/);
});

test("thread run: missing coverage is red and lists the ids", async () => {
  const r = await verdictOf({ blobs: { s1: 'test("AC-x-1", () => {});' } });
  assert.match(r.text, /no covering test: AC-x-2/);
});

test("thread run: an id removed since the base is red", async () => {
  const r = await verdictOf({ baseSpec: `${SPEC}- **AC-x-3**: three\n` });
  assert.match(r.text, /AC-x-3 was removed or renumbered/);
});

test("thread run: a truncated tree is red and no blob is read", async () => {
  const r = await verdictOf({ tree: { truncated: true, tree: [] } });
  assert.match(r.text, /truncated/);
  assert.ok(!fetched(r.calls).some((c) => c.path.includes("/git/blobs/")));
});

test("thread run: more than 300 test files is red and none is read", async () => {
  const tree = {
    truncated: false,
    tree: Array.from({ length: 301 }, (_, i) => ({
      path: `test/t${i}.test.ts`,
      type: "blob",
      sha: `b${i}`,
      size: 5,
    })),
  };
  const r = await verdictOf({ tree });
  assert.match(r.text, /301 test files/);
  assert.ok(!fetched(r.calls).some((c) => c.path.includes("/git/blobs/")));
});

test("thread run: exactly 300 test files is read", async () => {
  const tree = {
    truncated: false,
    tree: Array.from({ length: 300 }, (_, i) => ({
      path: `test/t${i}.test.ts`,
      type: "blob",
      sha: `b${i}`,
      size: 5,
    })),
  };
  const blobs = Object.fromEntries(tree.tree.map((t) => [t.sha, i0(t.sha)]));
  const r = await verdictOf({ tree, blobs });
  assert.match(r.text, /every criterion/);
});
function i0(sha: string): string {
  return sha === "b0" ? TEST : "// empty\n";
}

test("thread run: an unreadable spec or test blob is red", async () => {
  const big = await verdictOf({
    tree: {
      truncated: false,
      tree: [{ path: "test/a.test.ts", type: "blob", sha: "s1", size: 5_000_000 }],
    },
  });
  assert.match(big.text, /too large/);
  const bad = await verdictOf({ blobs: {} });
  assert.match(bad.text, /cannot be read/);
});

test("thread run: mixed Zd-Spec across bot commits is red and fetches nothing", async () => {
  const other = "1".repeat(40);
  const r = routes();
  r[`GET /repos/${REPO}/pulls/7/commits`] = [
    {
      sha: other,
      author: { login: BOT },
      commit: { message: withSpec("docs/specs/y.md").message },
    },
    { sha: HEAD, author: { login: BOT }, commit: { message: withSpec(SPEC_PATH).message } },
  ];
  r[`GET /repos/${REPO}/commits/${other}`] = { sha: other, files: [{ filename: "src/a.ts" }] };
  const { client, calls } = fakeClient(r);
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  const check = calls.filter((c) => c.method === "POST" && c.path.includes("/check-runs")).pop();
  assert.match(JSON.stringify(check?.body), /different Zd-Spec values/);
  assert.deepEqual(fetched(calls), []);
});
