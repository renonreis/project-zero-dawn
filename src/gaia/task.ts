// A GAIA task file (F1.7). Only the engineer writes these, in ~/.zero-dawn/tasks/,
// outside the repo, because doneWhen holds shell commands that GAIA runs.

import { FUNCTIONS } from "../sobeck/config.ts";

export type Lane = "green" | "yellow" | "red";
export type DoneWhen = { label: string; run: string };
export type Caps = {
  turns: number;
  wallMinutes: number;
  outputTokens: number;
  retries: number;
  flowRetries?: number; // flow tasks only; the runner defaults it to DEFAULT_FLOW_RETRIES
};
// The engineer's answers to the questions of a parked run (F4.5.2).
export type Answer = { question: string; answer: string };
export const MAX_ANSWERS = 10;
export type Task = {
  id: string;
  function: (typeof FUNCTIONS)[number];
  lane: Lane;
  spec: string;
  model: string;
  goal: string;
  effort: string;
  doneWhen: DoneWhen[];
  context: string[];
  caps: Caps;
  flow?: "feature";
  queue?: true; // F2.6: the task waits in the queue; `queueEntry` says since when
  dependsOn?: string[]; // task ids whose latest PR must be merged first
  dependsOnPr?: number[]; // PRs the engineer opened that must be merged first
  queueEntry?: string; // ISO timestamp; a newer one re-queues the task
  answers?: Answer[]; // flow tasks only; code copies them into the spec and the prompts
};

export const DEFAULT_CAPS: Caps = { turns: 40, wallMinutes: 20, outputTokens: 200_000, retries: 2 };
export const DEFAULT_FLOW_RETRIES = 4;
const MAX_FLOW_RETRIES = 10;
const CAP_LIMITS: Required<Omit<Caps, "flowRetries">> = {
  turns: 200,
  wallMinutes: 120,
  outputTokens: 1_000_000,
  retries: 5,
};

export type TaskResult = { ok: true; task: Task } | { ok: false; errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

export function validateTask(data: unknown): TaskResult {
  const errors: string[] = [];
  if (!isRecord(data)) return { ok: false, errors: ["task must be a JSON object"] };
  const d = data;
  if (!nonEmpty(d.id) || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(d.id)) {
    errors.push("id: lowercase letters, digits and dashes, at most 61 characters");
  }
  if (!FUNCTIONS.includes(d.function as (typeof FUNCTIONS)[number])) {
    errors.push(`function: one of ${FUNCTIONS.join(", ")}`);
  }
  if (d.lane !== "green" && d.lane !== "yellow" && d.lane !== "red") {
    errors.push("lane: green, yellow or red");
  }
  if (!nonEmpty(d.spec) || /\s/.test(d.spec)) errors.push("spec: a path or URL with no spaces");
  if (!nonEmpty(d.model) || !/^claude-[a-z0-9.-]+$/.test(d.model))
    errors.push("model: a claude-* id");
  for (const key of ["goal", "effort"] as const) {
    if (!nonEmpty(d[key])) errors.push(`${key}: required`);
  }
  const done = d.doneWhen;
  if (!Array.isArray(done) || done.length === 0) {
    errors.push("doneWhen: at least one { label, run }");
  } else if (!done.every((c) => isRecord(c) && nonEmpty(c.label) && nonEmpty(c.run))) {
    errors.push("doneWhen: every item needs a label and a run command");
  }
  const context = d.context ?? [];
  if (
    !Array.isArray(context) ||
    !context.every((p) => nonEmpty(p) && !p.startsWith("/") && !p.split("/").includes(".."))
  ) {
    errors.push("context: repo-relative paths, no absolute paths and no ..");
  }
  const caps = { ...DEFAULT_CAPS, ...(isRecord(d.caps) ? d.caps : {}) } as Record<string, unknown>;
  for (const [key, max] of Object.entries(CAP_LIMITS)) {
    const v = caps[key];
    const min = key === "retries" ? 0 : 1;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      errors.push(`caps.${key}: an integer from ${min} to ${max}`);
    }
  }
  if (caps.flowRetries !== undefined) {
    const v = caps.flowRetries;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_FLOW_RETRIES) {
      errors.push(`caps.flowRetries: an integer from 0 to ${MAX_FLOW_RETRIES}`);
    }
  }
  if (d.flow !== undefined) {
    if (d.flow !== "feature") errors.push('flow: only "feature" is known');
    else if (d.function !== "hephaestus")
      errors.push('flow: a "feature" task needs function "hephaestus"');
  }
  answersField(d, errors);
  queueFields(d, errors);
  // A task with a status is a proposal (F2.5). It must not run until the engineer removes it.
  if ("status" in d)
    errors.push("status: a proposed task does not run; remove the field to run it");
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    task: { ...(d as unknown as Task), context: context as string[], caps: caps as Caps },
  };
}

// `answers`: 1 to 10 of { question, answer }, both non-empty strings, nothing else. An empty
// list is invalid, so a task cannot claim answers it does not have.
function answersField(d: Record<string, unknown>, errors: string[]): void {
  if (d.answers === undefined) return;
  const list = d.answers;
  if (d.flow !== "feature") {
    errors.push('answers: only a "feature" flow task takes answers');
    return;
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ANSWERS) {
    errors.push(`answers: a list of 1 to ${MAX_ANSWERS} { question, answer }`);
    return;
  }
  const ok = list.every(
    (a) =>
      isRecord(a) &&
      Object.keys(a).sort().join() === "answer,question" &&
      nonEmpty(a.question) &&
      nonEmpty(a.answer),
  );
  if (!ok) errors.push("answers: every item is { question, answer }, both non-empty strings");
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const TASK_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;

// The queue fields (F2.6). They only make sense together with `queue: true`.
function queueFields(d: Record<string, unknown>, errors: string[]): void {
  const queued = d.queue === true;
  if (d.queue !== undefined && d.queue !== true) errors.push("queue: only true is known");
  for (const key of ["dependsOn", "dependsOnPr", "queueEntry"] as const) {
    if (d[key] !== undefined && !queued) errors.push(`${key}: needs "queue": true`);
  }
  if (!queued) return;
  const entry = d.queueEntry;
  if (typeof entry !== "string" || !ISO_TIMESTAMP.test(entry) || Number.isNaN(Date.parse(entry))) {
    errors.push(
      "queueEntry: required for a queued task, an ISO timestamp such as 2026-12-10T22:00:00Z",
    );
  }
  if (d.dependsOn !== undefined) {
    const list = d.dependsOn;
    if (
      !Array.isArray(list) ||
      !list.every((id) => typeof id === "string" && TASK_ID.test(id) && id !== d.id) ||
      new Set(list).size !== list.length
    ) {
      errors.push("dependsOn: a list of other task ids, with no repeats");
    }
  }
  if (d.dependsOnPr !== undefined) {
    const list = d.dependsOnPr;
    if (
      !Array.isArray(list) ||
      !list.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0) ||
      new Set(list).size !== list.length
    ) {
      errors.push("dependsOnPr: a list of PR numbers (positive integers), with no repeats");
    }
  }
}

// The prompt has the three sections D10 asks for, then the declared context files.
export function buildPrompt(task: Task, contextFiles: { path: string; text: string }[]): string {
  const done = task.doneWhen.map((c) => `- [ ] ${c.label} (checked by: \`${c.run}\`)`).join("\n");
  const context = contextFiles
    .map((f) => `<file path="${f.path}">\n${f.text}\n</file>`)
    .join("\n\n");
  return [
    "## Goal",
    task.goal,
    "",
    "## Effort",
    task.effort,
    "",
    "## Done when",
    done,
    "",
    "Code checks every item above after you stop. Edit files only: do not commit, push or open a PR.",
    ...(context ? ["", "## Context", context] : []),
  ].join("\n");
}
