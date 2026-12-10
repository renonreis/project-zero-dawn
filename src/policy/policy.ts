import { readFileSync } from "node:fs";
import { compileGlob, type Glob, matchGlob, normalizePath } from "./glob.ts";

export type Lane = "green" | "yellow" | "red";

// Highest first: the first lane that matches wins.
export const LANES_BY_RISK: readonly Lane[] = ["red", "yellow", "green"];

export type ContentPattern = { source: string; regex: RegExp };
export type LanePolicy = { paths: Glob[]; content: ContentPattern[] };
// `evalGate`: paths whose change needs a passing `eval` commit status (F3.3). Empty when
// the key is missing.
// `yellowTriggers` (F4.3): manifests whose new dependencies, and files whose new exports,
// raise a PR to at least yellow. Both lists are empty when the key is missing.
export type YellowTriggers = { dependencyManifests: Glob[]; publicApi: Glob[] };
export type Policy = {
  version: 1;
  lanes: Record<Lane, LanePolicy>;
  evalGate: Glob[];
  yellowTriggers: YellowTriggers;
};

// A loaded policy, or the reason it could not be loaded. Lane functions take this
// so that a broken policy fails closed (red) instead of throwing.
export type PolicyLoad = { ok: true; policy: Policy } | { ok: false; reason: string };

function fail(reason: string): PolicyLoad {
  return { ok: false, reason: `policy invalid: ${reason}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

export function parsePolicy(text: string): PolicyLoad {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data)) return fail("top level must be an object");
    if (data.version !== 1) return fail(`unsupported version ${JSON.stringify(data.version)}`);
    if (!isRecord(data.lanes)) return fail('"lanes" must be an object');

    const lanes = {} as Record<Lane, LanePolicy>;
    for (const lane of LANES_BY_RISK) {
      const raw = data.lanes[lane];
      if (!isRecord(raw)) return fail(`lane "${lane}" must be an object`);
      const paths = stringList(raw.paths);
      if (!paths) return fail(`lane "${lane}": "paths" must be a list of strings`);
      const content = stringList(raw.content);
      if (!content) return fail(`lane "${lane}": "content" must be a list of strings`);
      lanes[lane] = {
        paths: paths.map(compileGlob),
        content: content.map((source) => ({ source, regex: new RegExp(source) })),
      };
    }
    let evalGate: Glob[] = [];
    if (data.evalGate !== undefined) {
      if (!isRecord(data.evalGate)) return fail('"evalGate" must be an object');
      const gatePaths = stringList(data.evalGate.paths);
      if (!gatePaths) return fail('"evalGate": "paths" must be a list of strings');
      evalGate = gatePaths.map(compileGlob);
    }
    const yellowTriggers: YellowTriggers = { dependencyManifests: [], publicApi: [] };
    if (data.yellowTriggers !== undefined) {
      const raw = data.yellowTriggers;
      if (!isRecord(raw)) return fail('"yellowTriggers" must be an object');
      for (const key of ["dependencyManifests", "publicApi"] as const) {
        const list = stringList(raw[key]);
        if (!list) return fail(`"yellowTriggers": "${key}" must be a list of strings`);
        yellowTriggers[key] = list.map(compileGlob);
      }
    }
    return { ok: true, policy: { version: 1, lanes, evalGate, yellowTriggers } };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

export function loadPolicyFile(path: string | URL): PolicyLoad {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return fail(`cannot read ${String(path)}: ${error instanceof Error ? error.message : error}`);
  }
  return parsePolicy(text);
}

// Does a change to any of these paths need the eval status? Fails closed: a policy that
// did not load, or a path that cannot be normalized, counts as touching the gate.
export function touchesEvalGate(load: PolicyLoad, paths: readonly string[]): boolean {
  if (!load.ok) return true;
  for (const path of paths) {
    const normalized = normalizePath(path);
    if (!normalized.ok) return true;
    if (load.policy.evalGate.some((g) => matchGlob(g, normalized.path))) return true;
  }
  return false;
}
