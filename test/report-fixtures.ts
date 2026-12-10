import type { PrFact } from "../src/report/facts.ts";
import { BOT_LOGIN } from "../src/sobeck/config.ts";

export const NOW = new Date("2026-12-10T12:00:00Z");
export const REPO = "renonreis/project-zero-dawn";
export const DAY = 86_400_000;
export const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();

export const botMessage = (fn = "hephaestus") =>
  `${fn}(x): stage\n\nZd-Function: ${fn}\nZd-Run: r-1\nZd-Spec: s.md\nZd-Lane: green\nZd-Model: claude-sonnet-5-5\n`;

export function agentPr(number: number, over: Partial<PrFact> = {}): PrFact {
  return {
    repo: REPO,
    number,
    author: BOT_LOGIN,
    mergedAt: daysAgo(20),
    additions: 10,
    deletions: 2,
    lane: "green",
    commits: [{ login: BOT_LOGIN, message: botMessage() }],
    ...over,
  };
}

export const finalRecord = (over: Record<string, unknown> = {}) => ({
  phase: "final",
  task: "t",
  lane: "green",
  startedAt: daysAgo(2),
  outcome: "pr_opened",
  retries: 0,
  tokens: { output: 100 },
  pr: `https://github.com/${REPO}/pull/1`,
  ...over,
});
