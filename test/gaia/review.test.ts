import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { EVAL_CONTEXT } from "../../src/gaia/eval.ts";
import {
  breakMentions,
  MOVED_RETRY_MS,
  marker,
  type ReviewDeps,
  type ReviewerResult,
  renderComment,
  reviewState,
  runReview,
  safeComment,
  symlinkPaths,
} from "../../src/gaia/review.ts";
import { parseRouting } from "../../src/gaia/routing.ts";
import type { Deps, Paths } from "../../src/gaia/run.ts";
import { parseReview } from "../../src/gaia/schemas.ts";
import { REVIEW_CONTEXTS, requiredReviewers } from "../../src/policy/reviewers.ts";
import { fakeClient } from "../sobeck/helpers.ts";

const HEAD = "e".repeat(40);
const REPO = "o/r";
const BOT = "zd-factory-bot[bot]";
const PATHS: Paths = {
  repo: "/repo",
  control: "/zd/control",
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
  tasks: "/zd/tasks",
  inbox: "/zd/inbox",
};
const ROOT = new URL("../../", import.meta.url);
const real = (p: string) => readFileSync(new URL(p, ROOT), "utf8");

const paths = new Set(["src/a.ts", "docs/b.md"]);
const finding = (over: Record<string, unknown> = {}) => ({
  severity: "medium",
  blocking: false,
  file: "src/a.ts",
  line: 3,
  title: "t",
  detail: "d",
  evidence: "+x",
  ...over,
});
const msg = (findings: unknown[], summary: unknown = "ok") => JSON.stringify({ summary, findings });

// ---- parseReview ----

test("parseReview: a valid review, an empty list and the computed blocking", () => {
  const empty = parseReview(msg([]), paths);
  assert.ok(empty.ok);
  const r = parseReview(
    msg([
      finding(),
      finding({ severity: "high", blocking: false }),
      finding({ blocking: true, line: 12 }),
      finding({ severity: "low", blocking: undefined }),
    ]),
    paths,
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(
    r.value.findings.map((f) => f.blocking),
    [false, true, true, false],
  );
  assert.equal(r.value.findings[2]?.line, 12);
  // Prose around the object is fine; the last object counts.
  assert.ok(parseReview(`here you go:\n\`\`\`json\n${msg([])}\n\`\`\``, paths).ok);
});

test("parseReview: every bad shape is refused", () => {
  const bad = (m: string) => assert.equal(parseReview(m, paths).ok, false, m.slice(0, 80));
  bad("no json");
  bad(msg([], ""));
  bad(msg([], 5));
  // F4.5.4: a finding without a line is not made, so the whole review is invalid.
  bad(msg([finding({ line: undefined })]));
  bad(msg([finding({ line: null })]));
  bad(msg([finding({ line: 0 })]));
  bad(msg([], "x".repeat(4001)));
  bad(JSON.stringify({ summary: "s" }));
  bad(JSON.stringify({ summary: "s", findings: "no" }));
  bad(msg(Array.from({ length: 51 }, () => finding())));
  bad(msg([finding({ severity: "critical" })]));
  bad(msg([finding({ severity: 3 })]));
  bad(msg([finding({ file: "src/other.ts" })]));
  bad(msg([finding({ file: "../etc/passwd" })]));
  bad(msg([finding({ file: undefined })]));
  bad(msg([finding({ line: 0 })]));
  bad(msg([finding({ line: -1 })]));
  bad(msg([finding({ line: 1.5 })]));
  bad(msg([finding({ line: "3" })]));
  bad(msg([finding({ blocking: "yes" })]));
  bad(msg([finding({ title: "" })]));
  bad(msg([finding({ title: "x".repeat(201) })]));
  bad(msg([finding({ detail: " " })]));
  bad(msg([finding({ detail: "x".repeat(2001) })]));
  bad(msg([finding({ evidence: "" })]));
  bad(msg([finding({ evidence: "x".repeat(1001) })]));
  bad(msg(["str"]));
  assert.ok(parseReview(msg(Array.from({ length: 50 }, () => finding())), paths).ok);
  const many = parseReview(msg(Array.from({ length: 50 }, () => finding({ line: 0 }))), paths);
  assert.ok(!many.ok && many.errors.length <= 5);
});

// ---- reviewers ----

const bot = (model: string) => ({
  login: BOT,
  message: `x\n\nZd-Function: apollo\nZd-Run: r\nZd-Spec: s\nZd-Lane: green\nZd-Model: ${model}`,
});
const human = { login: "someone", message: "fix" };

test("reviewers: the contrasting model, mixed authors, code commits, humans", () => {
  const set = (c: Parameters<typeof requiredReviewers>[0]) => {
    const r = requiredReviewers(c);
    return r.ok ? r.reviewers : r.reason;
  };
  assert.deepEqual(set([bot("claude-opus-5-5")]), ["sonnet"]);
  assert.deepEqual(set([bot("claude-sonnet-5-5")]), ["opus"]);
  assert.deepEqual(set([bot("claude-haiku-5-5")]), ["opus"]);
  assert.deepEqual(set([bot("claude-opus-5-5"), bot("claude-sonnet-5-5")]), ["opus", "sonnet"]);
  assert.deepEqual(set([bot("claude-none")]), ["opus"]);
  assert.deepEqual(set([human]), ["opus"]);
  assert.deepEqual(set([human, bot("claude-opus-5-5")]), ["opus", "sonnet"]);
  assert.deepEqual(set([{ login: undefined, message: "x" }]), ["opus"]);
  assert.deepEqual(set([{ login: BOT.toUpperCase(), message: bot("claude-opus-5-5").message }]), [
    "sonnet",
  ]);
});

test("reviewers: an unreadable Zd-Model, no trailer, two trailers or no commits is an error", () => {
  for (const c of [
    [bot("gpt-4")],
    [bot("claude-fable-5")],
    [bot("claude-")],
    [{ login: BOT, message: "no trailers" }],
    [{ login: BOT, message: `${bot("claude-opus-5-5").message}\nZd-Model: claude-sonnet-5-5` }],
    [human, bot("nope")],
    [],
  ]) {
    assert.equal(requiredReviewers(c).ok, false, JSON.stringify(c));
  }
  assert.deepEqual(REVIEW_CONTEXTS, { opus: "review/opus", sonnet: "review/sonnet" });
});

// ---- symlinks ----

test("symlinkPaths: only a file that ends as a symlink counts, renames included", () => {
  const z = (...p: string[]) => `${p.join("\0")}\0`;
  const raw =
    z(":000000 120000 0000 1111 A", "link") +
    z(":100644 100644 aaaa bbbb M", "ok.ts") +
    z(":120000 100644 aaaa bbbb T", "was-link") +
    z(":100644 120000 aaaa bbbb T", "became-link") +
    z(":120000 120000 aaaa bbbb R100", "old-link", "new-link") +
    z(":100644 100644 aaaa bbbb R090", "a.ts", "b.ts") +
    z(":120000 000000 aaaa 0000 D", "gone-link");
  assert.deepEqual(symlinkPaths(raw), ["link", "became-link", "new-link"]);
  assert.deepEqual(symlinkPaths(""), []);
});

// ---- comment ----

const okResult = (over: Partial<ReviewerResult> = {}): ReviewerResult => ({
  reviewer: "opus",
  context: "review/opus",
  state: "failure",
  description: "1 blocking finding",
  posted: false,
  review: {
    summary: "a <b>summary</b> for @alice",
    findings: [
      {
        severity: "high",
        blocking: true,
        file: "src/a.ts",
        line: 3,
        title: "t | pipe",
        detail: "cc @bob\nline",
        evidence: "+x",
      },
    ],
  },
  ...over,
});

test("comment: marker, table, no live @name, no raw html, pipes escaped", () => {
  const body = renderComment(HEAD, [okResult()]);
  const posted = safeComment(HEAD, body, [], [okResult()]);
  assert.ok(posted.startsWith(marker(HEAD)));
  assert.ok(posted.includes("| high | yes | src/a.ts:3 |"));
  assert.equal(/@(?!‍)/.test(posted), false);
  assert.equal(posted.includes("<b>"), false);
  assert.ok(posted.includes("t \\| pipe"));
  assert.equal(breakMentions("@a @b"), "@‍a @‍b");
});

test("comment: a secret pattern, or a policy that did not load, leaves only a notice", () => {
  const secret = okResult({
    review: { summary: "key AKIAABCDEFGHIJKLMNOP here", findings: [] },
    state: "success",
  });
  const patterns = [/AKIA[0-9A-Z]{16}/];
  const body = renderComment(HEAD, [secret]);
  const posted = safeComment(HEAD, body, patterns, [secret]);
  assert.ok(posted.startsWith(marker(HEAD)));
  assert.equal(posted.includes("AKIA"), false);
  assert.ok(posted.includes("withheld"));
  const noPolicy = safeComment(HEAD, body, undefined, [secret]);
  assert.equal(noPolicy.includes("AKIA"), false);
  // The real policy has content patterns.
  assert.equal(reviewState({ summary: "s", findings: [] }).state, "success");
});

test("comment: an invalid review says why", () => {
  const r = okResult({ review: undefined, description: "invalid review: summary" });
  assert.ok(renderComment(HEAD, [r]).includes("No valid review: invalid review: summary"));
});

// ---- review.ts with fakes ----

type Opts = {
  commits?: { author: { login: string } | null; commit: { message: string } }[];
  claudeText?: string[]; // one final message per session, in order
  usageLimit?: boolean;
  raw?: string;
  existing?: { context: string; creator: { login: string } }[];
  comments?: { id: number; body: string; user: { login: string } }[];
  headAfter?: string;
  spec?: string;
  fetched?: string;
  fetchedFirst?: string; // only the first fetch sees this head (a push still landing)
  specTrailer?: string;
  files?: number;
};

const resultLine = (text: string, out = 10) =>
  JSON.stringify({
    type: "result",
    is_error: false,
    result: text,
    usage: { input_tokens: 1, output_tokens: out },
  });

function fake(opts: Opts = {}) {
  const commits = opts.commits ?? [
    { author: { login: BOT }, commit: { message: bot("claude-sonnet-5-5").message } },
  ];
  const calls: { cmd: string; line: string; cwd?: string }[] = [];
  const reads: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const sessions: { args: string[]; env: NodeJS.ProcessEnv; cwd: string }[] = [];
  let gets = 0;
  let fetches = 0;
  const sleeps: number[] = [];
  const read = fakeClient({
    [`GET /repos/${REPO}/pulls/5`]: () => ({
      state: "open",
      changed_files: opts.files ?? 2,
      commits: commits.length,
      head: { sha: ++gets > 1 && opts.headAfter ? opts.headAfter : HEAD },
      base: { ref: "main" },
    }),
    [`GET /repos/${REPO}/pulls/5/commits`]: commits,
    [`GET /repos/${REPO}/pulls/5/files`]: [{ filename: "src/a.ts" }, { filename: "docs/b.md" }],
    [`GET /repos/${REPO}/commits/${HEAD}/statuses`]: opts.existing ?? [],
    [`GET /repos/${REPO}/issues/5/comments`]: opts.comments ?? [],
  });
  const write = fakeClient({});
  let revokes = 0;
  const texts = [...(opts.claudeText ?? [msg([])])];
  const exec: Deps["exec"] = (cmd, args, o) => {
    const line = args.join(" ");
    calls.push({ cmd, line, cwd: o?.cwd });
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (cmd === "git" && line === "rev-parse FETCH_HEAD") {
      const first = fetches++ === 0 && opts.fetchedFirst !== undefined;
      return ok(`${first ? opts.fetchedFirst : (opts.fetched ?? HEAD)}\n`);
    }
    if (cmd === "git" && line === "rev-parse HEAD") return ok(`${"d".repeat(40)}\n`);
    if (cmd === "git" && line.startsWith("diff --raw")) return ok(opts.raw ?? "");
    if (cmd === "git" && line.startsWith("diff --name-status"))
      return ok("M\0src/a.ts\0A\0docs/b.md\0");
    if (cmd === "git" && line.startsWith("diff -U0"))
      return ok("+++ b/src/a.ts\n+const x = 1;\n+++ b/docs/b.md\n+hi\n");
    if (cmd === "git" && line.startsWith("diff --no-color")) return ok("DIFF-TEXT");
    if (cmd === "git" && line.startsWith("show")) return ok(opts.spec ?? "SPEC-TEXT");
    return ok();
  };
  const flow: Deps = {
    exec,
    claude: async ({ args, cwd, env, onLine }) => {
      sessions.push({ args, env, cwd });
      if (opts.usageLimit) {
        onLine(
          JSON.stringify({
            type: "result",
            is_error: true,
            result: "usage limit reached",
            usage: {},
          }),
        );
      } else {
        // Like the real runner: a false from onLine kills the process, and `killed` says so.
        if (!onLine(resultLine(texts.shift() ?? "")))
          return { exitCode: 0, stderr: "", killed: true };
      }
      return { exitCode: 0, stderr: "", killed: false };
    },
    readFile: (p) => {
      reads.push(p);
      if (p === "/zd/control/prompts/stages/review.md") return "REVIEW-PROMPT";
      if (p === "/zd/control/prompts/stages/routing.json")
        return real("prompts/stages/routing.json");
      if (p === "/zd/control/policy/risk.json") return real("policy/risk.json");
      throw new Error(`unexpected read ${p}`);
    },
    writeFile: () => {},
    appendLog: (r) => logs.push(r as Record<string, unknown>),
    exists: () => true,
    botEnv: async () => {
      throw new Error("review mints through github()");
    },
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: () => {},
  };
  const deps: ReviewDeps = {
    flow,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    reader: read.client,
    github: async () => ({
      client: write.client,
      revoke: async () => {
        revokes++;
      },
    }),
    env: {
      PATH: "/bin",
      HOME: "/h",
      GH_TOKEN: "secret",
      GITHUB_TOKEN: "secret2",
      ZD_FUNCTION: "x",
    },
    mkTmp: () => "/tmp/zd-review-1",
    rmTmp: () => {},
  };
  const statuses = () =>
    write.calls
      .filter((c) => c.method === "POST" && c.path === `/repos/${REPO}/statuses/${HEAD}`)
      .map((c) => c.body as { state: string; context: string; description: string });
  const commentCalls = () => write.calls.filter((c) => c.path.includes("/comments"));
  return {
    deps,
    calls,
    reads,
    logs,
    sessions,
    statuses,
    commentCalls,
    write,
    revokes: () => revokes,
    sleeps,
  };
}

const commentBody = (f: ReturnType<typeof fake>): string =>
  ((f.commentCalls()[0]?.body ?? {}) as { body?: string }).body ?? "";

const go = (f: ReturnType<typeof fake>, again = false) =>
  runReview({ repo: REPO, pr: 5, again }, PATHS, f.deps);

test("review: success posts the status, one comment and one record", async () => {
  const f = fake();
  const out = await go(f);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(
    f.statuses().map((s) => [s.context, s.state]),
    [["review/opus", "success"]],
  );
  assert.equal(f.commentCalls().length, 1);
  assert.equal(f.commentCalls()[0]?.method, "POST");
  const body = commentBody(f);
  assert.ok(body.startsWith(marker(HEAD)));
  assert.equal(f.logs.length, 1);
  assert.deepEqual(
    { ...f.logs[0], tokens: undefined, at: undefined },
    {
      kind: "review",
      pr: 5,
      sha: HEAD,
      reviewer: "opus",
      attempt: 1,
      valid: true,
      blocking: false,
      findings: { high: 0, medium: 0, low: 0 },
      tokens: undefined,
      at: undefined,
    },
  );
  assert.equal(f.logs[0]?.phase, undefined);
  assert.equal(f.revokes(), 1);
  // The model comes from the routing of the control copy: Opus reviews Sonnet.
  assert.ok(f.sessions[0]?.args.includes("claude-opus-5-5"));
});

test("review: a blocking finding is a failure status and the table is in the comment", async () => {
  const f = fake({ claudeText: [msg([finding({ severity: "high" })])] });
  await go(f);
  assert.equal(f.statuses()[0]?.state, "failure");
  assert.match(f.statuses()[0]?.description ?? "", /1 blocking finding/);
  assert.deepEqual(f.logs[0]?.findings, { high: 1, medium: 0, low: 0 });
  assert.equal(f.logs[0]?.blocking, true);
});

test("review: invalid twice is a failure, with one retry carrying the errors", async () => {
  const f = fake({ claudeText: ["nonsense", msg([finding({ file: "nope.ts" })])] });
  await go(f);
  assert.equal(f.sessions.length, 2);
  assert.ok(f.sessions[1]?.args.at(-1)?.includes("Your last answer was invalid"));
  assert.equal(f.statuses()[0]?.state, "failure");
  assert.match(f.statuses()[0]?.description ?? "", /^invalid review/);
  assert.deepEqual(
    f.logs.map((l) => [l.attempt, l.valid]),
    [
      [1, false],
      [2, false],
    ],
  );
});

test("review: invalid once, then valid, is a success", async () => {
  const f = fake({ claudeText: ["nonsense", msg([])] });
  await go(f);
  assert.equal(f.statuses()[0]?.state, "success");
  assert.deepEqual(
    f.logs.map((l) => l.valid),
    [false, true],
  );
});

test("review: a symlink in the PR runs no session and fails every required reviewer", async () => {
  const f = fake({
    raw: ":000000 120000 0000 1111 A\0src/a.ts\0",
    commits: [
      { author: { login: BOT }, commit: { message: bot("claude-sonnet-5-5").message } },
      { author: { login: BOT }, commit: { message: bot("claude-opus-5-5").message } },
    ],
  });
  await go(f);
  assert.equal(f.sessions.length, 0);
  assert.deepEqual(
    f.statuses().map((s) => [s.context, s.state, s.description]),
    [
      ["review/opus", "failure", "symlink in the PR"],
      ["review/sonnet", "failure", "symlink in the PR"],
    ],
  );
});

test("review: mixed authors run both reviewers, each with its own model", async () => {
  const f = fake({
    commits: [
      { author: { login: BOT }, commit: { message: bot("claude-sonnet-5-5").message } },
      { author: { login: BOT }, commit: { message: bot("claude-opus-5-5").message } },
    ],
    claudeText: [msg([]), msg([finding({ blocking: true })])],
  });
  await go(f);
  assert.deepEqual(
    f.statuses().map((s) => [s.context, s.state]),
    [
      ["review/opus", "success"],
      ["review/sonnet", "failure"],
    ],
  );
  assert.ok(f.sessions[0]?.args.includes("claude-opus-5-5"));
  assert.ok(f.sessions[1]?.args.includes("claude-sonnet-5-5"));
  assert.equal(f.commentCalls().length, 1);
});

test("review: an unreadable Zd-Model fails both contexts without a session", async () => {
  const f = fake({ commits: [{ author: { login: BOT }, commit: { message: "no trailers" } }] });
  await go(f);
  assert.equal(f.sessions.length, 0);
  assert.deepEqual(
    f.statuses().map((s) => [s.context, s.state]),
    [
      ["review/opus", "failure"],
      ["review/sonnet", "failure"],
    ],
  );
});

test("review: a reviewer with a bot status on the SHA is skipped unless --again", async () => {
  const existing = [{ context: "review/opus", creator: { login: BOT } }];
  const skipped = fake({ existing });
  const out = await go(skipped);
  assert.deepEqual(out.skipped, ["opus"]);
  assert.equal(skipped.sessions.length, 0);
  assert.equal(skipped.statuses().length, 0);
  assert.equal(skipped.commentCalls().length, 0);
  // A status by someone else does not count.
  const forged = fake({ existing: [{ context: "review/opus", creator: { login: "mallory" } }] });
  await go(forged);
  assert.equal(forged.sessions.length, 1);
  const again = fake({ existing });
  await go(again, true);
  assert.equal(again.sessions.length, 1);
  assert.equal(again.statuses().length, 1);
});

test("review: the bot's comment for the same SHA is edited, never duplicated", async () => {
  const f = fake({
    comments: [
      { id: 1, body: `${marker(HEAD)} old`, user: { login: "mallory" } },
      { id: 2, body: `${marker("f".repeat(40))} other sha`, user: { login: BOT } },
      { id: 3, body: `${marker(HEAD)} old`, user: { login: BOT } },
    ],
  });
  await go(f);
  const c = f.commentCalls();
  assert.equal(c.length, 1);
  assert.equal(c[0]?.method, "PATCH");
  assert.equal(c[0]?.path, `/repos/${REPO}/issues/comments/3`);
});

test("review: the session has no tokens and no ZD_* control variables, and reads the scratch tree", async () => {
  const f = fake();
  await go(f);
  const s = f.sessions[0];
  assert.ok(s);
  const env = s?.env ?? {};
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.ZD_FUNCTION, undefined);
  assert.equal(JSON.stringify(env).includes("secret"), false);
  assert.equal(s?.cwd, "/tmp/zd-review-1/tree");
  assert.ok(s?.args.includes("/zd/control/src/gaia/review-settings.json"));
  assert.ok(f.calls.some((c) => c.line.includes("core.hooksPath=/dev/null worktree add")));
});

test("review: the prompt, routing and policy come from the control copy; the diff, spec and lanes are data", async () => {
  const f = fake({
    commits: [
      {
        author: { login: BOT },
        commit: {
          message: `${bot("claude-sonnet-5-5").message.replace("Zd-Spec: s", "Zd-Spec: docs/specs/x.md#a")}`,
        },
      },
    ],
  });
  await go(f);
  assert.ok(f.reads.every((p) => p.startsWith("/zd/control/")));
  assert.ok(f.reads.includes("/zd/control/prompts/stages/review.md"));
  const prompt = f.sessions[0]?.args.at(-1) ?? "";
  assert.ok(prompt.startsWith("REVIEW-PROMPT"));
  assert.ok(prompt.includes("DIFF-TEXT"));
  assert.ok(prompt.includes('<spec path="docs/specs/x.md">\nSPEC-TEXT'));
  assert.ok(prompt.includes("src/a.ts: "));
  assert.ok(prompt.includes("docs/b.md: green"));
  assert.ok(f.calls.some((c) => c.line === `show ${HEAD}:docs/specs/x.md`));
});

test("review: a cut diff says so", async () => {
  const f = fake();
  const real = f.deps.flow.exec;
  f.deps.flow.exec = (cmd, args, o) =>
    args[0] === "diff" && args[1] === "--no-color"
      ? { status: 0, stdout: "x".repeat(70_000), stderr: "" }
      : real(cmd, args, o);
  await go(f);
  assert.ok(
    (f.sessions[0]?.args.at(-1) ?? "").includes("(diff cut: 60000 of 70000 characters shown)"),
  );
});

test("review: a usage limit posts no status; the head moving posts nothing", async () => {
  const limited = fake({ usageLimit: true });
  const out = await go(limited);
  assert.equal(limited.statuses().length, 0);
  assert.ok(out.errors.some((e) => /usage limit/.test(e)));
  const moved = fake({ headAfter: "f".repeat(40) });
  const out2 = await go(moved);
  assert.equal(moved.statuses().length, 0);
  assert.ok(out2.errors.some((e) => /moved during the review/.test(e)));
  const fetchMoved = fake({ fetched: "f".repeat(40) });
  const out3 = await go(fetchMoved);
  assert.equal(fetchMoved.sessions.length, 0);
  assert.ok(out3.errors.some((e) => /moved while it was read/.test(e)));
  // The required set was not known yet, so no reviewer gets a failure it may not need.
  assert.equal(fetchMoved.statuses().length, 0);
});

test("review: the outcome reports the output tokens and a usage limit", async () => {
  const f = fake();
  const out = await go(f);
  assert.equal(out.outputTokens, 10);
  assert.equal(out.usageLimit, false);
  const limited = await go(fake({ usageLimit: true }));
  assert.equal(limited.usageLimit, true);
});

test("review: the caller's budget running out posts no status, so a later run reviews it", async () => {
  const f = fake();
  const out = await runReview(
    { repo: REPO, pr: 5, again: false, maxOutputTokens: 5 },
    PATHS,
    f.deps,
  );
  assert.deepEqual(f.statuses(), []);
  assert.equal(out.budgetLimit, true);
  assert.ok(out.errors.some((e) => /budget ran out; no status posted/.test(e)));
  assert.equal(out.outputTokens, 10);
  // No budget left at all: still no status.
  const none = fake();
  const out2 = await runReview(
    { repo: REPO, pr: 5, again: false, maxOutputTokens: 0 },
    PATHS,
    none.deps,
  );
  assert.deepEqual(none.statuses(), []);
  assert.equal(out2.budgetLimit, true);
  // Without a caller's budget, the same run is not budget-limited.
  const free = await go(fake());
  assert.equal(free.budgetLimit, false);
});

test("review: a head that moved while it was read is read once more after a pause", async () => {
  const f = fake({ fetchedFirst: "f".repeat(40) });
  const out = await go(f);
  assert.deepEqual(f.sleeps, [MOVED_RETRY_MS]);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(
    f.statuses().map((s) => [s.context, s.state]),
    [["review/opus", "success"]],
  );
  // Still moved on the second read: nothing is reviewed or posted.
  const g = fake({ fetched: "f".repeat(40) });
  const out2 = await go(g);
  assert.deepEqual(g.sleeps, [MOVED_RETRY_MS]);
  assert.equal(g.sessions.length, 0);
  assert.deepEqual(g.statuses(), []);
  assert.ok(out2.errors.some((e) => /moved while it was read/.test(e)));
});

test("review: a file list that is not whole fails closed", async () => {
  const f = fake({ files: 3000 });
  await go(f);
  assert.equal(f.sessions.length, 0);
  assert.equal(
    f.statuses().every((s) => s.state === "failure"),
    true,
  );
  assert.equal(f.statuses().length, 2);
});

test("review: a body with a secret is replaced by a notice in the posted comment", async () => {
  const f = fake({
    claudeText: [
      JSON.stringify({
        summary: `leak ${"gh"}${"p_"}abcdefghijklmnopqrstuvwxyz0123456789 here`,
        findings: [],
      }),
    ],
  });
  await go(f);
  const body = commentBody(f);
  assert.equal(body.includes("p_abcdefghij"), false);
});

// ---- contexts and files ----

test("status contexts posted by GAIA code are exactly eval, review/opus and review/sonnet", () => {
  const dir = new URL("../../src/gaia/", import.meta.url);
  const sources = readdirSync(dir).filter((n) => n.endsWith(".ts"));
  const uses: string[] = [];
  for (const name of sources) {
    const text = readFileSync(new URL(name, dir), "utf8");
    for (const m of text.matchAll(/^\s*context:\s*(.+),\s*$/gm)) uses.push(`${name}: ${m[1]}`);
    // A literal context string never appears outside the exported constants.
    assert.equal(/["'`]review\/(opus|sonnet)["'`]/.test(text), false, name);
  }
  // Every use is a constant or a value taken from REVIEW_CONTEXTS, never a literal.
  const allowed = new Set([
    "eval.ts: EVAL_CONTEXT",
    "review.ts: REVIEW_CONTEXTS[r]",
    "review.ts: REVIEW_CONTEXTS[reviewer]",
    "review.ts: r.context",
  ]);
  assert.ok(uses.length >= 3);
  for (const u of uses) assert.ok(allowed.has(u), u);
  const contexts = [EVAL_CONTEXT, ...Object.values(REVIEW_CONTEXTS)].sort();
  assert.deepEqual(contexts, ["eval", "review/opus", "review/sonnet"]);
});

test("review settings: read-only tools, no shell, no tokens in reach", () => {
  const s = JSON.parse(real("src/gaia/review-settings.json"));
  assert.deepEqual(s.permissions.allow, ["Read", "Grep", "Glob"]);
  for (const t of ["Edit", "Write", "Bash", "WebFetch", "mcp__*"]) {
    assert.ok(s.permissions.deny.includes(t), t);
  }
  assert.equal(s.sandbox.enabled, true);
  assert.equal(s.sandbox.failIfUnavailable, true);
  assert.ok(s.sandbox.filesystem.denyRead.includes("~/"));
});

test("routing: the shipped file routes both reviewers; each key is required", () => {
  const text = real("prompts/stages/routing.json");
  const parsed = parseRouting(text);
  assert.ok(parsed.ok);
  if (parsed.ok) {
    assert.equal(parsed.routing.stages["review-opus"], "claude-opus-5-5");
    assert.equal(parsed.routing.stages["review-sonnet"], "claude-sonnet-5-5");
  }
  for (const key of ["review-opus", "review-sonnet"]) {
    const data = JSON.parse(text);
    delete data.stages[key];
    assert.equal(parseRouting(JSON.stringify(data)).ok, false, key);
    data.stages[key] = "gpt-4";
    assert.equal(parseRouting(JSON.stringify(data)).ok, false, key);
  }
});

test("review: the session prompt is the control prompt, the PR, the lanes, the specs and the diff", async () => {
  const f = fake();
  await go(f);
  const prompt = f.sessions[0]?.args.at(-1) ?? "";
  assert.ok(
    prompt.startsWith(
      `REVIEW-PROMPT\n\n## Pull request\nNumber: 5\nHead: ${HEAD}\n\n## Lanes\n<lanes>\nOverall lane: `,
    ),
  );
  assert.ok(prompt.includes("src/a.ts: "));
  assert.ok(
    prompt.includes(
      '\n\n## Spec\n<spec path="s">\nSPEC-TEXT\n</spec>\n\n## Diff\n<diff>\nDIFF-TEXT\n</diff>',
    ),
  );
  assert.ok(prompt.endsWith("</diff>"));
});
