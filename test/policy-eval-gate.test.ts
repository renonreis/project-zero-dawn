import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { laneOfFile } from "../src/policy/lane.ts";
import { parsePolicy, touchesEvalGate } from "../src/policy/policy.ts";
import { realPolicy } from "./helpers.ts";

const lane = { paths: [], content: [] };
const lanes = { red: lane, yellow: lane, green: lane };

test("policy: evalGate is loaded from risk.json", () => {
  assert.ok(realPolicy.ok);
  const sources = realPolicy.ok ? realPolicy.policy.evalGate.map((g) => g.source) : [];
  assert.deepEqual(sources, [
    "prompts/**",
    "skills/**",
    "src/gaia/flow.ts",
    "src/gaia/schemas.ts",
    "evals/**",
  ]);
});

test("policy: a missing evalGate key gives an empty list", () => {
  const load = parsePolicy(JSON.stringify({ version: 1, lanes }));
  assert.ok(load.ok);
  assert.deepEqual(load.ok && load.policy.evalGate, []);
  assert.equal(touchesEvalGate(load, ["prompts/a.md"]), false);
});

test("policy: a malformed evalGate fails the whole policy to load", () => {
  for (const bad of [
    "x",
    [],
    null,
    {},
    { paths: "prompts/**" },
    { paths: [1] },
    { paths: [null] },
  ]) {
    const load = parsePolicy(JSON.stringify({ version: 1, lanes, evalGate: bad }));
    assert.equal(load.ok, false, JSON.stringify(bad));
    assert.equal(laneOfFile(load, "docs/a.md").lane, "red");
    assert.equal(touchesEvalGate(load, ["docs/a.md"]), true, "a broken policy needs the gate");
  }
});

test("policy: touchesEvalGate matches normalized paths and fails closed on odd ones", () => {
  assert.equal(touchesEvalGate(realPolicy, ["docs/a.md", "./prompts//x.md"]), true);
  assert.equal(touchesEvalGate(realPolicy, ["docs/a.md"]), false);
  assert.equal(touchesEvalGate(realPolicy, ["../etc/passwd"]), true);
  assert.equal(touchesEvalGate(realPolicy, []), false);
});

test("evals: the sandbox path is not red, hephaestus owns src, evals/ is red", () => {
  for (const path of ["src/evals-sandbox/slugify.ts", "src/evals-sandbox/parse-duration.ts"]) {
    assert.equal(laneOfFile(realPolicy, path).lane, "green", path);
  }
  assert.equal(laneOfFile(realPolicy, "evals/baseline.json").lane, "red");
  const ownership = JSON.parse(
    readFileSync(new URL("../policy/ownership.json", import.meta.url), "utf8"),
  );
  assert.ok(ownership.functions.hephaestus.includes("src/**"));
});
