// A macOS seatbelt profile for running model-written code (doneWhen and the checks):
// no network, writes only in the worktree and temp folders, no reads of secrets.

import { homedir } from "node:os";

const quote = (path: string) => JSON.stringify(path);

export function seatbeltProfile(worktree: string, home = homedir()): string {
  const secrets = [".ssh", ".config/gh", ".zero-dawn", "Library/Keychains"].map(
    (p) => `(subpath ${quote(`${home}/${p}`)})`,
  );
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(allow network* (local unix-socket))",
    `(deny file-write* (require-not (require-any (subpath ${quote(worktree)}) (subpath "/private/tmp") (subpath "/private/var/folders") (literal "/dev/null"))))`,
    `(deny file-read* ${secrets.join(" ")})`,
  ].join("\n");
}

// A minimal environment: no tokens, no ZD_* control variables.
export function scrubbedEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "LANG", "TMPDIR", "TERM", "USER", "SHELL"];
  return Object.fromEntries(keep.filter((k) => base[k] !== undefined).map((k) => [k, base[k]]));
}
