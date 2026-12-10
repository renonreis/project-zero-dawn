import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevels } from "../../src/policy/levels.ts";
import { createClient } from "../../src/sobeck/github.ts";
import { run } from "../../src/sobeck/run.ts";
import { realOwnership, realPolicy } from "../helpers.ts";
import {
  BOT,
  botMessage,
  type Call,
  demotionRoutes,
  eventsPath,
  fakeClient,
  file,
  HEAD,
  testLevels,
  WINDOW_START,
} from "./helpers.ts";

const REPO = "o/r";
const pull = {
  number: 7,
  node_id: "PR_7",
  state: "open",
  changed_files: 1,
  head: { sha: HEAD, ref: "zd/apollo/x", repo: { full_name: REPO } },
  base: { ref: "main" },
  user: { login: BOT },
};

function routes(files: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull],
    [`GET /repos/${REPO}/pulls/7`]: { ...pull, changed_files: files.length },
    [`GET /repos/${REPO}/pulls/7/files`]: files,
    [`GET /repos/${REPO}/pulls/7/commits`]: [
      { sha: HEAD, author: { login: BOT }, commit: { message: botMessage("apollo") } },
    ],
    [`GET /repos/${REPO}/commits/${HEAD}`]: {
      sha: HEAD,
      files: files.map((f) => ({ filename: (f as { filename: string }).filename })),
    },
    [`GET /repos/${REPO}/pulls/7/reviews`]: [],
    [`GET /repos/${REPO}/commits/${HEAD}/check-runs?check_name=sobeck`]: { check_runs: [] },
    [`GET /repos/${REPO}/issues/7/labels`]: [],
    ...demotionRoutes(REPO),
    ...extra,
  };
}

// The last write to the sobeck check run (the verdict; earlier writes say "evaluating").
function lastCheck(calls: Call[]): Call | undefined {
  return calls
    .filter((c) => (c.method === "POST" || c.method === "PATCH") && c.path.includes("/check-runs"))
    .pop();
}

// The body a call sent, asserting the call happened.
function body<T>(call: Call | undefined): T {
  assert.ok(call, "expected call was not made");
  return call.body as T;
}

const prEvent = { workflow_run: { head_sha: HEAD } };
const find = (calls: Call[], method: string, path?: string) =>
  calls.filter((c) => c.method === method && (path === undefined || c.path === path));

test("run: a green PR gets a success check and auto-merge", async () => {
  const { client, calls } = fakeClient(routes([file("docs/guides/a.md")]));
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.equal(code, 0);
  const check = lastCheck(calls);
  assert.equal(body<{ conclusion: string }>(check).conclusion, "success");
  assert.equal(body<{ head_sha: string }>(check).head_sha, HEAD);
  assert.equal(find(calls, "enablePullRequestAutoMerge").length, 1);
  assert.equal(find(calls, "disablePullRequestAutoMerge").length, 0);
});

test("run: a red PR gets an action_required check, auto-merge off, stale lane label removed", async () => {
  const { client, calls } = fakeClient(
    routes([file("src/sobeck/run.ts")], {
      [`GET /repos/${REPO}/issues/7/labels`]: [{ name: "lane:green" }, { name: "zd:apollo" }],
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.equal(code, 0);
  const check = lastCheck(calls);
  assert.equal(body<{ conclusion: string }>(check).conclusion, "action_required");
  assert.equal(body<{ details_url: string }>(check).details_url, "https://github.com/o/r/pull/7");
  assert.equal(find(calls, "disablePullRequestAutoMerge").length, 1);
  assert.equal(find(calls, "enablePullRequestAutoMerge").length, 0);
  assert.equal(find(calls, "DELETE", `/repos/${REPO}/issues/7/labels/lane%3Agreen`).length, 1);
  assert.equal(find(calls, "DELETE").length, 1, "zd: labels are left alone");
  const [labels] = find(calls, "POST", `/repos/${REPO}/issues/7/labels`);
  assert.deepEqual(body<{ labels: string[] }>(labels).labels, ["lane:red", "zd:apollo"]);
});

test("run: every evaluation posts fresh check runs and never patches an old one", async () => {
  // An old run may sit in a check suite GitHub no longer reads (after `checks` ran
  // again on the same commit), so the gate never reuses one.
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/commits/${HEAD}/check-runs?check_name=sobeck`]: {
        check_runs: [{ id: 99, external_id: "sobeck-gate", app: { slug: "github-actions" } }],
      },
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(find(calls, "PATCH").length, 0);
  const posts = find(calls, "POST", `/repos/${REPO}/check-runs`);
  assert.equal(posts.length, 2, "evaluating, then the verdict");
  assert.equal(body<{ conclusion: string }>(posts[1]).conclusion, "success");
});

test("run: a check run named sobeck that the gate does not own is never reused", async () => {
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/commits/${HEAD}/check-runs?check_name=sobeck`]: {
        check_runs: [{ id: 7, external_id: null, app: { slug: "github-actions" } }],
      },
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(find(calls, "PATCH", `/repos/${REPO}/check-runs/7`).length, 0);
  assert.equal(body<{ external_id: string }>(lastCheck(calls)).external_id, "sobeck-gate");
});

test("run: the check says evaluating before any verdict", async () => {
  const { client, calls } = fakeClient(routes([file("docs/guides/a.md")]));
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  const writes = calls.filter((c) => c.method === "POST" && c.path.includes("/check-runs"));
  assert.equal(
    body<{ conclusion: string; output: { title: string } }>(writes[0]).output.title,
    "evaluating",
  );
  assert.equal(body<{ conclusion: string }>(writes[0]).conclusion, "action_required");
});

test("run: several open PRs with one head are all held", async () => {
  const other = { ...pull, number: 8, node_id: "PR_8", base: { ref: "zd/apollo/base2" } };
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull, other],
      [`GET /repos/${REPO}/pulls/8`]: { ...other, changed_files: 1 },
      [`GET /repos/${REPO}/pulls/8/files`]: [file("docs/guides/a.md")],
      [`GET /repos/${REPO}/pulls/8/reviews`]: [],
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  const last = body<{ conclusion: string; output: { title: string } }>(lastCheck(calls));
  assert.equal(last.conclusion, "action_required");
  assert.match(last.output.title, /several PRs/);
  assert.equal(find(calls, "enablePullRequestAutoMerge").length, 0);
  assert.equal(find(calls, "PUT").length, 0);
});

test("run: a head that moves while judging gets no verdict from stale data", async () => {
  let reads = 0;
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/pulls/7`]: () => {
        reads++;
        return {
          ...pull,
          changed_files: 1,
          head: { ...pull.head, sha: reads === 1 ? HEAD : "c".repeat(40) },
        };
      },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  const last = body<{ output: { title: string } }>(lastCheck(calls));
  assert.equal(last.output.title, "evaluating");
  assert.equal(find(calls, "enablePullRequestAutoMerge").length, 0);
});

test("run: a green PR that is already clean is merged directly, pinned to the head", async () => {
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      "GRAPHQL enablePullRequestAutoMerge": () => {
        throw new Error("graphql: Pull request Pull request is in clean status");
      },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  const [merge] = find(calls, "PUT", `/repos/${REPO}/pulls/7/merge`);
  assert.deepEqual(body<{ merge_method: string; sha: string }>(merge), {
    merge_method: "rebase",
    sha: HEAD,
  });
});

const clean = {
  "GRAPHQL enablePullRequestAutoMerge": () => {
    throw new Error("graphql: Pull request is in clean status");
  },
};

async function runClean(ref: string, headRepo: string | null, extra: Record<string, unknown> = {}) {
  const p = {
    ...pull,
    head: { ...pull.head, ref, repo: headRepo ? { full_name: headRepo } : null },
  };
  const logs: string[] = [];
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      ...clean,
      [`GET /repos/${REPO}/pulls/7`]: p,
      [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [p],
      ...extra,
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
    log: (m) => logs.push(m),
  });
  return { calls, logs };
}

test("run: after its own clean-status merge SOBECK deletes the zd branch", async () => {
  const { calls } = await runClean("zd/apollo/x", REPO);
  assert.equal(find(calls, "PUT", `/repos/${REPO}/pulls/7/merge`).length, 1);
  assert.equal(find(calls, "DELETE", `/repos/${REPO}/git/refs/heads/zd/apollo/x`).length, 1);
});

test("run: no branch is deleted for a fork, an unknown head repo or a non-zd branch", async () => {
  for (const [ref, repo] of [
    ["zd/apollo/x", "someone/r"],
    ["zd/apollo/x", null],
    ["feature/x", REPO],
    ["zd/nobody/x", REPO],
    ["main", REPO],
  ] as const) {
    const { calls } = await runClean(ref, repo);
    assert.equal(find(calls, "DELETE").length, 0, `${ref} ${repo}`);
  }
});

test("run: no branch is deleted when the merge itself fails or auto-merge was enabled", async () => {
  const failed = await runClean("zd/apollo/x", REPO, {
    [`PUT /repos/${REPO}/pulls/7/merge`]: () => {
      throw new Error("405");
    },
  });
  assert.equal(find(failed.calls, "DELETE").length, 0);
  const { client, calls } = fakeClient(routes([file("docs/guides/a.md")]));
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(find(calls, "DELETE").length, 0, "GitHub deletes after its own auto-merge");
});

test("run: a failed branch delete is only a warning", async () => {
  const { calls, logs } = await runClean("zd/apollo/x", REPO, {
    [`DELETE /repos/${REPO}/git/refs/heads/zd/apollo/x`]: () => {
      throw new Error("422 Reference does not exist");
    },
  });
  assert.ok(logs.some((l) => l.startsWith("warning: could not delete branch")));
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "success");
});

test("run: a demotion since the window start holds a green PR; the summary says why", async () => {
  const sha = "d".repeat(40);
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/commits?sha=main&since=${encodeURIComponent(WINDOW_START)}`]: [
        {
          sha: "e".repeat(40),
          commit: {
            message: `This reverts commit ${sha}.`,
            committer: { date: "2026-02-01T00:00:00Z" },
          },
        },
      ],
      [`GET /repos/${REPO}/commits/${sha}/pulls`]: [
        { number: 3, merged_at: "2026-01-15T00:00:00Z", head: { sha: "3".repeat(40) } },
      ],
      [`GET /repos/${REPO}/commits/${"3".repeat(40)}/check-runs?check_name=sobeck`]: {
        check_runs: [
          {
            id: 1,
            external_id: "sobeck-gate",
            app: { slug: "github-actions" },
            output: { title: "green: cleared" },
          },
        ],
      },
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  const check = lastCheck(calls);
  assert.equal(body<{ conclusion: string }>(check).conclusion, "action_required");
  assert.match(body<{ output: { summary: string } }>(check).output.summary, /green at N1/);
  assert.equal(find(calls, "disablePullRequestAutoMerge").length, 1);
});

test("run: a failed demotion read holds a green PR instead of failing the gate", async () => {
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET ${eventsPath(REPO)}`]: () => {
        throw new Error("rate limited");
      },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "action_required");
});

test("run: a levels file below N2 holds a green PR", async () => {
  const { client, calls } = fakeClient(routes([file("docs/guides/a.md")]));
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: parseLevels("{"),
    codeOwnersText: undefined,
  });
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "action_required");
});

test("run: a held PR is never merged, even when GitHub says clean", async () => {
  const { client, calls } = fakeClient(
    routes([file("src/sobeck/run.ts")], {
      "GRAPHQL disablePullRequestAutoMerge": () => {
        throw new Error("Pull request is in clean status");
      },
    }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(find(calls, "PUT").length, 0);
});

test("run: a failure to enable auto-merge does not change the check", async () => {
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      "GRAPHQL enablePullRequestAutoMerge": () => {
        throw new Error("Pull request is in clean status");
      },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "success");
});

test("run: workflow_run re-checks the open PR with that head", async () => {
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], { [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [pull] }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "success");
});

test("run: workflow_run with no open PR does nothing", async () => {
  const { client, calls } = fakeClient({ [`GET /repos/${REPO}/commits/${HEAD}/pulls`]: [] });
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: { workflow_run: { head_sha: HEAD } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 0);
  assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
});

test("run: an API error marks the check as failed and exits 1", async () => {
  const { client, calls } = fakeClient(
    routes([], {
      [`GET /repos/${REPO}/pulls/7/files`]: () => {
        throw new Error("boom");
      },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 1);
  const check = lastCheck(calls);
  assert.equal(body<{ conclusion: string }>(check).conclusion, "failure");
});

test("run: pull_request_target is not a gate trigger any more", async () => {
  const { client, calls } = fakeClient({});
  const code = await run({
    client,
    repo: REPO,
    eventName: "pull_request_target",
    payload: { pull_request: { number: 7, head: { sha: HEAD } } },
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
});

test("run: an unknown event exits 1", async () => {
  const { client } = fakeClient({});
  const code = await run({
    client,
    repo: REPO,
    eventName: "push",
    payload: {},
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: undefined,
  });
  assert.equal(code, 1);
});

test("github client: the token is never sent to a host other than the API", async () => {
  let fetched = 0;
  const fetchFn = (async () => {
    fetched++;
    return new Response("[]", {
      status: 200,
      headers: { link: '<https://evil.example/x>; rel="next"' },
    });
  }) as typeof fetch;
  const client = createClient({ token: "t", fetchFn });
  await assert.rejects(client.paginate("/repos/o/r/pulls/7/files"), /refusing to call/);
  assert.equal(fetched, 1);
});

test("run: bot commits are read one by one; a commit outside its function's files holds the PR", async () => {
  const other = "c".repeat(40);
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], {
      [`GET /repos/${REPO}/pulls/7/commits`]: [
        { sha: HEAD, author: { login: BOT }, commit: { message: botMessage("apollo") } },
        { sha: other, author: { login: "renonreis" }, commit: { message: "by hand" } },
        { sha: "d".repeat(40), author: null, commit: { message: "unlinked" } },
      ],
      [`GET /repos/${REPO}/commits/${HEAD}`]: { files: [{ filename: "src/a.ts" }] },
    }),
  );
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.equal(code, 0);
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "action_required");
  const summary = body<{ output: { summary: string } }>(lastCheck(calls)).output.summary;
  assert.match(summary, /src\/a\.ts \| red \| commit aaaaaaa/);
  assert.match(summary, /no linked author login/);
  // Details are read for the bot's commit only.
  const detail = calls.filter((c) => /\/commits\/[0-9a-f]{40}$/.test(c.path) && c.kind === "rest");
  assert.deepEqual(
    detail.map((c) => c.path),
    [`/repos/${REPO}/commits/${HEAD}`],
  );
});

test("run: more than 50 commits is red and no commit details are fetched", async () => {
  const list = Array.from({ length: 51 }, (_, i) => ({
    sha: String(i + 1).padStart(40, "0"),
    author: { login: BOT },
    commit: { message: botMessage("apollo") },
  }));
  const { client, calls } = fakeClient(
    routes([file("docs/guides/a.md")], { [`GET /repos/${REPO}/pulls/7/commits`]: list }),
  );
  await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "action_required");
  assert.match(
    body<{ output: { summary: string } }>(lastCheck(calls)).output.summary,
    /51 commits/,
  );
  assert.equal(calls.filter((c) => /\/commits\/[0-9a-f]{40}$/.test(c.path)).length, 0);
});

test("run: a failure reading a bot commit is a gate error, not a pass", async () => {
  const r = routes([file("docs/guides/a.md")]);
  r[`GET /repos/${REPO}/commits/${HEAD}`] = () => {
    throw new Error("boom");
  };
  const { client, calls } = fakeClient(r);
  const code = await run({
    client,
    repo: REPO,
    eventName: "workflow_run",
    payload: prEvent,
    policy: realPolicy,
    ownership: realOwnership,
    levels: testLevels,
    codeOwnersText: "* @renonreis",
  });
  assert.equal(code, 1);
  assert.equal(body<{ conclusion: string }>(lastCheck(calls)).conclusion, "failure");
});
