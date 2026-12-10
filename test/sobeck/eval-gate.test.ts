import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePolicy } from "../../src/policy/policy.ts";
import { evalGateHold, evalGateRequired, readEvalStatus } from "../../src/sobeck/eval-gate.ts";
import { run } from "../../src/sobeck/run.ts";
import { computeVerdict } from "../../src/sobeck/verdict.ts";
import { realOwnership, realPolicy } from "../helpers.ts";
import {
  BOT,
  botMessage,
  demotionRoutes,
  evalStatus,
  facts,
  fakeClient,
  file,
  HEAD,
  OWNER,
  review,
  testLevels,
} from "./helpers.ts";

const GATE_FILE = "prompts/stages/develop.md";

// ---- the pure gate ----

test("eval gate: a gate path with no status is held, even with an approval", () => {
  const v = computeVerdict(
    facts({ files: [file(GATE_FILE)], reviews: [review(OWNER, "APPROVED")] }),
  );
  assert.equal(v.cleared, false);
  assert.ok(v.reasons.some((r) => r.startsWith("eval gate:")));
  const none = computeVerdict(
    facts({
      files: [file(GATE_FILE)],
      reviews: [review(OWNER, "APPROVED")],
      evalStatus: { read: true, found: false },
    }),
  );
  assert.equal(none.cleared, false);
  assert.match(none.reasons.join("\n"), /eval gate: no eval status/);
});

test("eval gate: a success from someone other than the bot is held", () => {
  for (const creator of [OWNER, "github-actions[bot]", undefined]) {
    const v = computeVerdict(
      facts({
        files: [file(GATE_FILE)],
        reviews: [review(OWNER, "APPROVED")],
        evalStatus: evalStatus({ creator }),
      }),
    );
    assert.equal(v.cleared, false, String(creator));
    assert.match(v.reasons.join("\n"), /eval gate: .* not the bot/);
  }
});

test("eval gate: a status that is not success is held", () => {
  for (const state of ["failure", "pending", "error"]) {
    const v = computeVerdict(
      facts({
        files: [file(GATE_FILE)],
        reviews: [review(OWNER, "APPROVED")],
        evalStatus: evalStatus({ state }),
      }),
    );
    assert.equal(v.cleared, false, state);
  }
});

test("eval gate: a bot success clears together with the approval, for red too", () => {
  for (const path of [GATE_FILE, "src/gaia/flow.ts", "evals/baseline.json"]) {
    const approved = computeVerdict(
      facts({
        author: BOT,
        headBranch: "zd/artemis/x",
        files: [file(path)],
        reviews: [review(OWNER, "APPROVED")],
        evalStatus: evalStatus(),
      }),
    );
    assert.equal(approved.cleared, true, path);
    // The status alone is not an approval.
    const noApproval = computeVerdict(facts({ files: [file(path)], evalStatus: evalStatus() }));
    assert.equal(noApproval.cleared, false, path);
  }
  assert.equal(
    computeVerdict(
      facts({
        files: [file("evals/clamp.json")],
        reviews: [review(OWNER, "APPROVED")],
        evalStatus: evalStatus({ creator: BOT.toUpperCase() }),
      }),
    ).cleared,
    true,
    "logins compare without case",
  );
});

test("eval gate: a request failure holds", () => {
  const v = computeVerdict(
    facts({
      files: [file(GATE_FILE)],
      reviews: [review(OWNER, "APPROVED")],
      evalStatus: { read: false, error: "GET failed: 502" },
    }),
  );
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /eval gate: .*could not be read/);
});

test("eval gate: a PR that touches no gate path is unaffected", () => {
  const green = computeVerdict(facts({ files: [file("docs/guides/a.md")] }));
  assert.equal(green.cleared, true);
  assert.ok(!green.reasons.some((r) => r.startsWith("eval gate")));
  const red = computeVerdict(
    facts({
      files: [file("src/sobeck/run.ts")],
      reviews: [review(OWNER, "APPROVED")],
    }),
  );
  assert.equal(red.cleared, true, "red with approval and no gate path");
  // A bad status does not matter when the gate is not needed.
  const stale = computeVerdict(
    facts({ files: [file("docs/guides/a.md")], evalStatus: { read: false, error: "x" } }),
  );
  assert.equal(stale.cleared, true);
});

test("eval gate: a rename out of a gate path, a truncated list or a broken policy all count", () => {
  const rename = {
    filename: "docs/x.md",
    previous_filename: "prompts/stages/develop.md",
    status: "renamed",
    patch: "@@ -0,0 +1 @@\n+x",
  };
  assert.equal(evalGateRequired(realPolicy, [rename], 1), true);
  assert.equal(evalGateRequired(realPolicy, [file("docs/a.md")], 5), true, "list is cut short");
  assert.equal(evalGateRequired(parsePolicy("{ nope"), [file("docs/a.md")], 1), true);
  assert.equal(evalGateRequired(realPolicy, [file("docs/a.md")], 1), false);
  assert.equal(evalGateRequired(realPolicy, [file("evals/slugify.json")], 1), true);
  assert.equal(evalGateRequired(realPolicy, [file("src/gaia/schemas.ts")], 1), true);
  assert.equal(evalGateRequired(realPolicy, [file("skills/x/SKILL.md")], 1), true);
  assert.equal(evalGateRequired(realPolicy, [file("src/gaia/run.ts")], 1), false);
});

test("eval gate: hold reasons all start with 'eval gate:'", () => {
  for (const s of [
    undefined,
    { read: false as const, error: "e" },
    { read: true as const, found: false as const },
  ]) {
    assert.match(evalGateHold(s, BOT) ?? "", /^eval gate: /);
  }
  assert.equal(evalGateHold(evalStatus(), BOT), undefined);
});

// ---- the read ----

const REPO = "o/r";
const STATUSES = `/repos/${REPO}/commits/${HEAD}/statuses`;
const st = (id: number, context: string, state: string, login: string) => ({
  id,
  context,
  state,
  creator: { login },
});

test("eval status read: the newest eval status wins, other contexts are ignored", async () => {
  const { client, calls } = fakeClient({
    [`GET ${STATUSES}`]: [
      st(5, "other", "failure", "x"),
      st(4, "eval", "failure", BOT),
      st(3, "eval", "success", OWNER),
    ],
  });
  assert.deepEqual(await readEvalStatus(client, REPO, HEAD), {
    read: true,
    found: true,
    state: "failure",
    creator: BOT,
  });
  assert.equal(calls[0]?.path, STATUSES);
  // A newer success wins over an older failure, whatever the list order.
  const flipped = fakeClient({
    [`GET ${STATUSES}`]: [st(3, "eval", "failure", BOT), st(9, "eval", "success", BOT)],
  });
  const got = await readEvalStatus(flipped.client, REPO, HEAD);
  assert.equal(got.read && got.found && got.state, "success");
  const empty = await readEvalStatus(
    fakeClient({ [`GET ${STATUSES}`]: [st(1, "ci", "success", BOT)] }).client,
    REPO,
    HEAD,
  );
  assert.deepEqual(empty, { read: true, found: false });
});

test("eval status read: a failing request is a read failure, never a throw", async () => {
  const { client } = fakeClient({
    [`GET ${STATUSES}`]: () => {
      throw new Error("502");
    },
  });
  const got = await readEvalStatus(client, REPO, HEAD);
  assert.equal(got.read, false);
});

// ---- through run.ts ----

const pull = {
  number: 7,
  node_id: "PR_7",
  state: "open",
  changed_files: 1,
  head: { sha: HEAD, ref: "zd/hephaestus/x", repo: { full_name: REPO } },
  base: { ref: "main" },
  user: { login: BOT },
};

function routes(filename: string, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull],
    [`GET /repos/${REPO}/pulls/7`]: pull,
    [`GET /repos/${REPO}/pulls/7/files`]: [file(filename)],
    [`GET /repos/${REPO}/pulls/7/commits`]: [
      { sha: HEAD, author: { login: BOT }, commit: { message: botMessage("hephaestus") } },
    ],
    [`GET /repos/${REPO}/commits/${HEAD}`]: { sha: HEAD, files: [{ filename }] },
    [`GET /repos/${REPO}/pulls/7/reviews`]: [
      { state: "APPROVED", commit_id: HEAD, user: { login: OWNER } },
    ],
    [`GET /repos/${REPO}/issues/7/labels`]: [],
    ...demotionRoutes(REPO),
    ...extra,
  };
}

async function verdictOf(filename: string, extra: Record<string, unknown>) {
  const { client, calls } = fakeClient(routes(filename, extra));
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: `* @${OWNER}`,
  });
  const checks = calls.filter((c) => c.method === "POST" && c.path.includes("/check-runs"));
  const last = checks.at(-1)?.body as { conclusion: string; output: { summary: string } };
  return { conclusion: last.conclusion, summary: last.output.summary, calls };
}

test("eval gate run: the statuses are read on the head SHA, only for a gate PR", async () => {
  const gate = await verdictOf("src/gaia/schemas.ts", {
    [`GET ${STATUSES}`]: [st(1, "eval", "success", BOT)],
  });
  assert.equal(gate.conclusion, "success");
  assert.ok(gate.calls.some((c) => c.kind === "paginate" && c.path === STATUSES));
  const plain = await verdictOf("src/sobeck/run.ts", {});
  assert.equal(plain.conclusion, "success", "red with an approval, no gate path");
  assert.ok(!plain.calls.some((c) => c.path.includes("/statuses")));
});

test("eval gate run: no status, a non-bot success and a request failure all hold an approved PR", async () => {
  const none = await verdictOf("src/gaia/schemas.ts", { [`GET ${STATUSES}`]: [] });
  assert.equal(none.conclusion, "action_required");
  assert.match(none.summary, /eval gate: no eval status/);
  const other = await verdictOf("evals/baseline.json", {
    [`GET ${STATUSES}`]: [st(1, "eval", "success", OWNER)],
  });
  assert.equal(other.conclusion, "action_required");
  assert.match(other.summary, /not the bot/);
  const broken = await verdictOf("prompts/stages/develop.md", {
    [`GET ${STATUSES}`]: () => {
      throw new Error("503");
    },
  });
  assert.equal(broken.conclusion, "action_required");
  assert.match(broken.summary, /eval gate: .*could not be read/);
});
