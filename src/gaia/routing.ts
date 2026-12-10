// Model routing as data (F3.3): which model fills each stage. The file lives in the
// control copy at prompts/stages/routing.json, so a PR that changes it is a prompt change:
// yellow, behind the eval gate, and exercised by the eval candidate.

import { DIAGNOSE, FEATURE_FLOW } from "./flow.ts";

export const ROUTING_FILE = "prompts/stages/routing.json";
const MODEL_ID = /^claude-[a-z0-9.-]+$/;

// The model a reviewer runs with (F4.1): `review-<family>`, where the family is the
// reviewer's own, not the author's.
export const REVIEW_ROUTES = { opus: "review-opus", sonnet: "review-sonnet" } as const;

// Every stage that opens a model session, the diagnosis and the two reviewers.
export const ROUTED_STAGES: readonly string[] = [
  ...FEATURE_FLOW.filter((s) => s.routed).map((s) => s.name),
  DIAGNOSE.name,
  REVIEW_ROUTES.opus,
  REVIEW_ROUTES.sonnet,
];

export type Routing = { version: 1; stages: Record<string, string> };

export function parseRouting(
  text: string,
): { ok: true; routing: Routing } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `not JSON: ${String(error)}` };
  }
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isRecord(data) || data.version !== 1 || !isRecord(data.stages)) {
    return { ok: false, error: 'expected { "version": 1, "stages": { ... } }' };
  }
  const stages: Record<string, string> = {};
  for (const name of ROUTED_STAGES) {
    const value = data.stages[name];
    if (value === undefined) return { ok: false, error: `stage "${name}" has no model` };
    if (typeof value !== "string" || !MODEL_ID.test(value)) {
      return { ok: false, error: `stage "${name}": the model must match ${MODEL_ID.source}` };
    }
    stages[name] = value;
  }
  const extra = Object.keys(data.stages).filter((k) => !ROUTED_STAGES.includes(k));
  if (extra.length > 0) return { ok: false, error: `unknown stage(s): ${extra.join(", ")}` };
  return { ok: true, routing: { version: 1, stages } };
}

// Reads the routing of a control copy. Throws, so the run stops with outcome `error`.
export function loadRouting(
  control: string,
  io: { exists: (p: string) => boolean; readFile: (p: string) => string },
): Routing {
  const path = `${control}/${ROUTING_FILE}`;
  if (!io.exists(path)) throw new Error(`${ROUTING_FILE} is missing in the control copy`);
  const parsed = parseRouting(io.readFile(path));
  if (!parsed.ok) throw new Error(`${ROUTING_FILE}: ${parsed.error}`);
  return parsed.routing;
}
