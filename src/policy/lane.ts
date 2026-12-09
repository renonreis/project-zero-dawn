import { matchGlob, normalizePath } from "./glob.ts";
import { LANES_BY_RISK, type Lane, type Policy, type PolicyLoad } from "./policy.ts";

export type LaneResult = { lane: Lane; reason: string };

export type DiffEntry = {
  path: string;
  previousPath?: string;
  status: "added" | "modified" | "removed" | "renamed";
  addedLines?: string[];
};

const STATUSES = ["added", "modified", "removed", "renamed"];

function red(reason: string): LaneResult {
  return { lane: "red", reason };
}

function laneOfPolicyFile(policy: Policy, path: string, addedLines: string[]): LaneResult {
  const normalized = normalizePath(path);
  if (!normalized.ok) return red(normalized.reason);

  // Highest lane first, so the first hit is the answer.
  for (const lane of LANES_BY_RISK) {
    const rules = policy.lanes[lane];
    const glob = rules.paths.find((g) => matchGlob(g, normalized.path));
    if (glob) return { lane, reason: `${path} matches ${lane} path glob "${glob.source}"` };
    // The reason names the pattern only, never the line, so a secret is not echoed.
    const pattern = rules.content.find((p) => addedLines.some((line) => p.regex.test(line)));
    if (pattern)
      return {
        lane,
        reason: `${path} has an added line matching ${lane} content pattern "${pattern.source}"`,
      };
  }
  return { lane: "green", reason: `${path} matches no rule (unmatched counts as green)` };
}

// Lane of one file: its path, plus the lines it adds.
export function laneOfFile(load: PolicyLoad, path: string, addedLines: string[] = []): LaneResult {
  try {
    if (!load.ok) return red(load.reason);
    return laneOfPolicyFile(load.policy, path, addedLines);
  } catch (error) {
    return red(`lane error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isDiffEntry(value: unknown): value is DiffEntry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.path === "string" &&
    typeof e.status === "string" &&
    STATUSES.includes(e.status) &&
    (e.previousPath === undefined || typeof e.previousPath === "string") &&
    (e.addedLines === undefined ||
      (Array.isArray(e.addedLines) && e.addedLines.every((l) => typeof l === "string")))
  );
}

// Lane of a diff: the highest lane among its files.
// A removed file counts its path only. A rename counts both paths.
export function laneOfDiff(load: PolicyLoad, entries: DiffEntry[]): LaneResult {
  try {
    if (!load.ok) return red(load.reason);
    if (!Array.isArray(entries)) return red("diff must be a list of entries");

    let best: LaneResult | undefined;
    for (const entry of entries) {
      if (!isDiffEntry(entry)) return red("malformed diff entry");
      if (entry.status === "renamed" && entry.previousPath === undefined) {
        return red(`rename of ${entry.path} has no previous path`);
      }
      const results: LaneResult[] = [];
      const lines = entry.status === "removed" ? [] : (entry.addedLines ?? []);
      results.push(laneOfPolicyFile(load.policy, entry.path, lines));
      if (entry.previousPath !== undefined) {
        results.push(laneOfPolicyFile(load.policy, entry.previousPath, []));
      }
      for (const result of results) {
        if (best === undefined || rank(result.lane) > rank(best.lane)) {
          best = result;
        }
      }
    }
    return best ?? { lane: "green", reason: "no files in the diff" };
  } catch (error) {
    return red(`lane error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function rank(lane: Lane): number {
  return LANES_BY_RISK.length - LANES_BY_RISK.indexOf(lane);
}
