// GAIA v0 (F1.7): runs one task from spec to PR. Code decides every step; the model
// only edits files inside a fresh worktree.

import { randomUUID } from "node:crypto";
import { compressOutput } from "../hooks/decide.ts";
import { laneOfDiff } from "../policy/lane.ts";
import { LANES_BY_RISK, type Lane, loadPolicyFile } from "../policy/policy.ts";
import { addedLinesByFile, parseNameStatus, withAddedLines } from "./diff.ts";
import { type ReviewPr, reviewOwnPr } from "./own-review.ts";
import { scrubbedEnv, seatbeltProfile } from "./sandbox.ts";
import { emptyStats, foldEvent, isUsageLimit, type StreamStats } from "./stream.ts";
import { buildPrompt, type Task } from "./task.ts";

export type Exec = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string },
) => { status: number; stdout: string; stderr: string };

export type ClaudeRun = (opts: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  wallMs: number;
  onLine: (line: string) => boolean; // return false to kill the process (cap reached)
  // `killed` is true for any kill: the wall timer, or `onLine` returning false. So a caller
  // checks its own cap flag before `killed` to name the cap.
}) => Promise<{ exitCode: number; stderr: string; killed: boolean }>;

export type Deps = {
  exec: Exec;
  claude: ClaudeRun;
  readFile: (path: string) => string;
  writeFile: (path: string, text: string) => void;
  appendLog: (record: object) => void;
  exists: (path: string) => boolean;
  botEnv: () => Promise<{ env: NodeJS.ProcessEnv; revoke: () => Promise<void> }>;
  now: () => Date;
  log: (message: string) => void;
  // Reviews a PR the run opened (F4.1). Set by the CLI only; never in a dry run or an eval.
  reviewPr?: ReviewPr;
};

export type Paths = {
  repo: string; // the engineer's checkout, where git worktrees are created
  control: string; // pinned copy of origin/main: hooks, policy, settings, sandbox
  worktrees: string; // parent folder for run worktrees
  backoff: string; // file holding the time before which no run may start
  logDir: string; // denials logs
  tasks: string; // task files; a proposed fix task is written here (F2.5)
  inbox: string; // notes for the engineer (F2.5)
};

export type Outcome =
  | "pr_opened"
  | "passed" // a dry run (eval) that passed the final gate and doneWhen
  | "done_when_failed"
  | "lane_exceeded"
  | "cap_reached"
  | "usage_limit"
  | "no_changes"
  | "stage_failed"
  | "needs_answers" // a stage asked the engineer a question (F4.5.2); nothing was pushed
  | "error";

export const rank = (lane: Lane) => LANES_BY_RISK.length - LANES_BY_RISK.indexOf(lane);

export function must(r: ReturnType<Exec>, what: string): string {
  if (r.status !== 0)
    throw new Error(`${what} failed: ${compressOutput(r.stderr || r.stdout, 10, 600)}`);
  return r.stdout;
}

// The time before which no run may start, if a back-off is in force.
export function backoffUntil(paths: Paths, deps: Deps): Date | undefined {
  if (!deps.exists(paths.backoff)) return undefined;
  const until = new Date(deps.readFile(paths.backoff).trim());
  return !Number.isNaN(until.getTime()) && until > deps.now() ? until : undefined;
}

// Refreshes the pinned control copy of main and returns its commit.
export function refreshControl(paths: Paths, deps: Deps): string {
  const { exec } = deps;
  must(exec("git", ["fetch", "-q", "origin"], { cwd: paths.repo }), "git fetch");
  if (deps.exists(paths.control)) {
    must(
      exec("git", ["checkout", "-q", "--detach", "origin/main"], { cwd: paths.control }),
      "control update",
    );
  } else {
    must(
      exec("git", ["worktree", "add", "-q", "--detach", paths.control, "origin/main"], {
        cwd: paths.repo,
      }),
      "control create",
    );
  }
  return must(exec("git", ["rev-parse", "HEAD"], { cwd: paths.control }), "rev-parse").trim();
}

// A task branch left by an earlier run (an outcome that keeps its worktree) would make
// `worktree add -b` fail. If that branch was never pushed, it is renamed to
// `<branch>-<old run's time>` so the old worktree stays as it was, for inspection. A branch
// that exists on origin (a PR may use it) is never touched: the run stops. Returns the new
// name, or undefined when there was no such branch. Throws when it cannot be sure.
export function moveStaleBranch(paths: Paths, deps: Deps, branch: string): string | undefined {
  const { exec } = deps;
  const local = exec("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd: paths.repo,
  });
  if (local.status !== 0) return undefined;
  const remote = must(
    exec("git", ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { cwd: paths.repo }),
    "ls-remote",
  );
  if (remote.trim() !== "") {
    throw new Error(
      `branch ${branch} exists on origin; close or rename it before running this task again`,
    );
  }
  // The old run's worktree, if one still holds the branch: its folder is the run id.
  const list = must(
    exec("git", ["worktree", "list", "--porcelain"], { cwd: paths.repo }),
    "worktree list",
  );
  let holder: string | undefined;
  let path: string | undefined;
  for (const line of list.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) holder = path;
  }
  const base = holder?.split("/").at(-1);
  const stamp = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)/.exec(base ?? "")?.[1];
  const suffix =
    stamp ??
    must(exec("git", ["rev-parse", "--short", branch], { cwd: paths.repo }), "rev-parse").trim();
  const moved = `${branch}-${suffix}`;
  must(exec("git", ["branch", "-m", branch, moved], { cwd: paths.repo }), "branch rename");
  return moved;
}

// A fresh worktree on the task branch, with dependencies installed. With `detachAt`
// (a dry run), the worktree is detached at that commit and no branch is created.
// Returns the new name of a stale branch it moved aside (see `moveStaleBranch`).
export function createWorktree(
  paths: Paths,
  deps: Deps,
  branch: string,
  worktree: string,
  detachAt?: string,
): string | undefined {
  const { exec } = deps;
  const moved = detachAt === undefined ? moveStaleBranch(paths, deps, branch) : undefined;
  must(
    exec(
      "git",
      detachAt === undefined
        ? ["worktree", "add", "-q", "-b", branch, worktree, "origin/main"]
        : ["worktree", "add", "-q", "--detach", worktree, detachAt],
      { cwd: paths.repo },
    ),
    "worktree add",
  );
  must(
    exec("pnpm", ["install", "--frozen-lockfile", "--silent"], { cwd: worktree }),
    "pnpm install",
  );
  return moved;
}

// What the hooks denied during the run, read from the denials log.
export function readDenials(paths: Paths, deps: Deps, runId: string): unknown[] {
  const denialFile = `${paths.logDir}/${runId}.denials.jsonl`;
  if (!deps.exists(denialFile)) return [];
  return deps
    .readFile(denialFile)
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

// `gh pr create` as the bot, with the lane and function labels. Returns the PR URL.
export function createPr(
  deps: Deps,
  opts: {
    worktree: string;
    env: NodeJS.ProcessEnv;
    branch: string;
    title: string;
    lane: Lane;
    fn: string;
    body: string;
  },
): string | undefined {
  return must(
    deps.exec(
      "gh",
      [
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        opts.branch,
        "--title",
        opts.title,
        "--label",
        `lane:${opts.lane}`,
        "--label",
        `zd:${opts.fn}`,
        "--body",
        opts.body,
      ],
      { cwd: opts.worktree, env: opts.env },
    ),
    "gh pr create",
  )
    .trim()
    .split("\n")
    .pop();
}

export async function runTask(task: Task, paths: Paths, deps: Deps): Promise<Outcome> {
  const { exec, log } = deps;
  const runId = `${deps.now().toISOString().replace(/[:.]/g, "-")}-${task.id}`;
  const branch = `zd/${task.function}/${task.id}`;
  const worktree = `${paths.worktrees}/${runId}`;
  const sessionId = randomUUID();
  const started = deps.now();
  let stats: StreamStats = emptyStats();
  let retries = 0;
  let outcome: Outcome = "error";
  let pr: string | undefined;
  let controlSha: string | undefined;
  let detail: string | undefined;
  let reviewNote: string | undefined; // the run's review of its own yellow PR, if any
  const deadline = started.getTime() + task.caps.wallMinutes * 60_000;

  const base = {
    runId,
    function: task.function,
    task: task.id,
    lane: task.lane,
    model: task.model,
  };
  try {
    const until = backoffUntil(paths, deps);
    if (until) {
      outcome = "usage_limit";
      detail = `backing off until ${until.toISOString()}`;
      log(detail);
      return outcome;
    }

    // 1. Refresh the pinned control copy of main. Every gate-side step runs from it.
    controlSha = refreshControl(paths, deps);
    deps.appendLog({ ...base, phase: "started", startedAt: started.toISOString(), controlSha });

    // 2. A fresh worktree on the task branch, with dependencies installed.
    const moved = createWorktree(paths, deps, branch, worktree);
    if (moved) log(`an earlier run's branch ${branch} was renamed to ${moved}`);

    // 3. The prompt: goal, effort, done when, and only the declared context.
    const contextFiles = task.context.map((path) => ({
      path,
      text: deps.readFile(`${worktree}/${path}`),
    }));
    const env: NodeJS.ProcessEnv = {
      ...scrubbedEnv(process.env),
      ZD_RUN_ID: runId,
      ZD_TASK_LANE: task.lane,
      ZD_CONTROL_DIR: paths.control,
      ZD_WORKTREE: worktree,
      ZD_LOG_DIR: paths.logDir,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    };
    const common = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      task.model,
      "--max-turns",
      String(task.caps.turns),
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "project",
      "--settings",
      `${paths.control}/src/gaia/run-settings.json`,
    ];

    let prompt = buildPrompt(task, contextFiles);
    let first = true;
    for (;;) {
      // 4. One model session (or a resume with only the compressed failure).
      let capHit = false;
      const session = await deps.claude({
        args: [
          ...common,
          ...(first ? ["--session-id", sessionId] : ["--resume", sessionId]),
          prompt,
        ],
        cwd: worktree,
        env,
        wallMs: Math.max(0, deadline - deps.now().getTime()),
        onLine: (line) => {
          stats = foldEvent(stats, line);
          if (stats.usage.output > task.caps.outputTokens) capHit = true;
          return !capHit;
        },
      });
      first = false;
      if (isUsageLimit(stats, session.stderr)) {
        const until = new Date(deps.now().getTime() + 60 * 60_000);
        deps.writeFile(paths.backoff, until.toISOString());
        outcome = "usage_limit";
        detail = "usage limit signal; no new run before the back-off time";
        return outcome;
      }
      if (capHit || session.killed || stats.result?.subtype === "error_max_turns") {
        outcome = "cap_reached";
        detail = capHit ? "output tokens" : session.killed ? "wall time" : "turns";
        return outcome;
      }

      // 5. Lane of the change, judged by the control copy's policy. Nothing from the
      // worktree runs if the change went above the task's lane.
      must(exec("git", ["add", "-A"], { cwd: worktree }), "git add");
      const names = must(
        exec("git", ["diff", "--cached", "--name-status", "-M", "-z", "origin/main"], {
          cwd: worktree,
        }),
        "git diff",
      );
      const entries = parseNameStatus(names);
      if (entries.length === 0) {
        outcome = "no_changes";
        return outcome;
      }
      const patch = must(
        exec("git", ["diff", "--cached", "-U0", "--no-color", "origin/main"], { cwd: worktree }),
        "git diff -U0",
      );
      const lane = laneOfDiff(
        loadPolicyFile(`${paths.control}/policy/risk.json`),
        withAddedLines(entries, addedLinesByFile(patch)),
      );
      if (rank(lane.lane) > rank(task.lane)) {
        outcome = "lane_exceeded";
        detail = lane.reason;
        return outcome;
      }

      // 6. The executable definition of done, sandboxed, with a scrubbed environment.
      const failures: string[] = [];
      for (const check of task.doneWhen) {
        const r = exec(
          "sandbox-exec",
          ["-p", seatbeltProfile(worktree), "/bin/sh", "-c", check.run],
          { cwd: worktree, env: scrubbedEnv(process.env) },
        );
        if (r.status !== 0)
          failures.push(`## ${check.label}\n${compressOutput(`${r.stdout}\n${r.stderr}`)}`);
      }
      if (failures.length === 0) break;
      if (retries >= task.caps.retries) {
        outcome = "done_when_failed";
        detail = failures.map((f) => f.split("\n")[0]).join("; ");
        return outcome;
      }
      retries++;
      prompt = `These done-when checks fail. Fix them.\n\n${compressOutput(failures.join("\n\n"), 80, 2000)}`;
      log(`retry ${retries}: ${failures.length} check(s) failing`);
    }

    // 7. GAIA commits, pushes and opens the PR as the bot, with the hooks from main.
    const bot = await deps.botEnv();
    try {
      const botEnv = {
        ...bot.env,
        ZD_FUNCTION: task.function,
        ZD_RUN_ID: runId,
        ZD_SPEC: task.spec,
        ZD_TASK_LANE: task.lane,
        ZD_MODEL: task.model,
      };
      const hooks = `core.hooksPath=${paths.control}/githooks`;
      must(
        exec("git", ["-c", hooks, "commit", "-q", "-m", `${task.function}: ${task.id}`], {
          cwd: worktree,
          env: botEnv,
        }),
        "commit",
      );
      must(
        exec("git", ["-c", hooks, "push", "-q", "-u", "origin", branch], {
          cwd: worktree,
          env: botEnv,
        }),
        "push",
      );
      const body = [
        "## Goal",
        task.goal,
        "",
        "## Done when (checked by GAIA)",
        ...task.doneWhen.map((c) => `- [x] ${c.label}`),
        "",
        `Run \`${runId}\`, spec \`${task.spec}\`, model \`${task.model}\`, retries ${retries}.`,
      ].join("\n");
      pr = createPr(deps, {
        worktree,
        env: botEnv,
        branch,
        title: `${task.function.toUpperCase()}: ${task.id}`,
        lane: task.lane,
        fn: task.function,
        body,
      });
    } finally {
      await bot.revoke();
    }
    outcome = "pr_opened";
    // A yellow PR is reviewed in the same run, within what is left of the caps. A failure
    // here never changes the outcome.
    const got = await reviewOwnPr(deps, paths, {
      worktree,
      prUrl: pr,
      maxOutputTokens: task.caps.outputTokens - stats.usage.output,
      maxWallMs: deadline - deps.now().getTime(),
    });
    if (got) {
      stats = {
        ...stats,
        usage: { ...stats.usage, output: stats.usage.output + got.outputTokens },
      };
      reviewNote = got.note;
    }
    return outcome;
  } catch (error) {
    outcome = "error";
    detail = error instanceof Error ? error.message : String(error);
    return outcome;
  } finally {
    // 8. One final record, whatever happened.
    const denials = readDenials(paths, deps, runId);
    deps.appendLog({
      ...base,
      phase: "final",
      startedAt: started.toISOString(),
      controlSha,
      tokens: { ...stats.usage, source: stats.usageSource },
      toolCalls: stats.toolCalls,
      turns: stats.turns,
      durationMs: deps.now().getTime() - started.getTime(),
      retries,
      hookDenials: denials,
      outcome,
      detail,
      ...(reviewNote ? { review: reviewNote } : {}),
      pr,
      worktree,
    });
    if (outcome === "pr_opened") {
      exec("git", ["worktree", "remove", "--force", worktree], { cwd: paths.repo });
    }
    log(`${outcome}${detail ? `: ${detail}` : ""}${pr ? ` ${pr}` : ""}`);
  }
}
