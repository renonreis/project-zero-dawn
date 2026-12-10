// `pnpm gaia run <task-id>`: runs ~/.zero-dawn/tasks/<task-id>.json.

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createClient } from "../sobeck/github.ts";
import { runEval } from "./eval.ts";
import { runFlow } from "./flow-run.ts";
import { botEnv, installationToken, revokeToken } from "./github-app.ts";
import { type Deps, type Paths, runTask } from "./run.ts";
import { validateTask } from "./task.ts";

const ZD = join(homedir(), ".zero-dawn");

const deps: Deps = {
  exec: (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
    return {
      status: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? String(r.error ?? ""),
    };
  },
  claude: ({ args, cwd, env, wallMs, onLine }) =>
    new Promise((done) => {
      const child = spawn("claude", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      let killed = false;
      const kill = () => {
        killed = true;
        child.kill("SIGTERM");
      };
      const timer = setTimeout(kill, wallMs);
      child.stderr.on("data", (d) => {
        stderr += String(d);
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (!onLine(line)) kill();
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ exitCode: code ?? 1, stderr, killed });
      });
    }),
  readFile: (p) => readFileSync(p, "utf8"),
  writeFile: (p, t) => {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, t);
  },
  appendLog: (record) => {
    const dir = join(ZD, "runs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, `${new Date().toISOString().slice(0, 7)}.jsonl`),
      `${JSON.stringify(record)}\n`,
    );
  },
  exists: existsSync,
  botEnv: async () => {
    const token = await installationToken(repoName());
    return { env: botEnv(token, process.env), revoke: () => revokeToken(token).catch(() => {}) };
  },
  now: () => new Date(),
  log: (m) => console.log(`gaia: ${m}`),
};

function repoName(): string {
  const r = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], {
    encoding: "utf8",
  });
  return r.stdout.trim();
}

function gaiaPaths(): Paths {
  const top = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
  }).stdout.trim();
  const repo = dirname(top);
  return {
    repo,
    control: join(ZD, "control"),
    worktrees: resolve(repo, "..", "zd-runs"),
    backoff: join(ZD, "backoff-until"),
    logDir: join(ZD, "runs"),
    tasks: join(ZD, "tasks"),
    inbox: join(ZD, "inbox"),
  };
}

// `eval run [--pr <n>] [--update-baseline]`
async function evalCommand(args: string[]): Promise<number> {
  const usage = "usage: node src/gaia/main.ts eval run [--pr <n>] [--update-baseline]";
  if (args[0] !== "run") {
    console.error(usage);
    return 2;
  }
  const rest = args.slice(1);
  const updateBaseline = rest.includes("--update-baseline");
  const at = rest.indexOf("--pr");
  const pr = at >= 0 ? Number(rest[at + 1]) : undefined;
  const known = rest.filter(
    (a, i) => a === "--update-baseline" || a === "--pr" || (at >= 0 && i === at + 1),
  );
  if (known.length !== rest.length || (pr !== undefined && !(Number.isInteger(pr) && pr > 0))) {
    console.error(usage);
    return 2;
  }
  const repo = repoName();
  const outcome = await runEval({ repo, pr, updateBaseline }, gaiaPaths(), {
    flow: deps,
    runFlow,
    github: async () => {
      const token = await installationToken(repo);
      return {
        client: createClient({ token }),
        env: botEnv(token, process.env),
        revoke: () => revokeToken(token).catch(() => {}),
      };
    },
    mkTmp: () => mkdtempSync(join(tmpdir(), "zd-eval-")),
    rmTmp: (p) => rmSync(p, { recursive: true, force: true }),
    reportsDir: join(ZD, "reports"),
  });
  console.log(JSON.stringify(outcome, null, 2));
  for (const e of outcome.errors) console.error(`eval: ${e}`);
  if (outcome.errors.length > 0) return 1;
  return evalOk(outcome.state, updateBaseline) ? 0 : 1;
}

const evalOk = (state: string, updateBaseline: boolean) => updateBaseline || state === "success";

async function main(): Promise<number> {
  const [command, id] = process.argv.slice(2);
  if (command === "eval") return evalCommand(process.argv.slice(3));
  if (command !== "run" || !id) {
    console.error("usage: pnpm gaia run <task-id>   (reads ~/.zero-dawn/tasks/<task-id>.json)");
    return 2;
  }
  const file = join(ZD, "tasks", `${id}.json`);
  if (!existsSync(file)) {
    console.error(`no task file at ${file}`);
    return 2;
  }
  const checked = validateTask(JSON.parse(readFileSync(file, "utf8")));
  if (!checked.ok) {
    console.error(`invalid task:\n${checked.errors.map((e) => `  - ${e}`).join("\n")}`);
    return 2;
  }
  const paths = gaiaPaths();
  const run = checked.task.flow === "feature" ? runFlow : runTask;
  const outcome = await run(checked.task, paths, deps);
  return outcome === "pr_opened" ? 0 : 1;
}

process.exitCode = await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  return 1;
});
