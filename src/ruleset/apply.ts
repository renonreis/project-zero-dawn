// Applies .github/rulesets/main.json to this repo with the engineer's own `gh` login.
// It updates the ruleset with the same name, or creates it when there is none.
// Changing the ruleset is a red action: only the engineer runs this, or tells the
// agent to run it in an interactive session.
//
// Usage: pnpm ruleset:apply [--dry-run]

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Ruleset = { id: number; name: string };

function gh(args: string[], input?: string): string {
  return execFileSync("gh", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "inherit"] });
}

function main(): void {
  const dryRun = process.argv.includes("--dry-run");
  const text = readFileSync(new URL("../../.github/rulesets/main.json", import.meta.url), "utf8");
  const wanted = JSON.parse(text) as { name: string };
  const repo = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();

  const existing = (JSON.parse(gh(["api", `repos/${repo}/rulesets`])) as Ruleset[]).filter(
    (r) => r.name.toLowerCase() === wanted.name.toLowerCase(),
  );
  if (existing.length > 1) {
    throw new Error(
      `${existing.length} rulesets are named "${wanted.name}"; fix that by hand first`,
    );
  }
  const target = existing[0];
  const method = target ? "PUT" : "POST";
  const path = target ? `repos/${repo}/rulesets/${target.id}` : `repos/${repo}/rulesets`;

  console.log(`${dryRun ? "[dry run] " : ""}${method} ${path}`);
  if (dryRun) {
    console.log(text);
    return;
  }
  const result = JSON.parse(gh(["api", "--method", method, path, "--input", "-"], text)) as {
    id: number;
    rules: { type: string }[];
    bypass_actors: unknown[];
  };
  console.log(`ruleset ${result.id} applied`);
  console.log(`rules: ${result.rules.map((r) => r.type).join(", ")}`);
  console.log(`bypass actors: ${JSON.stringify(result.bypass_actors)}`);
}

main();
