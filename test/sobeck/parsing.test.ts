import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCodeOwners } from "../../src/sobeck/codeowners.ts";
import { addedLinesOfPatch, mapFile } from "../../src/sobeck/files.ts";
import { nextLink } from "../../src/sobeck/github.ts";

test("patch: only added lines are taken, including ones that start with +++", () => {
  const patch = "@@ -1,3 +1,3 @@\n context\n-removed\n+added one\r\n+++ also added";
  assert.deepEqual(addedLinesOfPatch(patch), ["added one", "++ also added"]);
});

test("mapFile: statuses map to diff entries or forced red", () => {
  assert.equal(mapFile({ filename: "a", status: "removed" }).entry?.status, "removed");
  assert.equal(mapFile({ filename: "a", status: "added", patch: "+x" }).entry?.status, "added");
  const copied = mapFile({ filename: "b", status: "copied", previous_filename: "a", patch: "+x" });
  assert.equal(copied.entry?.previousPath, "a");
  assert.ok(mapFile({ filename: "b", status: "renamed", patch: "+x" }).forcedRed);
  assert.ok(mapFile({ filename: "a", status: "unchanged" }).forcedRed);
  assert.ok(mapFile({ filename: "a", status: "weird", patch: "+x" }).forcedRed);
  assert.ok(mapFile(null as unknown as { filename: string; status: string }).forcedRed);
});

test("codeowners: logins are collected, teams, emails and comments ignored", () => {
  const text = [
    "# owners",
    "* @RenonReis",
    ".github/** @renonreis @org/team someone@example.com # @commented",
    "docs/** @other-user",
  ].join("\n");
  assert.deepEqual(parseCodeOwners(text).sort(), ["other-user", "renonreis"]);
  assert.deepEqual(parseCodeOwners(undefined), []);
});

test("github client: the next page link is found", () => {
  const header =
    '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"';
  assert.equal(nextLink(header), "https://api.github.com/x?page=2");
  assert.equal(nextLink(null), undefined);
});
