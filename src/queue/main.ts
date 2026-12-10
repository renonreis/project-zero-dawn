// `node src/queue/main.ts tick [--now]`, `status` and `night`. See docs/runbook/night.md.
// The queue starts a GAIA run by running `node src/gaia/main.ts run <id>`, which picks
// runTask or runFlow and writes the final record. Nothing here calls a model.

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { botEnv, installationToken, revokeToken } from "../gaia/github-app.ts";
import type { Exec } from "../gaia/run.ts";
import { type Task, validateTask } from "../gaia/task.ts";
import { readRunRecords } from "../report/main.ts";
import { readMergedBotPrs, readRepoFile, readSuspects } from "../report/read.ts";
import { createClient, type GithubClient } from "../sobeck/github.ts";
import { branchesToDelete } from "./branches.ts";
import { parseConfig } from "./config.ts";
import {
  readBranches,
  readMergedBy,
  readMergedPrsFor,
  readOpenBotPrs,
  readOpenPrs,
  readPrStates,
  rebaseReader,
  sobeckVerdict,
} from "./github.ts";
import { fileLock } from "./lock.ts";
import { caffeinateCommand, type NightDeps, night, type PrWorkItem } from "./night.ts";
import { planPrWork, readPrWork } from "./pr-work.ts";
import { type RebaseResult, rebasePrs } from "./rebase.ts";
import { deriveStates, neededPrs, type QueueState } from "./state.ts";
import { type InboxNote, renderSummary, summaryFile } from "./summary.ts";
import { finalsOf, type TickDeps, tick } from "./tick.ts";

const ZD = join(homedir(), ".zero-dawn");
const QUEUE_DIR = join(ZD, "queue");
const SCRIPT_DIR = import.meta.dirname;

const exec: Exec = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? String(r.error ?? ""),
  };
};

const repoRoot = () =>
  dirname(
    exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: SCRIPT_DIR,
    }).stdout.trim(),
  );

// The checkout this queue code runs from. Runs start GAIA from here, never from the
// repository's main checkout, which may sit on another branch without the code.
const checkoutRoot = () =>
  exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], {
    cwd: SCRIPT_DIR,
  }).stdout.trim();

function repoName(): string {
  const url = exec("git", ["remote", "get-url", "origin"], { cwd: SCRIPT_DIR }).stdout.trim();
  const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url);
  if (!m?.[1]) throw new Error("could not tell which repo this is");
  return m[1].toLowerCase();
}

// Read-only use of the engineer's own login: GITHUB_TOKEN, else `gh auth token`.
function readToken(): string {
  const fromEnv = process.env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const r = exec("gh", ["auth", "token"]);
  if (r.status !== 0 || r.stdout.trim() === "")
    throw new Error("no GitHub token: run `gh auth login`");
  return r.stdout.trim();
}

function loadTasks(log: (m: string) => void): Task[] {
  const dir = join(ZD, "tasks");
  if (!existsSync(dir)) return [];
  const tasks: Task[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      const data = JSON.parse(readFileSync(join(dir, name), "utf8")) as { queue?: unknown };
      if (data?.queue !== true) continue;
      const checked = validateTask(data);
      if (checked.ok) tasks.push(checked.task);
      else log(`${name} is not a valid queued task: ${checked.errors.join("; ")}`);
    } catch (error) {
      log(`${name} cannot be read: ${error instanceof Error ? error.message : error}`);
    }
  }
  return tasks;
}

function readJsonl(path: string): unknown[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        return l.trim() === "" ? [] : [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

function backoff(): Date | undefined {
  const file = join(ZD, "backoff-until");
  if (!existsSync(file)) return undefined;
  const until = new Date(readFileSync(file, "utf8").trim());
  return !Number.isNaN(until.getTime()) && until > new Date() ? until : undefined;
}

function buildDeps(client: GithubClient, repo: string): TickDeps {
  const log = (m: string) => console.error(`queue: ${m}`);
  return {
    lock: fileLock(join(ZD, "queue.lock")),
    backoff,
    loadTasks: () => loadTasks(log),
    readRecords: () => readRunRecords(join(ZD, "runs")),
    readClaims: () => readJsonl(join(QUEUE_DIR, "claims.jsonl")),
    appendClaim: (record) => {
      mkdirSync(QUEUE_DIR, { recursive: true });
      appendFileSync(join(QUEUE_DIR, "claims.jsonl"), `${JSON.stringify(record)}\n`);
    },
    readPrs: (numbers) => readPrStates(client, repo, numbers),
    openBotPrs: async () => (await readOpenBotPrs(client, repo)).map((p) => p.number),
    cleanBranches: async () => {
      const branches = (await readBranches(client, repo)).filter((b) => b.name.startsWith("zd/"));
      const prs = (
        await Promise.all(branches.map((b) => readMergedPrsFor(client, repo, b.name)))
      ).flat();
      const doomed = branchesToDelete(branches, prs);
      if (doomed.length === 0) return [];
      const token = await installationToken(repo);
      try {
        const bot = createClient({ token });
        for (const name of doomed) {
          await bot.rest("DELETE", `/repos/${repo}/git/refs/heads/${name}`);
          log(`deleted merged branch ${name}`);
        }
      } finally {
        await revokeToken(token).catch(() => {});
      }
      return doomed;
    },
    rebase: async (numbers) => {
      if (numbers.length === 0) return [];
      const wanted = new Set(numbers);
      const open = (await readOpenPrs(client, repo)).filter((p) => wanted.has(p.number));
      return rebasePrs(
        {
          exec,
          reader: rebaseReader(client, repo),
          botEnv: async () => {
            const token = await installationToken(repo);
            return {
              env: botEnv(token, process.env),
              revoke: () => revokeToken(token).catch(() => {}),
            };
          },
          mkTmp: () => mkdtempSync(join(tmpdir(), "zd-queue-")),
          rmTmp: (p) => rmSync(p, { recursive: true, force: true }),
          log,
        },
        repoRoot(),
        repo,
        open,
      );
    },
    writeState: (json) => {
      mkdirSync(QUEUE_DIR, { recursive: true });
      writeFileSync(join(QUEUE_DIR, "state.json"), json);
    },
    start: (task) =>
      new Promise((done, fail) => {
        const child = spawn(
          process.execPath,
          [join(checkoutRoot(), "src/gaia/main.ts"), "run", task.id],
          {
            cwd: checkoutRoot(),
            stdio: "inherit",
          },
        );
        child.on("error", fail);
        // A non-zero exit is a normal outcome; the final record says what happened.
        child.on("close", () => done());
      }),
    now: () => new Date(),
    log,
  };
}

const link = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`;

export function formatStatus(
  repo: string,
  states: QueueState[],
  rebases: RebaseResult[] = [],
): string {
  if (states.length === 0) return "Nothing is queued.";
  const lines = states.map((s) => {
    const base = `${s.task}: ${s.state}`;
    if (s.state === "waiting")
      return `${base} on ${s.waitingOn
        .map((w) =>
          w.kind === "pr"
            ? `${link(repo, w.number)}${w.red ? " (red: the engineer is the blocker)" : ""}`
            : w.kind === "task"
              ? `task ${w.task} (no PR yet)`
              : `its entry time ${w.at}`,
        )
        .join(", ")}`;
    if (s.state === "blocked")
      return `${base}: ${s.blockedBy.map((n) => link(repo, n)).join(", ")} closed without a merge`;
    if (s.state === "needs-engineer") return `${base} (${s.outcome})${s.pr ? ` ${s.pr}` : ""}`;
    if (s.state === "done") return `${base}${s.pr ? ` ${s.pr}` : ""}`;
    return base;
  });
  for (const r of rebases.filter((x) => x.result === "needs-engineer-rebase"))
    lines.push(`needs-engineer-rebase: ${link(repo, r.pr)} (${r.reason})`);
  return lines.join("\n");
}

async function status(): Promise<number> {
  const repo = repoName();
  const deps = buildDeps(createClient({ token: readToken() }), repo);
  const tasks = deps.loadTasks();
  const finals = finalsOf(deps);
  const prs = await deps.readPrs(neededPrs(tasks, finals));
  console.log(formatStatus(repo, deriveStates(tasks, finals, prs, new Date())));
  return 0;
}

async function tickCommand(args: string[]): Promise<number> {
  const repo = repoName();
  const deps = buildDeps(createClient({ token: readToken() }), repo);
  const result = await tick(deps, { now: args.includes("--now") });
  if (result.status === "done") console.log(JSON.stringify({ started: result.started ?? null }));
  return 0;
}

// Runs `gaia review --pr <n>` or `gaia eval run --pr <n>` as a child, from this checkout, and
// reads the JSON it prints. A review never uses `--again`, so a SHA with a status is never
// re-rolled. A non-zero exit is a normal outcome (a failing status); only an unreadable
// result is reported as an error.
function runPrWork(item: PrWorkItem): Promise<{
  outcome: string;
  outputTokens: number;
  usageLimit: boolean;
}> {
  const args =
    item.kind === "review"
      ? ["review", "--pr", String(item.pr)]
      : ["eval", "run", "--pr", String(item.pr)];
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(checkoutRoot(), "src/gaia/main.ts"), ...args], {
      cwd: checkoutRoot(),
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += String(d);
    });
    child.on("error", fail);
    child.on("close", () => {
      try {
        done(readPrWork(item.kind, JSON.parse(out)));
      } catch {
        done({ outcome: "error", outputTokens: 0, usageLimit: false });
      }
    });
  });
}

function inboxSince(since: Date): InboxNote[] {
  const dir = join(ZD, "inbox");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".md") && statSync(join(dir, n)).mtimeMs >= since.getTime())
    .sort()
    .map((name) => {
      const title =
        readFileSync(join(dir, name), "utf8")
          .split("\n")
          .find((l) => l.trim() !== "") ?? "";
      return { name, title: title.replace(/^#+\s*/, "").slice(0, 200) };
    });
}

async function nightCommand(): Promise<number> {
  const cfgFile = join(ZD, "config.json");
  const config = parseConfig(existsSync(cfgFile) ? readFileSync(cfgFile, "utf8") : undefined);
  if (!config.ok) {
    console.error(`invalid ${cfgFile}:\n${config.errors.map((e) => `  - ${e}`).join("\n")}`);
    return 2;
  }
  const hasCaffeinate = spawnSync("which", ["caffeinate"], { stdio: "ignore" }).status === 0;
  const again = caffeinateCommand(process.env, hasCaffeinate, process.execPath, [
    ...process.execArgv,
    process.argv[1] ?? "",
    "night",
  ]);
  if (again) {
    const r = spawnSync(again.cmd, again.args, {
      env: again.env as NodeJS.ProcessEnv,
      stdio: "inherit",
    });
    return r.status ?? 1;
  }

  const repo = repoName();
  const client = createClient({ token: readToken() });
  const prWorkNotes: string[] = [];
  const deps: NightDeps = {
    ...buildDeps(client, repo),
    planPrWork: async () => {
      const plan = await planPrWork(client, repo, await readOpenBotPrs(client, repo), () =>
        readRepoFile(client, repo, "policy/risk.json", "main"),
      );
      prWorkNotes.push(...plan.notes);
      return plan.items;
    },
    runPrWork: (item) => runPrWork(item),
  };
  const result = await night(deps, config.night);
  if (result.stopReason === "locked") {
    console.error("queue: another holder has the lock; nothing ran");
    return 0;
  }
  const read = async <T>(fn: () => Promise<T>): Promise<T | string> =>
    fn().catch((e) => (e instanceof Error ? e.message : String(e)));
  let states: QueueState[] | string;
  try {
    // Derived again now, so the summary shows the end of the night, not the last tick.
    const tasks = deps.loadTasks();
    const finals = finalsOf(deps);
    states = deriveStates(tasks, finals, await deps.readPrs(neededPrs(tasks, finals)), new Date());
  } catch (error) {
    states = error instanceof Error ? error.message : String(error);
  }
  let rebases: RebaseResult[] = [];
  try {
    rebases =
      (
        JSON.parse(readFileSync(join(QUEUE_DIR, "state.json"), "utf8")) as {
          rebases: RebaseResult[];
        }
      ).rebases ?? [];
  } catch {
    // no state file yet: nothing to list
  }
  const openBotPrs = await read(() => readOpenBotPrs(client, repo));
  const verdicts = new Map<number, string>();
  if (typeof openBotPrs !== "string") {
    for (const p of openBotPrs) {
      const v = await sobeckVerdict(client, repo, p.headSha).catch(() => undefined);
      if (v) verdicts.set(p.number, v);
    }
  }
  // Suspects look 14 days past each merge, so PRs of the last 30 days are the ones that matter.
  const suspects = await read(async () => {
    const now = new Date();
    const prs = await readMergedBotPrs(client, repo, new Date(now.getTime() - 30 * 86_400_000));
    const got = await readSuspects(client, repo, prs, {
      git: exec,
      cwd: repoRoot(),
      now,
      records: readRunRecords(join(ZD, "runs")),
    });
    if (!got.ok) throw new Error(got.reasons.join("; "));
    return got.suspects;
  });
  const text = renderSummary({
    repo,
    night: result,
    mergedByActions: await read(() =>
      readMergedBy(client, repo, result.startedAt, "github-actions[bot]"),
    ),
    openBotPrs,
    verdicts,
    states,
    rebases,
    inbox: inboxSince(result.startedAt),
    suspects,
    prWorkNotes,
  });
  const file = join(ZD, "reports", summaryFile(result.startedAt.toISOString().slice(0, 10)));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  console.error(`queue: summary written to ${file}`);
  return 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "tick") return tickCommand(args);
  if (command === "status") return status();
  if (command === "night") return nightCommand();
  console.error(
    "usage: node src/queue/main.ts tick [--now]\n       node src/queue/main.ts status\n       node src/queue/main.ts night",
  );
  return 2;
}

if (import.meta.main) {
  process.exitCode = await main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  });
}
