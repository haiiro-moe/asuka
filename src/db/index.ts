import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { env } from "../config/env.ts";
import * as schema from "./schema.ts";

// bun test sets NODE_ENV=test — keep tests off the real database file.
const sqlite = new Database(
  process.env.NODE_ENV === "test" ? ":memory:" : env.DATABASE_PATH,
  { create: true },
);

/**
 * Connection tuning applied to every SQLite connection the app opens. See
 * `docs/performance.md` for what each value does and why it was chosen.
 */
export const CONNECTION_TUNING = {
  /** Page cache size in KiB (a negative `cache_size` means KiB): 64 MB, up from SQLite's 2 MB default. */
  cacheSizeKib: 64 * 1024,
  /** Memory-map ceiling in bytes: 1 GiB, enough to map the whole file so reads skip a copy. */
  mmapSizeBytes: 1024 * 1024 * 1024,
  /** How long a statement waits on a lock before `SQLITE_BUSY`, in milliseconds. */
  busyTimeoutMs: 5000,
} as const;

/**
 * Apply the journal mode and the performance pragmas to a connection.
 *
 * `journal_mode = WAL` stays; `synchronous = NORMAL` is the documented pairing
 * for WAL (a power cut can lose the last commits but never corrupts the file).
 * On `:memory:` databases (tests) the pragmas are accepted and do nothing useful.
 *
 * @param database - The connection to configure.
 */
export function applyConnectionPragmas(database: Database): void {
  database.exec("PRAGMA journal_mode = WAL;");
  database.exec("PRAGMA foreign_keys = ON;");
  database.exec("PRAGMA synchronous = NORMAL;");
  database.exec(`PRAGMA busy_timeout = ${CONNECTION_TUNING.busyTimeoutMs};`);
  database.exec(`PRAGMA cache_size = -${CONNECTION_TUNING.cacheSizeKib};`);
  database.exec(`PRAGMA mmap_size = ${CONNECTION_TUNING.mmapSizeBytes};`);
}

applyConnectionPragmas(sqlite);

export const db = drizzle(sqlite, { schema });
export { schema };
/** The raw bun:sqlite connection behind {@link db}, for pragmas and maintenance. */
export { sqlite };

/**
 * Refresh the query planner's statistics.
 *
 * With no statistics yet (`sqlite_stat1` missing or empty, as on a database that
 * has never been analysed) it runs a sampled `ANALYZE` (`analysis_limit = 1000`,
 * about 0.4 s on a 464 MB database). Otherwise it runs `PRAGMA optimize`, which
 * re-analyses only tables whose size changed a lot and returns at once when
 * nothing did. Both are bounded, so this is safe on boot and once a day.
 *
 * @param database - The connection to maintain. Defaults to the app connection.
 * @returns Which statement ran and how long it blocked the thread, in milliseconds.
 */
export function refreshPlannerStats(database: Database = sqlite): { ran: "analyze" | "optimize"; ms: number } {
  const started = performance.now();
  const hasStats =
    database.query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get() !== null &&
    database.query("SELECT 1 FROM sqlite_stat1 LIMIT 1").get() !== null;
  if (hasStats) {
    database.exec("PRAGMA optimize;");
  } else {
    database.exec("PRAGMA analysis_limit = 1000;");
    database.exec("ANALYZE;");
    database.exec("PRAGMA analysis_limit = 0;");
  }
  return { ran: hasStats ? "optimize" : "analyze", ms: Math.round(performance.now() - started) };
}

/**
 * Apply migrations, ensure singleton rows exist and refresh planner
 * statistics. Call once on boot.
 */
export function initDb() {
  migrate(db, { migrationsFolder: "./src/db/migrations" });

  // Ensure singleton rows (guild config + president) exist.
  db.insert(schema.guildConfig).values({ id: 1 }).onConflictDoNothing().run();
  db.insert(schema.president).values({ id: 1 }).onConflictDoNothing().run();

  const stats = refreshPlannerStats();
  console.log(`[db] planner stats: ${stats.ran} in ${stats.ms} ms`);
}

/** Fetch the singleton guild configuration row. */
export function getConfig() {
  const row = db
    .select()
    .from(schema.guildConfig)
    .where(eq(schema.guildConfig.id, 1))
    .get();
  if (!row) throw new Error("guild_config not initialized; call initDb() first");
  return row;
}

export type GuildConfig = ReturnType<typeof getConfig>;
