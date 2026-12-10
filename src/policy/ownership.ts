// Fixed file ownership (F2.2): which paths each function may write. A second gate,
// independent of the lane. Everything fails closed: an unknown function, an unreadable
// map and a path that is not a clean repo-relative path own nothing.

import { readFileSync } from "node:fs";
import { compileGlob, type Glob, matchGlob, normalizePath } from "./glob.ts";

export type Ownership = { version: 1; functions: ReadonlyMap<string, Glob[]> };

export type OwnershipLoad = { ok: true; ownership: Ownership } | { ok: false; reason: string };

function fail(reason: string): OwnershipLoad {
  return { ok: false, reason: `ownership invalid: ${reason}` };
}

export function parseOwnership(text: string): OwnershipLoad {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return fail("top level must be an object");
    }
    const top = data as Record<string, unknown>;
    if (top.version !== 1) return fail(`unsupported version ${JSON.stringify(top.version)}`);
    const raw = top.functions;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return fail('"functions" must be an object');
    }
    const functions = new Map<string, Glob[]>();
    for (const [name, globs] of Object.entries(raw)) {
      if (!Array.isArray(globs) || !globs.every((g) => typeof g === "string" && g !== "")) {
        return fail(`function "${name}" must map to a list of glob strings`);
      }
      functions.set(name, (globs as string[]).map(compileGlob));
    }
    return { ok: true, ownership: { version: 1, functions } };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

export function loadOwnershipFile(path: string | URL): OwnershipLoad {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return fail(`cannot read ${String(path)}: ${error instanceof Error ? error.message : error}`);
  }
  return parseOwnership(text);
}

// Does `fn` own the repo-relative `path`? The path must already be clean: a path that
// normalizePath rejects, or would rewrite (`src/./a`, `a//b`), is never owned.
export function ownsPath(load: OwnershipLoad, fn: string, path: string): boolean {
  try {
    if (!load.ok) return false;
    const globs = load.ownership.functions.get(fn);
    if (globs === undefined) return false;
    const normalized = normalizePath(path);
    if (!normalized.ok || normalized.path !== path) return false;
    return globs.some((g) => matchGlob(g, path));
  } catch {
    return false;
  }
}
