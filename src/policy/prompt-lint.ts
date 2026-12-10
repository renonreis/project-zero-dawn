// Prompt and skill format (F2.4). Every prompt and skill is a Markdown file with the
// three sections D10 asks for, in order, and stays small. Red: it lives in src/policy.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const MAX_LINES = 200;
export const MAX_BYTES = 12 * 1024;
const SECTIONS = ["## Goal", "## Effort", "## Done when"];

export function lintPrompt(text: string): string[] {
  const errors: string[] = [];
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_BYTES) errors.push(`too large: ${bytes} bytes (max ${MAX_BYTES})`);
  const lines = text.split("\n");
  const count = text.endsWith("\n") ? lines.length - 1 : lines.length;
  if (count > MAX_LINES) errors.push(`too long: ${count} lines (max ${MAX_LINES})`);

  // Headings outside fenced code blocks only.
  const headings: { text: string; line: number }[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && /^## /.test(line)) headings.push({ text: line.trim(), line: i });
  });
  const found = SECTIONS.map((s) => headings.findIndex((h) => h.text === s));
  SECTIONS.forEach((s, i) => {
    if (found[i] === -1) errors.push(`missing section "${s}"`);
  });
  const present = found.filter((i) => i !== -1);
  if (present.some((v, i) => i > 0 && v < (present[i - 1] ?? 0))) {
    errors.push(`sections must come in this order: ${SECTIONS.join(", ")}`);
  }
  const doneAt = found[2] ?? -1;
  if (doneAt !== -1) {
    const start = headings[doneAt]?.line ?? 0;
    const end = headings[doneAt + 1]?.line ?? lines.length;
    if (!lines.slice(start + 1, end).some((l) => /^\s*- \[ \] \S/.test(l))) {
      errors.push('"## Done when" needs at least one "- [ ]" check');
    }
  }
  return errors;
}

// Every .md file under prompts/ and skills/ in the repo.
export function promptFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".md")) out.push(relative(root, path));
    }
  };
  for (const top of ["prompts", "skills"]) walk(join(root, top));
  return out.sort();
}

export function lintRepo(root: string): string[] {
  return promptFiles(root).flatMap((file) =>
    lintPrompt(readFileSync(join(root, file), "utf8")).map((e) => `${file}: ${e}`),
  );
}
