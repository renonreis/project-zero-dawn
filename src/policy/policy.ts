import { readFileSync } from "node:fs";
import { compileGlob, type Glob } from "./glob.ts";

export type Lane = "green" | "yellow" | "red";

// Highest first: the first lane that matches wins.
export const LANES_BY_RISK: readonly Lane[] = ["red", "yellow", "green"];

export type ContentPattern = { source: string; regex: RegExp };
export type LanePolicy = { paths: Glob[]; content: ContentPattern[] };
export type Policy = { version: 1; lanes: Record<Lane, LanePolicy> };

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
    return { ok: true, policy: { version: 1, lanes } };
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
