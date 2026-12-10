// The acceptance-criteria thread on a PR (F2.3). Pure: `selectSpec` reads the bot
// commits' `Zd-Spec` trailers, and `judgeThread` turns what run.ts fetched into reasons.

import { parseTrailers } from "../githooks/tracking.ts";
import { checkThread, isTestFile, type SourceFile } from "../policy/spec.ts";
import type { CommitFacts } from "./commits.ts";

const SPEC_PATH = /^docs\/specs\/([a-z0-9-]+)\.md$/;

export { isTestFile };

export type SpecSelection =
  | { kind: "none" } // nothing to check
  | { kind: "red"; reason: string }
  | { kind: "spec"; path: string; id: string };

// What run.ts read for the thread. `problems` are reasons the files could not be read in
// full (truncated tree, too many test files, a file too big); each one is red.
export type ThreadFacts = {
  specHead: string | undefined;
  specBase: string | undefined;
  testFiles: SourceFile[];
  problems: string[];
};

export function selectSpec(commits: CommitFacts[], botLogin: string): SpecSelection {
  const bot = botLogin.toLowerCase();
  const perCommit: { sha: string; values: string[] }[] = [];
  for (const c of Array.isArray(commits) ? commits : []) {
    if (typeof c.login !== "string" || c.login.toLowerCase() !== bot) continue;
    const values = parseTrailers(String(c.message).replaceAll("\r\n", "\n")).get("Zd-Spec") ?? [];
    perCommit.push({ sha: String(c.sha).slice(0, 7), values });
  }
  if (!perCommit.some((c) => c.values.some((v) => SPEC_PATH.test(v)))) return { kind: "none" };
  for (const c of perCommit) {
    if (c.values.length !== 1 || !SPEC_PATH.test(c.values[0] ?? "")) {
      return {
        kind: "red",
        reason: `commit ${c.sha}: Zd-Spec is ${c.values.length === 0 ? "missing" : "not the same docs/specs/<id>.md as the other bot commits"}`,
      };
    }
  }
  const distinct = [...new Set(perCommit.flatMap((c) => c.values))];
  if (distinct.length > 1) {
    return {
      kind: "red",
      reason: `bot commits carry different Zd-Spec values: ${distinct.join(", ")}`,
    };
  }
  const path = distinct[0] ?? "";
  return { kind: "spec", path, id: SPEC_PATH.exec(path)?.[1] ?? "" };
}

export type ThreadFindings = { red: boolean; reasons: string[] };

export function judgeThread(
  commits: CommitFacts[],
  botLogin: string,
  facts: ThreadFacts | undefined,
): ThreadFindings {
  const selected = selectSpec(commits, botLogin);
  if (selected.kind === "none") return { red: false, reasons: [] };
  if (selected.kind === "red")
    return { red: true, reasons: [`criteria thread: ${selected.reason}`] };
  if (facts === undefined) {
    return { red: true, reasons: [`criteria thread: ${selected.path} was not read`] };
  }
  if (facts.problems.length > 0) {
    return { red: true, reasons: facts.problems.map((p) => `criteria thread: ${p}`) };
  }
  const result = checkThread({
    id: selected.id,
    specHead: facts.specHead,
    specBase: facts.specBase,
    testFiles: facts.testFiles,
  });
  if (!result.ok) return { red: true, reasons: result.errors.map((e) => `criteria thread: ${e}`) };
  return {
    red: false,
    reasons: [`criteria thread: every criterion of ${selected.path} has a covering test`],
  };
}
