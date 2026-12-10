// Validators for each stage's final message (F2.1). Hand-written, no dependency.
// The model's text is data: every field is checked and cut before code uses it.

import { normalizePath } from "../policy/glob.ts";
import type { StageName } from "./flow.ts";

export type Plan = { approach: string; files: string[]; risks: string[] };
export type Summary = { summary: string };
export type StageOutput = Summary | Plan;

export type Parsed = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };
export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const MAX_FILES = 50;
const MAX_RISKS = 20;

// The last top-level JSON object in the text, bare or inside a fenced block.
export function parseFinalMessage(text: string): Parsed {
  let last: Record<string, unknown> | undefined;
  let i = text.indexOf("{");
  while (i !== -1) {
    const end = matchingBrace(text, i);
    if (end !== -1) {
      try {
        const value: unknown = JSON.parse(text.slice(i, end + 1));
        if (typeof value === "object" && value !== null && !Array.isArray(value)) {
          last = value as Record<string, unknown>;
          i = text.indexOf("{", end + 1);
          continue;
        }
      } catch {
        // Not JSON (prose with braces): look again from the next brace.
      }
    }
    i = text.indexOf("{", i + 1);
  }
  return last ? { ok: true, value: last } : { ok: false, error: "no JSON object in the message" };
}

// Index of the brace that closes the one at `start`, or -1.
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text.charAt(i);
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === "{") {
      depth++;
    } else if (c === "}" && --depth === 0) {
      return i;
    }
  }
  return -1;
}

const text = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim() !== "" && v.length <= max;

function validateSummary(v: Record<string, unknown>): Validated<Summary> {
  if (!text(v.summary, 1000)) return { ok: false, errors: ["summary: a non-empty string"] };
  return { ok: true, value: { summary: v.summary } };
}

// A planned file: repo-relative, normalized, under src/.
function plannedPathError(path: unknown): string | undefined {
  if (typeof path !== "string" || path === "" || path.length > 300) return "a non-empty path";
  if (/[\0\n\\]/.test(path)) return `${JSON.stringify(path)} has a bad character`;
  const normalized = normalizePath(path);
  if (!normalized.ok || normalized.path !== path) return `"${path}" is not a clean relative path`;
  if (!path.startsWith("src/")) return `"${path}" is not under src/`;
  return undefined;
}

function validatePlan(v: Record<string, unknown>): Validated<Plan> {
  const errors: string[] = [];
  if (!text(v.approach, 4000)) errors.push("approach: a non-empty string");
  const files = v.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) {
    errors.push(`files: a list of 1 to ${MAX_FILES} paths`);
  } else {
    for (const f of files) {
      const problem = plannedPathError(f);
      if (problem) errors.push(`files: ${problem}`);
    }
  }
  const risks = v.risks;
  if (!Array.isArray(risks) || risks.length > MAX_RISKS || !risks.every((r) => text(r, 500))) {
    errors.push(`risks: a list of at most ${MAX_RISKS} non-empty strings`);
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 5) };
  return {
    ok: true,
    value: {
      approach: v.approach as string,
      files: [...new Set(files as string[])],
      risks: risks as string[],
    },
  };
}

// Parses the final message and checks it against the stage's shape.
export function parseStageOutput(stage: StageName, message: string): Validated<StageOutput> {
  const parsed = parseFinalMessage(message);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  if (stage === "architect") return validatePlan(parsed.value);
  if (stage === "scope" || stage === "develop" || stage === "test" || stage === "document") {
    return validateSummary(parsed.value);
  }
  return { ok: false, errors: [`stage ${stage} has no model output`] };
}

export type Route = "fix_task" | "engineer" | "drop";
export type Finding = {
  cause: string;
  evidence: string[];
  route: Route;
  fixGoal?: string;
  causeCommit?: string; // a commit of main that MINERVA names as the cause; code checks it
};

const ROUTES: readonly string[] = ["fix_task", "engineer", "drop"];
const MAX_EVIDENCE = 50;

// MINERVA's final message (F2.5). Any miss makes the whole finding invalid.
export function parseFinding(message: string): Validated<Finding> {
  const parsed = parseFinalMessage(message);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const v = parsed.value;
  const errors: string[] = [];
  const filled = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
  if (!filled(v.cause)) errors.push("cause: a non-empty string");
  const evidence = v.evidence;
  if (
    !Array.isArray(evidence) ||
    evidence.length === 0 ||
    evidence.length > MAX_EVIDENCE ||
    !evidence.every(filled)
  ) {
    errors.push(`evidence: a list of 1 to ${MAX_EVIDENCE} non-empty strings`);
  }
  if (typeof v.route !== "string" || !ROUTES.includes(v.route)) {
    errors.push("route: fix_task, engineer or drop");
  }
  if (v.route === "fix_task" && !filled(v.fixGoal)) {
    errors.push("fixGoal: a non-empty string when route is fix_task");
  }
  const commit = v.causeCommit;
  if (commit !== undefined && commit !== null) {
    if (typeof commit !== "string" || !/^[0-9a-f]{7,40}$/.test(commit)) {
      errors.push("causeCommit: 7 to 40 lowercase hex characters, or left out");
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 5) };
  return {
    ok: true,
    value: {
      cause: v.cause as string,
      evidence: evidence as string[],
      route: v.route as Route,
      ...(v.route === "fix_task" ? { fixGoal: v.fixGoal as string } : {}),
      ...(typeof commit === "string" ? { causeCommit: commit } : {}),
    },
  };
}

export type Severity = "high" | "medium" | "low";
export type ReviewFinding = {
  severity: Severity;
  blocking: boolean; // computed by code: the model's flag, or severity high
  file: string;
  line?: number;
  title: string;
  detail: string;
  evidence: string;
};
export type Review = { summary: string; findings: ReviewFinding[] };

const SEVERITIES: readonly string[] = ["high", "medium", "low"];
export const MAX_REVIEW_FINDINGS = 50;
const MAX_REVIEW_SUMMARY = 4000;
const MAX_REVIEW_TITLE = 200;
const MAX_REVIEW_DETAIL = 2000;
const MAX_REVIEW_EVIDENCE = 1000;
const MAX_REVIEW_LINE = 10_000_000;

// The reviewer's final message (F4.1). `diffPaths` are the paths the diff touches. Any miss
// makes the whole review invalid, and an invalid review blocks. Code computes `blocking`.
export function parseReview(message: string, diffPaths: ReadonlySet<string>): Validated<Review> {
  const parsed = parseFinalMessage(message);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const v = parsed.value;
  const errors: string[] = [];
  if (!text(v.summary, MAX_REVIEW_SUMMARY)) {
    errors.push(`summary: a non-empty string of at most ${MAX_REVIEW_SUMMARY} characters`);
  }
  const raw = v.findings;
  const findings: ReviewFinding[] = [];
  if (!Array.isArray(raw) || raw.length > MAX_REVIEW_FINDINGS) {
    errors.push(`findings: a list of 0 to ${MAX_REVIEW_FINDINGS} entries`);
  } else {
    raw.forEach((item: unknown, i: number) => {
      const at = `findings[${i}]`;
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        errors.push(`${at}: an object`);
        return;
      }
      const f = item as Record<string, unknown>;
      const before = errors.length;
      if (typeof f.severity !== "string" || !SEVERITIES.includes(f.severity)) {
        errors.push(`${at}.severity: high, medium or low`);
      }
      if (typeof f.file !== "string" || !diffPaths.has(f.file)) {
        errors.push(`${at}.file: a path that the diff touches`);
      }
      if (
        f.line !== undefined &&
        f.line !== null &&
        !(
          Number.isInteger(f.line) &&
          (f.line as number) >= 1 &&
          (f.line as number) <= MAX_REVIEW_LINE
        )
      ) {
        errors.push(`${at}.line: a positive integer, or left out`);
      }
      if (f.blocking !== undefined && typeof f.blocking !== "boolean") {
        errors.push(`${at}.blocking: true or false`);
      }
      if (!text(f.title, MAX_REVIEW_TITLE))
        errors.push(`${at}.title: 1 to ${MAX_REVIEW_TITLE} characters`);
      if (!text(f.detail, MAX_REVIEW_DETAIL))
        errors.push(`${at}.detail: 1 to ${MAX_REVIEW_DETAIL} characters`);
      if (!text(f.evidence, MAX_REVIEW_EVIDENCE)) {
        errors.push(`${at}.evidence: 1 to ${MAX_REVIEW_EVIDENCE} characters`);
      }
      if (errors.length > before) return;
      findings.push({
        severity: f.severity as Severity,
        blocking: f.blocking === true || f.severity === "high",
        file: f.file as string,
        ...(typeof f.line === "number" ? { line: f.line } : {}),
        title: f.title as string,
        detail: f.detail as string,
        evidence: f.evidence as string,
      });
    });
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 5) };
  return { ok: true, value: { summary: v.summary as string, findings } };
}
