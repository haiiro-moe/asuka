/**
 * The read pool against a real worker on a real database file, and against
 * small stand-in workers (built from source strings) for the failure paths:
 * crash, start failure, timeout, priority.
 *
 * The test process itself runs on `:memory:` (NODE_ENV=test). The seeded
 * in-memory database is copied to a file with `VACUUM INTO`, the worker reads
 * that file, and the inline side reads memory: same data, two connections.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareJobs, jobCalls } from "../../../../scripts/compare-worker.ts";
import { nowSec } from "../../../core/util.ts";
import { db, initDb, schema, sqlite } from "../../../db/index.ts";
import { recordCommand, recordMessage, recordReactionAdd } from "../record.ts";
import { msg } from "../wrapped/testing.ts";
import { READ_JOBS, runReadJob } from "./jobs.ts";
import { ReadPool, ReadTimeoutError, readPool, readWorkerDisabled } from "./pool.ts";
import { enforceReadOnly } from "./read-only.ts";

const NOW = nowSec();
const DAY = 86400;
let dir = "";
let file = "";
/** The test's own connection to the file: keeps it open and plays the main thread's writes. */
let fileDb: Database;
/** Pools made by a test, closed after it. */
const pools: ReadPool[] = [];

/** The worker's environment: the test's, pointed at the file and out of test mode. */
function workerEnv(): Record<string, string> {
  const base = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  return { ...base, NODE_ENV: "production", DATABASE_PATH: file };
}

/** A pool on the real worker, logging into `lines`. */
function realPool(lines: string[] = [], options: { timeoutMs?: number } = {}): ReadPool {
  const pool = new ReadPool({ mode: "worker", env: workerEnv(), log: (l) => lines.push(l), ...options });
  pools.push(pool);
  return pool;
}

/** A worker URL for a stand-in worker written in plain JS. */
function fakeWorker(source: string): string {
  return URL.createObjectURL(new File([source], "fake-read-worker.js", { type: "text/javascript" }));
}

/** A pool on a stand-in worker, logging into `lines`. */
function fakePool(source: string, lines: string[], options: { timeoutMs?: number; startTimeoutMs?: number } = {}): ReadPool {
  const pool = new ReadPool({ mode: "worker", url: fakeWorker(source), log: (l) => lines.push(l), ...options });
  pools.push(pool);
  return pool;
}

/**
 * Hash of the database file and its WAL, to prove nothing was written. A
 * missing WAL counts as empty: SQLite creates an empty one on the first read
 * in WAL mode, which is not a write of any data.
 */
async function fileHash(): Promise<string> {
  const parts = await Promise.all(
    [file, `${file}-wal`].map(async (f) => Bun.hash((await Bun.file(f).exists()) ? await Bun.file(f).bytes() : new Uint8Array(0))),
  );
  return parts.join(":");
}

beforeAll(() => {
  initDb();
  for (const t of [schema.activityMessages, schema.activityEmoji, schema.activityReactions, schema.activityMentions, schema.activityCommands]) {
    db.delete(t).run();
  }
  db.update(schema.guildConfig).set({ activityExcludedChannelIds: "" }).run();
  // A little of everything, recent enough for every period.
  const users = ["u1", "u2", "u3"];
  for (let i = 0; i < 60; i++) {
    const userId = users[i % 3]!;
    const ts = NOW - (i % 20) * DAY - i * 37;
    const channelId = i % 4 === 0 ? "tA" : i % 2 === 0 ? "cA" : "cB";
    recordMessage(
      msg(userId, ts, {
        messageId: `w${i}`,
        channelId,
        parentChannelId: channelId === "tA" ? "cA" : null,
        replyToUserId: i > 0 ? users[(i + 1) % 3]! : null,
        replyToMessageId: i > 0 ? `w${i - 1}` : null,
        mentionedUserIds: i % 5 === 0 ? [users[(i + 2) % 3]!] : [],
        attachmentKinds: i % 7 === 0 ? ["image"] : [],
        linkDomains: i % 6 === 0 ? ["example.com"] : [],
        emoji: i % 3 === 0 ? [{ emoji: "custom:e1", name: "pog", count: 1 }] : [{ emoji: "\u{1F600}", name: null, count: 2 }],
      }),
    );
    if (i % 4 === 1) {
      recordReactionAdd({ messageId: `w${i}`, userId: users[(i + 1) % 3]!, emoji: "custom:e1", name: "pog", channelId, parentChannelId: null, messageAuthorId: userId, ts: ts + 5 });
    }
  }
  recordCommand("u1", "profile", true, NOW - 60);
  dir = mkdtempSync(join(tmpdir(), "asuka-read-worker-"));
  file = join(dir, "copy.sqlite");
  sqlite.exec(`VACUUM INTO '${file}'`);
  fileDb = new Database(file);
  // The app's connection makes the file WAL before any worker opens it; do the same here.
  fileDb.exec("PRAGMA journal_mode = WAL;");
});

afterEach(() => {
  for (const pool of pools.splice(0)) pool.close();
});

afterAll(() => {
  fileDb?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("under NODE_ENV=test the shared pool runs inline", () => {
  expect(readPool.inline).toBe(true);
  expect(readPool.status().mode).toBe("inline");
});

test("ACTIVITY_READ_WORKER=off turns the worker off; anything else leaves it on outside tests", () => {
  expect(readWorkerDisabled({ NODE_ENV: "test" })).toBe(true);
  expect(readWorkerDisabled({ NODE_ENV: "production" })).toBe(false);
  for (const off of ["off", "OFF", "0", "false", "no"]) expect(readWorkerDisabled({ ACTIVITY_READ_WORKER: off })).toBe(true);
  expect(readWorkerDisabled({ ACTIVITY_READ_WORKER: "on" })).toBe(false);
});

test("the comparison covers every read job", async () => {
  const calls = await jobCalls({ now: NOW, emojiIds: ["e1", "e2"], userIds: ["u1"] });
  expect(new Set<string>(calls.map((c) => c.name))).toEqual(new Set(Object.keys(READ_JOBS)));
});

test("the worker answers every job and period exactly like the inline path, and never writes", async () => {
  const before = await fileHash();
  const pool = realPool();
  const calls = await jobCalls({ now: NOW, emojiIds: ["e1", "e2"], userIds: ["u1"] });
  const rows = await compareJobs(pool, calls);
  expect(rows.filter((r) => !r.equal)).toEqual([]);
  // Not a vacuous match: the seeded data shows up.
  const channels = runReadJob("user/channels", { period: { from: 0, to: NOW + 1 } }).value;
  expect(channels.length).toBeGreaterThan(0);
  expect(pool.status()).toMatchObject({ mode: "worker", workers: 1, ready: 1, running: 0, queued: 0 });
  expect(await fileHash()).toBe(before);
}, 60_000);

test("a read-only connection refuses every kind of write", () => {
  const scratch = new Database(join(dir, "scratch.sqlite"), { create: true });
  try {
    scratch.exec("CREATE TABLE t (x INTEGER);");
    expect(enforceReadOnly(scratch)).toBe(true);
    expect(() => scratch.exec("INSERT INTO t VALUES (1);")).toThrow(/readonly/);
    expect(() => scratch.exec("UPDATE t SET x = 2;")).toThrow(/readonly/);
    expect(() => scratch.exec("DELETE FROM t;")).toThrow(/readonly/);
    expect(() => scratch.exec("CREATE TABLE u (y INTEGER);")).toThrow(/readonly/);
    expect(() => scratch.exec("DROP TABLE t;")).toThrow(/readonly/);
    // Reads still work.
    expect(scratch.query("SELECT count(*) AS n FROM t").get()).toEqual({ n: 0 });
  } finally {
    scratch.close();
  }
});

test("a worker whose connection is not read-only is never used", async () => {
  const lines: string[] = [];
  const pool = fakePool(`self.onmessage = () => {}; postMessage({ type: "ready", queryOnly: false });`, lines);
  const period = { from: 0, to: NOW + 1 };
  const outcome = await pool.run("admin/bot", { period });
  expect(outcome).toEqual(runReadJob("admin/bot", { period }));
  expect(lines.join("\n")).toContain("not read-only");
  expect(pool.status().mode).toBe("fallback");
});

test("an exclusion saved by another connection applies to the worker's very next job", async () => {
  const pool = realPool();
  const period = { from: 0, to: NOW + 1 };
  const first = await pool.run("user/channels", { period });
  expect(first.exclusions).toBe("");
  expect(first.value.map((r) => r.channelId)).toContain("cA");
  try {
    // The main thread saving the list, as PUT /api/config does.
    fileDb.exec("UPDATE guild_config SET activity_excluded_channel_ids = 'cA' WHERE id = 1;");
    const second = await pool.run("user/channels", { period });
    expect(second.exclusions).toBe("cA");
    expect(second.value.map((r) => r.channelId)).not.toContain("cA");
    // Threads under the excluded channel go too.
    expect(second.value.map((r) => r.channelId)).not.toContain("tA");
  } finally {
    fileDb.exec("UPDATE guild_config SET activity_excluded_channel_ids = '' WHERE id = 1;");
  }
}, 30_000);

test("an error inside a job reaches the caller, and the worker keeps going", async () => {
  const pool = realPool();
  await expect(pool.run("user/emoji-graveyard", { emojiIds: null as unknown as string[] })).rejects.toThrow();
  await expect(pool.run("nope" as never, {} as never)).rejects.toThrow("unknown read job: nope");
  const period = { from: 0, to: NOW + 1 };
  expect((await pool.run("admin/bot", { period })).value).toEqual(runReadJob("admin/bot", { period }).value);
}, 30_000);

test("a crash runs the job inline, logs it, and the next call starts a new worker", async () => {
  const lines: string[] = [];
  const pool = fakePool(`self.onmessage = () => process.exit(3); postMessage({ type: "ready", queryOnly: true });`, lines);
  const period = { from: 0, to: NOW + 1 };
  const expected = runReadJob("admin/bot", { period });
  expect(await pool.run("admin/bot", { period })).toEqual(expected);
  expect(lines.filter((l) => l.includes("crashed"))).toHaveLength(1);
  expect(lines.some((l) => l.includes("running read job admin/bot inline"))).toBe(true);
  // Not a start failure: the next call goes to a new worker (which crashes again here).
  expect(pool.status().mode).toBe("worker");
  expect(await pool.run("admin/bot", { period })).toEqual(expected);
  expect(lines.filter((l) => l.includes("crashed"))).toHaveLength(2);
});

test("a worker that cannot be created falls back inline for a while, and says so", async () => {
  const lines: string[] = [];
  const pool = new ReadPool({ mode: "worker", url: join(dir, "missing-worker.ts"), log: (l) => lines.push(l) });
  pools.push(pool);
  const period = { from: 0, to: NOW + 1 };
  expect(await pool.run("admin/bot", { period })).toEqual(runReadJob("admin/bot", { period }));
  expect(lines.join("\n")).toContain("failed to start");
  expect(pool.status().mode).toBe("fallback");
  expect(pool.inline).toBe(true);
});

test("a worker that never reports ready is given up on; queued jobs run inline", async () => {
  const lines: string[] = [];
  const pool = fakePool(`self.onmessage = () => {};`, lines, { startTimeoutMs: 200 });
  const period = { from: 0, to: NOW + 1 };
  expect(await pool.run("admin/bot", { period })).toEqual(runReadJob("admin/bot", { period }));
  expect(lines.join("\n")).toContain("not ready after 200 ms");
});

/** A stand-in that never answers `user/awards` and answers anything else with its name. */
const HANGS_ON_AWARDS = `
self.onmessage = (e) => {
  const m = e.data;
  if (m.name === "user/awards") return;
  postMessage({ type: "result", id: m.id, ok: true, value: m.name, exclusions: "", ms: 0 });
};
postMessage({ type: "ready", queryOnly: true });
`;

test("a job stuck in the worker times out with ReadTimeoutError and the worker is replaced", async () => {
  const lines: string[] = [];
  const pool = fakePool(HANGS_ON_AWARDS, lines, { timeoutMs: 300 });
  const period = { from: 0, to: 1 };
  const stuck = pool.run("user/awards", { period, voiceReady: false });
  await expect(stuck).rejects.toBeInstanceOf(ReadTimeoutError);
  // The next job goes to a new worker once the stuck one is gone.
  expect((await pool.run("admin/bot", { period })).value as unknown).toBe("admin/bot");
  expect(lines.filter((l) => l.includes("ran for 300 ms; restarting the read worker"))).toHaveLength(1);
});

test("a call still queued when its time runs out is dropped", async () => {
  const lines: string[] = [];
  const pool = fakePool(HANGS_ON_AWARDS, lines, { timeoutMs: 300 });
  const period = { from: 0, to: 1 };
  const [stuck, queued] = await Promise.allSettled([
    pool.run("user/awards", { period, voiceReady: false }),
    pool.run("admin/bot", { period }),
  ]);
  expect(stuck.status === "rejected" && stuck.reason instanceof ReadTimeoutError).toBe(true);
  expect(queued.status === "rejected" && queued.reason instanceof ReadTimeoutError).toBe(true);
  expect(pool.status().queued).toBe(0);
});

test("a call that times out only because it waited in the queue does not cost the worker its life", async () => {
  const lines: string[] = [];
  // Each job takes 200 ms; the worker answers with an id it picked when it started.
  const pool = fakePool(
    `const me = Math.random();
    self.onmessage = (e) => {
      const until = Date.now() + 200;
      while (Date.now() < until) {}
      postMessage({ type: "result", id: e.data.id, ok: true, value: me, exclusions: "", ms: 200 });
    };
    postMessage({ type: "ready", queryOnly: true });`,
    lines,
    { timeoutMs: 300 },
  );
  const period = { from: 0, to: 1 };
  const first = await pool.run("admin/bot", { period }); // started
  // A runs 200 ms; B waits 200 ms, then runs 200 ms: its caller gives up at 300 ms, while B runs.
  const [a, b] = await Promise.allSettled([pool.run("admin/bot", { period }), pool.run("admin/economy", { period })]);
  expect(a.status).toBe("fulfilled");
  expect(b.status === "rejected" && b.reason instanceof ReadTimeoutError).toBe(true);
  // Same worker afterwards, and no restart.
  expect((await pool.run("admin/bot", { period })).value).toBe(first.value);
  expect(lines.filter((l) => l.includes("restarting"))).toEqual([]);
});

test("requests go before background work", async () => {
  const lines: string[] = [];
  const pool = fakePool(
    `self.onmessage = async (e) => {
      const m = e.data;
      const until = Date.now() + 40;
      while (Date.now() < until) {}
      postMessage({ type: "result", id: m.id, ok: true, value: m.name, exclusions: "", ms: 40 });
    };
    postMessage({ type: "ready", queryOnly: true });`,
    lines,
  );
  const period = { from: 0, to: 1 };
  await pool.run("admin/economy", { period }); // started and ready, so the first background job runs at once
  const order: string[] = [];
  const track = (p: Promise<{ value: unknown }>) => p.then((o) => order.push(String(o.value)));
  await Promise.all([
    track(pool.run("admin/moderation", { period }, { priority: "background" })),
    track(pool.run("admin/offenders", { period }, { priority: "background" })),
    track(pool.run("admin/newcomers", { period }, { priority: "background" })),
    track(pool.run("admin/bot", { period })),
  ]);
  // The first background job was already running when the others arrived; the request goes next.
  expect(order).toEqual(["admin/moderation", "admin/bot", "admin/offenders", "admin/newcomers"]);
});

test("the main thread stays responsive while the worker is busy", async () => {
  const lines: string[] = [];
  const pool = fakePool(
    `self.onmessage = (e) => {
      const until = Date.now() + 600;
      while (Date.now() < until) {}
      postMessage({ type: "result", id: e.data.id, ok: true, value: 1, exclusions: "", ms: 600 });
    };
    postMessage({ type: "ready", queryOnly: true });`,
    lines,
  );
  await pool.run("admin/bot", { period: { from: 0, to: 1 } }); // started and warm
  let worst = 0;
  let due = performance.now() + 5;
  const ticker = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - due);
    due = now + 5;
  }, 5);
  try {
    await pool.run("admin/bot", { period: { from: 0, to: 1 } });
  } finally {
    clearInterval(ticker);
  }
  expect(worst).toBeLessThan(50);
});
