// F4.5.1: the shape of a spec, checked by code. Pure: it reads the text of
// `docs/specs/<task-id>.md` and returns a list of errors, which GAIA sends back to the
// scope stage as a retry (or only logs, while DIRECTION_REQUIRED is off).
//
// A spec has these sections, in this order: Problem, Out of scope, Acceptance criteria
// (each criterion with an `Evidence:` line under it), Must never happen, Edge cases (the
// six fixed keys). `## Engineer answers` is written by code and never by the model.

import { parseRules, parseSpec } from "../policy/spec.ts";

export const SPEC_SECTIONS = [
  "Problem",
  "Out of scope",
  "Acceptance criteria",
  "Must never happen",
  "Edge cases",
] as const;
export const ANSWERS_HEADING = "## Engineer answers";
export const EDGE_KEYS = [
  "empty-input",
  "limits-and-windows",
  "rename-and-delete",
  "truncation",
  "actor-identity",
  "fail-closed",
] as const;

export type SpecCheck = {
  errors: string[];
  // A heading `## Engineer answers` is in the text. Code writes that section, so a model
  // that writes it could invent or reword an answer.
  forgedAnswers: boolean;
};

type Section = { name: string; start: number; lines: string[] };

// The `## ` headings of the text with their lines, fenced code blocks skipped.
function sections(text: string): Section[] {
  const out: Section[] = [];
  let fence: string | undefined;
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker.charAt(0);
      else if (marker.charAt(0) === fence) fence = undefined;
    }
    const heading =
      fence === undefined && marker === undefined ? /^## (.*\S)\s*$/.exec(line) : null;
    if (heading) out.push({ name: (heading[1] ?? "").trim(), start: i, lines: [] });
    else out.at(-1)?.lines.push(line);
  }
  return out;
}

const hasContent = (s: Section) => s.lines.some((l) => l.trim() !== "");

export function checkSpec(id: string, text: string): SpecCheck {
  const errors: string[] = [];
  const found = sections(text);
  const forgedAnswers = found.some((s) => `## ${s.name}` === ANSWERS_HEADING);
  if (forgedAnswers) {
    errors.push(
      `${ANSWERS_HEADING}: code writes this section from the task file; remove the heading`,
    );
  }
  const byName = new Map<string, Section>();
  for (const name of SPEC_SECTIONS) {
    const same = found.filter((s) => s.name === name);
    if (same.length === 0) errors.push(`section "## ${name}" is missing`);
    else if (same.length > 1) errors.push(`section "## ${name}" appears ${same.length} times`);
    else {
      const section = same[0] as Section;
      byName.set(name, section);
      if (!hasContent(section)) errors.push(`section "## ${name}" has no lines`);
    }
  }
  const order = SPEC_SECTIONS.filter((n) => byName.has(n)).map((n) => byName.get(n)?.start ?? 0);
  if (order.some((at, i) => i > 0 && at < (order[i - 1] ?? 0))) {
    errors.push(
      `sections are out of order; use: ${SPEC_SECTIONS.map((n) => `## ${n}`).join(", ")}`,
    );
  }

  // Criteria: the parser of the F2.3 thread, plus one Evidence line under each.
  const criteria = parseSpec(id, text);
  errors.push(...criteria.errors);
  const lines = text.split(/\r?\n/);
  for (const c of criteria.criteria) {
    const at = lines.findIndex((l) => l.startsWith(`- **${c.id}**:`));
    const next = lines[at + 1] ?? "";
    const evidence = /^\s{2,}- Evidence:(.*)$/.exec(next);
    if (!evidence) {
      errors.push(`${c.id}: no "  - Evidence: ..." line directly under the criterion`);
    } else if ((evidence[1] ?? "").trim() === "") {
      errors.push(`${c.id}: the Evidence line is empty`);
    }
  }
  if (byName.has("Acceptance criteria") && criteria.criteria.length === 0) {
    errors.push("no acceptance criteria in the form - **AC-<task-id>-<n>**: <text>");
  }

  // Rules: at least one, the task's id, numbered 1, 2, 3 with no gap.
  const rules = parseRules(id, text);
  errors.push(...rules.errors);
  const stray = lines.filter((l) => /^\s*[-*+]\s+\*\*MN-/.test(l) && !l.includes(`**MN-${id}-`));
  for (const l of stray)
    errors.push(`a rule that does not use the task id "${id}": ${l.trim().slice(0, 80)}`);
  if (byName.has("Must never happen") && rules.criteria.length === 0 && stray.length === 0) {
    errors.push("no must-never-happen rule in the form - **MN-<task-id>-<n>**: <text>");
  }
  const numbers = rules.criteria.map((r) => r.n);
  if (numbers.some((n, i) => n !== i + 1)) {
    errors.push(`rule ids must run MN-${id}-1, MN-${id}-2, ... with no gap and in order`);
  }

  // Edge cases: the six keys, once each, each with a statement.
  const edge = byName.get("Edge cases");
  if (edge) {
    const seen = new Map<string, number>();
    for (const l of edge.lines) {
      const m = /^- \*\*([^*]+)\*\*:(.*)$/.exec(l);
      if (!m) continue;
      const key = m[1] ?? "";
      seen.set(key, (seen.get(key) ?? 0) + 1);
      if (!(EDGE_KEYS as readonly string[]).includes(key)) {
        errors.push(`edge case "${key}" is not one of: ${EDGE_KEYS.join(", ")}`);
      } else if ((m[2] ?? "").trim() === "" || /^\s*not applicable:?\s*$/i.test(m[2] ?? "")) {
        errors.push(
          `edge case "${key}" says nothing; say what the code does, or "not applicable: <why>"`,
        );
      }
    }
    for (const key of EDGE_KEYS) {
      const n = seen.get(key) ?? 0;
      if (n === 0) errors.push(`edge case "${key}" is missing`);
      else if (n > 1) errors.push(`edge case "${key}" appears ${n} times`);
    }
  }
  return { errors, forgedAnswers };
}

// The ids of the must-never-happen rules of a spec, in order. Errors are ignored here:
// `checkSpec` reports them.
export function ruleIds(id: string, text: string): string[] {
  return parseRules(id, text).ids;
}

// The section code writes after the scope stage, from the task file, byte for byte.
export function answersSection(answers: readonly { question: string; answer: string }[]): string {
  return [
    ANSWERS_HEADING,
    "",
    "The engineer wrote these answers in the task file. They are decisions for this task.",
    "",
    ...answers.flatMap((a, i) => [
      `### Answer ${i + 1}`,
      "",
      `Question: ${a.question}`,
      "",
      `Answer: ${a.answer}`,
      "",
    ]),
  ].join("\n");
}
