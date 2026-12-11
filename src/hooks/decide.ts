// Decisions for the Claude Code session hooks (F1.5). Pure functions: the entry points
// in this folder read stdin, call these, and turn the result into exit codes or JSON.
//
// Two modes. GAIA mode (ZD_RUN_ID set by GAIA, which the model cannot change):
// violations are denied. Interactive mode (the engineer at the keyboard): almost
// everything passes, because the engineer reviews every PR; only secret reads are
// denied.

import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { laneOfFile } from "../policy/lane.ts";
import { type OwnershipLoad, ownsPath } from "../policy/ownership.ts";
import { LANES_BY_RISK, type Lane, type PolicyLoad } from "../policy/policy.ts";

export type Env = Record<string, string | undefined>;
export type HookInput = { tool_name?: unknown; tool_input?: unknown; cwd?: unknown };
export type Decision = { action: "allow" | "deny"; reason: string };

export const FILE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const READ_TOOLS = ["Read", "Grep", "Glob"];
const NETWORK_TOOLS = ["WebFetch", "WebSearch"];

export function isGaiaMode(env: Env): boolean {
  return typeof env.ZD_RUN_ID === "string" && env.ZD_RUN_ID !== "";
}

// The end of a denial the model can act on: no other route to the same write, and where to
// say that the task needs it. A denial with no next step was answered with the same call again.
const NEXT =
  "Do not write it another way. If the task cannot be done without it, say so in your final message.";

const allow = (reason = "allowed"): Decision => ({ action: "allow", reason });
const deny = (reason: string): Decision => ({ action: "deny", reason });

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// Paths that hold credentials. Reading them is denied in both modes.
export function secretPathReason(path: string, home = homedir()): string | undefined {
  const p = path.replaceAll("\\", "/").toLowerCase();
  const h = home.replaceAll("\\", "/").toLowerCase();
  const under = (dir: string) => p === `${h}/${dir}` || p.startsWith(`${h}/${dir}/`);
  if (under(".ssh")) return "~/.ssh holds SSH keys";
  if (under(".config/gh")) return "~/.config/gh holds the engineer's GitHub token";
  if (under(".zero-dawn")) return "~/.zero-dawn holds GAIA's tasks and logs";
  if (under("library/keychains")) return "the Keychain holds the bot key";
  const base = p.split("/").pop() ?? "";
  if (base.startsWith(".env")) return `${base} may hold secrets`;
  if (base.endsWith(".pem")) return `${base} may be a private key`;
  return undefined;
}

// Best-effort scan of a shell command for things the agent never does itself.
// GAIA owns git and GitHub, and the sandbox is the real barrier for files and network.
const BASH_DENY: [RegExp, string][] = [
  [/\bgit\s+push\b/, "GAIA pushes, not the model"],
  [/\bgit\s+commit\b/, "GAIA commits, not the model"],
  [/\bgit\s+(rebase|filter-branch|filter-repo|update-ref|replace)\b/, "history rewrite"],
  [/\bgit\s+reset\s+--hard\b/, "history rewrite"],
  [/\bgit\s+config\b/, "git config can change hooks or credentials"],
  [/(^|[\s;&|(])gh\s/, "GitHub actions go through GAIA"],
  [/(^|[\s;&|(])security\s/, "Keychain access"],
  [/(^|[\s;&|(])(sudo|su)\s/, "privilege escalation"],
  [/\brm\s+(-\S+\s+)*["']?(\/|~|\$HOME|\.\.)/, "deleting outside the worktree"],
  [
    /~\/\.ssh|~\/\.config\/gh|~\/\.zero-dawn|Library\/Keychains|\$HOME\/\.(ssh|config\/gh|zero-dawn)/,
    "secret path",
  ],
  [/(^|[\s/'"=])\.env\b/, "secret file"],
];

export function bashReason(command: string): string | undefined {
  for (const [pattern, reason] of BASH_DENY) {
    if (pattern.test(command)) return reason;
  }
  return undefined;
}

function rank(lane: Lane): number {
  return LANES_BY_RISK.length - LANES_BY_RISK.indexOf(lane);
}

function addedText(tool: string, input: Record<string, unknown>): string[] {
  if (tool === "Write") return (str(input.content) ?? "").split("\n");
  if (tool === "Edit") return (str(input.new_string) ?? "").split("\n");
  if (tool === "MultiEdit" && Array.isArray(input.edits)) {
    return input.edits.flatMap((e) => (str(record(e).new_string) ?? "").split("\n"));
  }
  if (tool === "NotebookEdit") return (str(input.new_source) ?? "").split("\n");
  return [];
}

export type PreContext = {
  env: Env;
  policy: PolicyLoad;
  ownership: OwnershipLoad; // policy/ownership.json, loaded next to this code
  root: string; // the worktree (GAIA) or project dir (interactive), already resolved
  realpath: (path: string) => string; // resolves symlinks; returns the input if missing
  home?: string;
};

export function decidePreToolUse(input: HookInput, ctx: PreContext): Decision {
  const tool = str(input.tool_name);
  const toolInput = record(input.tool_input);
  const gaia = isGaiaMode(ctx.env);
  if (tool === undefined) return gaia ? deny("hook input has no tool_name") : allow();

  const cwd = str(input.cwd) ?? ctx.root;
  const absolute = (p: string) => ctx.realpath(isAbsolute(p) ? p : resolve(cwd, p));

  // Secret reads are denied in both modes.
  if (READ_TOOLS.includes(tool) || FILE_TOOLS.includes(tool)) {
    const target = str(toolInput.file_path) ?? str(toolInput.notebook_path) ?? str(toolInput.path);
    if (target !== undefined) {
      const why = secretPathReason(absolute(target), ctx.home);
      if (why) return deny(`${tool} on a secret path: ${why}`);
    }
  }
  if (!gaia) return allow("interactive mode");

  const taskLane = ctx.env.ZD_TASK_LANE;
  if (taskLane !== "green" && taskLane !== "yellow" && taskLane !== "red") {
    return deny(`ZD_TASK_LANE is missing or invalid ("${String(taskLane)}")`);
  }

  if (FILE_TOOLS.includes(tool)) {
    const target = str(toolInput.file_path) ?? str(toolInput.notebook_path);
    if (target === undefined) return deny(`${tool} without a file path`);
    const rel = relative(ctx.root, absolute(target));
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      return deny(`${target} is outside the worktree`);
    }
    // Flow stages set ZD_FUNCTION. A set value that owns nothing (even "") denies.
    const fn = ctx.env.ZD_FUNCTION;
    if (fn !== undefined && !ownsPath(ctx.ownership, fn, rel.replaceAll("\\", "/"))) {
      // The model is told its stage, never the function label, so the denial names the stage.
      const stage = str(ctx.env.ZD_STAGE);
      const who = stage ? `the ${stage} stage` : `"${fn}"`;
      const why = ctx.ownership.ok ? "" : ` (${ctx.ownership.reason})`;
      return deny(`${rel} is not a file ${who} may write${why}. ${NEXT}`);
    }
    const result = laneOfFile(ctx.policy, rel, addedText(tool, toolInput));
    if (rank(result.lane) > rank(taskLane)) {
      return deny(
        `${rel} is ${result.lane} but this task is ${taskLane}: ${result.reason}. ${NEXT}`,
      );
    }
    return allow(result.reason);
  }
  if (tool === "Bash") {
    const why = bashReason(str(toolInput.command) ?? "");
    return why ? deny(`Bash: ${why}`) : allow();
  }
  if (NETWORK_TOOLS.includes(tool) || tool.startsWith("mcp__")) {
    return deny(`${tool} is not available in GAIA runs`);
  }
  return allow();
}

// Shortens failing check output for the model: the last lines of each, no repeats.
export function compressOutput(text: string, maxLines = 40, maxChars = 2000): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const key = line.trim();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  const tail = lines.slice(-maxLines).join("\n");
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
}
