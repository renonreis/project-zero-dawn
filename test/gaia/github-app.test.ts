import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  appJwt,
  BOT,
  BOT_EMAIL,
  BOT_LOGIN,
  botEnv,
  decodeKey,
  installationToken,
  TOKEN_PERMISSIONS,
} from "../../src/gaia/github-app.ts";
import { BOT_LOGIN as GATE_BOT_LOGIN } from "../../src/sobeck/config.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

test("bot: the gate and the bot agree on the bot's login", () => {
  assert.equal(BOT_LOGIN, GATE_BOT_LOGIN);
  assert.equal(BOT_EMAIL, "367148203+zd-factory-bot[bot]@users.noreply.github.com");
});

test("bot: the App JWT is RS256, issued by the App, short-lived and verifiable", () => {
  const now = 1_800_000_000;
  const jwt = appJwt(pem, now);
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header ?? "", "base64url").toString()), {
    alg: "RS256",
    typ: "JWT",
  });
  const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString());
  assert.equal(claims.iss, BOT.appId);
  assert.ok(claims.exp - claims.iat <= 600, "GitHub allows at most 10 minutes");
  const ok = createVerify("RSA-SHA256")
    .update(`${header}.${payload}`)
    .verify(publicKey, signature ?? "", "base64url");
  assert.ok(ok);
});

test("bot: the stored key must decode to a PEM", () => {
  assert.equal(decodeKey(Buffer.from(pem).toString("base64")), pem);
  assert.throws(() => decodeKey("614121"), /base64 PEM/);
});

test("bot: the token is limited to one repo and the fewest permissions", async () => {
  const calls: { method: string; url: string; body?: string }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url, body: init.body as string | undefined });
    const body = url.endsWith("/installation") ? { id: 42 } : { token: "t0k" };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const token = await installationToken("renonreis/project-zero-dawn", () => pem, fetchFn);
  assert.equal(token, "t0k");
  assert.equal(calls[1]?.url, "https://api.github.com/app/installations/42/access_tokens");
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
    repositories: ["project-zero-dawn"],
    permissions: TOKEN_PERMISSIONS,
  });
  assert.deepEqual(TOKEN_PERMISSIONS, {
    contents: "write",
    pull_requests: "write",
    statuses: "write",
    metadata: "read",
  });
});

test("bot: the child environment acts as the bot and drops stored credentials", () => {
  const env = botEnv("t0k", { PATH: "/bin" });
  assert.equal(env.GH_TOKEN, "t0k");
  assert.equal(env.GIT_AUTHOR_NAME, BOT_LOGIN);
  assert.equal(env.GIT_COMMITTER_EMAIL, BOT_EMAIL);
  assert.equal(env.GIT_CONFIG_KEY_0, "credential.helper");
  assert.equal(env.GIT_CONFIG_VALUE_0, "");
  assert.match(env.GIT_CONFIG_VALUE_1 ?? "", /^AUTHORIZATION: basic /);
  assert.equal(env.PATH, "/bin");
});
