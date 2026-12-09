/**
 * The read worker's guarantee that it never writes.
 *
 * The worker's connection comes from `src/db/index.ts` like every other one,
 * which opens the file read-write (the app's own connection needs that). So the
 * worker switches its connection to `PRAGMA query_only` before it takes any
 * job: SQLite then refuses every statement that would change the file
 * (`INSERT`, `UPDATE`, `DELETE`, `CREATE`, `DROP`, ...) with "attempt to write a
 * readonly database". The worker reports the pragma as it reads back, and the
 * pool never uses a worker that is not read-only.
 *
 * @packageDocumentation
 */
import type { Database } from "bun:sqlite";

/**
 * Make a connection refuse writes and check that it does.
 *
 * @param database - The connection to lock down.
 * @returns True when `PRAGMA query_only` reads back as on.
 */
export function enforceReadOnly(database: Database): boolean {
  database.exec("PRAGMA query_only = ON;");
  const row = database.query("PRAGMA query_only").get() as { query_only: number } | null;
  return row?.query_only === 1;
}
