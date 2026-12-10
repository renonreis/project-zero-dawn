import { readFileSync } from "node:fs";
import { loadLevelsFile } from "../policy/levels.ts";
import { loadOwnershipFile } from "../policy/ownership.ts";
import { loadPolicyFile } from "../policy/policy.ts";
import { createClient } from "./github.ts";
import { run } from "./run.ts";

// Runs from the checked-out base branch. Policy and CODEOWNERS come from there too.
function readOptional(url: URL): string | undefined {
  try {
    return readFileSync(url, "utf8");
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const eventName = process.env.GITHUB_EVENT_NAME;
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!token || !repo || !eventName || !eventPath) {
    console.error(
      "missing GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME or GITHUB_EVENT_PATH",
    );
    return 1;
  }
  const payload: unknown = JSON.parse(readFileSync(eventPath, "utf8"));
  return run({
    client: createClient({ token, apiUrl: process.env.GITHUB_API_URL }),
    repo,
    eventName,
    payload,
    policy: loadPolicyFile(new URL("../../policy/risk.json", import.meta.url)),
    ownership: loadOwnershipFile(new URL("../../policy/ownership.json", import.meta.url)),
    levels: loadLevelsFile(new URL("../../policy/levels.json", import.meta.url)),
    codeOwnersText: readOptional(new URL("../../.github/CODEOWNERS", import.meta.url)),
    log: (message) => console.log(message),
  });
}

process.exitCode = await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  return 1;
});
