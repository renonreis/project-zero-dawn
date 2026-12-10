// Suspect escape signals. Pure logic and types; the reader is in read.ts.
//
// A strong signal (a revert, a labelled escape, a main-break) demotes a lane. A suspect only
// blocks promotion of its lane, until a code owner labels the suspected PR `not-escape`
// (dismiss) or `escaped-bug` (confirm; SOBECK then demotes). Four signals, all about agent
// PRs: rework (a later commit changed lines the PR wrote), criterion (a later commit changed
// an acceptance-criterion line of the PR's spec) and eval (a suite run on main regressed
// and one agent PR is the only one that touched the eval paths since the baseline) and
// diagnosis (MINERVA named a commit of main as the cause of a failed run).

import { parseTrailers } from "../githooks/tracking.ts";
import { type Glob, matchGlob } from "../policy/glob.ts";
import { BOT_LOGIN } from "../sobeck/config.ts";
import { type LabelEvent, ownerLabelledAt } from "../sobeck/demotion.ts";
import { isAgentPr, laneOf, type PrFact, type ReportLane } from "./facts.ts";

export type SuspectKind = "rework" | "criterion" | "eval" | "diagnosis";

export type Suspect = {
  pr: number;
  lane: ReportLane;
  kind: SuspectKind;
  detail: string; // one line, e.g. "lines changed by abc1234 (PR #61) 3 days later"
  at: string; // ISO date of the triggering event
};

export type SuspectRead =
  | { ok: true; suspects: Suspect[]; dismissed: number; confirmed: number; notes: string[] }
  | { ok: false; reasons: string[] };

// What it takes to read the suspects of a repo: a clean slate.
export const noSuspects: SuspectRead = {
  ok: true,
  suspects: [],
  dismissed: 0,
  confirmed: 0,
  notes: [],
};

export const REWORK_DAYS = 14;

// Suspects matter only where a level can move: green and yellow. Red has no level, and a PR
// without a SOBECK lane cannot be placed, so neither gets a suspect.
export const promotableLane = (pr: PrFact) => {
  const lane = laneOf(pr);
  return lane === "green" || lane === "yellow";
};
const DAY_MS = 86_400_000;

const sha7 = (sha: string) => sha.slice(0, 7);
const prName = (pr: number | undefined) => (pr === undefined ? "no PR" : `PR #${pr}`);

// A revert is already a strong signal, so it is never also a suspect.
export const isRevertMessage = (message: string) => message.startsWith('Revert "');

// ---- git output ----

export type Hunk = { file: string; oldStart: number; oldCount: number; removed: string[] };

// The hunks of `git diff -U0 --no-renames` that remove or change at least one line, with the
// removed lines and their place in the OLD file. Hunk bodies are counted, not sniffed, so a
// removed line that begins with `-- ` is not taken for a file header.
export function parseDiff(diff: string): Hunk[] {
  const out: Hunk[] = [];
  let file: string | undefined;
  let cur: Hunk | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split("\n")) {
    if (cur !== undefined && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("-")) {
        oldLeft--;
        cur.removed.push(line.slice(1));
      } else if (line.startsWith("+")) newLeft--;
      else if (!line.startsWith("\\")) {
        throw new Error("a diff hunk is shorter than its header says");
      }
      continue;
    }
    if (line.startsWith("--- ")) {
      const path = line.slice(4).split("\t")[0] ?? "";
      const m = /^"?a\/(.*?)"?$/.exec(path);
      file = path === "/dev/null" ? undefined : m?.[1];
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (!h) continue;
    oldLeft = h[2] === undefined ? 1 : Number(h[2]);
    newLeft = h[3] === undefined ? 1 : Number(h[3]);
    cur = { file: file ?? "", oldStart: Number(h[1]), oldCount: oldLeft, removed: [] };
    if (cur.oldCount > 0) {
      if (file === undefined) throw new Error("a diff hunk has no file");
      out.push(cur);
    }
  }
  if (oldLeft > 0 || newLeft > 0) throw new Error("a diff ends inside a hunk");
  return out;
}

export type BlamedLine = { sha: string; time: number | undefined }; // committer time, seconds

// One entry per line of `git blame --porcelain` output.
export function parseBlame(porcelain: string): BlamedLine[] {
  const times = new Map<string, number>();
  const heads: string[] = [];
  let current = "";
  for (const line of porcelain.split("\n")) {
    const head = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (head?.[1]) {
      current = head[1];
      heads.push(current);
      continue;
    }
    const t = /^committer-time (\d+)$/.exec(line);
    if (t?.[1] && current !== "") times.set(current, Number(t[1]));
  }
  return heads.map((sha) => ({ sha, time: times.get(sha) }));
}

// ---- spec criteria ----

const SPEC_PATH = /^docs\/specs\/[^/]+\.md$/;
export const isSpecPath = (file: string) => SPEC_PATH.test(file);

// The criterion ids (`AC-<id>-<n>`) named on a line.
export function criterionIds(line: string): string[] {
  return [...line.matchAll(/\bAC-[A-Za-z0-9_-]*\d\b/g)].map((m) => m[0]);
}

// The spec files named by the `Zd-Spec` trailers of the PR's bot commits (an `#anchor` is cut).
export function specsOf(pr: PrFact): string[] {
  const out = new Set<string>();
  for (const c of pr.commits) {
    if ((c.login ?? "").toLowerCase() !== BOT_LOGIN) continue;
    for (const v of parseTrailers(c.message.replaceAll("\r\n", "\n")).get("Zd-Spec") ?? []) {
      const path = v.split("#")[0]?.trim() ?? "";
      if (isSpecPath(path)) out.add(path);
    }
  }
  return [...out];
}

// ---- rework and criterion ----

// A commit of origin/main, as the reader saw it.
export type CommitFact = {
  sha: string;
  date: string;
  message: string;
  // The merged PR that brought it in. Undefined: it maps to no PR, or the reader did not need it
  // (it changed no line of a candidate PR and no criterion).
  pr: number | undefined;
  blamedPrs: number[]; // candidate PRs whose lines it modified or deleted (not in Markdown)
  removedCriteria: { file: string; ids: string[] }[]; // criterion lines it removed or changed
};

function daysLater(c: CommitFact, p: PrFact): number | undefined {
  const [at, merged] = [Date.parse(c.date), Date.parse(p.mergedAt)];
  if (Number.isNaN(at) || Number.isNaN(merged) || at < merged) return undefined;
  const gap = at - merged;
  return gap <= REWORK_DAYS * DAY_MS ? Math.floor(gap / DAY_MS) : undefined;
}

const later = (days: number) =>
  days === 0 ? "the same day" : `${days} day${days === 1 ? "" : "s"} later`;

// The earliest commit first, one suspect per PR.
function earliestFirst(commits: CommitFact[]): CommitFact[] {
  return commits
    .filter((c) => !isRevertMessage(c.message))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

export function reworkSuspects(prs: PrFact[], commits: CommitFact[]): Suspect[] {
  const out = new Map<number, Suspect>();
  for (const c of earliestFirst(commits)) {
    for (const p of prs) {
      if (out.has(p.number) || !isAgentPr(p) || !c.blamedPrs.includes(p.number)) continue;
      if (c.pr === p.number) continue; // the PR changing its own lines
      const days = daysLater(c, p);
      if (days === undefined) continue;
      out.set(p.number, {
        pr: p.number,
        lane: laneOf(p),
        kind: "rework",
        detail: `lines changed by ${sha7(c.sha)} (${prName(c.pr)}) ${later(days)}`,
        at: c.date,
      });
    }
  }
  return [...out.values()];
}

export function criterionSuspects(prs: PrFact[], commits: CommitFact[]): Suspect[] {
  const out = new Map<number, Suspect>();
  for (const c of earliestFirst(commits)) {
    for (const p of prs) {
      if (out.has(p.number) || !isAgentPr(p) || c.pr === p.number) continue;
      const specs = specsOf(p);
      const hit = c.removedCriteria.filter((r) => specs.includes(r.file));
      const days = daysLater(c, p);
      if (hit.length === 0 || days === undefined) continue;
      const ids = [...new Set(hit.flatMap((r) => r.ids))].sort();
      out.set(p.number, {
        pr: p.number,
        lane: laneOf(p),
        kind: "criterion",
        detail: `${ids.join(", ")} of ${hit.map((r) => r.file).join(", ")} changed by ${sha7(c.sha)} (${prName(c.pr)}) ${later(days)}`,
        at: c.date,
      });
    }
  }
  return [...out.values()];
}

// ---- eval ----

// One suite run on main, with at least one regression, from the run log.
export type EvalSuite = {
  sha: string;
  baselineSha: string | undefined;
  at: string;
  regressed: string[];
};

const HEX40 = /^[0-9a-f]{40}$/;

// The suite records of main that regressed. Anything else in the log is ignored. The shas
// must be full hex, because they are handed to git.
export function evalSuites(records: unknown[]): EvalSuite[] {
  const out: EvalSuite[] = [];
  for (const r of records) {
    if (typeof r !== "object" || r === null) continue;
    const rec = r as Record<string, unknown>;
    if (rec.kind !== "eval" || rec.phase !== "suite" || rec.subject !== "main") continue;
    if (typeof rec.sha !== "string" || !HEX40.test(rec.sha) || typeof rec.at !== "string") continue;
    if (!Array.isArray(rec.comparisons)) continue;
    const regressed = rec.comparisons.flatMap((c: unknown) => {
      const x = c as { id?: unknown; verdict?: unknown } | null;
      return x?.verdict === "regression" && typeof x.id === "string" ? [x.id] : [];
    });
    if (regressed.length === 0) continue;
    const base = typeof rec.baselineSha === "string" && HEX40.test(rec.baselineSha);
    out.push({
      sha: rec.sha,
      baselineSha: base ? (rec.baselineSha as string) : undefined,
      at: rec.at,
      regressed,
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// The commits of `git log --first-parent --name-only --format=%x1e%H` that touch an eval-gate
// path, not counting a commit whose only gate file is the baseline (a new baseline is not a
// change of what the evals measure).
export function gateCommits(log: string, gate: Glob[], baselineFile: string): string[] {
  const out: string[] = [];
  for (const chunk of log.split("\x1e")) {
    const [sha, ...files] = chunk.split("\n").map((l) => l.trim());
    if (!sha) continue;
    const hit = files.filter((f) => f !== "" && gate.some((g) => matchGlob(g, f)));
    if (hit.some((f) => f !== baselineFile)) out.push(sha);
  }
  return out;
}

// `culprits` are the PRs (undefined: none) of the commits that touched the gate paths. Exactly
// one agent PR among them makes it the suspect; zero or several leave a note.
export function evalSuspect(
  suite: EvalSuite,
  culprits: (number | undefined)[],
  prs: PrFact[],
): { suspect?: Suspect; note?: string } {
  const agent = new Set(prs.filter(isAgentPr).map((p) => p.number));
  const hit = [...new Set(culprits.filter((n): n is number => n !== undefined && agent.has(n)))];
  const who = `eval regression (${suite.regressed.join(", ")}) in the suite on main at ${sha7(suite.sha)}`;
  const only = hit.length === 1 ? prs.find((p) => p.number === hit[0]) : undefined;
  if (only !== undefined && !promotableLane(only)) {
    return {
      note: `${who}: the only agent PR that touched the eval paths, #${only.number}, is ${laneOf(only)}, so no suspect`,
    };
  }
  if (only === undefined) {
    return {
      note: `${who}: ${hit.length === 0 ? "no agent PR" : `${hit.length} agent PRs (${hit.map((n) => `#${n}`).join(", ")})`} touched the eval paths since the baseline, so no suspect (ambiguous)`,
    };
  }
  return {
    suspect: {
      pr: only.number,
      lane: laneOf(only),
      kind: "eval",
      detail: `${who}; the only agent PR that touched the eval paths since the baseline`,
      at: suite.at,
    },
  };
}

// ---- diagnosis ----

// Final run records older than this are not read for a named cause.
export const DIAGNOSIS_DAYS = 30;

export type NamedCause = { sha: string; at: string; task: string };

// The commits that MINERVA named in final run records of the last DIAGNOSIS_DAYS days, earliest
// first. Eval-kind records and anything not a full hex sha are ignored: the sha goes to GitHub.
export function namedCauses(records: unknown[], now: Date): NamedCause[] {
  const out: NamedCause[] = [];
  for (const r of records) {
    if (typeof r !== "object" || r === null) continue;
    const rec = r as Record<string, unknown>;
    if (rec.phase !== "final" || rec.kind === "eval") continue;
    const sha = (rec.diagnosis as { causeCommit?: unknown } | null | undefined)?.causeCommit;
    if (typeof sha !== "string" || !HEX40.test(sha) || typeof rec.startedAt !== "string") continue;
    const t = Date.parse(rec.startedAt);
    if (Number.isNaN(t) || now.getTime() - t > DIAGNOSIS_DAYS * DAY_MS) continue;
    out.push({
      sha,
      at: rec.startedAt,
      task: typeof rec.task === "string" ? rec.task.slice(0, 80) : "unknown",
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// ---- resolution ----

export type Standing = "open" | "dismissed" | "confirmed";

// What the owner labels on the suspected PR say. `escaped-bug` wins over `not-escape` when both
// stand: the label that demotes is never outvoted by the one that spares.
export function standingOf(events: LabelEvent[], owners: string[]): Standing {
  if (ownerLabelledAt(events, "escaped-bug", owners) !== undefined) return "confirmed";
  if (ownerLabelledAt(events, "not-escape", owners) !== undefined) return "dismissed";
  return "open";
}

export function resolveSuspects(
  all: Suspect[],
  standing: (pr: number) => Standing,
  notes: string[],
): Extract<SuspectRead, { ok: true }> {
  const suspects: Suspect[] = [];
  let dismissed = 0;
  let confirmed = 0;
  for (const s of all) {
    const st = standing(s.pr);
    if (st === "open") suspects.push(s);
    else if (st === "dismissed") dismissed++;
    else confirmed++;
  }
  suspects.sort((a, b) => a.pr - b.pr || a.kind.localeCompare(b.kind));
  return { ok: true, suspects, dismissed, confirmed, notes };
}

// Open suspects per lane, for the reports.
export function suspectsByLane(suspects: Suspect[]): Record<ReportLane, number> {
  const out: Record<ReportLane, number> = { green: 0, yellow: 0, red: 0, unknown: 0 };
  for (const s of suspects) out[s.lane]++;
  return out;
}
