// PostToolUse: format the file that was just edited. It never blocks.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { guard, readInput, rootOf } from "./io.ts";

guard("PostToolUse", () => {
  const input = readInput();
  const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
  const file = toolInput.file_path;
  const root = rootOf(process.env, input);
  const biome = join(root, "node_modules", ".bin", "biome");
  if (typeof file === "string" && /\.(ts|js|mjs|cjs|json)$/.test(file) && existsSync(biome)) {
    spawnSync(biome, ["format", "--write", file], { cwd: root, stdio: "ignore" });
  }
  return 0;
});
