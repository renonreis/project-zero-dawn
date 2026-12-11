// The acceptance-criteria thread (F2.3): a spec lists criteria with stable ids, and every
// id must be named in the title of a real test. The must-never-happen rules of slice 4.5
// (`MN-<id>-<n>`) go through the same thread, with the same rules. Pure functions; GAIA runs them after the
// test stage and SOBECK runs them on the PR. The files are only read as text, never run.

import { compileGlob } from "./glob.ts";

export type Criterion = { id: string; n: number; text: string };
export type ParsedSpec = { criteria: Criterion[]; ids: string[]; errors: string[] };

const ID_SHAPE = /^[a-z0-9-]+$/;
const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Reads the criteria for `id`, taken literally (so a dash in it is no ambiguity). A line
// is a criterion only in the exact form `- **AC-<id>-<n>**: <text>`, with n a positive
// integer without a leading zero. Any other list line that starts `- **AC-<id>-` is an
// error, so a typo never hides a criterion. Fenced code blocks are skipped. A line for
// another spec's id is not this spec's business.
export function parseSpec(id: string, text: string): ParsedSpec {
  return parseIds("AC", "criterion", id, text);
}

// The must-never-happen rules of the spec, in the form `- **MN-<id>-<n>**: <text>`. The
// same parser as the criteria: `criteria` holds the rules.
export function parseRules(id: string, text: string): ParsedSpec {
  return parseIds("MN", "rule", id, text);
}

function parseIds(prefix: "AC" | "MN", noun: string, id: string, text: string): ParsedSpec {
  const out: ParsedSpec = { criteria: [], ids: [], errors: [] };
  if (!ID_SHAPE.test(id)) {
    out.errors.push(`spec id "${id}" is not a valid id`);
    return out;
  }
  const exact = new RegExp(`^- \\*\\*${prefix}-${escapeRegex(id)}-([1-9][0-9]*)\\*\\*: (\\S.*)$`);
  const carries = new RegExp(`^\\s*[-*+]\\s+\\*\\*${prefix}-${escapeRegex(id)}-`);
  const seen = new Set<string>();
  let fence: string | undefined;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker.charAt(0);
      else if (marker.charAt(0) === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined || !carries.test(line)) continue;
    const match = exact.exec(line.trimEnd());
    if (!match) {
      out.errors.push(
        `line ${i + 1}: malformed ${noun}; write "- **${prefix}-${id}-<n>**: <text>" with n a positive integer`,
      );
      continue;
    }
    const critId = `${prefix}-${id}-${match[1]}`;
    if (seen.has(critId)) {
      out.errors.push(`line ${i + 1}: duplicate ${noun} ${critId}`);
      continue;
    }
    seen.add(critId);
    out.criteria.push({ id: critId, n: Number(match[1]), text: (match[2] ?? "").trim() });
    out.ids.push(critId);
  }
  return out;
}

const TEST_FILE = compileGlob("test/**/*.test.ts");
export const isTestFile = (path: string): boolean => TEST_FILE.regex.test(path);

export type SourceFile = { path: string; text: string };

const CALLEES = new Set(["test", "it", "describe"]);
const OPTION_BLOCKERS = /\b(skip|todo|only)\b/;
const HOLE = "\u0000"; // stands for a `${...}` hole in a template title
const IDENT_START = /[A-Za-z_$]/;
const IDENT_CHAR = /[A-Za-z0-9_$]/;
// After one of these a `/` starts a regular expression, not a division.
const REGEX_AFTER = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+"]);

// A small scanner, not a parser. It walks the source skipping comments, strings, templates
// and regex literals, and it recognises `test(` / `it(` / `describe(` followed by a string
// literal. It collects that literal as a title. Limits: it knows no JSX or type syntax;
// a regex literal after an unusual token may be misread as a division; only the first
// literal of the title counts (`"a" + "b"` names `a`); a template title with `${...}`
// keeps its fixed text and the hole counts as a digit. A call is dropped when it is
// `.skip`, `.todo`, `.only` or any other member (`test.each`), or when an options object
// that follows the title mentions skip, todo or only. Every doubt is resolved toward
// "not covered".
class Scanner {
  src: string;
  titles: string[] = [];
  constructor(src: string) {
    this.src = src;
  }

  // Scans code from `i` to the end, or to the `}` that closes a `${` or an options object.
  // Returns the index just after it.
  scan(start: number, untilBrace: boolean): number {
    const src = this.src;
    let i = start;
    let depth = 0;
    let prev = ""; // last significant character
    while (i < src.length) {
      const c = src.charAt(i);
      const next = src.charAt(i + 1);
      if (c === "/" && next === "/") {
        while (i < src.length && src.charAt(i) !== "\n") i++;
      } else if (c === "/" && next === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end < 0 ? src.length : end + 2;
      } else if (c === '"' || c === "'") {
        i = this.readQuoted(i).end;
        prev = '"';
      } else if (c === "`") {
        i = this.readTemplate(i).end;
        prev = '"';
      } else if (c === "/" && REGEX_AFTER.has(prev)) {
        i = this.skipRegex(i);
        prev = '"';
      } else if (IDENT_START.test(c) && !IDENT_CHAR.test(src.charAt(i - 1)) && prev !== ".") {
        const word = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i, i + 64))?.[0] ?? c;
        i = CALLEES.has(word) ? this.call(i + word.length) : i + word.length;
        prev = "a";
      } else {
        if (c === "{") depth++;
        else if (c === "}") {
          if (untilBrace && depth === 0) return i + 1;
          depth--;
        }
        if (!/\s/.test(c)) prev = c;
        i++;
      }
    }
    return i;
  }

  // `i` is just after `test` / `it` / `describe`.
  call(from: number): number {
    const src = this.src;
    const skipWs = (j: number) => {
      while (j < src.length && /\s/.test(src.charAt(j))) j++;
      return j;
    };
    let i = skipWs(from);
    if (src.charAt(i) !== "(") return from; // `.skip(`, a member, or no call
    i = skipWs(i + 1);
    const q = src.charAt(i);
    if (q !== '"' && q !== "'" && q !== "`") return from;
    const lit = q === "`" ? this.readTemplate(i) : this.readQuoted(i);
    i = skipWs(lit.end);
    let blocked = false;
    if (src.charAt(i) === ",") {
      const j = skipWs(i + 1);
      if (src.charAt(j) === "{") {
        const end = this.scan(j + 1, true);
        blocked = OPTION_BLOCKERS.test(src.slice(j, end));
        i = end;
      }
    }
    if (!blocked) this.titles.push(lit.text);
    return Math.max(i, lit.end);
  }

  readQuoted(i: number): { text: string; end: number } {
    const src = this.src;
    const quote = src.charAt(i);
    let text = "";
    i++;
    while (i < src.length && src.charAt(i) !== quote && src.charAt(i) !== "\n") {
      if (src.charAt(i) === "\\") {
        text += src.charAt(i + 1);
        i += 2;
      } else text += src.charAt(i++);
    }
    return { text, end: i + 1 };
  }

  readTemplate(i: number): { text: string; end: number } {
    const src = this.src;
    let text = "";
    i++;
    while (i < src.length && src.charAt(i) !== "`") {
      if (src.charAt(i) === "\\") {
        text += src.charAt(i + 1);
        i += 2;
      } else if (src.charAt(i) === "$" && src.charAt(i + 1) === "{") {
        i = this.scan(i + 2, true);
        text += HOLE;
      } else text += src.charAt(i++);
    }
    return { text, end: i + 1 };
  }

  skipRegex(i: number): number {
    const src = this.src;
    let inClass = false;
    i++;
    while (i < src.length && src.charAt(i) !== "\n") {
      const c = src.charAt(i);
      if (c === "\\") i++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) return i + 1;
      i++;
    }
    return i;
  }
}

export function titlesOf(source: string): string[] {
  const scanner = new Scanner(source);
  scanner.scan(0, false);
  return scanner.titles;
}

// The criterion ids of spec `id` that some test title names. The id must not follow a
// word character, and must not be followed by another digit (`AC-x-1` is not `AC-x-12`).
export function coveredIds(
  id: string,
  files: SourceFile[],
  prefix: "AC" | "MN" = "AC",
): Set<string> {
  const found = new Set<string>();
  if (!ID_SHAPE.test(id)) return found;
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_])${prefix}-${escapeRegex(id)}-([1-9][0-9]*)(?![0-9${HOLE}])`,
    "g",
  );
  for (const file of files) {
    if (!isTestFile(file.path)) continue;
    for (const title of titlesOf(file.text)) {
      for (const m of title.matchAll(pattern)) found.add(`${prefix}-${id}-${m[1]}`);
    }
  }
  return found;
}

export type ThreadInput = {
  id: string;
  specHead: string | undefined; // undefined: the spec file is missing
  specBase: string | undefined; // undefined: the spec is new
  testFiles: SourceFile[];
};
export type ThreadResult = { ok: boolean; missing: string[]; removed: string[]; errors: string[] };

const norm = (text: string): string => text.replace(/\s+/g, " ").trim();
const list = (ids: string[], max = 30): string =>
  ids.length > max
    ? `${ids.slice(0, max).join(", ")} and ${ids.length - max} more`
    : ids.join(", ");

export function checkThread(input: ThreadInput): ThreadResult {
  const out: ThreadResult = { ok: false, missing: [], removed: [], errors: [] };
  if (input.specHead === undefined) {
    out.errors.push(`docs/specs/${input.id}.md does not exist`);
    return out;
  }
  const head = parseSpec(input.id, input.specHead);
  const rules = parseRules(input.id, input.specHead);
  out.errors.push(...head.errors.map((e) => `spec: ${e}`));
  out.errors.push(...rules.errors.map((e) => `spec: ${e}`));
  if (head.criteria.length === 0) {
    out.errors.push(`docs/specs/${input.id}.md has no acceptance criteria`);
  }
  if (input.specBase !== undefined) {
    // Ids are stable for criteria and for must-never-happen rules alike.
    for (const [parse, word] of [
      [parseSpec, "criterion"],
      [parseRules, "rule"],
    ] as const) {
      const now = new Map(parse(input.id, input.specHead).criteria.map((c) => [c.id, c.text]));
      for (const c of parse(input.id, input.specBase).criteria) {
        const text = now.get(c.id);
        if (text === undefined) {
          out.removed.push(c.id);
          out.errors.push(`${c.id} was removed or renumbered; ${word} ids are stable`);
        } else if (norm(text) !== norm(c.text)) {
          out.removed.push(c.id);
          out.errors.push(`${c.id} now carries a different text; ${word} ids are stable`);
        }
      }
    }
  }
  const covered = coveredIds(input.id, input.testFiles);
  out.missing = head.ids.filter((id) => !covered.has(id));
  if (out.missing.length > 0) {
    out.errors.push(
      `criteria with no covering test: ${list(out.missing)}. Name each id in the title of a test(), it() or describe() call in a test/**/*.test.ts file, without skip, todo or only.`,
    );
  }
  const coveredRules = coveredIds(input.id, input.testFiles, "MN");
  const missingRules = rules.ids.filter((id) => !coveredRules.has(id));
  out.missing.push(...missingRules);
  if (missingRules.length > 0) {
    out.errors.push(
      `must-never-happen rules with no covering test: ${list(missingRules)}. Name each id in the title of a test(), it() or describe() call in a test/**/*.test.ts file, without skip, todo or only.`,
    );
  }
  out.ok = out.errors.length === 0;
  return out;
}
