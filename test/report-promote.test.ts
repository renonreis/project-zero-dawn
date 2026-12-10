import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { ensureTrailers } from "../src/githooks/tracking.ts";
import { PROMOTE_MODEL, type PromoteDeps, promote, withLevel } from "../src/report/promote.ts";
import { BOT_LOGIN } from "../src/sobeck/config.ts";
import { botMessage, daysAgo, NOW, REPO } from "./report-fixtures.ts";
import { demotionRoutes, fakeClient } from "./sobeck/helpers.ts";

const LEVELS = `${JSON.stringify({ version: 1, repos: { [REPO]: { green: 1, yellow: 1 } } }, null, 2)}\n`;
const b64 = (s: string) => ({ encoding: "base64", content: Buffer.from(s).toString("base64") });
const SHA = "a".repeat(40);

// 20 green agent PRs, merged 20 days ago, with their tasks in the run records.
function routes(count = 20, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...demotionRoutes(REPO),
    [`GET /repos/${REPO}/contents/policy/levels.json?ref=main`]: b64(LEVELS),
    [`GET /repos/${REPO}/contents/.github/CODEOWNERS?ref=main`]: b64("policy/** @renonreis\n"),
    [`GET /search/issues?q=repo:${REPO}+is:pr+is:merged+author:app/zd-factory-bot+merged:>=2025-12-31&per_page=100&page=1`]:
      { items: Array.from({ length: count }, (_, i) => ({ number: i + 1 })) },
    [`GET /repos/${REPO}/commits/${SHA}/check-runs?check_name=sobeck`]: {
      check_runs: [
        {
          id: 1,
          external_id: "sobeck-gate",
          app: { slug: "github-actions" },
          output: { title: "green: cleared" },
        },
      ],
    },
  };
  for (let n = 1; n <= count; n++) {
    out[`GET /repos/${REPO}/pulls/${n}`] = {
      number: n,
      merged_at: daysAgo(20),
      additions: n,
      deletions: 2,
      user: { login: BOT_LOGIN },
      head: { sha: SHA },
    };
    out[`GET /repos/${REPO}/pulls/${n}/commits`] = [
      { author: { login: BOT_LOGIN }, commit: { message: botMessage() } },
    ];
  }
  return { ...out, ...extra };
}

function harness(r: Record<string, unknown>) {
  const { client } = fakeClient(r);
  const execs: { cmd: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }[] = [];
  const gits: { cmd: string; args: string[]; cwd?: string }[] = [];
  const writes: { path: string; text: string }[] = [];
  const logs: string[] = [];
  let botCalls = 0;
  let revoked = 0;
  const deps: PromoteDeps = {
    exec: (cmd, args, opts) => {
      execs.push({ cmd, args, cwd: opts?.cwd, env: opts?.env });
      return {
        status: 0,
        stdout: cmd === "gh" ? "https://github.com/o/r/pull/77\n" : "",
        stderr: "",
      };
    },
    git: (cmd, args, opts) => {
      gits.push({ cmd, args, cwd: opts?.cwd });
      return { status: 0, stdout: "", stderr: "" };
    },
    client,
    botEnv: async () => {
      botCalls++;
      return { env: { GH_TOKEN: "bot-token" }, revoke: async () => void revoked++ };
    },
    now: () => NOW,
    readFile: () => LEVELS,
    writeFile: (path, text) => void writes.push({ path, text }),
    mkTmp: () => "/tmp/zd-promote-x",
    rmTmp: () => {},
    log: (m) => void logs.push(m),
  };
  return { deps, execs, gits, writes, logs, botCalls: () => botCalls, revoked: () => revoked };
}

const records = Array.from({ length: 20 }, (_, i) => ({
  phase: "final",
  task: `task-${i + 1}`,
  lane: "green",
  pr: `https://github.com/${REPO}/pull/${i + 1}`,
}));
const opts = (dryRun: boolean) => ({ repo: REPO, repoRoot: "/repo", dryRun, records });

test("promote: --dry-run evaluates and prints, and writes, runs and mints nothing", async () => {
  const h = harness(routes());
  const out = await promote(h.deps, opts(true));
  assert.equal(out.evaluated.find((l) => l.lane === "green")?.qualifies, true);
  assert.deepEqual(out.opened, []);
  assert.deepEqual(out.errors, []);
  assert.equal(h.execs.length, 0);
  assert.equal(h.writes.length, 0);
  assert.equal(h.botCalls(), 0);
});

test("promote: when nothing qualifies it only prints", async () => {
  const h = harness(routes(19));
  const out = await promote(h.deps, opts(false));
  assert.ok(out.evaluated.every((l) => !l.qualifies));
  assert.equal(h.execs.length, 0);
  assert.equal(h.botCalls(), 0);
});

test("promote: a real run builds the branch, commit and PR as the bot", async () => {
  const h = harness(routes());
  const out = await promote(h.deps, opts(false));
  assert.deepEqual(out.errors, []);
  const branch = "zd/aether/promote-green-2026-12-10";
  assert.deepEqual(out.opened, [{ lane: "green", branch, pr: "https://github.com/o/r/pull/77" }]);

  const lines = h.execs.map((e) => `${e.cmd} ${e.args.join(" ")}`);
  assert.ok(lines.includes("git fetch -q origin main"));
  assert.ok(
    lines.includes(`git worktree add -q -b ${branch} /tmp/zd-promote-x/wt origin/main`),
    lines.join("\n"),
  );
  // The new file: green moves 1 to 2, yellow stays.
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0]?.path, "/tmp/zd-promote-x/wt/policy/levels.json");
  assert.deepEqual(JSON.parse(h.writes[0]?.text ?? "{}").repos[REPO], { green: 2, yellow: 1 });

  const commit = h.execs.find((e) => e.args.includes("commit"));
  assert.ok(commit?.args.includes("core.hooksPath=/repo/githooks"));
  assert.equal(commit?.cwd, "/tmp/zd-promote-x/wt");
  assert.equal(commit?.env?.GH_TOKEN, "bot-token", "as the bot");
  assert.equal(commit?.env?.ZD_FUNCTION, "aether");
  assert.equal(commit?.env?.ZD_TASK_LANE, "red");
  assert.equal(commit?.env?.ZD_SPEC, "docs/architecture/slice-3.md");
  assert.equal(commit?.env?.ZD_RUN_ID, "promote-2026-12-10");
  assert.equal(commit?.env?.ZD_MODEL, PROMOTE_MODEL);
  const push = h.execs.find((e) => e.args.includes("push"));
  assert.deepEqual(push?.args.slice(-4), ["-q", "-u", "origin", branch]);
  assert.equal(push?.env?.GH_TOKEN, "bot-token");

  const gh = h.execs.find((e) => e.cmd === "gh");
  const args = gh?.args ?? [];
  assert.deepEqual(args.slice(0, 2), ["pr", "create"]);
  const at = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
  assert.deepEqual(at("--label"), ["lane:red", "zd:aether"]);
  assert.deepEqual(at("--head"), [branch]);
  assert.equal(gh?.env?.GH_TOKEN, "bot-token");
  const body = at("--body")[0] ?? "";
  assert.ok(body.startsWith("> **TL;DR (pt-br)**"));
  assert.match(body, /File level: 1/);
  assert.match(body, /Effective level: 1/);
  assert.match(body, /New level: 2/);
  assert.match(body, /- #3, task `task-3`, merged \d{4}-\d\d-\d\d, \+3 -2/);
  assert.equal(body.split("\n- #").length - 1, 20, "every qualifying PR is listed");

  assert.equal(h.revoked(), 1);
  assert.ok(lines.includes(`git worktree remove --force /tmp/zd-promote-x/wt`));
});

test("promote: a read error proposes nothing and opens nothing", async () => {
  const r = routes();
  delete r[`GET /repos/${REPO}/pulls/7`];
  const h = harness(r);
  const out = await promote(h.deps, opts(false));
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0] ?? "", /read error, nothing proposed/);
  assert.deepEqual(out.evaluated, []);
  assert.equal(h.execs.length, 0);
  assert.equal(h.botCalls(), 0);
});

test("promote: a failing step is reported, the token is revoked and the scratch removed", async () => {
  const h = harness(routes());
  const exec = h.deps.exec;
  h.deps.exec = (cmd, args, o) =>
    args.includes("push") ? { status: 1, stdout: "", stderr: "denied\n" } : exec(cmd, args, o);
  const out = await promote(h.deps, opts(false));
  assert.deepEqual(out.opened, []);
  assert.match(out.errors[0] ?? "", /green: git push failed: denied/);
  assert.equal(h.revoked(), 1);
  assert.ok(h.execs.some((e) => e.args.join(" ").startsWith("worktree remove")));
  assert.ok(!h.execs.some((e) => e.cmd === "gh"));
});

test("promote: ZD_MODEL=none is refused by the commit-msg hook, claude-none passes", () => {
  const env = {
    ZD_FUNCTION: "aether",
    ZD_RUN_ID: "promote-2026-12-10",
    ZD_SPEC: "docs/architecture/slice-3.md",
    ZD_TASK_LANE: "red",
  };
  assert.equal(ensureTrailers("chore: x\n", { ...env, ZD_MODEL: "none" }).ok, false);
  assert.equal(ensureTrailers("chore: x\n", { ...env, ZD_MODEL: PROMOTE_MODEL }).ok, true);
});

test("promote: withLevel changes one lane and keeps the rest and the repo's case", () => {
  const text = JSON.stringify({ version: 1, repos: { "Owner/Repo": { green: 1, yellow: 1 } } });
  const next = JSON.parse(withLevel(text, "owner/repo", "yellow", 2));
  assert.deepEqual(next.repos["Owner/Repo"], { green: 1, yellow: 2 });
  assert.throws(() => withLevel(text, "other/repo", "green", 2), /no entry/);
  assert.throws(() => withLevel("{bad", "owner/repo", "green", 2));
});

test("report CLI: an unknown command prints usage and exits 2", () => {
  const r = spawnSync(
    process.execPath,
    [new URL("../src/report/main.ts", import.meta.url).pathname],
    {
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: node src\/report\/main\.ts metrics/);
});

test("promote: unreadable suspects stop every proposal, and git is only read", async () => {
  const h = harness(routes());
  h.deps.git = (cmd, args, opts) => {
    h.gits.push({ cmd, args, cwd: opts?.cwd });
    return { status: 1, stdout: "", stderr: "no network\n" };
  };
  const out = await promote(h.deps, opts(false));
  assert.ok(out.evaluated.every((l) => !l.qualifies));
  assert.match(
    out.evaluated[0]?.reasons.join() ?? "",
    /suspects unreadable: git fetch failed: no network/,
  );
  assert.deepEqual(out.opened, []);
  assert.equal(h.execs.length, 0);
  assert.equal(h.botCalls(), 0);
});

test("promote: suspects are read from origin/main in the repo root before anything is proposed", async () => {
  const h = harness(routes());
  await promote(h.deps, opts(true));
  assert.deepEqual(h.gits[0]?.args, ["fetch", "-q", "origin", "main"]);
  assert.equal(h.gits[0]?.cwd, "/repo");
});
