// moveStaleBranch against real git: a bare origin, a clone, and a worktree left by an
// earlier run, as GAIA leaves them after a failed run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Deps, type Exec, moveStaleBranch, type Paths } from "../../src/gaia/run.ts";

const BRANCH = "zd/hephaestus/report-duration";
const OLD_RUN = "2026-12-11T17-36-24-169Z-report-duration";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const realExec: Exec = (cmd, args, o) => {
  const r = spawnSync(cmd, args, { cwd: o?.cwd, encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

// A bare origin with one commit on main, and a clone of it.
function setup(): { root: string; repo: string; runs: string; done: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zd-stale-")));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const repo = join(root, "repo");
  const runs = join(root, "runs");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", seed);
  git(
    seed,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "a",
  );
  git(seed, "push", "-q", origin, "main");
  git(root, "clone", "-q", origin, repo);
  return { root, repo, runs, done: () => rmSync(root, { recursive: true, force: true }) };
}

function deps(): Deps {
  return { exec: realExec } as unknown as Deps;
}

const pathsOf = (repo: string): Paths => ({ repo }) as unknown as Paths;

test("stale branch: none means nothing is renamed", () => {
  const t = setup();
  try {
    assert.equal(moveStaleBranch(pathsOf(t.repo), deps(), BRANCH), undefined);
    assert.equal(git(t.repo, "branch", "--list", "zd/*").trim(), "");
  } finally {
    t.done();
  }
});

test("stale branch: an unpushed branch held by an old run's worktree is renamed, and the worktree stays", () => {
  const t = setup();
  try {
    const old = join(t.runs, OLD_RUN);
    git(t.repo, "worktree", "add", "-q", "-b", BRANCH, old, "origin/main");
    const moved = moveStaleBranch(pathsOf(t.repo), deps(), BRANCH);
    assert.equal(moved, `${BRANCH}-2026-12-11T17-36-24-169Z`);
    // The old worktree is still there, now on the renamed branch.
    assert.equal(git(old, "branch", "--show-current").trim(), moved);
    // The next run's `worktree add -b` with the same branch works.
    git(t.repo, "worktree", "add", "-q", "-b", BRANCH, join(t.runs, "next"), "origin/main");
    assert.equal(git(join(t.runs, "next"), "branch", "--show-current").trim(), BRANCH);
  } finally {
    t.done();
  }
});

test("stale branch: with no worktree, the suffix is the branch's short commit", () => {
  const t = setup();
  try {
    git(t.repo, "branch", BRANCH, "origin/main");
    const sha = git(t.repo, "rev-parse", "--short", BRANCH).trim();
    assert.equal(moveStaleBranch(pathsOf(t.repo), deps(), BRANCH), `${BRANCH}-${sha}`);
    assert.equal(git(t.repo, "branch", "--list", BRANCH).trim(), "");
  } finally {
    t.done();
  }
});

test("stale branch: a branch that exists on origin is never touched, and the run stops", () => {
  const t = setup();
  try {
    git(t.repo, "branch", BRANCH, "origin/main");
    git(t.repo, "push", "-q", "origin", BRANCH);
    assert.throws(() => moveStaleBranch(pathsOf(t.repo), deps(), BRANCH), /exists on origin/);
    assert.notEqual(git(t.repo, "branch", "--list", BRANCH).trim(), "");
  } finally {
    t.done();
  }
});

test("stale branch: when origin cannot be read, the run stops and nothing is renamed", () => {
  const t = setup();
  try {
    git(t.repo, "branch", BRANCH, "origin/main");
    git(t.repo, "remote", "set-url", "origin", join(t.root, "missing.git"));
    assert.throws(() => moveStaleBranch(pathsOf(t.repo), deps(), BRANCH), /ls-remote failed/);
    assert.notEqual(git(t.repo, "branch", "--list", BRANCH).trim(), "");
  } finally {
    t.done();
  }
});

test("stale branch: a renamed name that is taken stops the run", () => {
  const t = setup();
  try {
    git(t.repo, "branch", BRANCH, "origin/main");
    const sha = git(t.repo, "rev-parse", "--short", BRANCH).trim();
    git(t.repo, "branch", `${BRANCH}-${sha}`, "origin/main");
    assert.throws(() => moveStaleBranch(pathsOf(t.repo), deps(), BRANCH), /branch rename failed/);
    assert.notEqual(git(t.repo, "branch", "--list", BRANCH).trim(), "");
  } finally {
    t.done();
  }
});
