import assert from "node:assert/strict";
import { test } from "node:test";
import { branchesToDelete } from "../../src/queue/branches.ts";

const BOT = "zd-factory-bot[bot]";
const pr = (headRef: string, headSha: string, over = {}) => ({
  headRef,
  headSha,
  author: BOT,
  merged: true,
  ...over,
});

test("branches: a merged bot PR's untouched zd branch is deleted", () => {
  assert.deepEqual(
    branchesToDelete([{ name: "zd/apollo/guide", sha: "a1" }], [pr("zd/apollo/guide", "a1")]),
    ["zd/apollo/guide"],
  );
});

test("branches: kept when not merged, not the bot, moved, or not a zd branch", () => {
  const b = [{ name: "zd/apollo/guide", sha: "a1" }];
  assert.deepEqual(branchesToDelete(b, [pr("zd/apollo/guide", "a1", { merged: false })]), []);
  assert.deepEqual(branchesToDelete(b, [pr("zd/apollo/guide", "a1", { author: "someone" })]), []);
  assert.deepEqual(branchesToDelete(b, [pr("zd/apollo/guide", "OLD")]), [], "pushed after merge");
  assert.deepEqual(
    branchesToDelete([{ name: "main", sha: "a1" }], [pr("main", "a1")]),
    [],
    "never main",
  );
  assert.deepEqual(
    branchesToDelete([{ name: "feature/x", sha: "a1" }], [pr("feature/x", "a1")]),
    [],
  );
});
