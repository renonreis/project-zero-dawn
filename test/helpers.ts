import { loadLevelsFile } from "../src/policy/levels.ts";
import { loadOwnershipFile } from "../src/policy/ownership.ts";
import { loadPolicyFile } from "../src/policy/policy.ts";

export const realPolicy = loadPolicyFile(new URL("../policy/risk.json", import.meta.url));
export const realOwnership = loadOwnershipFile(
  new URL("../policy/ownership.json", import.meta.url),
);

// Secret-looking strings are built at runtime so this repo's own key scan
// does not flag the test files.
export const fakeGithubToken = `${"gh"}${"p_"}${"a".repeat(24)}`;
export const fakePrivateKeyHeader = `${"-----BEGIN "}RSA ${"PRIVATE KEY-----"}`;
export const fakeAnthropicKey = `${"sk-"}${"ant-"}${"b".repeat(24)}`;

export const realLevels = loadLevelsFile(new URL("../policy/levels.json", import.meta.url));
