// Tracking conventions (F1.6): the Zd-* commit trailers and the agent branch names.
// Pure functions; the git hook entry points in githooks/ call them.

import { BOT_LOGIN, BRANCH_PATTERN, FUNCTIONS } from "../sobeck/config.ts";

export const LANES = ["green", "yellow", "red"] as const;

// Each trailer, the environment variable GAIA sets for it, and what a value must look like.
export const TRAILERS = [
  { key: "Zd-Function", env: "ZD_FUNCTION", valid: (v: string) => isOneOf(v, FUNCTIONS) },
  { key: "Zd-Run", env: "ZD_RUN_ID", valid: (v: string) => /^[\w.:-]{1,100}$/.test(v) },
  { key: "Zd-Spec", env: "ZD_SPEC", valid: (v: string) => /^\S{1,200}$/.test(v) },
  { key: "Zd-Lane", env: "ZD_TASK_LANE", valid: (v: string) => isOneOf(v, LANES) },
  { key: "Zd-Model", env: "ZD_MODEL", valid: (v: string) => /^claude-[a-z0-9.-]+$/.test(v) },
] as const;

function isOneOf(value: string, list: readonly string[]): boolean {
  return list.includes(value);
}

const TRAILER_LINE = /^([A-Za-z][\w-]*):\s*(.*)$/;

// Splits a commit message into body and its final trailer block (git's rule: the last
// paragraph, when every line in it is `Key: value`).
function splitTrailers(message: string): { body: string; trailers: string[] } {
  const lines = message
    .split("\n")
    .filter((l) => !l.startsWith("#"))
    .join("\n")
    .replace(/\s+$/, "")
    .split("\n");
  let start = lines.length;
  while (start > 0 && TRAILER_LINE.test(lines[start - 1] ?? "")) start--;
  const isBlock = start < lines.length && start > 0 && (lines[start - 1] ?? "").trim() === "";
  if (!isBlock) return { body: lines.join("\n"), trailers: [] };
  return { body: lines.slice(0, start - 1).join("\n"), trailers: lines.slice(start) };
}

// The values of every trailer in the message's final trailer block, by key. The commit-msg
// hook and SOBECK both read trailers through this one rule.
export function parseTrailers(message: string): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const line of splitTrailers(message).trailers) {
    const match = TRAILER_LINE.exec(line);
    if (match?.[1])
      values.set(match[1], [...(values.get(match[1]) ?? []), (match[2] ?? "").trim()]);
  }
  return values;
}

export type TrailerResult = { ok: true; message: string } | { ok: false; errors: string[] };

// Adds any missing Zd-* trailer from the environment, then checks that all five are
// present exactly once and well formed.
export function ensureTrailers(
  message: string,
  env: Record<string, string | undefined>,
): TrailerResult {
  const { body, trailers } = splitTrailers(message);
  if (body.trim() === "") return { ok: false, errors: ["empty commit message"] };
  const values = parseTrailers(message);
  const added: string[] = [];
  const errors: string[] = [];
  for (const t of TRAILERS) {
    const present = values.get(t.key) ?? [];
    if (present.length === 0) {
      const fromEnv = env[t.env]?.trim();
      if (fromEnv) {
        added.push(`${t.key}: ${fromEnv}`);
        present.push(fromEnv);
      } else {
        errors.push(`missing ${t.key} (add the trailer or set ${t.env})`);
        continue;
      }
    }
    if (present.length > 1) errors.push(`${t.key} appears ${present.length} times`);
    for (const value of present) {
      if (!t.valid(value)) errors.push(`invalid ${t.key}: "${value}"`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, message: `${body}\n\n${[...trailers, ...added].join("\n")}\n` };
}

// pre-push: when the bot pushes, every ref it updates must be an agent branch. The bot
// never pushes to main or tags. `lines` are git's pre-push stdin lines:
// `<local ref> <local sha> <remote ref> <remote sha>`.
export function checkPush(lines: string[], env: Record<string, string | undefined>): string[] {
  if (env.GIT_AUTHOR_NAME !== BOT_LOGIN) return [];
  const errors: string[] = [];
  for (const line of lines) {
    const remoteRef = line.trim().split(/\s+/)[2];
    if (remoteRef === undefined) continue;
    const branch = remoteRef.startsWith("refs/heads/") ? remoteRef.slice(11) : undefined;
    if (branch === undefined || !BRANCH_PATTERN.test(branch)) {
      errors.push(`the bot may only push zd/<function>/<slug> branches, not ${remoteRef}`);
    }
  }
  return errors;
}
