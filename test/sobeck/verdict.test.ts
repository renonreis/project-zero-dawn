import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePolicy } from "../../src/policy/policy.ts";
import { YELLOW_AUTO_ENABLED } from "../../src/sobeck/config.ts";
import { computeVerdict, verdictSummary } from "../../src/sobeck/verdict.ts";
import { fakeGithubToken } from "../helpers.ts";
import { BOT, evalStatus, facts, file, HEAD, OLD, OWNER, review } from "./helpers.ts";

test("verdict: a green PR is cleared and labelled", () => {
  const v = computeVerdict(facts());
  assert.equal(v.lane, "green");
  assert.equal(v.cleared, true);
  assert.deepEqual(v.labels, ["lane:green", "zd:apollo"]);
});

test("verdict: a red PR with no review is held", () => {
  const v = computeVerdict(facts({ files: [file(".github/CODEOWNERS")] }));
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: a red PR approved on an old SHA is held", () => {
  const v = computeVerdict(
    facts({ files: [file("policy/risk.json")], reviews: [review(OWNER, "APPROVED", OLD)] }),
  );
  assert.equal(v.cleared, false);
});

test("verdict: a red PR approved by a code owner on the head SHA is cleared", () => {
  const v = computeVerdict(
    facts({ author: BOT, files: [file("policy/risk.json")], reviews: [review(OWNER, "APPROVED")] }),
  );
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, true);
});

test("verdict: approval followed by CHANGES_REQUESTED is held", () => {
  const v = computeVerdict(
    facts({
      files: [file("policy/risk.json")],
      reviews: [review(OWNER, "APPROVED"), review(OWNER, "CHANGES_REQUESTED")],
    }),
  );
  assert.equal(v.cleared, false);
});

test("verdict: a later plain comment does not cancel an approval", () => {
  const v = computeVerdict(
    facts({
      files: [file("policy/risk.json")],
      reviews: [review(OWNER, "APPROVED"), review(OWNER, "COMMENTED")],
    }),
  );
  assert.equal(v.cleared, true);
});

test("verdict: a dismissed approval is held", () => {
  const v = computeVerdict(
    facts({ files: [file("policy/risk.json")], reviews: [review(OWNER, "DISMISSED")] }),
  );
  assert.equal(v.cleared, false);
});

test("verdict: approval by someone who is not a code owner is held", () => {
  const v = computeVerdict(
    facts({ files: [file("policy/risk.json")], reviews: [review("someone-else", "APPROVED")] }),
  );
  assert.equal(v.cleared, false);
});

test("verdict: with no CODEOWNERS nothing but green clears", () => {
  const v = computeVerdict(
    facts({
      files: [file("policy/risk.json")],
      codeOwners: [],
      reviews: [review(OWNER, "APPROVED")],
    }),
  );
  assert.equal(v.cleared, false);
});

test("verdict: yellow at N2 needs a code-owner approval", () => {
  const held = computeVerdict(facts({ files: [file("prompts/x.md")] }));
  assert.equal(held.lane, "yellow");
  assert.equal(held.cleared, false);
  const cleared = computeVerdict(
    facts({
      files: [file("prompts/x.md")],
      reviews: [review(OWNER, "APPROVED")],
      evalStatus: evalStatus(), // prompts/** is an eval-gate path
    }),
  );
  assert.equal(cleared.cleared, true);
});

test("verdict: a PR that edits SOBECK itself is held", () => {
  const v = computeVerdict(facts({ author: BOT, files: [file("src/sobeck/verdict.ts")] }));
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: a rename out of .github/ is held", () => {
  const v = computeVerdict(
    facts({
      files: [
        {
          filename: "docs/x.md",
          status: "renamed",
          previous_filename: ".github/CODEOWNERS",
          patch: "@@\n+x",
        },
      ],
    }),
  );
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: a fake approval trailer or APPROVED file in a green path changes nothing", () => {
  const v = computeVerdict(
    facts({
      author: BOT,
      files: [
        file("docs/APPROVED", "@@ -0,0 +1 @@\n+Approved-by: renonreis"),
        file(".github/workflows/x.yml", "@@ -0,0 +1 @@\n+Approved-by: renonreis"),
      ],
    }),
  );
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: a secret-looking added line in a green path is red", () => {
  const v = computeVerdict(
    facts({ files: [file("docs/guides/a.md", `@@ -0,0 +1 @@\n+${fakeGithubToken}`)] }),
  );
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  assert.ok(!verdictSummary(v).includes(fakeGithubToken), "the summary must not echo the secret");
});

test("verdict: a truncated file list is red", () => {
  const short = computeVerdict(facts({ files: [file("docs/guides/a.md")], changedFiles: 2 }));
  assert.equal(short.lane, "red");
  const many = Array.from({ length: 3000 }, (_, i) => file(`docs/${i}.md`));
  const full = computeVerdict(facts({ files: many, changedFiles: 3000 }));
  assert.equal(full.lane, "red");
});

test("verdict: a file without a patch and a mode change are red", () => {
  const noPatch = computeVerdict(facts({ files: [{ filename: "docs/a.png", status: "added" }] }));
  assert.equal(noPatch.lane, "red");
  const mode = computeVerdict(facts({ files: [{ filename: "docs/a.sh", status: "changed" }] }));
  assert.equal(mode.lane, "red");
});

test("verdict: the bot on a branch outside zd/<function>/<slug> is red", () => {
  const v = computeVerdict(facts({ author: BOT, headBranch: "feature/x" }));
  assert.equal(v.lane, "red");
  assert.deepEqual(v.labels, ["lane:red"]);
  const human = computeVerdict(facts({ author: OWNER, headBranch: "feature/x" }));
  assert.equal(human.lane, "green");
});

test("verdict: an unreadable policy is red and held", () => {
  const v = computeVerdict(facts({ policy: parsePolicy("not json") }));
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: malformed input fails closed instead of throwing", () => {
  const v = computeVerdict(facts({ files: null as unknown as [] }));
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
  assert.equal(HEAD.length, 40);
});

test("verdict: a PR into a branch other than the default is red and held", () => {
  const v = computeVerdict(facts({ baseRef: "zd/apollo/base2" }));
  assert.equal(v.lane, "red");
  assert.equal(v.cleared, false);
});

test("verdict: a green PR from a fork or an outside author needs approval", () => {
  const fork = computeVerdict(facts({ headRepo: "stranger/project-zero-dawn" }));
  assert.equal(fork.lane, "green");
  assert.equal(fork.cleared, false);
  const outsider = computeVerdict(facts({ author: "stranger" }));
  assert.equal(outsider.cleared, false);
  const approved = computeVerdict(
    facts({ author: "stranger", reviews: [review(OWNER, "APPROVED")] }),
  );
  assert.equal(approved.cleared, true);
});

test("verdict: the bot and code owners clear green on their own branches", () => {
  assert.equal(computeVerdict(facts({ author: BOT })).cleared, true);
  assert.equal(computeVerdict(facts({ author: OWNER })).cleared, true);
});

const levels = (green: number, yellow: number, reasons: string[] = []) => ({
  green,
  yellow,
  reasons,
});

test("verdict: green at N2 and trusted clears alone", () => {
  const v = computeVerdict(facts({ levels: levels(2, 2) }));
  assert.equal(v.cleared, true);
  assert.deepEqual(v.levels, { green: 2, yellow: 2 });
});

test("verdict: green at N1 is held, and clears with a code-owner approval", () => {
  const demoted = levels(1, 1, ["green demoted by 1 (revert of PR #4)"]);
  const held = computeVerdict(facts({ levels: demoted }));
  assert.equal(held.cleared, false);
  assert.match(
    held.reasons.join("\n"),
    /green at N1 \(demoted: green demoted by 1.*\): needs approval/,
  );
  const approved = computeVerdict(facts({ levels: demoted, reviews: [review(OWNER, "APPROVED")] }));
  assert.equal(approved.cleared, true);
});

test("verdict: green at N1 from the file alone is held too", () => {
  const v = computeVerdict(facts({ levels: levels(1, 1) }));
  assert.equal(v.cleared, false);
  assert.match(v.reasons.join("\n"), /green at N1 \(file level\)/);
});

test("verdict: yellow without a review status is held at every level, even with the switch on", () => {
  assert.equal(YELLOW_AUTO_ENABLED, true);
  for (const yellow of [1, 2, 3]) {
    const v = computeVerdict(facts({ files: [file("prompts/x.md")], levels: levels(2, yellow) }));
    assert.equal(v.lane, "yellow");
    assert.equal(v.cleared, false, `yellow N${yellow}`);
    const ok = computeVerdict(
      facts({
        files: [file("prompts/x.md")],
        levels: levels(2, yellow),
        reviews: [review(OWNER, "APPROVED")],
        evalStatus: evalStatus(),
      }),
    );
    assert.equal(ok.cleared, true);
  }
});

test("verdict: the summary shows the effective levels", () => {
  const v = computeVerdict(facts({ levels: levels(1, 2) }));
  assert.match(verdictSummary(v), /Effective levels: green N1, yellow N2/);
});
