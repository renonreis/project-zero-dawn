// Per-commit checks (F2.2): the PR's commits are read one by one. A commit by the bot may
// touch only the files its own `Zd-Function` owns. A commit by a code owner is not
// checked. Any other author, or a commit with no linked login, is red. Pure.

import { parseTrailers } from "../githooks/tracking.ts";
import { type OwnershipLoad, ownsPath } from "../policy/ownership.ts";
import { COMMIT_FILE_CAP, MAX_COMMITS } from "./config.ts";

// A file of `GET /commits/{sha}`.
export type CommitFile = { filename: string; previous_filename?: string };

export type CommitFacts = {
  sha: string;
  login: string | undefined; // `author.login`; undefined when the author is not linked
  message: string;
  files?: CommitFile[]; // read only for bot commits
};

export type CommitFindings = {
  red: boolean;
  reasons: string[];
  perFile: { path: string; lane: "red"; reason: string }[];
};

type Context = { botLogin: string; codeOwners: string[]; ownership: OwnershipLoad };

export function checkCommits(commits: CommitFacts[], ctx: Context): CommitFindings {
  const out: CommitFindings = { red: false, reasons: [], perFile: [] };
  const red = (reason: string) => {
    out.red = true;
    out.reasons.push(reason);
  };
  if (!ctx.ownership.ok) red(ctx.ownership.reason);
  if (!Array.isArray(commits) || commits.length === 0) {
    red("no commits could be read for this PR");
    return out;
  }
  if (commits.length > MAX_COMMITS) {
    red(`${commits.length} commits (more than ${MAX_COMMITS}); commits are not checked`);
    return out;
  }
  const bot = ctx.botLogin.toLowerCase();
  const owners = new Set(ctx.codeOwners.map((o) => o.toLowerCase()));
  let botChecked = 0;
  let ownerSkipped = 0;
  for (const commit of commits) {
    const id = String(commit.sha).slice(0, 7);
    const login = typeof commit.login === "string" ? commit.login.toLowerCase() : "";
    if (login === "") {
      red(`commit ${id}: no linked author login`);
    } else if (login === bot) {
      botChecked++;
      checkBotCommit(commit, id, ctx.ownership, out, red);
    } else if (owners.has(login)) {
      ownerSkipped++;
    } else {
      red(`commit ${id}: author ${commit.login} is neither the bot nor a code owner`);
    }
  }
  if (!out.red) {
    out.reasons.push(
      `ownership: ${botChecked} bot commit(s) inside their function's files, ${ownerSkipped} code-owner commit(s) not checked`,
    );
  }
  return out;
}

function checkBotCommit(
  commit: CommitFacts,
  id: string,
  ownership: OwnershipLoad,
  out: CommitFindings,
  red: (reason: string) => void,
): void {
  const values = parseTrailers(commit.message.replaceAll("\r\n", "\n")).get("Zd-Function") ?? [];
  if (values.length !== 1 || !values[0]) {
    red(`commit ${id}: ${values.length === 0 ? "missing" : "duplicated"} Zd-Function trailer`);
    return;
  }
  const fn = values[0];
  const files = commit.files;
  if (!Array.isArray(files)) {
    red(`commit ${id} (${fn}): its file list could not be read`);
    return;
  }
  if (files.length >= COMMIT_FILE_CAP) {
    red(`commit ${id} (${fn}): file list truncated at ${files.length} files`);
    return;
  }
  for (const file of files) {
    const touched =
      typeof file?.filename !== "string"
        ? [undefined]
        : [
            file.filename,
            ...(file.previous_filename === undefined ? [] : [file.previous_filename]),
          ];
    for (const path of touched) {
      if (typeof path === "string" && ownsPath(ownership, fn, path)) continue;
      const shown = typeof path === "string" ? path : "(malformed file entry)";
      out.red = true;
      out.perFile.push({
        path: shown,
        lane: "red",
        reason: `commit ${id}: outside the files owned by ${fn}`,
      });
      out.reasons.push(`commit ${id} (${fn}): ${shown} is outside the files ${fn} owns`);
    }
  }
}
