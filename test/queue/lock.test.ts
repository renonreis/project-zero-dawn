import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquire, fileLock, STALE_AFTER_MS } from "../../src/queue/lock.ts";

function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zd-lock-"));
  const path = join(dir, "queue.lock");
  const clock = { t: new Date("2026-12-10T12:00:00Z") };
  const deps = fileLock(path, { pid: 111, now: () => clock.t, isAlive: () => true, ...over });
  return { dir, path, clock, deps, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("lock: it is taken, written with a pid and a time, and released", () => {
  const s = setup();
  const r = acquire(s.deps);
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(readFileSync(s.path, "utf8")), {
    pid: 111,
    at: "2026-12-10T12:00:00.000Z",
  });
  if (r.ok) r.release();
  assert.equal(existsSync(s.path), false);
  s.done();
});

test("lock: a live holder keeps it", () => {
  const s = setup();
  writeFileSync(s.path, JSON.stringify({ pid: 222, at: "2026-12-10T11:00:00.000Z" }));
  const r = acquire(s.deps);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.holder?.pid, 222);
  assert.equal(JSON.parse(readFileSync(s.path, "utf8")).pid, 222);
  s.done();
});

test("lock: stale by time is taken over", () => {
  const s = setup();
  const at = new Date(s.clock.t.getTime() - STALE_AFTER_MS - 1000).toISOString();
  writeFileSync(s.path, JSON.stringify({ pid: 222, at }));
  const r = acquire(s.deps);
  assert.equal(r.ok && r.takenOver, true);
  assert.equal(JSON.parse(readFileSync(s.path, "utf8")).pid, 111);
  s.done();
});

test("lock: stale by a dead pid is taken over", () => {
  const s = setup({ isAlive: (pid: number) => pid !== 222 });
  writeFileSync(s.path, JSON.stringify({ pid: 222, at: "2026-12-10T11:59:00.000Z" }));
  const r = acquire(s.deps);
  assert.equal(r.ok && r.takenOver, true);
  s.done();
});

test("lock: a damaged lock file is stale", () => {
  const s = setup();
  writeFileSync(s.path, "not json");
  assert.equal(acquire(s.deps).ok, true);
  s.done();
});

test("lock: release leaves a lock that someone else took over", () => {
  const s = setup();
  const r = acquire(s.deps);
  writeFileSync(s.path, JSON.stringify({ pid: 333, at: "2026-12-10T12:30:00.000Z" }));
  if (r.ok) r.release();
  assert.equal(existsSync(s.path), true);
  s.done();
});
