/**
 * How a route reads: through the memo (`../api/memo.ts`) and the read pool
 * (`pool.ts`).
 *
 * A route builds its key and the job's arguments on the main thread (the
 * period, voice readiness, the guild's emoji ids: whatever the key depends on),
 * the pool runs the job (in the worker, or inline), and the route adds names
 * from the guild cache to the result on the main thread.
 *
 * This module also gives the president routes the pool (see the bottom of the
 * file).
 *
 * See docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import type { BotContext } from "../../../core/plugin.ts";
import { setPresidentRunner } from "../api/president.ts";
import type { PresidentQueryName } from "../api/president.ts";
import { memoRead, refreshMemo } from "../api/memo.ts";
import type { UserMemoKey } from "../api/memo.ts";
import { parsePeriodParam } from "../time.ts";
import type { Period } from "../time.ts";
import type { ReadJobArgs, ReadJobName, ReadJobResult } from "./jobs.ts";
import { ReadTimeoutError, readPool } from "./pool.ts";
import type { ReadPool } from "./pool.ts";

/** Options for one read. */
export interface ReadOptions {
  /** The pool to use. Default the shared {@link readPool}. */
  pool?: ReadPool;
  /** Recompute now whatever the memo holds (the warm schedule). */
  force?: boolean;
  /** The current time in unix seconds (tests). */
  now?: number;
}

/**
 * Read a job's result through the memo.
 *
 * The exclusion signature is read here, on the main thread, as part of the key;
 * the job reports the list it actually ran under, and the result is filed
 * under that one (`memo.ts`).
 *
 * @param key - The memo key without the exclusion list.
 * @param job - The job.
 * @param args - Builds the job's arguments; only called when the job runs.
 * @param options - Pool, force, clock.
 * @returns The job's result.
 * @throws {@link ReadTimeoutError} when the job took too long; the job's own error.
 */
export function cachedRead<N extends ReadJobName>(
  key: Omit<UserMemoKey, "exclusions">,
  job: N,
  args: () => ReadJobArgs<N>,
  options: ReadOptions = {},
): Promise<ReadJobResult<N>> {
  const pool = options.pool ?? readPool;
  const compute = (background: boolean) => pool.run(job, args(), { priority: background ? "background" : "request" });
  return options.force ? refreshMemo(key, compute, options.now) : memoRead(key, compute, options.now);
}

/**
 * Run a job without the memo, for the cheap views that must stay live.
 *
 * @param job - The job.
 * @param args - Its arguments.
 * @param pool - The pool. Default the shared {@link readPool}.
 * @returns The job's result.
 */
export async function uncachedRead<N extends ReadJobName>(job: N, args: ReadJobArgs<N>, pool: ReadPool = readPool): Promise<ReadJobResult<N>> {
  return (await pool.run(job, args)).value;
}

/**
 * A memoised view: a job plus how its key and arguments follow from a period
 * and the bot context. One definition serves the route and the warm schedule,
 * so both file results under the same key.
 */
export interface MemoView<N extends ReadJobName> {
  /** The job; also the memo route name. */
  job: N;
  /** The job's arguments for a period. Runs on the main thread, only when the job runs. */
  args: (period: Period, ctx: BotContext) => ReadJobArgs<N>;
  /** Anything else the result depends on, as a string (voice readiness, the guild's emoji). */
  extra?: (ctx: BotContext) => string;
  /** True when the result does not depend on the period: one entry serves every period. */
  periodFree?: boolean;
}

/**
 * Read a memoised view for a request (or, with `force`, refresh it).
 *
 * @param view - The view.
 * @param raw - The `?period=` value as asked (`""` when absent); part of the key.
 * @param period - The period it resolves to.
 * @param ctx - The bot context (the guild cache, for keys that need it).
 * @param options - Pool, force, clock.
 * @returns The job's result, without names; the route adds them.
 */
export function readView<N extends ReadJobName>(
  view: MemoView<N>,
  raw: string,
  period: Period,
  ctx: BotContext,
  options: ReadOptions = {},
): Promise<ReadJobResult<N>> {
  const key = { route: view.job, period: view.periodFree ? "any" : raw, extra: view.extra?.(ctx) };
  return cachedRead(key, view.job, () => view.args(period, ctx), options);
}

/** A view the warm schedule refreshes, with its job type erased. */
export interface Warmable {
  /** The memo route name plus any variant (the relations kind), for logs. */
  label: string;
  /** True when one refresh covers every period. */
  periodFree: boolean;
  /**
   * Recompute the view for one `?period=` value and keep the result, in the
   * pool's background lane.
   *
   * @param raw - A period value the web sends (`30d`, `year`, `all`).
   * @param ctx - The bot context.
   * @param pool - The pool. Default the shared one.
   */
  refresh(raw: string, ctx: BotContext, pool?: ReadPool): Promise<unknown>;
}

/**
 * Wrap a view for the warm schedule.
 *
 * @param view - The view the route reads.
 * @param variant - What tells this view apart from others of the same job (the relations kind), for logs.
 * @returns The same view, refreshable by period.
 */
export function warmable<N extends ReadJobName>(view: MemoView<N>, variant?: string): Warmable {
  return {
    label: variant ? `${view.job} ${variant}` : view.job,
    periodFree: view.periodFree ?? false,
    refresh: (raw, ctx, pool) => readView(view, raw, parsePeriodParam(raw), ctx, { force: true, pool }),
  };
}

/**
 * The answer to a read that timed out: 504 with `{ error }`. Anything else is
 * not handled here.
 *
 * @param error - What the read threw.
 * @returns The 504 response, or null when `error` is not a timeout (rethrow it).
 */
export function timeoutResponse(error: unknown): Response | null {
  if (!(error instanceof ReadTimeoutError)) return null;
  return Response.json({ error: "the query took too long, try again in a minute" }, { status: 504 });
}

/** The read job behind each president route. */
const PRESIDENT_JOBS = {
  connection: "president/connection",
  weekly: "president/weekly",
  groups: "president/groups",
  engagement: "president/engagement",
  clubs: "president/clubs",
} as const satisfies Record<PresidentQueryName, ReadJobName>;

// The president routes may import only the president queries (a test in
// queries/president.test.ts holds them to it), so they cannot import the pool.
// Instead the pool is handed to them here: each route runs the same president
// query, by name, in the worker. Loaded with the user and admin routes, so it
// is in place before the web server takes a request.
setPresidentRunner(async (name, scope) => (await readPool.run(PRESIDENT_JOBS[name], { scope })).value);
