/**
 * How the activity queries read a period from a large log table.
 *
 * SQLite picks the `ts` index for any `ts` range, even one that covers the whole
 * table. For a period that starts at or before the first row (the `all` period
 * and anything as wide) that index walk fetches every row out of order, which
 * on a 1.5 M row log costs two to four times a plain scan. The helpers here
 * read such a period with a plain table scan (`NOT INDEXED`) and leave out the
 * bounds every row already meets, so the rows read and the results are the same.
 * Narrower periods keep the ranged index read.
 *
 * Exclusion helpers: `notExcluded` is checked per row, and on a full scan that
 * check is the costliest part of a grouped count. When the channel and parent
 * columns are part of the group key, {@link visibleChannel} drops the excluded
 * groups afterwards instead, with the same result.
 *
 * See docs/activity/queries-user.md ("Reading a period").
 */
import { and, gte, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { db } from "../../../db/index.ts";
import { excludedChannelIds } from "../exclusion.ts";
import type { Period } from "../time.ts";

/**
 * `column < to` written so that no index can serve it (`+column`): the upper
 * bound of a whole-period read must not turn it back into a walk of the `ts`
 * index, also when the query reads the plain table (a join).
 *
 * @param column - The time column.
 * @param to - The exclusive end.
 */
export function before(column: SQLiteColumn, to: number): SQL {
  return sql`+${column} < ${to}`;
}

/** The way to read one table for one period. */
export interface PeriodScan {
  /**
   * What to select from: the table itself (ranged index read allowed), or the
   * table marked `NOT INDEXED` for a full scan.
   */
  source: SQLiteTable | SQL;
  /** The `ts` condition still needed; undefined when every row is inside the period. */
  ts: SQL | undefined;
  /** True when the period reaches back to the table's first row, so it is read by a full scan. */
  whole: boolean;
}

/**
 * The smallest and largest value of a time column, each read from its index
 * (two separate statements: SQLite only uses the index for a lone `min` or `max`).
 *
 * @param table - The table.
 * @param column - Its indexed time column.
 * @returns Both bounds, or null when the table is empty.
 */
export function timeBounds(table: SQLiteTable, column: SQLiteColumn): { min: number; max: number } | null {
  const lo = db.select({ v: sql<number | null>`min(${column})` }).from(table).get()?.v;
  const hi = db.select({ v: sql<number | null>`max(${column})` }).from(table).get()?.v;
  if (lo == null || hi == null) return null;
  return { min: lo, max: hi };
}

/**
 * Decide how to read `table` for the period `p`.
 *
 * - The period starts at or before the first row: a full scan, with only the
 *   upper bound kept, and that only if some row is at or after `p.to` (as
 *   {@link before}, so the planner keeps the scan).
 * - Otherwise: the table with the usual `from <= ts < to` range, which the
 *   planner serves from the `ts` index.
 *
 * An empty table counts as whole (nothing to read either way).
 *
 * @param table - The log table.
 * @param column - Its `ts` column (indexed).
 * @param p - The period.
 * @returns The source to select from and the `ts` condition to add.
 */
export function periodScan(table: SQLiteTable, column: SQLiteColumn, p: Period): PeriodScan {
  const bounds = timeBounds(table, column);
  if (bounds === null || p.from <= bounds.min) {
    const source = sql`${table} not indexed`;
    const ts = bounds !== null && bounds.max >= p.to ? before(column, p.to) : undefined;
    return { source, ts, whole: true };
  }
  return { source: table, ts: and(gte(column, p.from), lt(column, p.to)), whole: false };
}

/**
 * A column as plain SQL. Drizzle refuses to select a table's column when the
 * query reads from an SQL source such as {@link PeriodScan.source} (`NOT
 * INDEXED`), so selected columns go through this; conditions and `GROUP BY`
 * take the columns as they are.
 *
 * @param column - The column.
 * @returns The same column as an SQL expression typed `T`.
 */
export function col<T>(column: SQLiteColumn): SQL<T> {
  return sql<T>`${column}`;
}

/**
 * A test for channel/parent pairs against the exclusion list, read once.
 *
 * Use it on rows grouped by (channel, parent) in SQL without `notExcluded`: a
 * group is kept exactly when its rows would have passed `notExcluded`, since
 * that filter reads nothing but those two columns.
 *
 * @returns A function that is true when neither the channel nor its parent is excluded.
 */
export function visibleChannel(): (channelId: string, parentChannelId: string | null) => boolean {
  const excluded = excludedChannelIds();
  if (excluded.size === 0) return () => true;
  return (channelId, parentChannelId) =>
    !excluded.has(channelId) && (parentChannelId == null || !excluded.has(parentChannelId));
}

/**
 * Compare two strings by code unit, like SQLite's default `BINARY` collation
 * does for the ASCII ids used here; for sorts that must match an SQL `ORDER BY`.
 *
 * @returns Negative, zero or positive.
 */
export function binaryCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
