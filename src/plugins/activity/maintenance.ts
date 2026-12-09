/**
 * Database maintenance jobs of the activity plugin.
 *
 * The activity tables hold over a million rows and grow all year, so the query
 * planner's statistics drift. `PRAGMA optimize` (bounded, and a no-op when
 * nothing changed enough) keeps them fresh. See docs/performance.md.
 */
import { refreshPlannerStats } from "../../db/index.ts";
import type { Schedule } from "../../core/plugin.ts";

/**
 * Refresh the planner statistics and log what ran and how long it blocked.
 *
 * @returns The statement that ran and its duration in milliseconds.
 */
export function runOptimize(): { ran: "analyze" | "optimize"; ms: number } {
  const result = refreshPlannerStats();
  console.log(`[db] ${result.ran} finished in ${result.ms} ms`);
  return result;
}

/**
 * Daily maintenance schedule: `PRAGMA optimize` at 04:15 server time. The cron
 * string is a static literal because plugin modules load before the database.
 */
export const maintenanceSchedules: Schedule[] = [
  { name: "db-optimize", cron: "15 4 * * *", run: () => void runOptimize() },
];
