// The queue lock (F2.6): ~/.zero-dawn/queue.lock holds a PID and a timestamp. One holder at
// a time. A lock is stale after 6 hours or when its PID is dead, and a stale lock is taken
// over. Every GAIA run the queue starts happens while its process holds the lock.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const STALE_AFTER_MS = 6 * 60 * 60_000;

export type LockDeps = {
  read: () => string | undefined;
  create: (text: string) => boolean; // exclusive: false when the lock already exists
  remove: () => void;
  isAlive: (pid: number) => boolean;
  now: () => Date;
  pid: number;
};

export type LockResult =
  | { ok: true; takenOver: boolean; release: () => void }
  | { ok: false; holder: { pid: number; at: string } | undefined };

type Held = { pid: number; at: string };

function parse(text: string | undefined): Held | undefined {
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as Partial<Held>;
    if (typeof v.pid === "number" && Number.isInteger(v.pid) && typeof v.at === "string") {
      return { pid: v.pid, at: v.at };
    }
  } catch {
    // unreadable: handled as stale below
  }
  return undefined;
}

export function isStale(text: string, deps: LockDeps): boolean {
  const held = parse(text);
  if (held === undefined) return true;
  const age = deps.now().getTime() - Date.parse(held.at);
  if (Number.isNaN(age) || age > STALE_AFTER_MS || age < 0) return true;
  return !deps.isAlive(held.pid);
}

export function acquire(deps: LockDeps): LockResult {
  const mine = JSON.stringify({ pid: deps.pid, at: deps.now().toISOString() });
  let takenOver = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (deps.create(mine)) {
      return {
        ok: true,
        takenOver,
        release: () => {
          // Only remove a lock that is still ours.
          if (deps.read() === mine) deps.remove();
        },
      };
    }
    const text = deps.read();
    if (text !== undefined && !isStale(text, deps)) return { ok: false, holder: parse(text) };
    deps.remove();
    takenOver = true;
  }
  return { ok: false, holder: parse(deps.read()) };
}

export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export function fileLock(path: string, over: Partial<LockDeps> = {}): LockDeps {
  return {
    read: () => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    create: (text) => {
      mkdirSync(dirname(path), { recursive: true });
      try {
        writeFileSync(path, text, { flag: "wx" });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
    },
    remove: () => rmSync(path, { force: true }),
    isAlive: pidAlive,
    now: () => new Date(),
    pid: process.pid,
    ...over,
  };
}
