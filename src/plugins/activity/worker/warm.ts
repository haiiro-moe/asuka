/**
 * The warm schedule: keeps the heavy everyone and admin views fresh in the memo
 * so a page load finds them computed.
 *
 * Every nine minutes ({@link WARM_CRON}), one cycle recomputes each heavy view
 * (`userWarmables`, `adminWarmables`) for each period the dashboard offers by
 * default ({@link WARM_PERIODS}). Jobs go to the read worker one at a time, in
 * its background lane, with {@link WARM_STAGGER_MS} between them, so a cycle
 * never holds the worker for more than one job and a person's request always
 * goes next. Results are fresh for ten minutes, so each entry is replaced
 * before it turns stale.
 *
 * Views keyed by member (admin inspect) are not warmed: they are computed on
 * first use and then served stale-while-revalidate like the rest.
 *
 * While the pool runs inline (tests, `ACTIVITY_READ_WORKER=off`, or a worker
 * that failed to start) a cycle is skipped: inline, warming would block the
 * main thread every nine minutes, which is what the worker is there to avoid.
 *
 * The cron string is a static literal: plugin modules load before the database
 * and no config can be read yet (as in `../maintenance.ts`). See docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import type { BotContext, Schedule } from "../../../core/plugin.ts";
import { adminWarmables } from "../api/admin.ts";
import { userWarmables } from "../api/user.ts";
import type { Warmable } from "./cached.ts";
import { readPool } from "./pool.ts";
import type { ReadPool } from "./pool.ts";

/** When a warm cycle starts: every nine minutes (minutes 0, 9, ..., 54 of each hour). */
export const WARM_CRON = "*/9 * * * *";

/** The periods warmed: the ones the dashboards open with and the heavy whole-history one. */
export const WARM_PERIODS = ["30d", "year", "all"] as const;

/** Pause between two warm jobs, in milliseconds. */
export const WARM_STAGGER_MS = 1000;

/** One refresh of a cycle. */
export interface WarmTarget {
  /** `route period`, for logs. */
  label: string;
  /** The view. */
  view: Warmable;
  /** The period value it is refreshed for. */
  period: string;
}

/**
 * Every refresh one cycle makes: each view for each warm period, and a
 * period-free view once.
 *
 * @param views - The views. Default the user and admin warm lists.
 * @returns The targets, in order.
 */
export function warmTargets(views: Warmable[] = [...userWarmables, ...adminWarmables]): WarmTarget[] {
  return views.flatMap((view) =>
    (view.periodFree ? WARM_PERIODS.slice(0, 1) : WARM_PERIODS).map((period) => ({
      label: `${view.label} ${view.periodFree ? "(any period)" : period}`,
      view,
      period,
    })),
  );
}

/** What a cycle did. */
export interface WarmReport {
  /** True when the cycle did not run (already running, or the pool is inline). */
  skipped: boolean;
  /** Refreshes that finished. */
  refreshed: number;
  /** Refreshes that failed (each logged). */
  failed: number;
}

/** Options for {@link warmCycle}; tests override them. */
export interface WarmOptions {
  /** The pool. Default the shared one. */
  pool?: ReadPool;
  /** The targets. Default {@link warmTargets}. */
  targets?: WarmTarget[];
  /** Pause between jobs in milliseconds. Default {@link WARM_STAGGER_MS}. */
  staggerMs?: number;
  /** Where warnings go. Default `console.warn`. */
  log?: (line: string) => void;
}

/** True while a cycle runs, so a slow cycle is never doubled by the next tick. */
let cycleRunning = false;

/** Whether the inline skip has been logged since the pool last ran in a worker, so it is said once. */
let inlineSkipLogged = false;

/**
 * Run one warm cycle: refresh every target, one at a time, pausing between
 * them. A failed refresh is logged and the cycle goes on; the memo keeps the
 * older result.
 *
 * @param ctx - The bot context (the guild cache, for keys that need it).
 * @param options - Pool, targets, pause, log.
 * @returns What the cycle did.
 */
export async function warmCycle(ctx: BotContext, options: WarmOptions = {}): Promise<WarmReport> {
  const pool = options.pool ?? readPool;
  const log = options.log ?? ((line) => console.warn(line));
  if (cycleRunning) return { skipped: true, refreshed: 0, failed: 0 };
  if (pool.inline) {
    if (!inlineSkipLogged) log("[activity] warm cycle skipped: reads run inline, and warming inline would block the bot");
    inlineSkipLogged = true;
    return { skipped: true, refreshed: 0, failed: 0 };
  }
  inlineSkipLogged = false;
  cycleRunning = true;
  const report: WarmReport = { skipped: false, refreshed: 0, failed: 0 };
  try {
    const targets = options.targets ?? warmTargets();
    for (const [i, target] of targets.entries()) {
      try {
        await target.view.refresh(target.period, ctx, pool);
        report.refreshed += 1;
      } catch (error) {
        report.failed += 1;
        log(`[activity] warming ${target.label} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (i < targets.length - 1) await Bun.sleep(options.staggerMs ?? WARM_STAGGER_MS);
    }
  } finally {
    cycleRunning = false;
  }
  return report;
}

/** The warm schedule, registered by the activity plugin. */
export const warmSchedules: Schedule[] = [
  {
    name: "activity-warm",
    cron: WARM_CRON,
    run: async (ctx) => {
      await warmCycle(ctx);
    },
  },
];
