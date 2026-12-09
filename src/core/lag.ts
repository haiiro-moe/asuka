/**
 * Event-loop lag and slow-route logging.
 *
 * Every database query is synchronous on the one thread that also runs the
 * Discord gateway and `Bun.serve`, so a slow query freezes everything and leaves
 * no trace. This module makes the freezes visible in the service journal:
 *
 * - {@link startLagMonitor} ticks on a timer and warns when a tick arrives late
 *   (`[lag] event loop blocked for 812 ms`), naming the routes that finished
 *   during the stall.
 * - {@link timeRoute} wraps a request handler and logs requests slower than a
 *   threshold (`[slow] GET /api/activity/user/awards 2601 ms`).
 *
 * See docs/performance.md.
 */

/** Default tick period of the lag monitor, in milliseconds. */
export const LAG_INTERVAL_MS = 100;
/** Default lag (a tick arriving this much later than due) that is logged, in milliseconds. */
export const LAG_WARN_MS = 250;
/** Default request duration that is logged as slow, in milliseconds. */
export const SLOW_ROUTE_MS = 500;
/** A finished unit of work shorter than this is not listed as a suspect in a lag line, in milliseconds. */
const SUSPECT_MIN_MS = 50;
/** How many finished units of work are remembered for lag attribution. */
const RECENT_LIMIT = 64;

/** Where warnings go. Defaults to `console.warn`, which lands in the service journal. */
export type LogFn = (line: string) => void;

/** A finished unit of work, remembered so a lag line can name its suspects. */
interface RecentWork {
  label: string;
  /** `performance.now()` when it finished. */
  end: number;
  /** Wall time in milliseconds. */
  ms: number;
}

const recent: RecentWork[] = [];

/**
 * Remember that `label` took `ms` and just finished. A later lag warning lists
 * the work that finished inside the stalled window.
 *
 * @param label - Short name, for example `GET /api/activity/user/awards`.
 * @param ms - Wall time of the work in milliseconds.
 * @param end - `performance.now()` at completion; defaults to now.
 */
export function noteWork(label: string, ms: number, end: number = performance.now()): void {
  recent.push({ label, end, ms });
  if (recent.length > RECENT_LIMIT) recent.shift();
}

/** Forget remembered work. For tests. */
export function resetRecentWork(): void {
  recent.length = 0;
}

/** Options for {@link startLagMonitor}. */
export interface LagMonitorOptions {
  /** Tick period in milliseconds. Default {@link LAG_INTERVAL_MS}. */
  intervalMs?: number;
  /** Lag in milliseconds above which a warning is logged. Default {@link LAG_WARN_MS}. */
  warnMs?: number;
  /** Sink for warnings. Default `console.warn`. */
  log?: LogFn;
}

let stopActive: (() => void) | null = null;

/**
 * Start the event-loop lag monitor. A timer is due every `intervalMs`; if it
 * fires more than `warnMs` late the loop was blocked, and one line is logged
 * with the stall length and the work (see {@link noteWork}) that finished during
 * it and took at least 50 ms. The timer is unref'd, so it never keeps the process
 * alive. Calling it again replaces the previous monitor.
 *
 * @param options - Tick period, threshold and log sink.
 * @returns A function that stops the monitor.
 */
export function startLagMonitor(options: LagMonitorOptions = {}): () => void {
  stopActive?.();
  const intervalMs = options.intervalMs ?? LAG_INTERVAL_MS;
  const warnMs = options.warnMs ?? LAG_WARN_MS;
  const log = options.log ?? ((line) => console.warn(line));

  let due = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = now - due;
    // The window the stall covers: from when the tick was due until now.
    const windowStart = due;
    due = now + intervalMs;
    if (lag < warnMs) return;
    const suspects = recent
      .filter((w) => w.end >= windowStart && w.ms >= SUSPECT_MIN_MS)
      .map((w) => `${w.label} ${Math.round(w.ms)} ms`);
    log(`[lag] event loop blocked for ${Math.round(lag)} ms${suspects.length ? `; finished meanwhile: ${suspects.join(", ")}` : ""}`);
  }, intervalMs);
  timer.unref?.();

  const stop = () => {
    clearInterval(timer);
    if (stopActive === stop) stopActive = null;
  };
  stopActive = stop;
  return stop;
}

/**
 * Run a request handler, log it when it is slow and remember it for lag
 * attribution.
 *
 * @param method - HTTP method.
 * @param path - URL path (no query string, which can carry tokens).
 * @param run - The handler to time.
 * @param thresholdMs - Duration above which a line is logged. Default {@link SLOW_ROUTE_MS}.
 * @param log - Sink for the slow line. Default `console.warn`.
 * @returns Whatever `run` resolves to; errors propagate after being timed.
 */
export async function timeRoute<T>(
  method: string,
  path: string,
  run: () => Promise<T> | T,
  thresholdMs: number = SLOW_ROUTE_MS,
  log: LogFn = (line) => console.warn(line),
): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } finally {
    const end = performance.now();
    const ms = end - started;
    const label = `${method} ${path}`;
    noteWork(label, ms, end);
    if (ms > thresholdMs) log(`[slow] ${label} ${Math.round(ms)} ms`);
  }
}
