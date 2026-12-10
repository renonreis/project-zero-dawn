// Constants of the gate. They live in the base branch, so a PR cannot change them
// for its own verdict.

export const BOT_LOGIN = "zd-factory-bot[bot]";

export const CHECK_NAME = "sobeck";

export const FUNCTIONS = [
  "demeter",
  "poseidon",
  "eleuthia",
  "hephaestus",
  "hades",
  "artemis",
  "apollo",
  "aether",
  "minerva",
] as const;

export const BRANCH_PATTERN = new RegExp(`^zd/(${FUNCTIONS.join("|")})/[a-z0-9][a-z0-9-]*$`);

// Autonomy level of the yellow lane in this repo. In slice 1 it is N2, so a yellow
// PR waits for a code-owner approval. Only a level above N2 would clear it alone.
export const YELLOW_LEVEL = 2;
export const YELLOW_AUTO_LEVEL = 3;

// The files API returns at most 3000 files. A list that long may be cut short.
export const MAX_FILES = 3000;

// Commits per PR that SOBECK will check one by one. More than this is red.
export const MAX_COMMITS = 50;

// `GET /commits/{sha}` lists at most this many files per page. A list this long may be cut.
export const COMMIT_FILE_CAP = 300;

// Test files SOBECK reads for the criteria thread. More than this is red.
export const MAX_TEST_FILES = 300;

// A spec or test file larger than this is not read (the contents API stops at 1 MB).
export const MAX_THREAD_FILE_BYTES = 1_000_000;
