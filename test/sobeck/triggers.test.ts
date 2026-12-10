import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parsePolicy } from "../../src/policy/policy.ts";
import type { GhFile } from "../../src/sobeck/files.ts";
import {
  checkTriggers,
  dependencyReasons,
  type ManifestReads,
  manifestTargets,
  sourceKind,
} from "../../src/sobeck/triggers.ts";
import { computeVerdict } from "../../src/sobeck/verdict.ts";
import { facts } from "./helpers.ts";

const risk = JSON.parse(readFileSync(new URL("../../policy/risk.json", import.meta.url), "utf8"));
function policyWith(publicApi: string[]) {
  const load = parsePolicy(
    JSON.stringify({
      ...risk,
      yellowTriggers: { dependencyManifests: ["**/package.json"], publicApi },
    }),
  );
  assert.ok(load.ok);
  return load;
}
const policy = policyWith(["lib/**/*.ts"]);

const f = (filename: string, status: string, patch?: string, previous?: string): GhFile => ({
  filename,
  status,
  ...(patch === undefined ? {} : { patch }),
  ...(previous === undefined ? {} : { previous_filename: previous }),
});
const json = (o: unknown) => JSON.stringify(o);
const reasonsOf = (base: Record<string, unknown>, head: Record<string, unknown>) =>
  dependencyReasons(base, head);

// ---- source kinds ----

test("sourceKind: the kinds of a dependency value", () => {
  const cases: [string, string][] = [
    ["^1.2.3", "registry"],
    ["latest", "registry"],
    ["1.x || 2", "registry"],
    ["npm:other@^1", "npm-alias"],
    ["git+https://github.com/a/b.git", "git"],
    ["git://github.com/a/b", "git"],
    ["github:a/b", "git"],
    ["a/b#main", "git"],
    ["file:../x", "file"],
    ["../x", "file"],
    ["link:../x", "link"],
    ["workspace:*", "workspace"],
    ["https://example.com/x.tgz", "url"],
    ["http://example.com/x.tgz", "url"],
  ];
  for (const [value, kind] of cases) assert.equal(sourceKind(value), kind, value);
  assert.equal(sourceKind(3), "invalid");
});

// ---- dependencies: triggers ----

test("dependencies: triggers", () => {
  const base = { dependencies: { a: "^1.0.0" }, devDependencies: { d: "^1" } };
  const cases: [string, Record<string, unknown>, RegExp][] = [
    [
      "new dependency",
      { ...base, dependencies: { a: "^1.0.0", b: "^1" } },
      /new dependencies entry "b"/,
    ],
    ["new devDependency", { ...base, devDependencies: { d: "^1", e: "1" } }, /new devDependencies/],
    ["new peerDependency", { ...base, peerDependencies: { p: "*" } }, /new peerDependencies/],
    [
      "new optionalDependency",
      { ...base, optionalDependencies: { o: "1" } },
      /new optionalDependencies/,
    ],
    [
      "moved between sections",
      { dependencies: { a: "^1.0.0", d: "^1" } },
      /new dependencies entry "d"/,
    ],
    ["registry to git", { ...base, dependencies: { a: "github:x/a" } }, /registry to git/],
    ["registry to alias", { ...base, dependencies: { a: "npm:evil@1" } }, /registry to npm-alias/],
    ["registry to file", { ...base, dependencies: { a: "file:../a" } }, /to file/],
    ["registry to link", { ...base, dependencies: { a: "link:../a" } }, /to link/],
    ["registry to workspace", { ...base, dependencies: { a: "workspace:*" } }, /to workspace/],
    ["registry to url", { ...base, dependencies: { a: "https://x.test/a.tgz" } }, /to url/],
    ["overrides added", { ...base, overrides: { a: "1.0.1" } }, /overrides changed/],
    ["overrides value", { ...base, overrides: { a: "1.0.2" } }, /overrides changed/],
    ["resolutions", { ...base, resolutions: { a: "1" } }, /resolutions changed/],
    ["pnpm.overrides", { ...base, pnpm: { overrides: { a: "1" } } }, /pnpm\.overrides changed/],
    ["postinstall added", { ...base, scripts: { postinstall: "x" } }, /"postinstall" added/],
    ["preinstall", { ...base, scripts: { preinstall: "x" } }, /"preinstall"/],
    ["install", { ...base, scripts: { install: "x" } }, /"install"/],
    ["prepare", { ...base, scripts: { prepare: "x" } }, /"prepare"/],
    ["exports key", { ...base, exports: { ".": "./a.js" } }, /new exports entry "\."/],
    ["bin string", { ...base, bin: "./cli.js" }, /new bin entry/],
    ["bin object", { ...base, bin: { tool: "./cli.js" } }, /new bin entry "tool"/],
    ["malformed section", { ...base, dependencies: "x" }, /dependencies is not an object/],
  ];
  for (const [name, head, re] of cases) {
    const got = reasonsOf(base, head).join("\n");
    assert.match(got, re, name);
  }
  // A changed install script and a string-to-object exports change also count.
  assert.match(
    reasonsOf({ scripts: { postinstall: "a" } }, { scripts: { postinstall: "b" } }).join(),
    /"postinstall" changed/,
  );
  assert.match(
    reasonsOf({ exports: "./a.js" }, { exports: { ".": "./a.js" } }).join(),
    /new exports/,
  );
  assert.match(reasonsOf({ bin: { a: "x" } }, { bin: { a: "x", b: "y" } }).join(), /bin entry "b"/);
});

test("dependencies: non-triggers", () => {
  const base = {
    dependencies: { a: "^1.0.0", b: "github:x/b" },
    overrides: { a: { b: "1" }, c: "2" },
    scripts: { postinstall: "x", test: "t" },
    exports: { ".": "./a.js" },
    bin: { t: "x" },
  };
  const none = (head: Record<string, unknown>, name: string) =>
    assert.deepEqual(reasonsOf(base, head), [], name);
  none(base, "identical");
  none({ ...base, dependencies: { a: "^2.0.0", b: "github:x/b#v2" } }, "version bump, same kinds");
  none({ ...base, dependencies: { a: "next", b: "github:x/b" } }, "tag for semver");
  none({ ...base, dependencies: { a: "^1.0.0" } }, "removed dependency");
  none({ ...base, overrides: { c: "2", a: { b: "1" } } }, "overrides reordered keys");
  none({ ...base, scripts: { postinstall: "x", test: "other", build: "b" } }, "other scripts");
  none({ ...base, scripts: { test: "t" } }, "install script removed");
  none({ ...base, exports: { ".": "./b.js" } }, "exports value changed");
  none({ ...base, exports: undefined, bin: undefined }, "exports and bin removed");
  none({ ...base, version: "2.0.0", name: "x" }, "other fields");
  assert.deepEqual(reasonsOf({}, {}), []);
});

// ---- manifests through checkTriggers ----

const reads = (path: string, base: unknown, head: unknown): ManifestReads => ({
  [path]: { base: base as string, head: head as string },
});
const bump = [json({ dependencies: { a: "^1" } }), json({ dependencies: { a: "^2" } })] as const;

test("manifests: a version bump of the same kind is not a trigger", () => {
  const files = [f("package.json", "modified", "@@")];
  assert.deepEqual(checkTriggers(policy, files, 1, reads("package.json", ...bump)), []);
});

test("manifests: a new dependency in a nested manifest triggers", () => {
  const files = [f("packages/x/package.json", "modified", "@@")];
  const got = checkTriggers(
    policy,
    files,
    1,
    reads("packages/x/package.json", json({}), json({ dependencies: { z: "1" } })),
  );
  assert.equal(got.length, 1);
  assert.equal(got[0]?.path, "packages/x/package.json");
});

test("manifests: an added manifest compares with an empty base and reads no base", () => {
  const files = [f("pkg/package.json", "added", "@@")];
  assert.deepEqual(manifestTargets(policy, files), [{ path: "pkg/package.json", added: true }]);
  const withDep = checkTriggers(
    policy,
    files,
    1,
    reads("pkg/package.json", undefined, json({ dependencies: { a: "1" } })),
  );
  assert.equal(withDep.length, 1);
  const empty = checkTriggers(
    policy,
    files,
    1,
    reads("pkg/package.json", undefined, json({ name: "x" })),
  );
  assert.deepEqual(empty, []);
});

test("manifests: a renamed manifest is compared against its previous path", () => {
  const files = [f("new/package.json", "renamed", "@@", "old/package.json")];
  assert.deepEqual(manifestTargets(policy, files), [
    { path: "new/package.json", added: false, basePath: "old/package.json" },
  ]);
  assert.deepEqual(checkTriggers(policy, files, 1, reads("new/package.json", ...bump)), []);
  const got = checkTriggers(
    policy,
    files,
    1,
    reads("new/package.json", json({}), json({ scripts: { postinstall: "x" } })),
  );
  assert.equal(got.length, 1);
  const noPrev = [f("new/package.json", "renamed", "@@")];
  assert.match(checkTriggers(policy, noPrev, 1, {})[0]?.reason ?? "", /without previous filename/);
});

test("manifests: removed manifests and non-manifest files are not read", () => {
  const files = [
    f("package.json", "removed"),
    f("src/a.ts", "modified", "@@"),
    f("a/package.jsonx", "added", "@@"),
  ];
  assert.deepEqual(manifestTargets(policy, files), []);
  assert.deepEqual(checkTriggers(policy, files, 3, undefined), []);
});

test("manifests: fail closed when unreadable, unparsable, not an object, or not read", () => {
  const files = [f("package.json", "modified", "@@")];
  const bad: [string, ManifestReads | undefined, RegExp][] = [
    ["not read", undefined, /was not read/],
    ["head unreadable", reads("package.json", "{}", null), /cannot be read at the head/],
    ["head absent", reads("package.json", "{}", undefined), /cannot be read at the head/],
    ["base unreadable", reads("package.json", null, "{}"), /cannot be read at the base/],
    ["head not json", reads("package.json", "{}", "{nope"), /head is not a JSON object/],
    ["base not json", reads("package.json", "{nope", "{}"), /base is not a JSON object/],
    ["head array", reads("package.json", "{}", "[]"), /head is not a JSON object/],
  ];
  for (const [name, r, re] of bad) {
    const got = checkTriggers(policy, files, 1, r);
    assert.equal(got.length, 1, name);
    assert.match(got[0]?.reason ?? "", re, name);
    assert.match(got[0]?.reason ?? "", /failing closed/, name);
  }
});

// ---- public API ----

const API = "lib/a.ts";
const patch = (...lines: string[]) => `@@ -1,3 +1,3 @@\n${lines.join("\n")}`;

test("public API: an added export triggers", () => {
  for (const line of [
    "+export const a = 1;",
    "+  export function f() {}",
    "+\texport default x;",
  ]) {
    const got = checkTriggers(policy, [f(API, "modified", patch(" ctx", line))], 1, undefined);
    assert.equal(got.length, 1, line);
    assert.equal(got[0]?.path, API);
  }
  assert.equal(
    checkTriggers(policy, [f(API, "added", patch("+export {a};"))], 1, undefined).length,
    1,
  );
});

test("public API: non-triggers", () => {
  const cases: [string, GhFile][] = [
    ["no export lines", f(API, "modified", patch("+const a = 1;", "-const a = 0;"))],
    ["removed export", f(API, "modified", patch("-export const a = 1;"))],
    [
      "removed and re-added identical (whitespace aside)",
      f(API, "modified", patch("-export const a = 1;", "+  export const a = 1;")),
    ],
    ["file outside the glob", f("src/a.ts", "modified", patch("+export const a = 1;"))],
    ["a deleted file", f(API, "removed")],
    [
      "renamed inside the glob, no new export",
      f("lib/b.ts", "renamed", patch("+const a = 1;"), "lib/a.ts"),
    ],
  ];
  for (const [name, file] of cases) {
    assert.deepEqual(checkTriggers(policy, [file], 1, undefined), [], name);
  }
  // A changed export line is not the same text, so it triggers.
  const changed = f(API, "modified", patch("-export const a = 1;", "+export const a = 2;"));
  assert.equal(checkTriggers(policy, [changed], 1, undefined).length, 1);
});

test("public API: a file renamed into the glob counts as fully added", () => {
  const moved = (p: string) => f("lib/a.ts", "renamed", p, "src/a.ts");
  // A removed identical line does not excuse it.
  assert.equal(
    checkTriggers(
      policy,
      [moved(patch("-export const a = 1;", "+export const a = 1;"))],
      1,
      undefined,
    ).length,
    1,
  );
  // An export that sits in a context line of the patch counts.
  assert.equal(
    checkTriggers(policy, [moved(patch(" export const a = 1;", "+const b = 2;"))], 1, undefined)
      .length,
    1,
  );
  // No added lines: it cannot be judged, so it raises.
  const none = checkTriggers(policy, [moved("@@ -1 +0,0 @@\n-gone")], 1, undefined);
  assert.match(none[0]?.reason ?? "", /failing closed/);
  // No patch at all (a pure rename) also raises.
  assert.equal(
    checkTriggers(policy, [f("lib/a.ts", "renamed", undefined, "src/a.ts")], 1, undefined).length,
    1,
  );
  // Added lines with no export anywhere: nothing to see.
  assert.deepEqual(checkTriggers(policy, [moved(patch("+const b = 2;"))], 1, undefined), []);
});

test("public API: a missing patch fails closed", () => {
  for (const status of ["added", "modified"]) {
    const got = checkTriggers(policy, [f(API, status)], 1, undefined);
    assert.match(got[0]?.reason ?? "", /no patch; failing closed/, status);
  }
  assert.equal(
    checkTriggers(policy, [{ filename: API, status: "modified", patch: "" }], 1, undefined).length,
    1,
  );
});

test("public API: an empty publicApi list never matches", () => {
  const empty = policyWith([]);
  assert.deepEqual(
    checkTriggers(empty, [f(API, "added", patch("+export const a = 1;"))], 1, undefined),
    [],
  );
});

// ---- the file list ----

test("a file list that is not whole fails closed", () => {
  const files = [f("docs/a.md", "modified", "@@")];
  const got = checkTriggers(policy, files, 5, undefined);
  assert.match(got[0]?.reason ?? "", /file list is not whole/);
  assert.deepEqual(checkTriggers(policy, files, 1, undefined), []);
  assert.equal(checkTriggers(policy, "x" as unknown as GhFile[], 1, undefined).length, 1);
});

test("a policy that did not load triggers nothing (it is red already)", () => {
  assert.deepEqual(checkTriggers({ ok: false, reason: "x" }, [f(API, "added")], 1, undefined), []);
});

// ---- in the verdict ----

test("verdict: a trigger raises green to yellow, never lowers red, and shows its reason", () => {
  const lib = policy;
  const green = computeVerdict(
    facts({
      policy: lib,
      files: [f("docs/pkg/package.json", "modified", "@@ -1 +1 @@\n+x")],
      manifests: reads("docs/pkg/package.json", json({}), json({ dependencies: { z: "1" } })),
    }),
  );
  assert.equal(green.lane, "yellow");
  assert.equal(green.cleared, false);
  assert.match(
    green.reasons.join("\n"),
    /yellow trigger: docs\/pkg\/package\.json: new dependencies entry "z"/,
  );
  assert.ok(green.perFile.some((p) => p.lane === "yellow" && p.path === "docs/pkg/package.json"));
  const red = computeVerdict(
    facts({
      policy: lib,
      files: [f("package.json", "modified", "@@ -1 +1 @@\n+x")],
      manifests: reads("package.json", json({}), json({ dependencies: { z: "1" } })),
    }),
  );
  assert.equal(red.lane, "red");
  const quiet = computeVerdict(
    facts({
      policy: lib,
      files: [f("docs/pkg/package.json", "modified", "@@ -1 +1 @@\n+x")],
      manifests: reads("docs/pkg/package.json", ...bump),
    }),
  );
  assert.equal(quiet.lane, "green");
});
