import assert from "node:assert/strict";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { parsePolicy } from "../src/policy/policy.ts";
import { realPolicy } from "./helpers.ts";

const lane = { paths: [], content: [] };
const lanes = { red: lane, yellow: lane, green: lane };

test("policy: yellowTriggers is loaded from risk.json", () => {
  assert.ok(realPolicy.ok);
  const t = realPolicy.ok ? realPolicy.policy.yellowTriggers : undefined;
  assert.deepEqual(
    t?.dependencyManifests.map((g) => g.source),
    ["**/package.json"],
  );
  assert.deepEqual(t?.publicApi, []);
});

test("policy: the review prompt and the routing are red", () => {
  for (const path of ["prompts/stages/review.md", "prompts/stages/routing.json"]) {
    assert.equal(laneOfFile(realPolicy, path).lane, "red", path);
  }
  assert.equal(laneOfFile(realPolicy, "prompts/stages/develop.md").lane, "yellow");
});

test("policy: a missing yellowTriggers key gives empty lists", () => {
  const load = parsePolicy(JSON.stringify({ version: 1, lanes }));
  assert.ok(load.ok);
  assert.deepEqual(load.ok && load.policy.yellowTriggers, {
    dependencyManifests: [],
    publicApi: [],
  });
});

test("policy: a malformed yellowTriggers fails the whole policy to load", () => {
  for (const bad of [
    "x",
    [],
    null,
    {},
    { dependencyManifests: [] },
    { publicApi: [] },
    { dependencyManifests: "package.json", publicApi: [] },
    { dependencyManifests: [], publicApi: [1] },
  ]) {
    const load = parsePolicy(JSON.stringify({ version: 1, lanes, yellowTriggers: bad }));
    assert.equal(load.ok, false, JSON.stringify(bad));
    assert.equal(laneOfFile(load, "docs/a.md").lane, "red");
  }
});
