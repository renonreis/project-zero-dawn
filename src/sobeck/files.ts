import type { DiffEntry } from "../policy/lane.ts";

// One entry of `GET /pulls/{n}/files`.
export type GhFile = {
  filename: string;
  status: string;
  patch?: string;
  previous_filename?: string;
};

// Every line a patch adds. A patch has no file header, so any line that starts with
// `+` is an added line, even one that starts with `+++`. Taking all of them can only
// make the verdict stricter.
export function addedLinesOfPatch(patch: string): string[] {
  const lines: string[] = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("+")) lines.push(line.slice(1).replace(/\r$/, ""));
  }
  return lines;
}

export type MappedFile = { path: string; entry?: DiffEntry; forcedRed?: string };

// Maps a GitHub file to a diff entry, or says why the file must count as red.
export function mapFile(file: GhFile): MappedFile {
  if (typeof file !== "object" || file === null || typeof file.filename !== "string") {
    return { path: "(unknown)", forcedRed: "malformed file entry" };
  }
  const path = file.filename;
  const hasPatch = typeof file.patch === "string" && file.patch !== "";
  switch (file.status) {
    case "removed":
      return { path, entry: { path, status: "removed" } };
    case "added":
    case "modified":
      if (!hasPatch) return { path, forcedRed: `${path}: no patch` };
      return {
        path,
        entry: { path, status: file.status, addedLines: addedLinesOfPatch(file.patch as string) },
      };
    case "renamed":
    case "copied":
      if (typeof file.previous_filename !== "string" || file.previous_filename === "") {
        return { path, forcedRed: `${path}: ${file.status} without previous filename` };
      }
      if (!hasPatch) return { path, forcedRed: `${path}: no patch` };
      return {
        path,
        entry: {
          path,
          previousPath: file.previous_filename,
          status: "renamed",
          addedLines: addedLinesOfPatch(file.patch as string),
        },
      };
    default:
      // `changed` (mode change), `unchanged` and anything unknown.
      return { path, forcedRed: `${path}: no patch (status "${String(file.status)}")` };
  }
}
