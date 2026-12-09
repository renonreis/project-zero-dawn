// git commit-msg hook: adds missing Zd-* trailers from the environment and rejects
// the commit when one is still missing or malformed. Usage: commit-msg.ts <message file>

import { readFileSync, writeFileSync } from "node:fs";
import { ensureTrailers } from "./tracking.ts";

function main(): number {
  const file = process.argv[2];
  if (!file) {
    console.error("commit-msg: no message file given");
    return 1;
  }
  const result = ensureTrailers(readFileSync(file, "utf8"), process.env);
  if (!result.ok) {
    console.error(`commit rejected:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`);
    return 1;
  }
  writeFileSync(file, result.message);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`commit-msg: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
