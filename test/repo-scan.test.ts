import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { realPolicy } from "./helpers.ts";

test("repo scan: no tracked file contains a secret-looking string", () => {
  assert.equal(realPolicy.ok, true);
  if (!realPolicy.ok) return;
  const patterns = Object.values(realPolicy.policy.lanes).flatMap((l) => l.content);
  assert.ok(patterns.length > 0, "policy has content patterns");

  const root = fileURLToPath(new URL("..", import.meta.url));
  // Tracked files plus new, not yet tracked ones, so the scan also covers a PR in progress.
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  });
  const files = listed.split("\n").filter((f) => f !== "" && existsSync(`${root}/${f}`));
  assert.ok(files.length > 0, "git lists files");

  const hits: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(`${root}/${file}`, "utf8");
    } catch {
      continue; // unreadable (directory or submodule): nothing to scan
    }
    for (const pattern of patterns) {
      if (pattern.regex.test(text)) hits.push(`${file} matches ${pattern.source}`);
    }
  }
  assert.deepEqual(hits, []);
});
