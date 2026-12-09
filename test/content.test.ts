import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { fakeAnthropicKey, fakeGithubToken, fakePrivateKeyHeader, realPolicy } from "./helpers.ts";

test("content: secret-looking added lines make a green path red", () => {
  for (const secret of [fakeGithubToken, fakePrivateKeyHeader, fakeAnthropicKey]) {
    const result = laneOfFile(realPolicy, "docs/notes.md", ["fine", `token = ${secret}`]);
    assert.equal(result.lane, "red", secret.slice(0, 6));
    assert.match(result.reason, /content pattern/);
  }
});

test("content: the reason does not echo the secret", () => {
  const result = laneOfFile(realPolicy, "docs/notes.md", [fakeGithubToken]);
  assert.equal(result.reason.includes(fakeGithubToken), false);
});

test("content: an unmatched path with a secret is red", () => {
  assert.equal(laneOfFile(realPolicy, "src/app.ts", [fakeGithubToken]).lane, "red");
});
