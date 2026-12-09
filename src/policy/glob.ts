// A small glob matcher. Supports `*`, `**` and `?`. Matching is case-insensitive
// and `*` and `**` match names that start with a dot. The whole path must match.

export type Glob = { source: string; regex: RegExp };

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/;

export function compileGlob(source: string): Glob {
  let out = "";
  for (let i = 0; i < source.length; i++) {
    const c = source.charAt(i);
    if (c === "*" && source.charAt(i + 1) === "*") {
      if (source.charAt(i + 2) === "/") {
        out += "(?:.*/)?"; // `**/` is zero or more directories
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (REGEX_SPECIAL.test(c)) {
      out += `\\${c}`;
    } else {
      out += c;
    }
  }
  return { source, regex: new RegExp(`^${out}$`, "is") };
}

export function matchGlob(glob: Glob, normalizedPath: string): boolean {
  return glob.regex.test(normalizedPath);
}

export type NormalizedPath = { ok: true; path: string } | { ok: false; reason: string };

// Unify separators, drop `.` and empty segments, and reject paths that could point
// outside the repo: absolute paths, drive letters and `..` segments.
export function normalizePath(input: string): NormalizedPath {
  const unified = input.replaceAll("\\", "/");
  if (unified.startsWith("/") || /^[a-z]:/i.test(unified)) {
    return { ok: false, reason: `absolute path "${input}"` };
  }
  const segments = unified.split("/");
  if (segments.includes("..")) {
    return { ok: false, reason: `path "${input}" has a ".." segment` };
  }
  // Drop `.` and empty segments, so `src/./hooks//x` is judged as `src/hooks/x`.
  const path = segments.filter((s) => s !== "" && s !== ".").join("/");
  if (path === "") return { ok: false, reason: "empty path" };
  return { ok: true, path };
}
