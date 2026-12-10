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

// Yellow clears alone only when its effective level is at least 3 and this is on. The
// review gate (slice 4) is in place, so it is on. Yellow sits at level 2 in the levels file,
// so it still waits for a code-owner approval until a promotion PR raises it.
export const YELLOW_AUTO_ENABLED: boolean = true;

// The levels file, and the most pages of repo events (100 each) that one demotion read
// may take to reach the window start. More means the feed is too long to trust.
export const LEVELS_PATH = "policy/levels.json";
export const MAX_EVENT_PAGES = 10;

// Marks the check runs the gate writes. Read back to learn the lane SOBECK gave a PR.
export const GATE_EXTERNAL_ID = "sobeck-gate";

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

// The workflow whose push runs say whether `main` is healthy, the most commits of the base
// branch that one demotion read will walk for main-break incidents, and the most pages of
// workflow runs (100 each; the API serves at most 1000 results for a search).
export const MAIN_WORKFLOW = "checks.yml";
export const MAX_MAIN_COMMITS = 1000;
export const MAX_RUN_PAGES = 10;
