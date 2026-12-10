// `node src/report/main.ts metrics [--days N]` and `node src/report/main.ts promote [--dry-run]`.
// See docs/runbook/report.md.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { botEnv, installationToken, revokeToken } from "../gaia/github-app.ts";
import { createClient } from "../sobeck/github.ts";
import { computeMetrics, renderMarkdown } from "./metrics.ts";
import { type Exec, promote } from "./promote.ts";
import { isoDay, readIncidents, readMergedBotPrs, readSuspects } from "./read.ts";

const ZD = join(homedir(), ".zero-dawn");
const DEFAULT_DAYS = 30;

const exec: Exec = (cmd, args, opts = {}) => {
  // A diff of a big commit can pass the 1 MB default; a cut output must not look like a clean one.
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? String(r.error ?? ""),
  };
};

// Every JSON line of ~/.zero-dawn/runs/*.jsonl (the denials logs are not run records).
export function readRunRecords(dir: string): unknown[] {
  if (!existsSync(dir)) return [];
  const out: unknown[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".jsonl") || name.endsWith(".denials.jsonl")) continue;
    for (const line of readFileSync(join(dir, name), "utf8").split(/\r?\n/)) {
      if (line.trim() === "") continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // a damaged line is skipped, as in runs.ts
      }
    }
  }
  return out;
}

// Read-only use of the engineer's own login: GITHUB_TOKEN, else `gh auth token`.
function readToken(): string {
  const fromEnv = process.env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const r = exec("gh", ["auth", "token"]);
  const token = r.stdout.trim();
  if (r.status !== 0 || token === "")
    throw new Error("no GitHub token: set GITHUB_TOKEN or run `gh auth login`");
  return token;
}

function repoFromOrigin(): string {
  const url = exec("git", ["remote", "get-url", "origin"]).stdout.trim();
  const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url);
  if (!m?.[1]) throw new Error("could not tell which repo this is; pass --repo owner/name");
  return m[1].toLowerCase();
}

const repoRootOf = () =>
  dirname(exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim());

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function metrics(args: string[]): Promise<number> {
  const raw = flag(args, "--days");
  const days = raw === undefined ? DEFAULT_DAYS : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    console.error("--days must be a whole number from 1 to 365");
    return 2;
  }
  const repo = flag(args, "--repo") ?? repoFromOrigin();
  const now = new Date();
  const client = createClient({ token: readToken() });
  const prs = await readMergedBotPrs(client, repo, new Date(now.getTime() - days * 86_400_000));
  const incidents = await readIncidents(client, repo);
  const records = readRunRecords(join(ZD, "runs"));
  const suspects = await readSuspects(client, repo, prs, {
    git: exec,
    cwd: repoRootOf(),
    now,
    records,
  });
  const result = computeMetrics(records, prs, incidents, now, days, { repo, suspects });
  const file = join(ZD, "reports", `metrics-${isoDay(now)}.md`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderMarkdown(result));
  console.log(JSON.stringify(result, null, 2));
  console.error(`report written to ${file}`);
  return 0;
}

async function promoteCommand(args: string[]): Promise<number> {
  const dryRun = args.includes("--dry-run");
  const repo = flag(args, "--repo") ?? repoFromOrigin();
  const repoRoot = repoRootOf();
  const client = createClient({ token: readToken() });
  const outcome = await promote(
    {
      exec,
      git: exec,
      client,
      botEnv: async () => {
        const token = await installationToken(repo);
        return {
          env: botEnv(token, process.env),
          revoke: () => revokeToken(token).catch(() => {}),
        };
      },
      now: () => new Date(),
      readFile: (p) => readFileSync(p, "utf8"),
      writeFile: (p, t) => writeFileSync(p, t),
      mkTmp: () => mkdtempSync(join(tmpdir(), "zd-promote-")),
      rmTmp: (p) => rmSync(p, { recursive: true, force: true }),
      log: (m) => console.error(`promote: ${m}`),
    },
    { repo, repoRoot, dryRun, records: readRunRecords(join(ZD, "runs")) },
  );
  console.log(JSON.stringify(outcome, null, 2));
  return outcome.errors.length > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "metrics") return metrics(args);
  if (command === "promote") return promoteCommand(args);
  console.error(
    "usage: node src/report/main.ts metrics [--days N] [--repo owner/name]\n       node src/report/main.ts promote [--dry-run] [--repo owner/name]",
  );
  return 2;
}

if (import.meta.main) {
  process.exitCode = await main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  });
}
