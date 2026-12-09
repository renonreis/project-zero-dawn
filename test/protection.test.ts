import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { realPolicy } from "./helpers.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ENGINEER = "@renonreis";
const ACTIONS_APP = 15368;

test("codeowners: every red path glob is owned by the engineer", () => {
  assert.equal(realPolicy.ok, true);
  if (!realPolicy.ok) return;
  const owned = new Map<string, string[]>();
  for (const line of read(".github/CODEOWNERS").split("\n")) {
    const [pattern, ...owners] = line.split("#")[0]?.trim().split(/\s+/) ?? [];
    if (pattern) owned.set(pattern, owners);
  }
  for (const glob of realPolicy.policy.lanes.red.paths) {
    assert.deepEqual(owned.get(glob.source), [ENGINEER], `CODEOWNERS line for ${glob.source}`);
  }
});

type Rule = { type: string; parameters?: Record<string, unknown> };
const ruleset = JSON.parse(read(".github/rulesets/main.json")) as {
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[] } };
  bypass_actors: { actor_id: number; actor_type: string; bypass_mode: string }[];
  rules: Rule[];
};
const rule = (type: string) => ruleset.rules.find((r) => r.type === type);

test("ruleset: protects the default branch and is active", () => {
  assert.equal(ruleset.target, "branch");
  assert.equal(ruleset.enforcement, "active");
  assert.deepEqual(ruleset.conditions.ref_name.include, ["~DEFAULT_BRANCH"]);
  for (const type of ["deletion", "non_fast_forward", "required_linear_history"]) {
    assert.ok(rule(type), type);
  }
});

test("ruleset: only the admin role may bypass, and only through a PR (A9)", () => {
  assert.deepEqual(ruleset.bypass_actors, [
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" },
  ]);
  assert.ok(
    ruleset.bypass_actors.every((a) => a.actor_type !== "Integration"),
    "no app bypass",
  );
});

test("ruleset: code-owner review, stale approvals dismissed, rebase only", () => {
  const pr = rule("pull_request")?.parameters;
  assert.ok(pr);
  assert.equal(pr.required_approving_review_count, 0);
  assert.equal(pr.require_code_owner_review, true);
  assert.equal(pr.dismiss_stale_reviews_on_push, true);
  // Off: it demands an approval even with 0 required approvals, which blocks every
  // green PR. Stale approvals are dismissed on push, and SOBECK checks the head SHA.
  assert.equal(pr.require_last_push_approval, false);
  assert.deepEqual(pr.allowed_merge_methods, ["rebase"]);
});

test("ruleset: sobeck and checks are required, from GitHub Actions, strict", () => {
  const checks = rule("required_status_checks")?.parameters;
  assert.ok(checks);
  assert.equal(checks.strict_required_status_checks_policy, true);
  assert.deepEqual(checks.required_status_checks, [
    { context: "sobeck", integration_id: ACTIONS_APP },
    { context: "checks", integration_id: ACTIONS_APP },
  ]);
});
