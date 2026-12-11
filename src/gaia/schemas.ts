// Validators for each stage's final message (F2.1). Hand-written, no dependency.
// The model's text is data: every field is checked and cut before code uses it.

import { normalizePath } from "../policy/glob.ts";
import type { StageName } from "./flow.ts";
import { EDGE_KEYS } from "./spec-check.ts";

// F4.5.1 and F4.5.2. While this is false, a stage that gives no `openQuestions` has none, and
// the spec and plan checks of F4.5.1 only report (see `spec-check.ts` and `validatePlan`).
// A non-empty question list parks the run either way. On since the prompt PR of slice 4.5.
export const DIRECTION_REQUIRED: boolean = true;

export type Question = {
  question: string;
  why: string;
  options?: string[];
  recommendation?: string;
};
export type Guard = { id: string; how: string };
export type EdgeCases = Record<(typeof EDGE_KEYS)[number], string>;
export type Plan = {
  approach: string;
  files: string[];
  risks: string[];
  openQuestions: Question[];
  // Present only when valid. Required while DIRECTION_REQUIRED is on.
  guards?: Guard[];
  edgeCases?: EdgeCases;
};
// F4.5.3: a choice the model made that the task did not ask for. The model sorts it; code
// decides where each kind goes.
export type Choice = { kind: "implementation" | "behaviour"; text: string };
export const MAX_CHOICES = 30;
export const MAX_CHOICE_TEXT = 300;
export type Summary = { summary: string; openQuestions: Question[]; choices: Choice[] };
export type StageOutput = Summary | Plan;

// What `parseStageOutput` knows besides the message: the rules of the spec, for the plan.
export type ParseContext = { direction?: boolean; ruleIds?: readonly string[] };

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

export const MAX_QUESTIONS = 10;
const MAX_OPTIONS = 5;

export type QuestionRead =
  | { kind: "none" }
  | { kind: "questions"; list: Question[] }
  // A list that is missing or malformed. With the flag on it parks the run: it counts as not empty.
  | { kind: "unreadable"; reason: string };

// The `openQuestions` list of a final message (F4.5.2). A missing list reads as empty while
// the flag is off. A malformed one reads as empty too (as before this field existed) and is
// said in `ignored`; with the flag on, both are `unreadable`.
export function readQuestions(
  v: Record<string, unknown>,
  direction: boolean = DIRECTION_REQUIRED,
): QuestionRead & { ignored?: string } {
  const list = v.openQuestions;
  const bad = (reason: string): QuestionRead & { ignored?: string } =>
    direction ? { kind: "unreadable", reason } : { kind: "none", ignored: reason };
  if (list === undefined) return bad("openQuestions is missing");
  if (!Array.isArray(list)) return bad("openQuestions is not a list");
  if (list.length === 0) return { kind: "none" };
  if (list.length > MAX_QUESTIONS) return bad(`openQuestions has more than ${MAX_QUESTIONS} items`);
  const out: Question[] = [];
  for (const [i, q] of list.entries()) {
    const at = `openQuestions[${i}]`;
    if (typeof q !== "object" || q === null || Array.isArray(q))
      return bad(`${at} is not an object`);
    const r = q as Record<string, unknown>;
    if (!text(r.question, 500)) return bad(`${at}.question: a non-empty string`);
    if (!text(r.why, 1000)) return bad(`${at}.why: a non-empty string`);
    const item: Question = { question: r.question, why: r.why };
    if (r.options !== undefined) {
      const o = r.options;
      if (!Array.isArray(o) || o.length > MAX_OPTIONS || !o.every((x) => text(x, 300))) {
        return bad(`${at}.options: at most ${MAX_OPTIONS} non-empty strings`);
      }
      item.options = o as string[];
    }
    if (r.recommendation !== undefined) {
      if (!text(r.recommendation, 500)) return bad(`${at}.recommendation: a non-empty string`);
      item.recommendation = r.recommendation;
    }
    out.push(item);
  }
  return { kind: "questions", list: out };
}

// Only the questions of a final message, for the stages that may ask. Nothing else in the
// message is checked: a stage that asks may have left its work unfinished.
export function parseQuestions(
  stage: StageName,
  message: string,
  direction: boolean = DIRECTION_REQUIRED,
): QuestionRead & { ignored?: string } {
  if (stage !== "scope" && stage !== "architect") return { kind: "none" };
  const parsed = parseFinalMessage(message);
  // No JSON at all is the ordinary retry, not a question.
  if (!parsed.ok) return { kind: "none" };
  return readQuestions(parsed.value, direction);
}

// The `choices` list of a develop or test final message. A missing list, a list that is
// too long, an entry that is not { kind, text } with a known kind and a non-empty text of at
// most 300 characters: all malformed, the whole list. Nothing is cut or guessed.
export function readChoices(
  v: Record<string, unknown>,
): { ok: true; list: Choice[] } | { ok: false; reason: string } {
  const list = v.choices;
  const bad = (reason: string) => ({ ok: false as const, reason });
  if (list === undefined) return bad("choices: required (use [] for none)");
  if (!Array.isArray(list)) return bad("choices: a list");
  if (list.length > MAX_CHOICES) return bad(`choices: at most ${MAX_CHOICES} items`);
  const out: Choice[] = [];
  for (const [i, c] of list.entries()) {
    const r =
      typeof c === "object" && c !== null && !Array.isArray(c)
        ? (c as Record<string, unknown>)
        : {};
    if (r.kind !== "implementation" && r.kind !== "behaviour") {
      return bad(`choices[${i}].kind: "implementation" or "behaviour"`);
    }
    if (!text(r.text, MAX_CHOICE_TEXT)) {
      return bad(`choices[${i}].text: a non-empty string of at most ${MAX_CHOICE_TEXT} characters`);
    }
    out.push({ kind: r.kind, text: r.text });
  }
  return { ok: true, list: out };
}

// Choices add up across visits: a repeat (same kind and text) is dropped, and the first 30
// are kept.
export function mergeChoices(have: readonly Choice[], more: readonly Choice[]): Choice[] {
  const out = [...have];
  for (const c of more) {
    if (out.length >= MAX_CHOICES) break;
    if (!out.some((x) => x.kind === c.kind && x.text === c.text)) out.push(c);
  }
  return out;
}

function validateSummary(
  v: Record<string, unknown>,
  stage: StageName,
  ctx: ParseContext,
): Validated<Summary> {
  const errors: string[] = [];
  if (!text(v.summary, 1000)) errors.push("summary: a non-empty string");
  const asks =
    stage === "scope" ? readQuestions(v, ctx.direction ?? DIRECTION_REQUIRED) : undefined;
  if (asks?.kind === "unreadable") errors.push(asks.reason);
  // Choices are not questions: a bad list is the usual stage retry, never a park. While the
  // flag is off, a missing or bad list reads as empty, as before the field existed.
  const direction = ctx.direction ?? DIRECTION_REQUIRED;
  const picked = stage === "develop" || stage === "test" ? readChoices(v) : undefined;
  if (picked && !picked.ok && direction) errors.push(picked.reason);
  if (errors.length > 0 || !text(v.summary, 1000)) return { ok: false, errors };
  return {
    ok: true,
    value: {
      summary: v.summary,
      openQuestions: asks?.kind === "questions" ? asks.list : [],
      choices: picked?.ok ? picked.list : [],
    },
  };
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

// `guards` and `edgeCases` of the plan, checked against the spec's rule ids. Problems are
// returned, not thrown: the caller fails the stage on them, or only reports them.
function directionProblems(
  v: Record<string, unknown>,
  ruleIds: readonly string[],
): { guards?: Guard[]; edgeCases?: EdgeCases; problems: string[] } {
  const problems: string[] = [];
  let guards: Guard[] | undefined;
  let edgeCases: EdgeCases | undefined;
  const g = v.guards;
  if (g === undefined) {
    problems.push("guards: required, one { id, how } for each must-never-happen rule");
  } else if (!Array.isArray(g) || g.length > 50) {
    problems.push("guards: a list of { id, how }");
  } else {
    const list: Guard[] = [];
    let ok = true;
    for (const item of g) {
      const r = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
      if (typeof r.id !== "string" || !text(r.how, 1000)) {
        problems.push("guards: every item needs an id and a non-empty how");
        ok = false;
      } else if (!ruleIds.includes(r.id)) {
        problems.push(`guards: ${r.id} is not a rule of the spec`);
        ok = false;
      } else if (list.some((x) => x.id === r.id)) {
        problems.push(`guards: ${r.id} appears twice`);
        ok = false;
      } else list.push({ id: r.id, how: r.how as string });
    }
    const missing = ruleIds.filter((id) => !list.some((x) => x.id === id));
    if (missing.length > 0) {
      problems.push(`guards: no guard for ${missing.join(", ")}`);
      ok = false;
    }
    if (ok) guards = list;
  }
  const e = v.edgeCases;
  if (e === undefined) {
    problems.push(`edgeCases: required, an object with the keys ${EDGE_KEYS.join(", ")}`);
  } else if (typeof e !== "object" || e === null || Array.isArray(e)) {
    problems.push("edgeCases: an object");
  } else {
    const r = e as Record<string, unknown>;
    const wrong = Object.keys(r).filter((k) => !(EDGE_KEYS as readonly string[]).includes(k));
    const bad = EDGE_KEYS.filter((k) => !text(r[k], 1000));
    if (wrong.length > 0) problems.push(`edgeCases: unknown key(s) ${wrong.join(", ")}`);
    if (bad.length > 0) problems.push(`edgeCases: a non-empty string for ${bad.join(", ")}`);
    if (wrong.length === 0 && bad.length === 0) edgeCases = r as EdgeCases;
  }
  return { guards, edgeCases, problems };
}

function validatePlan(v: Record<string, unknown>, ctx: ParseContext): Validated<Plan> {
  const direction = ctx.direction ?? DIRECTION_REQUIRED;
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
  const asks = readQuestions(v, direction);
  if (asks.kind === "unreadable") errors.push(asks.reason);
  // With the flag off these are checked only when the model gave them, and a problem is
  // not an error (it was never asked for).
  const extra =
    direction || v.guards !== undefined || v.edgeCases !== undefined
      ? directionProblems(v, ctx.ruleIds ?? [])
      : undefined;
  if (direction && extra) errors.push(...extra.problems);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 5) };
  return {
    ok: true,
    value: {
      approach: v.approach as string,
      files: [...new Set(files as string[])],
      risks: risks as string[],
      openQuestions: asks.kind === "questions" ? asks.list : [],
      ...(extra?.guards ? { guards: extra.guards } : {}),
      ...(extra?.edgeCases ? { edgeCases: extra.edgeCases } : {}),
    },
  };
}

// Parses the final message and checks it against the stage's shape.
export function parseStageOutput(
  stage: StageName,
  message: string,
  ctx: ParseContext = {},
): Validated<StageOutput> {
  const parsed = parseFinalMessage(message);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  if (stage === "architect") return validatePlan(parsed.value, ctx);
  if (stage === "scope" || stage === "develop" || stage === "test" || stage === "document") {
    return validateSummary(parsed.value, stage, ctx);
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
  line: number; // required (F4.5.4): a finding without file:line evidence is not made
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
        !(
          Number.isInteger(f.line) &&
          (f.line as number) >= 1 &&
          (f.line as number) <= MAX_REVIEW_LINE
        )
      ) {
        errors.push(`${at}.line: a positive integer`);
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
        line: f.line as number,
        title: f.title as string,
        detail: f.detail as string,
        evidence: f.evidence as string,
      });
    });
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 5) };
  return { ok: true, value: { summary: v.summary as string, findings } };
}
