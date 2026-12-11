import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSummary, summaryFile } from "../../src/queue/summary.ts";
import { BOT_LOGIN } from "../../src/sobeck/config.ts";
import { REPO } from "./fixtures.ts";

const pr = (number: number, title: string) => ({
  number,
  headRef: "zd/hephaestus/x",
  headSha: "s",
  headRepo: REPO,
  base: "main",
  author: BOT_LOGIN,
  title,
  url: "",
});
const night = {
  startedAt: new Date("2026-12-11T01:00:00Z"),
  endedAt: new Date("2026-12-11T03:10:00Z"),
  stopReason: "token_cap" as const,
  runs: [
    { task: "a", outcome: "pr_opened", outputTokens: 120, startedAt: "x" },
    { task: "b", outcome: "cap_reached", outputTokens: 80, startedAt: "y" },
  ],
  prWork: [
    {
      pr: 31,
      head: "a".repeat(40),
      kind: "review" as const,
      outcome: "success",
      outputTokens: 40,
      startedAt: "z",
    },
    {
      pr: 32,
      head: "b".repeat(40),
      kind: "eval" as const,
      outcome: "failure",
      outputTokens: 5,
      startedAt: "z",
    },
  ],
  outputTokens: 200,
};

test("summary: the PT-BR heading and every section", () => {
  const text = renderSummary({
    repo: REPO,
    night,
    mergedByActions: [pr(10, "merged one")],
    openBotPrs: [pr(11, "waiting"), pr(12, "reviewed")],
    states: [
      {
        task: "a",
        state: "done",
        queueEntry: "e",
        waitingOn: [],
        blockedBy: [],
        outcome: "pr_opened",
        pr: `https://github.com/${REPO}/pull/11`,
      },
      {
        task: "c",
        state: "waiting",
        queueEntry: "e",
        waitingOn: [{ kind: "pr", number: 12, red: true }],
        blockedBy: [],
      },
    ],
    rebases: [{ pr: 12, result: "needs-engineer-rebase", reason: "r" }],
    inbox: [{ name: "run-1.md", title: "Diagnosis" }],
  });
  assert.equal(text.split("\n")[0], "# Resumo da noite 2026-12-11");
  assert.match(text, new RegExp(`\\[#10\\]\\(https://github.com/${REPO}/pull/10\\) merged one`));
  assert.match(text, /\[#12\].*\(needs-engineer-rebase\)/);
  assert.match(text, /- c: waiting on \[#12\].*red: the engineer is the blocker/);
  assert.match(text, /run-1\.md: Diagnosis/);
  assert.match(text, /- a: pr_opened, 120 output tokens/);
  assert.match(text, /Output tokens: 200\./);
  assert.match(text, /Stop reason: token_cap/);
  assert.match(text, /## Reviews and evals of open PRs/);
  assert.match(text, /pull\/31\) review: success, 40 output tokens/);
  assert.match(text, /pull\/32\) eval: failure, 5 output tokens/);
});

test("summary: empty sections and unreadable GitHub reads are said plainly", () => {
  const text = renderSummary({
    repo: REPO,
    night: { ...night, runs: [], prWork: [], outputTokens: 0, stopReason: "no_ready_task" },
    mergedByActions: "HTTP 500",
    openBotPrs: [],
    states: [],
    rebases: [],
    inbox: [],
  });
  assert.match(text, /Could not read: HTTP 500/);
  assert.match(text, /No run started\./);
  assert.match(text, /## Reviews and evals of open PRs\nNone\./);
  assert.match(text, /Nothing is queued\./);
  assert.equal(summaryFile("2026-12-11"), "morning-2026-12-11.md");
});

test("summary: PRs SOBECK cleared are listed as merging by themselves, not as waiting", () => {
  const text = renderSummary({
    repo: REPO,
    night: { ...night, runs: [], prWork: [], outputTokens: 0, stopReason: "no_ready_task" },
    mergedByActions: [],
    openBotPrs: [pr(20, "green one"), pr(21, "red one"), pr(22, "no verdict")],
    verdicts: new Map([
      [20, "green: cleared"],
      [21, "red: held"],
    ]),
    states: [],
    rebases: [],
    inbox: [],
  });
  const waiting = text.split("## Open bot PRs waiting on the engineer")[1]?.split("## ")[0] ?? "";
  const merging = text.split("## Cleared by SOBECK, merging by itself")[1]?.split("## ")[0] ?? "";
  assert.match(waiting, /#21/);
  assert.match(waiting, /#22/, "no verdict means it waits");
  assert.doesNotMatch(waiting, /#20/);
  assert.match(merging, /#20/);
});

test("summary: open suspects are listed with links and how to resolve them", () => {
  const input = {
    repo: REPO,
    night: { ...night, runs: [], outputTokens: 0, stopReason: "no_ready_task" as const },
    mergedByActions: [],
    openBotPrs: [],
    states: [],
    rebases: [],
    inbox: [],
  };
  const text = renderSummary({
    ...input,
    suspects: [
      {
        pr: 61,
        lane: "green",
        kind: "rework",
        detail: "lines changed by abc1234 (PR #70) 3 days later",
        at: "x",
      },
    ],
  });
  const section = text.split("## Open escape suspects")[1]?.split("## ")[0] ?? "";
  assert.match(
    section,
    new RegExp(`\\[#61\\]\\(https://github.com/${REPO}/pull/61\\) green, rework: lines changed`),
  );
  assert.match(section, /`not-escape`.*`escaped-bug`/);
  assert.match(renderSummary({ ...input, suspects: [] }), /## Open escape suspects\nNone\./);
  assert.match(
    renderSummary({ ...input, suspects: "git blame failed" }),
    /## Open escape suspects\nCould not read: git blame failed/,
  );
  assert.doesNotMatch(renderSummary(input), /escape suspects/);
});

test("summary: a parked task says it waits for answers, and its inbox note is listed", () => {
  const text = renderSummary({
    repo: REPO,
    night: {
      ...night,
      runs: [{ task: "p", outcome: "needs_answers", outputTokens: 30, startedAt: "x" }],
      prWork: [],
    },
    mergedByActions: [],
    openBotPrs: [],
    states: [
      {
        task: "p",
        state: "needs-engineer",
        queueEntry: "e",
        waitingOn: [],
        blockedBy: [],
        outcome: "needs_answers",
      },
    ],
    rebases: [],
    inbox: [{ name: "run-p.md", title: "p: needs your answers" }],
  });
  assert.match(text, /- p: needs_answers, 30 output tokens/);
  assert.match(text, /- p: waiting for your answers: .*`answers`.*newer queueEntry/);
  assert.match(text, /run-p\.md: p: needs your answers/);
});
