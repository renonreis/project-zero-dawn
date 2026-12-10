import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exec } from "../../src/gaia/run.ts";
import { type OpenPr, type RebaseDeps, rebasePrs } from "../../src/queue/rebase.ts";
import { BOT_LOGIN } from "../../src/sobeck/config.ts";
import { REPO } from "./fixtures.ts";

const SHA = "a".repeat(40);
const open = (over: Partial<OpenPr> = {}): OpenPr => ({
  number: 12,
  headRef: "zd/hephaestus/stacked",
  headSha: SHA,
  headRepo: REPO,
  base: "main",
  author: BOT_LOGIN,
  title: "t",
  url: "u",
  ...over,
});

function setup(
  opts: { reviews?: number; behind?: number; rebaseFails?: boolean; head?: string } = {},
) {
  const calls: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const exec: Exec = (cmd, args, o) => {
    calls.push({ cmd, args, env: o?.env });
    if (args.includes("rev-parse"))
      return { status: 0, stdout: `${opts.head ?? SHA}\n`, stderr: "" };
    if (args.includes("rebase") && args.includes("origin/main") && opts.rebaseFails)
      return { status: 1, stdout: "", stderr: "CONFLICT" };
    return { status: 0, stdout: "", stderr: "" };
  };
  let revoked = 0;
  let minted = 0;
  const deps: RebaseDeps = {
    exec,
    reader: {
      reviewCount: async () => opts.reviews ?? 0,
      behindBy: async () => opts.behind ?? 3,
    },
    botEnv: async () => {
      minted++;
      return { env: { TOKEN: "bot" }, revoke: async () => void revoked++ };
    },
    mkTmp: () => "/tmp/zd-x",
    rmTmp: () => {},
    log: () => {},
  };
  return { calls, deps, minted: () => minted, revoked: () => revoked };
}

const gitCalls = (s: ReturnType<typeof setup>) => s.calls.filter((c) => c.cmd === "git");
const has = (s: ReturnType<typeof setup>, word: string) =>
  gitCalls(s).find((c) => c.args.includes(word));

test("rebase: a clean PR is rebased and pushed with --force-with-lease on the old sha", async () => {
  const s = setup();
  const [r] = await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.equal(r?.result, "rebased");
  const push = has(s, "push");
  assert.ok(push);
  assert.ok(push.args.includes(`--force-with-lease=zd/hephaestus/stacked:${SHA}`));
  assert.ok(push.args.includes("HEAD:refs/heads/zd/hephaestus/stacked"));
  assert.equal(push.env?.TOKEN, "bot", "pushed as the bot");
  assert.ok(has(s, "rebase")?.args.includes("origin/main"));
  assert.equal(s.revoked(), 1);
});

test("rebase: every git command runs with hooks off, and nothing is installed", async () => {
  const s = setup();
  await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.ok(gitCalls(s).length >= 5);
  for (const c of gitCalls(s))
    assert.deepEqual(c.args.slice(0, 2), ["-c", "core.hooksPath=/dev/null"]);
  assert.deepEqual(
    s.calls.filter((c) => c.cmd !== "git"),
    [],
  );
});

test("rebase: a PR with a review is never rebased and is listed for the engineer", async () => {
  const s = setup({ reviews: 1 });
  const [r] = await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.equal(r?.result, "needs-engineer-rebase");
  assert.equal(s.calls.length, 0);
  assert.equal(s.minted(), 0);
});

test("rebase: a conflict aborts and the PR is left untouched", async () => {
  const s = setup({ rebaseFails: true });
  const [r] = await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.equal(r?.result, "conflict");
  assert.ok(has(s, "--abort"));
  assert.equal(has(s, "push"), undefined);
  assert.equal(s.revoked(), 1);
});

test("rebase: a head that moved is skipped without a push", async () => {
  const s = setup({ head: "b".repeat(40) });
  const [r] = await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.equal(r?.result, "skipped");
  assert.equal(has(s, "push"), undefined);
});

test("rebase: PRs that fail the eligibility rules are skipped", async () => {
  const s = setup();
  const results = await rebasePrs(s.deps, "/repo", REPO, [
    open({ number: 1, author: "someone" }),
    open({ number: 2, headRef: "feature/x" }),
    open({ number: 3, headRepo: "fork/project-zero-dawn" }),
    open({ number: 4, base: "zd/hephaestus/other" }),
  ]);
  assert.deepEqual(
    results.map((r) => r.result),
    ["skipped", "skipped", "skipped", "skipped"],
  );
  assert.equal(s.calls.length, 0);
  assert.equal(s.minted(), 0);
});

test("rebase: a PR that is not behind main is skipped", async () => {
  const s = setup({ behind: 0 });
  const [r] = await rebasePrs(s.deps, "/repo", REPO, [open()]);
  assert.equal(r?.result, "skipped");
  assert.equal(s.calls.length, 0);
});
