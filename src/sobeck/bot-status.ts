// One commit status context of a head SHA, as the gate needs it (the eval gate and the
// review gate share it, so that they cannot drift apart). `readBotStatus` is the only
// request; the judging of what it returns lives with each gate.

import type { GithubClient } from "./github.ts";

// What the statuses of the head SHA say. `read: false` is a request that failed.
export type BotStatusFacts =
  | { read: true; found: false }
  | { read: true; found: true; state: string; creator: string | undefined }
  | { read: false; error: string };

type GhStatus = {
  id?: number;
  context?: string;
  state?: string;
  creator?: { login?: string } | null;
};

// `GET /commits/{sha}/statuses`: every status of the head SHA, newest first. The newest
// one with this context wins (highest id). Never throws.
export async function readBotStatus(
  client: GithubClient,
  repo: string,
  sha: string,
  context: string,
): Promise<BotStatusFacts> {
  try {
    const list = await client.paginate<GhStatus>(`/repos/${repo}/commits/${sha}/statuses`);
    if (!Array.isArray(list)) return { read: false, error: "the statuses are not a list" };
    const matching = list.filter((s) => s?.context === context);
    const first = matching[0];
    if (first === undefined) return { read: true, found: false };
    // The newest is the highest id; with no usable ids, the list order (newest first).
    const idOf = (s: GhStatus) => (typeof s.id === "number" ? s.id : -1);
    const newest = matching.reduce((a, b) => (idOf(b) > idOf(a) ? b : a), first);
    const login = newest.creator?.login;
    return {
      read: true,
      found: true,
      state: String(newest.state),
      creator: typeof login === "string" ? login : undefined,
    };
  } catch (error) {
    return { read: false, error: error instanceof Error ? error.message : String(error) };
  }
}
