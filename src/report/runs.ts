import { readFileSync } from "node:fs";

export interface RunSummary {
  byOutcome: Record<string, number>;
  outputTokens: number;
  byFunction: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bump(map: Record<string, number>, key: string): void {
  const count = (Object.hasOwn(map, key) ? (map[key] ?? 0) : 0) + 1;
  Object.defineProperty(map, key, {
    value: count,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function summarize(lines: string[]): RunSummary {
  const summary: RunSummary = { byOutcome: {}, outputTokens: 0, byFunction: {} };
  for (const line of lines) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record) || record.phase !== "final") continue;
    if (typeof record.outcome === "string") bump(summary.byOutcome, record.outcome);
    if (isRecord(record.tokens)) {
      const output = record.tokens.output;
      if (typeof output === "number" && Number.isFinite(output)) summary.outputTokens += output;
    }
    if (typeof record.function === "string") bump(summary.byFunction, record.function);
  }
  return summary;
}

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) {
    console.error("usage: node src/report/runs.ts <runs.jsonl>");
    process.exitCode = 1;
  } else {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    console.log(JSON.stringify(summarize(lines)));
  }
}
