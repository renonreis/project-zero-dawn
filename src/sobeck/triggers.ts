// Dependency and public API detection (F4.3). A PR that adds a dependency, changes where
// one comes from, touches overrides or install scripts, adds a package entry point, or
// adds a public export is raised to at least yellow. Pure: run.ts reads the manifests
// (only when `manifestTargets` finds some) and passes the text in. Anything that cannot be
// read or parsed raises, never lowers. A trigger never lowers a lane.

import { type Glob, matchGlob, normalizePath } from "../policy/glob.ts";
import type { PolicyLoad } from "../policy/policy.ts";
import { MAX_FILES } from "./config.ts";
import type { GhFile } from "./files.ts";

export type Finding = { path: string; reason: string };

// A manifest the PR adds, changes or renames. `basePath` is where it lived at the base.
export type ManifestTarget = {
  path: string;
  added: boolean;
  basePath?: string; // undefined for an added file, or when it cannot be known (see `problem`)
  problem?: string;
};

// The text of one manifest at one ref: a string, `undefined` when the file is absent
// there, or `null` when it exists but could not be read.
export type ManifestText = string | undefined | null;
export type ManifestRead = { base: ManifestText; head: ManifestText };
export type ManifestReads = Record<string, ManifestRead>;

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare"] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asObj = (v: unknown): Obj => (isObj(v) ? v : {});

function matches(globs: readonly Glob[], path: unknown): boolean | "bad" {
  if (typeof path !== "string") return "bad";
  const normalized = normalizePath(path);
  if (!normalized.ok) return "bad";
  return globs.some((g) => matchGlob(g, normalized.path));
}

const hasName = (f: GhFile): boolean =>
  typeof f === "object" && f !== null && typeof f.filename === "string";

// The changed manifests to read. Never reads when no file matches a glob.
export function manifestTargets(policy: PolicyLoad, files: readonly GhFile[]): ManifestTarget[] {
  if (!policy.ok || !Array.isArray(files)) return [];
  const globs = policy.policy.yellowTriggers.dependencyManifests;
  const targets: ManifestTarget[] = [];
  for (const file of files) {
    if (!hasName(file) || file.status === "removed") continue;
    if (matches(globs, file.filename) !== true) continue;
    if (file.status === "added") {
      targets.push({ path: file.filename, added: true });
    } else if (file.status === "renamed" || file.status === "copied") {
      const previous = file.previous_filename;
      if (typeof previous === "string" && previous !== "") {
        targets.push({ path: file.filename, added: false, basePath: previous });
      } else {
        targets.push({
          path: file.filename,
          added: false,
          problem: `${file.status} without previous filename`,
        });
      }
    } else {
      targets.push({ path: file.filename, added: false, basePath: file.filename });
    }
  }
  return targets;
}

// ---- dependency comparison ----

export type SourceKind =
  | "registry"
  | "npm-alias"
  | "git"
  | "file"
  | "link"
  | "workspace"
  | "url"
  | "invalid";

export function sourceKind(value: unknown): SourceKind {
  if (typeof value !== "string") return "invalid";
  const v = value.trim();
  if (v.startsWith("npm:")) return "npm-alias";
  if (v.startsWith("workspace:")) return "workspace";
  if (v.startsWith("link:")) return "link";
  if (v.startsWith("file:") || /^(\.{1,2}\/|\/|~\/)/.test(v)) return "file";
  if (/^(git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:|gist:)/.test(v)) return "git";
  if (/^https?:/.test(v)) return "url";
  if (/^[\w.-]+\/[\w.-]+(#.*)?$/.test(v)) return "git"; // user/repo
  return "registry";
}

// A stable text of any JSON value, with object keys sorted, for deep comparison.
function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (isObj(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

// Top-level keys of `exports` (an object) or `bin` (a string stands for one entry).
function entryKeys(field: "exports" | "bin", value: unknown): Set<string> {
  if (isObj(value)) return new Set(Object.keys(value));
  if (field === "bin" && typeof value === "string") return new Set(["(package name)"]);
  return new Set();
}

export function dependencyReasons(base: Obj, head: Obj): string[] {
  const out: string[] = [];
  for (const section of DEPENDENCY_SECTIONS) {
    const h = head[section];
    if (h === undefined) continue;
    if (!isObj(h)) {
      out.push(`${section} is not an object`);
      continue;
    }
    const b = asObj(base[section]);
    for (const [name, value] of Object.entries(h)) {
      if (!Object.hasOwn(b, name)) out.push(`new ${section} entry "${name}"`);
      else if (sourceKind(b[name]) !== sourceKind(value)) {
        out.push(
          `${section} "${name}" changed source kind (${sourceKind(b[name])} to ${sourceKind(value)})`,
        );
      }
    }
  }
  const pnpm = (m: Obj) => asObj(m.pnpm).overrides;
  for (const [label, get] of [
    ["overrides", (m: Obj) => m.overrides],
    ["resolutions", (m: Obj) => m.resolutions],
    ["pnpm.overrides", pnpm],
  ] as const) {
    if (canon(get(base)) !== canon(get(head))) out.push(`${label} changed`);
  }
  const bs = asObj(base.scripts);
  const hs = head.scripts;
  if (hs !== undefined && !isObj(hs)) out.push("scripts is not an object");
  for (const name of INSTALL_SCRIPTS) {
    const value = asObj(hs)[name];
    if (value !== undefined && canon(value) !== canon(bs[name])) {
      out.push(`install script "${name}" ${bs[name] === undefined ? "added" : "changed"}`);
    }
  }
  for (const field of ["exports", "bin"] as const) {
    const before = entryKeys(field, base[field]);
    for (const key of entryKeys(field, head[field])) {
      if (!before.has(key)) out.push(`new ${field} entry "${key}"`);
    }
  }
  return out;
}

function parseManifest(text: string): Obj | undefined {
  try {
    const data: unknown = JSON.parse(text);
    return isObj(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function manifestFindings(target: ManifestTarget, read: ManifestRead | undefined): Finding[] {
  const { path } = target;
  const fail = (reason: string): Finding[] => [{ path, reason: `${reason}; failing closed` }];
  if (target.problem !== undefined) return fail(target.problem);
  if (read === undefined) return fail("the manifest was not read");
  if (typeof read.head !== "string") return fail("the manifest cannot be read at the head");
  const head = parseManifest(read.head);
  if (head === undefined) return fail("the manifest at the head is not a JSON object");
  let base: Obj = {};
  if (!target.added) {
    if (typeof read.base !== "string") return fail("the manifest cannot be read at the base");
    const parsed = parseManifest(read.base);
    if (parsed === undefined) return fail("the manifest at the base is not a JSON object");
    base = parsed;
  }
  return dependencyReasons(base, head).map((reason) => ({ path, reason }));
}

// ---- public API ----

const removedLinesOfPatch = (patch: string): string[] =>
  patch
    .split("\n")
    .filter((l) => l.startsWith("-"))
    .map((l) => l.slice(1).replace(/\r$/, ""));

function linesOfPatch(patch: string, prefix: "+" | " "): string[] {
  return patch
    .split("\n")
    .filter((l) => l.startsWith(prefix))
    .map((l) => l.slice(1).replace(/\r$/, ""));
}

const isExport = (line: string): boolean => line.trim().startsWith("export");

function publicApiFindings(file: GhFile, globs: readonly Glob[]): Finding[] {
  const path = file.filename;
  const patch = typeof file.patch === "string" && file.patch !== "" ? file.patch : undefined;
  if (patch === undefined) {
    return [{ path, reason: "public API file has no patch; failing closed" }];
  }
  const added = linesOfPatch(patch, "+");
  const movedIn =
    (file.status === "renamed" || file.status === "copied") &&
    matches(globs, file.previous_filename) !== true;
  if (movedIn) {
    // Fully added: anything exported in the patch counts, and no added lines at all
    // cannot be judged.
    const exported = [...added, ...linesOfPatch(patch, " ")].some(isExport);
    if (exported || added.length === 0) {
      return [
        {
          path,
          reason: exported
            ? "file moved into the public API with exports"
            : "file moved into the public API and its exports cannot be seen; failing closed",
        },
      ];
    }
    return [];
  }
  const removed = new Set(removedLinesOfPatch(patch).map((l) => l.trim()));
  const fresh = added.filter((l) => isExport(l) && !removed.has(l.trim()));
  if (fresh.length === 0) return [];
  return [{ path, reason: `new export: ${fresh[0]?.trim().slice(0, 80)}` }];
}

// ---- the whole check ----

// Every reason the PR must be at least yellow. Empty means no trigger fired.
export function checkTriggers(
  policy: PolicyLoad,
  files: readonly GhFile[],
  changedFiles: number,
  manifests: ManifestReads | undefined,
): Finding[] {
  if (!policy.ok) return []; // the policy's own reason already makes the PR red
  const { dependencyManifests, publicApi } = policy.policy.yellowTriggers;
  if (dependencyManifests.length === 0 && publicApi.length === 0) return [];
  if (!Array.isArray(files))
    return [{ path: "(files)", reason: "file list is not a list; failing closed" }];
  const out: Finding[] = [];
  if (files.length >= MAX_FILES || files.length !== changedFiles) {
    out.push({
      path: "(files)",
      reason: `file list is not whole (${files.length} collected, ${changedFiles} changed); failing closed`,
    });
  }
  for (const target of manifestTargets(policy, files)) {
    out.push(...manifestFindings(target, manifests?.[target.path]));
  }
  for (const file of files) {
    if (!hasName(file) || file.status === "removed") continue;
    const hit = matches(publicApi, file.filename);
    if (hit === "bad") {
      out.push({ path: String(file?.filename), reason: "path cannot be matched; failing closed" });
    } else if (hit) out.push(...publicApiFindings(file, publicApi));
  }
  return out;
}
