import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prNumber, reviewOwnPr } from "../../src/gaia/own-review.ts";
import type { Deps, Paths } from "../../src/gaia/run.ts";

const PATHS: Paths = {
  repo: "/repo",
  control: fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, ""), // the real policy
  worktrees: "/runs",
  backoff: "/zd/backoff",
  logDir: "/zd/runs",
  tasks: "/zd/tasks",
  inbox: "/zd/inbox",
};
const URL_9 = "https://github.com/o/r/pull/9";

function fake(changed: string[], over: { diffFails?: boolean; review?: Deps["reviewPr"] } = {}) {
  const logs: string[] = [];
  const reviews: unknown[] = [];
  const deps: Deps = {
    exec: (cmd, args) => {
      const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
      if (over.diffFails) return { status: 1, stdout: "", stderr: "bad" };
      if (cmd === "git" && args.includes("--name-status")) {
        assert.ok(args.includes("origin/main...HEAD"));
        return ok(changed.map((p) => `M\0${p}\0`).join(""));
      }
      return ok("");
    },
    claude: async () => ({ exitCode: 0, stderr: "", killed: false }),
    readFile: (p) => {
      throw new Error(`unexpected ${p}`);
    },
    writeFile: () => {},
    appendLog: () => {},
    exists: () => true,
    botEnv: async () => ({ env: {}, revoke: async () => {} }),
    now: () => new Date("2026-12-10T10:00:00Z"),
    log: (m) => logs.push(m),
    reviewPr:
      over.review ??
      (async (a) => {
        reviews.push(a);
        return { outputTokens: 7, usageLimit: false, states: ["review/opus: success"], errors: [] };
      }),
  };
  return { deps, logs, reviews };
}

const args = { worktree: "/w", prUrl: URL_9, maxOutputTokens: 1000, maxWallMs: 60_000 };

test("own review: a yellow PR is reviewed within the run's remaining caps", async () => {
  const f = fake(["prompts/stages/develop.md"]);
  const got = await reviewOwnPr(f.deps, PATHS, args);
  assert.deepEqual(f.reviews, [{ pr: 9, maxOutputTokens: 1000, maxWallMs: 60_000 }]);
  assert.equal(got?.outputTokens, 7);
  assert.match(got?.note ?? "", /review of #9: review\/opus: success/);
});

test("own review: green and red PRs are not reviewed", async () => {
  for (const path of ["docs/guides/a.md", "policy/risk.json", "src/a.ts"]) {
    const f = fake([path]);
    assert.equal(await reviewOwnPr(f.deps, PATHS, args), undefined, path);
    assert.equal(f.reviews.length, 0, path);
  }
  // The review prompt and routing are red even though they sit under prompts/.
  const red = fake(["prompts/stages/review.md", "prompts/stages/develop.md"]);
  assert.equal(await reviewOwnPr(red.deps, PATHS, args), undefined);
});

test("own review: no hook (a dry run, an eval) or no PR url reviews nothing", async () => {
  const f = fake(["prompts/stages/develop.md"]);
  f.deps.reviewPr = undefined;
  assert.equal(await reviewOwnPr(f.deps, PATHS, args), undefined);
  const g = fake(["prompts/stages/develop.md"]);
  assert.equal(await reviewOwnPr(g.deps, PATHS, { ...args, prUrl: undefined }), undefined);
  assert.equal(await reviewOwnPr(g.deps, PATHS, { ...args, prUrl: "not a url" }), undefined);
  assert.equal(g.reviews.length, 0);
});

test("own review: a run with no caps left skips the review and posts nothing", async () => {
  for (const caps of [{ maxOutputTokens: 0 }, { maxOutputTokens: -5 }, { maxWallMs: 0 }]) {
    const f = fake(["prompts/stages/develop.md"]);
    const got = await reviewOwnPr(f.deps, PATHS, { ...args, ...caps });
    assert.equal(f.reviews.length, 0);
    assert.match(got?.note ?? "", /skipped: the run has no caps left/);
    assert.equal(got?.outputTokens, 0);
  }
});

test("own review: a failure is returned as a note and never thrown", async () => {
  const boom = fake(["prompts/stages/develop.md"], {
    review: async () => {
      throw new Error("boom");
    },
  });
  const got = await reviewOwnPr(boom.deps, PATHS, args);
  assert.match(got?.note ?? "", /review failed: boom/);
  const noDiff = fake(["prompts/stages/develop.md"], { diffFails: true });
  assert.match((await reviewOwnPr(noDiff.deps, PATHS, args))?.note ?? "", /review failed/);
});

test("own review: a usage limit and errors reach the note", async () => {
  const f = fake(["prompts/stages/develop.md"], {
    review: async () => ({
      outputTokens: 3,
      usageLimit: true,
      states: [],
      errors: ["review/opus: usage limit; no status posted"],
    }),
  });
  const got = await reviewOwnPr(f.deps, PATHS, args);
  assert.match(got?.note ?? "", /usage limit; no status posted.*usage limit/);
  assert.equal(got?.outputTokens, 3);
});

test("prNumber: only a pull request url counts", () => {
  assert.equal(prNumber("https://github.com/o/r/pull/12\n"), 12);
  assert.equal(prNumber("https://github.com/o/r/issues/12"), undefined);
  assert.equal(prNumber(undefined), undefined);
});
