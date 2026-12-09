import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyConnectionPragmas, CONNECTION_TUNING, db, initDb, refreshPlannerStats, sqlite } from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "asuka-pragmas-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Read one single-value pragma. */
function pragma(d: Database, name: string): number | string {
  const row = d.query(`PRAGMA ${name}`).get() as Record<string, number | string>;
  return Object.values(row)[0]!;
}

test("a file database gets the tuned pragmas and stays in WAL", () => {
  const d = new Database(join(dir, "t.sqlite"), { create: true });
  applyConnectionPragmas(d);
  expect(pragma(d, "journal_mode")).toBe("wal");
  expect(pragma(d, "synchronous")).toBe(1); // NORMAL
  expect(pragma(d, "busy_timeout")).toBe(CONNECTION_TUNING.busyTimeoutMs);
  expect(pragma(d, "cache_size")).toBe(-CONNECTION_TUNING.cacheSizeKib);
  expect(pragma(d, "foreign_keys")).toBe(1);
  expect(Number(pragma(d, "mmap_size"))).toBeGreaterThan(0);
  d.close();
});

test("the app connection under test is in memory and tuned", () => {
  expect(pragma(sqlite, "busy_timeout")).toBe(CONNECTION_TUNING.busyTimeoutMs);
  expect(pragma(sqlite, "cache_size")).toBe(-CONNECTION_TUNING.cacheSizeKib);
  expect(pragma(sqlite, "foreign_keys")).toBe(1);
});

test("refreshPlannerStats analyses once, then only optimizes", () => {
  initDb(); // migrations + first analyse on the in-memory database
  db.run("INSERT INTO activity_messages (message_id, user_id, channel_id, ts, source) VALUES ('m1','u','c',1,'live')");
  const again = refreshPlannerStats();
  expect(["analyze", "optimize"]).toContain(again.ran);
  expect(again.ms).toBeLessThan(2000);
  expect(sqlite.query("SELECT count(*) AS n FROM sqlite_stat1").get()).toBeTruthy();
  expect(refreshPlannerStats().ran).toBe("optimize");
});

test("refreshPlannerStats on a fresh file database runs a bounded ANALYZE", () => {
  const d = new Database(join(dir, "s.sqlite"), { create: true });
  d.exec("CREATE TABLE t (a INTEGER, b INTEGER); CREATE INDEX t_a ON t (a);");
  d.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) INSERT INTO t SELECT i, i % 7 FROM n");
  expect(refreshPlannerStats(d).ran).toBe("analyze");
  expect(refreshPlannerStats(d).ran).toBe("optimize");
  expect(d.query("SELECT count(*) AS n FROM sqlite_stat1").get()).toEqual({ n: 1 });
  d.close();
});
