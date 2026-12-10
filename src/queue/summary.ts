// The morning summary (F3.4): ~/.zero-dawn/reports/morning-<date>.md, written when the night
// loop ends. The heading is PT-BR for the engineer; the rest is English. A GitHub read that
// fails is named in the summary, and never stops it from being written.

import type { NightResult } from "./night.ts";
import type { OpenPr, RebaseResult } from "./rebase.ts";
import type { QueueState } from "./state.ts";

export type InboxNote = { name: string; title: string };

export type SummaryInput = {
  repo: string;
  night: NightResult;
  mergedByActions: OpenPr[] | string; // a string is the read error
  openBotPrs: OpenPr[] | string;
  states: QueueState[] | string;
  rebases: RebaseResult[];
  inbox: InboxNote[];
};

const STOP_TEXT: Record<string, string> = {
  usage_limit: "usage limit (or a back-off in force)",
  time_cap: "time cap reached",
  run_cap: "run cap reached",
  token_cap: "output token cap reached",
  consecutive_failures: "too many failed runs in a row",
  no_ready_task: "no ready task left",
  locked: "another holder had the queue lock; nothing ran",
};

export const summaryFile = (date: string) => `morning-${date}.md`;

const prLine = (repo: string, p: OpenPr, extra = "") =>
  `- [#${p.number}](https://github.com/${repo}/pull/${p.number}) ${p.title}${extra}`.trimEnd();

function describe(repo: string, s: QueueState): string {
  const link = (n: number) => `[#${n}](https://github.com/${repo}/pull/${n})`;
  switch (s.state) {
    case "waiting":
      return `waiting on ${s.waitingOn
        .map((w) =>
          w.kind === "pr"
            ? `${link(w.number)}${w.red ? " (red: the engineer is the blocker)" : ""}`
            : w.kind === "task"
              ? `task ${w.task} (no PR yet)`
              : `entry time ${w.at}`,
        )
        .join(", ")}`;
    case "blocked":
      return `blocked: ${s.blockedBy.map(link).join(", ")} closed without a merge`;
    case "done":
      return `done${s.pr ? `, ${s.pr}` : ""}`;
    case "needs-engineer":
      return `needs the engineer: its one attempt ended in ${s.outcome}${s.pr ? `, ${s.pr}` : ""}; a new queueEntry re-queues it`;
    default:
      return "ready";
  }
}

export function renderSummary(input: SummaryInput): string {
  const { night, repo } = input;
  const date = night.startedAt.toISOString().slice(0, 10);
  const out: string[] = [`# Resumo da noite ${date}`, ""];
  out.push(`Loop: ${night.startedAt.toISOString()} to ${night.endedAt.toISOString()}.`);
  out.push(
    `Stop reason: ${night.stopReason} (${STOP_TEXT[night.stopReason] ?? night.stopReason}).`,
  );
  out.push(`Output tokens: ${night.outputTokens}.`, "");

  out.push("## Merged by github-actions since the loop started");
  if (typeof input.mergedByActions === "string")
    out.push(`Could not read: ${input.mergedByActions}`);
  else if (input.mergedByActions.length === 0) out.push("None.");
  else out.push(...input.mergedByActions.map((p) => prLine(repo, p)));

  out.push("", "## Open bot PRs waiting on the engineer");
  const needsRebase = new Set(
    input.rebases.filter((r) => r.result === "needs-engineer-rebase").map((r) => r.pr),
  );
  if (typeof input.openBotPrs === "string") out.push(`Could not read: ${input.openBotPrs}`);
  else if (input.openBotPrs.length === 0) out.push("None.");
  else
    out.push(
      ...input.openBotPrs.map((p) =>
        prLine(repo, p, needsRebase.has(p.number) ? " (needs-engineer-rebase)" : ""),
      ),
    );

  out.push("", "## Queue");
  if (typeof input.states === "string") out.push(`Could not read: ${input.states}`);
  else if (input.states.length === 0) out.push("Nothing is queued.");
  else out.push(...input.states.map((s) => `- ${s.task}: ${describe(repo, s)}`));
  const rebased = input.rebases.filter((r) => r.result === "rebased");
  if (rebased.length > 0)
    out.push("", `Rebased onto main by the queue: ${rebased.map((r) => `#${r.pr}`).join(", ")}.`);

  out.push("", "## New MINERVA inbox notes");
  if (input.inbox.length === 0) out.push("None.");
  else out.push(...input.inbox.map((n) => `- ${n.name}: ${n.title}`));

  out.push("", "## Runs");
  if (night.runs.length === 0) out.push("No run started.");
  else
    out.push(
      ...night.runs.map((r) => `- ${r.task}: ${r.outcome}, ${r.outputTokens} output tokens`),
    );
  out.push("");
  return out.join("\n");
}
