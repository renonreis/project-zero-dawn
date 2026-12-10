// Autonomy levels per repo and lane (`policy/levels.json`). Everything fails closed:
// a file that cannot be read, a missing repo or lane, and a value outside the legal
// range all give level 1, the lowest, which holds the PR for an approval.

import { readFileSync } from "node:fs";

export type LevelLane = "green" | "yellow";

// Legal values in the file. Yellow 3 may be written (by a promotion PR); SOBECK clears yellow
// on its own only at 3, with the review gate, and only while YELLOW_AUTO_ENABLED is on.
export const LEGAL_LEVELS: Record<LevelLane, readonly number[]> = {
  green: [1, 2],
  yellow: [1, 2, 3],
};

export type LevelsLoad =
  | { ok: true; repos: ReadonlyMap<string, Record<string, unknown>> }
  | { ok: false; reason: string };

function fail(reason: string): LevelsLoad {
  return { ok: false, reason: `levels invalid: ${reason}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseLevels(text: string): LevelsLoad {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data)) return fail("top level must be an object");
    if (data.version !== 1) return fail(`unsupported version ${JSON.stringify(data.version)}`);
    if (!isRecord(data.repos)) return fail('"repos" must be an object');
    const repos = new Map<string, Record<string, unknown>>();
    for (const [name, lanes] of Object.entries(data.repos)) {
      if (!isRecord(lanes)) return fail(`repo "${name}" must be an object`);
      const key = name.toLowerCase(); // GitHub names are case-insensitive
      if (repos.has(key)) return fail(`repo "${name}" appears twice`);
      repos.set(key, lanes);
    }
    return { ok: true, repos };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

export function loadLevelsFile(path: string | URL): LevelsLoad {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return fail(`cannot read ${String(path)}: ${error instanceof Error ? error.message : error}`);
  }
  return parseLevels(text);
}

// The level the file grants `repo` in `lane`; 1 for anything that is not a legal value.
export function fileLevel(load: LevelsLoad, repo: string, lane: LevelLane): number {
  if (!load.ok) return 1;
  const value = load.repos.get(repo.toLowerCase())?.[lane];
  return typeof value === "number" && LEGAL_LEVELS[lane].includes(value) ? value : 1;
}

// `max(1, fileLevel - demotions)`. Anything that is not a whole number, or a negative
// demotion count, gives 1: a bad input never raises a level.
export function effectiveLevel(level: number, demotions: number): number {
  if (!Number.isInteger(level) || !Number.isInteger(demotions) || demotions < 0) return 1;
  return Math.max(1, level - demotions);
}
