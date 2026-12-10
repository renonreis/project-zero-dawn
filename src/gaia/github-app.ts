// The bot's identity: a GitHub App (F1.1). Its private key lives in the macOS Keychain
// as one base64 line. Tokens are installation tokens that last at most one hour and
// reach only this repo, with only the permissions listed below.

import { execFileSync } from "node:child_process";
import { createSign } from "node:crypto";

export const BOT = {
  appId: "6141214",
  slug: "zd-factory-bot",
  userId: 367148203,
  keychainService: "zero-dawn-bot",
} as const;

export const BOT_LOGIN = `${BOT.slug}[bot]`;
export const BOT_EMAIL = `${BOT.userId}+${BOT.slug}[bot]@users.noreply.github.com`;

// The fewest permissions that let the bot push branches, open PRs and post the `eval`
// commit status (F3.3).
export const TOKEN_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  statuses: "write",
  metadata: "read",
};

export type KeyReader = () => string;

// Reads the key from the Keychain. Never logs or returns it in an error message.
export const keychainKey: KeyReader = () => {
  const stored = execFileSync(
    "security",
    ["find-generic-password", "-s", BOT.keychainService, "-a", BOT.appId, "-w"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
  return decodeKey(stored);
};

export function decodeKey(stored: string): string {
  const pem = Buffer.from(stored, "base64").toString("utf8");
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem)) {
    throw new Error("the Keychain item does not hold a base64 PEM private key");
  }
  return pem;
}

// An App JWT (RS256), valid for 9 minutes, backdated 60 s for clock drift.
export function appJwt(pem: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iat: nowSeconds - 60,
    exp: nowSeconds + 540,
    iss: BOT.appId,
  })}`;
  const signature = createSign("RSA-SHA256").update(data).sign(pem, "base64url");
  return `${data}.${signature}`;
}

type Fetch = typeof fetch;

async function api<T>(fetchFn: Fetch, method: string, path: string, auth: string, body?: unknown) {
  const response = await fetchFn(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "zd-gaia",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status}`);
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

// An installation token limited to one repo and to TOKEN_PERMISSIONS.
export async function installationToken(
  repo: string,
  readKey: KeyReader = keychainKey,
  fetchFn: Fetch = fetch,
): Promise<string> {
  const jwt = appJwt(readKey());
  const installation = await api<{ id: number }>(
    fetchFn,
    "GET",
    `/repos/${repo}/installation`,
    jwt,
  );
  const name = repo.split("/")[1];
  const result = await api<{ token: string }>(
    fetchFn,
    "POST",
    `/app/installations/${installation.id}/access_tokens`,
    jwt,
    { repositories: [name], permissions: TOKEN_PERMISSIONS },
  );
  return result.token;
}

export async function revokeToken(token: string, fetchFn: Fetch = fetch): Promise<void> {
  await api(fetchFn, "DELETE", "/installation/token", token);
}

// Environment for a child process that acts as the bot: git commits carry the bot's
// identity and git pushes and `gh` authenticate with the token. The token goes in
// the environment, never in argv, so it does not show up in `ps`.
export function botEnv(token: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const header = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...base,
    GH_TOKEN: token,
    GITHUB_TOKEN: token,
    GIT_AUTHOR_NAME: BOT_LOGIN,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_LOGIN,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "2",
    // An empty helper list first, so the engineer's stored credentials are never used.
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${header}`,
  };
}

// The bot's git identity with no token: for local commits that never leave the machine
// (eval dry runs). Nothing in it can push, and no token is minted for it.
export function botIdentityEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...base,
    GIT_AUTHOR_NAME: BOT_LOGIN,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_LOGIN,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    GIT_TERMINAL_PROMPT: "0",
  };
}
