import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTrailers } from "../../src/githooks/tracking.ts";
import { parseOwnership } from "../../src/policy/ownership.ts";
import type { CommitFacts } from "../../src/sobeck/commits.ts";
import { computeVerdict, verdictSummary } from "../../src/sobeck/verdict.ts";
import { BOT, botCommit, botMessage, facts, file, HEAD, OWNER, trailers } from "./helpers.ts";

const sha = (n: number) => String(n).padStart(40, "0");

function judge(commits: CommitFacts[], extra: Parameters<typeof facts>[0] = {}) {
  const files = [file("src/a.ts")];
  return computeVerdict(
    facts({ author: BOT, headBranch: "zd/hephaestus/a", files, commits, ...extra }),
  );
}

test("commits: a clean bot PR stays green and cleared", () => {
  const files = [file("docs/guides/a.md")];
  const v = computeVerdict(
    facts({
      author: BOT,
      headBranch: "zd/apollo/a",
      files,
      commits: [
        botCommit("demeter", ["docs/specs/a.md"], sha(1)),
        botCommit("eleuthia", [], sha(2)),
        botCommit("apollo", ["docs/guides/a.md", "README.md"], sha(3)),
      ],
    }),
  );
  assert.equal(v.lane, "green");
  assert.equal(v.cleared, true);
  assert.match(v.reasons.join("\n"), /3 bot commit\(s\) inside/);
});

test("commits: a missing Zd-Function trailer is red", () => {
  const c = botCommit("hephaestus", ["src/a.ts"]);
  c.message = "develop(x): stage\n\nZd-Run: r-1\n";
  const v = judge([c]);
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /commit aaaaaaa|missing Zd-Function/);
});

test("commits: a duplicated Zd-Function trailer is red", () => {
  const c = botCommit("hephaestus", ["src/a.ts"]);
  c.message = `develop(x): stage\n\n${trailers("hephaestus")}\nZd-Function: apollo\n`;
  const v = judge([c]);
  assert.equal(v.lane, "red");
  assert.match(v.reasons.join("\n"), /duplicated Zd-Function/);
});

test("commits: a trailer outside the final block does not count", () => {
  const c = botCommit("hephaestus", ["src/a.ts"]);
  c.message = `develop(x): stage\n\nZd-Function: hephaestus\n\nsome more text\n`;
  assert.match(judge([c]).reasons.join("\n"), /missing Zd-Function/);
  assert.equal(parseTrailers("x\n\nZd-Function: a\n\ntext").size, 0);
});

test("commits: an invalid or unowned Zd-Function value is red", () => {
  for (const fn of ["gaia", "nobody", "hades", "eleuthia"]) {
    const v = judge([botCommit(fn, ["src/a.ts"])]);
    assert.equal(v.lane, "red", fn);
  }
});

test("commits: a file outside the function's set is red, and named in the table", () => {
  const v = judge([botCommit("hephaestus", ["src/a.ts", "test/a.test.ts", "AGENTS.md"])]);
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  const rows = v.perFile.filter((f) => f.reason.includes("outside the files owned by hephaestus"));
  assert.deepEqual(rows.map((r) => r.path).sort(), ["AGENTS.md", "test/a.test.ts"]);
  assert.match(verdictSummary(v), /test\/a\.test\.ts \| red \| commit aaaaaaa/);
  assert.match(v.reasons.join("\n"), /commit aaaaaaa \(hephaestus\): test\/a\.test\.ts is outside/);
});

test("commits: a rename out of the set is red, by either path", () => {
  const out: CommitFacts = {
    ...botCommit("hephaestus", []),
    files: [{ filename: "docs/guides/new.md", previous_filename: "src/old.ts" }],
  };
  assert.equal(judge([out]).lane, "red");
  const from: CommitFacts = {
    ...botCommit("hephaestus", []),
    files: [{ filename: "src/new.ts", previous_filename: "test/old.ts" }],
  };
  const v = judge([from]);
  assert.equal(v.lane, "red");
  assert.ok(v.perFile.some((f) => f.path === "test/old.ts"));
  const inside: CommitFacts = {
    ...botCommit("hephaestus", []),
    files: [{ filename: "src/new.ts", previous_filename: "src/old.ts" }],
  };
  assert.match(judge([inside]).reasons.join("\n"), /1 bot commit\(s\) inside/);
});

test("commits: a malformed file entry is red", () => {
  const c = { ...botCommit("hephaestus", []), files: [{}] } as unknown as CommitFacts;
  assert.equal(judge([c]).lane, "red");
});

test("commits: an author with no linked login is red", () => {
  const v = judge([
    botCommit("hephaestus", ["src/a.ts"]),
    { sha: sha(9), login: undefined, message: "x" },
  ]);
  assert.equal(v.lane, "red");
  assert.match(v.reasons.join("\n"), /no linked author login/);
  const empty = judge([{ sha: sha(9), login: "", message: "x" }]);
  assert.match(empty.reasons.join("\n"), /no linked author login/);
});

test("commits: a human who is not a code owner is red", () => {
  const v = judge([{ sha: sha(9), login: "stranger", message: "x" }]);
  assert.equal(v.lane, "red");
  assert.match(v.reasons.join("\n"), /author stranger is neither the bot nor a code owner/);
});

test("commits: a code-owner commit is not checked, in any case", () => {
  const owner: CommitFacts = { sha: sha(9), login: OWNER.toUpperCase(), message: "no trailers" };
  const v = judge([botCommit("hephaestus", ["src/a.ts"]), owner], { codeOwners: [OWNER] });
  assert.ok(!v.reasons.some((r) => /commit 0000000/.test(r)), v.reasons.join("\n"));
  assert.match(v.reasons.join("\n"), /1 code-owner commit\(s\) not checked/);
});

test("commits: more than 50 commits is red; exactly 50 is checked", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => botCommit("hephaestus", ["src/a.ts"], sha(i + 1)));
  const over = judge(many(51));
  assert.equal(over.lane, "red");
  assert.match(over.reasons.join("\n"), /51 commits \(more than 50\)/);
  assert.match(judge(many(50)).reasons.join("\n"), /50 bot commit\(s\) inside/);
});

test("commits: a truncated file list is red; 299 files is not", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts`);
  const cut = judge([botCommit("hephaestus", list(300))]);
  assert.equal(cut.lane, "red");
  assert.match(cut.reasons.join("\n"), /truncated at 300 files/);
  assert.match(judge([botCommit("hephaestus", list(299))]).reasons.join("\n"), /inside/);
});

test("commits: a bot commit whose files were not read, or no commits at all, is red", () => {
  const c = botCommit("hephaestus", ["src/a.ts"]);
  delete c.files;
  assert.match(judge([c]).reasons.join("\n"), /file list could not be read/);
  assert.match(judge([]).reasons.join("\n"), /no commits could be read/);
  const notList = judge(undefined as unknown as CommitFacts[]);
  assert.equal(notList.lane, "red");
});

test("commits: an unreadable ownership map is red, even with no bot commits", () => {
  const owner: CommitFacts = { sha: HEAD, login: OWNER, message: "x" };
  const v = computeVerdict(
    facts({
      commits: [owner],
      ownership: parseOwnership("nope"),
      files: [file("docs/guides/a.md")],
    }),
  );
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /ownership invalid/);
});

test("commits: CRLF messages parse the same", () => {
  const c = botCommit("hephaestus", ["src/a.ts"]);
  c.message = botMessage("hephaestus").replaceAll("\n", "\r\n");
  assert.match(judge([c]).reasons.join("\n"), /1 bot commit\(s\) inside/);
});

test("commits: a bot commit by aether or poseidon on a prompt is owned, and the PR is yellow", () => {
  for (const fn of ["aether", "poseidon"]) {
    const v = computeVerdict(
      facts({
        author: BOT,
        headBranch: `zd/${fn}/prompt-fix`,
        files: [file("prompts/stages/develop.md")],
        commits: [botCommit(fn, ["prompts/stages/develop.md"], sha(1))],
      }),
    );
    assert.equal(v.lane, "yellow", fn);
    assert.doesNotMatch(v.reasons.join("\n"), /outside the files/, fn);
    assert.match(v.reasons.join("\n"), /1 bot commit\(s\) inside/, fn);
  }
});

test("commits: a bot commit by a function that does not own prompts is still red", () => {
  const v = computeVerdict(
    facts({
      author: BOT,
      headBranch: "zd/hephaestus/prompt-fix",
      files: [file("prompts/stages/develop.md")],
      commits: [botCommit("hephaestus", ["prompts/stages/develop.md"], sha(1))],
    }),
  );
  assert.equal(v.lane, "red");
  assert.match(v.reasons.join("\n"), /outside the files hephaestus owns/);
});

test("commits: the review prompt and routing stay red even for their owners", () => {
  for (const path of ["prompts/stages/review.md", "prompts/stages/routing.json"]) {
    const v = computeVerdict(
      facts({
        author: BOT,
        headBranch: "zd/poseidon/prompt-fix",
        files: [file(path)],
        commits: [botCommit("poseidon", [path], sha(1))],
      }),
    );
    assert.equal(v.lane, "red", path);
    assert.doesNotMatch(v.reasons.join("\n"), /outside the files/, path);
  }
});
