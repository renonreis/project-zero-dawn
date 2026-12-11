// Shared shapes and pure helpers of the reports (F3.1, F3.2): what a run record and a
// merged PR look like, which PRs are agent PRs, and the incidents behind a demotion.

import { parseTrailers } from "../githooks/tracking.ts";
import { BOT_LOGIN, FUNCTIONS } from "../sobeck/config.ts";
import type { DemotionResult } from "../sobeck/demotion.ts";

export type ReportLane = "green" | "yellow" | "red" | "unknown";
export const REPORT_LANES: readonly ReportLane[] = ["green", "yellow", "red", "unknown"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---- run records (~/.zero-dawn/runs/*.jsonl) ----

export type FinalRecord = {
  task: string | undefined;
  lane: string | undefined; // the lane the task asked for, not SOBECK's verdict
  startedAt: string | undefined;
  outcome: string | undefined;
  retries: number | undefined;
  outputTokens: number;
  pr: string | undefined; // the PR url
  // F4.5.3: the choices the run made that nobody asked for. Undefined for a run that has no
  // such field (older runs, runs that failed before develop).
  choices: { implementation: number; behaviour: number } | undefined;
};

// A final record of a real run, or undefined for anything else: other phases, eval
// records and values that are not objects.
export function toFinal(raw: unknown): FinalRecord | undefined {
  if (!isRecord(raw) || raw.phase !== "final" || raw.kind === "eval") return undefined;
  const tokens = isRecord(raw.tokens) ? raw.tokens.output : undefined;
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  const c = isRecord(raw.choices) ? raw.choices : undefined;
  const count = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
  const implementation = count(c?.implementation);
  const behaviour = count(c?.behaviour);
  return {
    task: str(raw.task),
    lane: str(raw.lane),
    startedAt: str(raw.startedAt),
    outcome: str(raw.outcome),
    retries:
      typeof raw.retries === "number" && Number.isFinite(raw.retries) ? raw.retries : undefined,
    outputTokens: typeof tokens === "number" && Number.isFinite(tokens) ? tokens : 0,
    pr: str(raw.pr),
    choices:
      implementation !== undefined && behaviour !== undefined
        ? { implementation, behaviour }
        : undefined,
  };
}

// `https://github.com/<owner>/<repo>/pull/<n>` to its repo (lower case) and number.
export function parsePrUrl(url: string | undefined): { repo: string; number: number } | undefined {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/.exec(url ?? "");
  return m?.[1] && m[2] ? { repo: m[1].toLowerCase(), number: Number(m[2]) } : undefined;
}

// ---- merged PRs ----

export type PrCommit = { login: string | undefined; message: string };

export type PrFact = {
  repo: string; // lower case
  number: number;
  author: string | undefined;
  mergedAt: string;
  additions: number;
  deletions: number;
  lane: string | undefined; // from SOBECK's `sobeck-gate` check run; undefined when there is none
  commits: PrCommit[];
};

export function laneOf(pr: { lane: string | undefined }): ReportLane {
  return pr.lane === "green" || pr.lane === "yellow" || pr.lane === "red" ? pr.lane : "unknown";
}

// An agent PR: the bot opened it, it has bot commits, and every bot commit carries exactly
// one valid `Zd-Function` trailer (read with the parser SOBECK uses). A branch name alone
// proves nothing.
export function isAgentPr(pr: PrFact): boolean {
  if ((pr.author ?? "").toLowerCase() !== BOT_LOGIN) return false;
  const bot = pr.commits.filter((c) => (c.login ?? "").toLowerCase() === BOT_LOGIN);
  if (bot.length === 0) return false;
  return bot.every((c) => {
    const values = parseTrailers(c.message.replaceAll("\r\n", "\n")).get("Zd-Function") ?? [];
    return values.length === 1 && (FUNCTIONS as readonly string[]).includes(values[0] ?? "");
  });
}

// ---- incidents (reverts and escapes), taken from SOBECK's demotion result ----

export type Incident = { lane: "green" | "yellow"; kind: "revert" | "escape"; pr: number };

export type IncidentRead =
  | { ok: true; incidents: Incident[]; green: number; yellow: number }
  | { ok: false; reasons: string[] };

// The demotion result names its incidents in its reasons, as
// `<lane> demoted by <n> (revert of PR #12, reverted PR #13, escape PR #14 of PR #12,
// main-break #15 (green))`. A main-break (main failed right after a bot PR merged) is a revert here.
// The count must match what the list gives, or the whole read is refused.
export function incidentsFromDemotion(result: DemotionResult): IncidentRead {
  if (!result.ok) return { ok: false, reasons: result.reasons };
  const incidents: Incident[] = [];
  for (const reason of result.reasons) {
    const m = /^(green|yellow) demoted by (\d+) \((.*)\)$/.exec(reason);
    if (!m) continue;
    const lane = m[1] as "green" | "yellow";
    let found = 0;
    for (const item of (m[3] ?? "").split(", ")) {
      const revert = /^(?:revert of PR|reverted PR) #(\d+)$/.exec(item);
      const broke = /^main-break #(\d+) \((?:green|yellow)\)$/.exec(item);
      const escaped = /^escape PR #\d+ of PR #(\d+)$/.exec(item);
      const hit = revert ?? broke ?? escaped;
      if (!hit?.[1]) return { ok: false, reasons: [`unreadable demotion reason: ${reason}`] };
      incidents.push({ lane, kind: revert || broke ? "revert" : "escape", pr: Number(hit[1]) });
      found++;
    }
    if (found !== Number(m[2])) {
      return { ok: false, reasons: [`demotion reason does not match its count: ${reason}`] };
    }
  }
  const count = (lane: string) => incidents.filter((i) => i.lane === lane).length;
  if (count("green") !== result.green || count("yellow") !== result.yellow) {
    return { ok: false, reasons: ["the demotion reasons do not match the demotion counts"] };
  }
  return { ok: true, incidents, green: result.green, yellow: result.yellow };
}
