// Runs one command as the bot: `pnpm bot <command> [args...]`.
// Examples: `pnpm bot git commit -m "..."`, `pnpm bot git push -u origin <branch>`,
// `pnpm bot gh pr create ...`. It mints a short-lived installation token, runs the
// command with the bot's identity, then revokes the token.

import { spawnSync } from "node:child_process";
import { botEnv, installationToken, revokeToken } from "./github-app.ts";

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    console.error("usage: pnpm bot <command> [args...]");
    return 2;
  }
  const repo = spawnSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
    {
      encoding: "utf8",
    },
  ).stdout.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error("could not tell which repo this is");
    return 1;
  }
  const token = await installationToken(repo);
  try {
    const result = spawnSync(command, args, { stdio: "inherit", env: botEnv(token, process.env) });
    return result.status ?? 1;
  } finally {
    await revokeToken(token).catch(() => console.error("warning: could not revoke the token"));
  }
}

process.exitCode = await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  return 1;
});
