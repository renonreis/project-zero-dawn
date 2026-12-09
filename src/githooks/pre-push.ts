// git pre-push hook: the bot may push only zd/<function>/<slug> branches.

import { readFileSync } from "node:fs";
import { checkPush } from "./tracking.ts";

try {
  const errors = checkPush(readFileSync(0, "utf8").split("\n"), process.env);
  if (errors.length > 0) {
    console.error(`push rejected:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`pre-push: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
