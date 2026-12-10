import assert from "node:assert/strict";
import { test } from "node:test";
import { FEATURE_FLOW } from "../src/gaia/flow.ts";
import { ownsPath, parseOwnership } from "../src/policy/ownership.ts";
import { FUNCTIONS } from "../src/sobeck/config.ts";
import { realOwnership } from "./helpers.ts";

const raw = (await import("node:fs")).readFileSync(
  new URL("../policy/ownership.json", import.meta.url),
  "utf8",
);
const map = JSON.parse(raw) as { functions: Record<string, string[]> };
const fns = Object.keys(map.functions);

// A sample path for a glob: `**` and `*` become one concrete name.
const sample = (glob: string) => glob.replaceAll("**", "x/y").replaceAll("*", "x");

test("ownership: the map loads", () => {
  assert.equal(realOwnership.ok, true);
});

// One path may have two owners: poseidon and aether both own prompts/** (the audit and
// sync functions of the JSM workflow). Every other glob belongs to one function only.
const SHARED = new Map([["prompts/**", ["poseidon", "aether"]]]);

test("ownership: the sets are disjoint, except for the shared globs", () => {
  for (const [name, globs] of Object.entries(map.functions)) {
    for (const glob of globs) {
      const owners = fns.filter((f) => ownsPath(realOwnership, f, sample(glob)));
      assert.deepEqual(
        owners,
        SHARED.get(glob) ?? [name],
        `${glob} must belong to its owners only`,
      );
    }
  }
});

test("ownership: control paths and docs of record belong to nobody", () => {
  for (const path of [
    "skills/a/SKILL.md",
    "docs/scope/scope.md",
    "docs/architecture/slice-2.md",
    "policy/ownership.json",
    "policy/risk.json",
    ".github/CODEOWNERS",
    ".claude/settings.json",
    "AGENTS.md",
    "CLAUDE.md",
    "package.json",
  ]) {
    assert.deepEqual(
      fns.filter((f) => ownsPath(realOwnership, f, path)),
      [],
      path,
    );
  }
  for (const glob of Object.values(map.functions).flat()) {
    for (const top of ["skills/", "docs/scope/", "docs/architecture/"]) {
      assert.ok(!glob.startsWith(top), `${glob} covers ${top}`);
    }
  }
});

test("ownership: every stage function is listed", () => {
  for (const stage of FEATURE_FLOW) {
    // `gaia` runs the code stage that opens the PR; it is not a tracking function.
    if (!(FUNCTIONS as readonly string[]).includes(stage.function)) continue;
    assert.ok(fns.includes(stage.function), `${stage.function} is missing`);
  }
  for (const fn of fns) assert.ok((FUNCTIONS as readonly string[]).includes(fn), fn);
});

test("ownership: owned paths, unknown functions and unowned functions", () => {
  const owns = (fn: string, path: string) => ownsPath(realOwnership, fn, path);
  assert.equal(owns("hephaestus", "src/a.ts"), true);
  assert.equal(owns("hephaestus", "src/sobeck/run.ts"), true, "lane is a separate gate");
  assert.equal(owns("artemis", "test/x/y.test.ts"), true);
  assert.equal(owns("demeter", "docs/specs/t1.md"), true);
  assert.equal(owns("apollo", "README.md"), true);
  assert.equal(owns("apollo", "docs/glossary.md"), true);
  assert.equal(owns("apollo", "docs/runbook/a/b.md"), true);
  assert.equal(owns("apollo", "docs/other.md"), false);
  assert.equal(owns("artemis", "src/a.ts"), false);
  for (const fn of ["eleuthia", "hades", "minerva"]) assert.equal(owns(fn, "src/a.ts"), false, fn);
  for (const fn of ["nobody", "gaia", "", "__proto__", "constructor", "toString"]) {
    assert.equal(owns(fn, "src/a.ts"), false, `unknown "${fn}"`);
  }
});

test("ownership: dotfiles, renames and deletes are judged by their paths", () => {
  const owns = (fn: string, path: string) => ownsPath(realOwnership, fn, path);
  assert.equal(owns("hephaestus", "src/.hidden.ts"), true, "a dotfile inside an owned folder");
  assert.equal(owns("hephaestus", ".src/a.ts"), false);
  assert.equal(owns("hephaestus", ".env"), false);
  assert.equal(owns("artemis", "test/.snapshot"), true);
  assert.equal(owns("apollo", ".README.md"), false);
  // A rename is two paths: both must be owned. A move out of the set fails on one side.
  assert.equal(owns("hephaestus", "src/old.ts") && owns("hephaestus", "src/new.ts"), true);
  assert.equal(owns("hephaestus", "src/old.ts") && owns("hephaestus", "test/new.ts"), false);
  assert.equal(owns("artemis", "test/old.ts") && owns("artemis", "src/new.ts"), false);
  // A delete still needs ownership of the deleted path.
  assert.equal(owns("artemis", "src/gone.ts"), false);
  assert.equal(owns("hephaestus", "src/gone.ts"), true);
});

test("ownership: paths that are not clean and relative own nothing", () => {
  for (const path of [
    "/src/a.ts",
    "C:/src/a.ts",
    "src/../src/a.ts",
    "../src/a.ts",
    "src/./a.ts",
    "src//a.ts",
    "src\\a.ts",
    "",
    ".",
    "src/",
  ]) {
    assert.equal(ownsPath(realOwnership, "hephaestus", path), false, JSON.stringify(path));
  }
});

test("ownership: an unreadable or invalid map owns nothing", () => {
  const bad = [
    "not json",
    "",
    "null",
    "[]",
    '{"version":2,"functions":{}}',
    '{"functions":{}}',
    '{"version":1}',
    '{"version":1,"functions":[]}',
    '{"version":1,"functions":{"hephaestus":"src/**"}}',
    '{"version":1,"functions":{"hephaestus":[1]}}',
    '{"version":1,"functions":{"hephaestus":[""]}}',
    '{"version":1,"functions":{"hephaestus":null}}',
  ];
  for (const text of bad) {
    const load = parseOwnership(text);
    assert.equal(load.ok, false, text);
    assert.equal(ownsPath(load, "hephaestus", "src/a.ts"), false, text);
  }
  assert.equal(parseOwnership('{"version":1,"functions":{}}').ok, true);
});

test("ownership: prompts/** belongs to poseidon and aether, and to nobody else", () => {
  for (const path of ["prompts/stages/develop.md", "prompts/x.md"]) {
    assert.deepEqual(
      fns.filter((f) => ownsPath(realOwnership, f, path)),
      ["poseidon", "aether"],
      path,
    );
  }
});
