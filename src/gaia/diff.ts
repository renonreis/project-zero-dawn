// Turns git's diff output into the lane library's DiffEntry list.

import type { DiffEntry } from "../policy/lane.ts";

// `git diff --cached --name-status -M -z`: NUL-separated status, path(s).
export function parseNameStatus(raw: string): DiffEntry[] {
  const parts = raw.split("\0").filter((p) => p !== "");
  const entries: DiffEntry[] = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) {
      const previousPath = parts[i++] ?? "";
      const path = parts[i++] ?? "";
      entries.push({ path, previousPath, status: "renamed" });
    } else {
      const path = parts[i++] ?? "";
      const s = status === "A" ? "added" : status === "D" ? "removed" : "modified";
      entries.push({ path, status: s });
    }
  }
  return entries;
}

// `git diff --cached -U0 --no-color`: the added lines of each file.
export function addedLinesByFile(patch: string): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  let current: string | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      current = line.startsWith("+++ b/") ? line.slice(6) : undefined;
      if (current !== undefined && !byFile.has(current)) byFile.set(current, []);
    } else if (line.startsWith("+") && current !== undefined) {
      byFile.get(current)?.push(line.slice(1));
    }
  }
  return byFile;
}

export function withAddedLines(entries: DiffEntry[], added: Map<string, string[]>): DiffEntry[] {
  return entries.map((e) =>
    e.status === "removed" ? e : { ...e, addedLines: added.get(e.path) ?? [] },
  );
}
