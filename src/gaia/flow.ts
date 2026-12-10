// The `feature` flow as data (F2.1): the stages in order, what each may write, and the
// edges between them. Code walks this table; the model only fills a stage.

import { compileGlob, matchGlob, normalizePath } from "../policy/glob.ts";

export type StageName = "scope" | "architect" | "develop" | "check" | "test" | "document" | "pr";

export type StageDef = {
  name: StageName;
  function: string; // tracking label; also the Zd-Function of the stage's commit
  model: string | null; // null: code runs this stage
  session: boolean; // opens a model session
  prompt: string | null; // prompt file, relative to the control copy
  writes: string[]; // globs; `<task-id>` is replaced by the task id
  plannedOnly: boolean; // only the paths in the architect's plan, inside `writes`
};

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";

const model = (
  name: StageName,
  fn: string,
  modelId: string,
  writes: string[],
  plannedOnly = false,
): StageDef => ({
  name,
  function: fn,
  model: modelId,
  session: true,
  prompt: `prompts/stages/${name}.md`,
  writes,
  plannedOnly,
});

const code = (name: StageName, fn: string): StageDef => ({
  name,
  function: fn,
  model: null,
  session: false,
  prompt: null,
  writes: [],
  plannedOnly: false,
});

export const FEATURE_FLOW: readonly StageDef[] = [
  model("scope", "demeter", OPUS, ["docs/specs/<task-id>.md"]),
  model("architect", "eleuthia", OPUS, []),
  model("develop", "hephaestus", SONNET, ["src/**"], true),
  code("check", "hades"),
  model("test", "artemis", SONNET, ["test/**"]),
  model("document", "apollo", HAIKU, [
    "README.md",
    "docs/runbook/**",
    "docs/guides/**",
    "docs/glossary.md",
  ]),
  code("pr", "gaia"),
];

// MINERVA's diagnosis (F2.5) is not a stage of the flow: no edge leads to it, and it
// writes nothing. Its session reads the files and nothing else.
export const DIAGNOSE: {
  name: "diagnose";
  function: "minerva";
  model: string;
  prompt: string;
  settings: string; // relative to the control copy
} = {
  name: "diagnose",
  function: "minerva",
  model: OPUS,
  prompt: "prompts/stages/diagnose.md",
  settings: "src/gaia/diagnose-settings.json",
};

export function stageDef(name: StageName): StageDef {
  const def = FEATURE_FLOW.find((s) => s.name === name);
  if (!def) throw new Error(`unknown stage ${name}`);
  return def;
}

// What happened at the end of a stage:
// pass      the stage's checks held
// fail      the stage's checks failed (check, `pnpm test`, the final checks)
// load_fail `pnpm test` failed because a test file written by the test stage did not load
export type StageResult = "pass" | "fail" | "load_fail";

const EDGES: Record<StageName, Partial<Record<StageResult, StageName | "done">>> = {
  scope: { pass: "architect" },
  architect: { pass: "develop" },
  develop: { pass: "check" },
  check: { pass: "test", fail: "develop" },
  test: { pass: "document", fail: "develop", load_fail: "test" },
  document: { pass: "pr", fail: "develop" },
  pr: { pass: "done" },
};

export function nextStage(current: StageName, result: StageResult): StageName | "done" {
  const next = EDGES[current]?.[result];
  if (next === undefined) throw new Error(`no edge from ${current} on ${result}`);
  return next;
}

// The write rule of a stage, for one repo-relative path. `planned` is the architect's file list.
export function writeAllowed(
  def: StageDef,
  taskId: string,
  path: string,
  planned: readonly string[],
): boolean {
  const normalized = normalizePath(path);
  if (!normalized.ok || normalized.path !== path) return false;
  if (def.plannedOnly && !planned.includes(path)) return false;
  return def.writes.some((g) => matchGlob(compileGlob(g.replaceAll("<task-id>", taskId)), path));
}
