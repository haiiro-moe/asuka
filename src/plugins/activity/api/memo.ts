/**
 * A small in-memory memo for the heavy activity views, with
 * stale-while-revalidate.
 *
 * Every member may call the user routes, and some of them scan a whole period
 * of the log. A result is kept per (route, period, exclusion list) and, when it
 * depends on who asks or whom it is about, per user id, plus whatever else it
 * depends on (`extra`). So a burst of page loads costs one computation.
 *
 * - **Fresh** for {@link USER_MEMO_WINDOW_SECONDS} (ten minutes) after it was
 *   computed: served as it is.
 * - **Stale** after that, up to {@link USER_MEMO_MAX_STALE_SECONDS}:
 *   {@link memoRead} serves it at once and starts one background refresh for
 *   the key (never two at once). The warm schedule (`../worker/warm.ts`)
 *   refreshes the heavy everyone and admin views every nine minutes, so those
 *   are rarely stale at all.
 * - **Older** than that, or missing: the caller waits for a fresh computation;
 *   callers asking for the same key at the same time share it.
 *
 * The channel exclusion list is part of every key (`exclusionSignature`), so a
 * channel excluded by any writer drops out of the very next read: entries
 * stored under an older list are never returned, fresh or stale, and age out
 * through the size bound. A computation that reports the list it actually ran
 * under (the read worker does) is filed under that list.
 *
 * The memo is bounded: at most {@link USER_MEMO_MAX_ENTRIES} results, the
 * least recently used one dropped first. It lives in this process only.
 *
 * @packageDocumentation
 */
import { nowSec } from "../../../core/util.ts";
import { exclusionSignature } from "../exclusion.ts";

/** How long a result is fresh, in seconds (10 minutes). */
export const USER_MEMO_WINDOW_SECONDS = 600;

/** How old a result may be and still be served while it is refreshed, in seconds (1 hour). */
export const USER_MEMO_MAX_STALE_SECONDS = 3600;

/** Most results kept at once. */
export const USER_MEMO_MAX_ENTRIES = 256;

/** A kept result and when it was computed. */
interface Entry {
  value: unknown;
  /** Unix seconds when the computation was asked for. */
  at: number;
}

/** The results, oldest use first (a `Map` keeps insertion order). */
const store = new Map<string, Entry>();

/** Computations under way, by key, so one key is never computed twice at once. */
const inflight = new Map<string, Promise<unknown>>();

/** Bumped by {@link clearUserMemo}, so a computation that started before a clear is not stored after it. */
let generation = 0;

/** What a memoised result is keyed by. */
export interface UserMemoKey {
  /** The route name, e.g. `user/awards`. */
  route: string;
  /** The `?period=` value as asked (after the default is applied). */
  period: string;
  /** The user the result depends on (who asks, or whom it is about); left out otherwise. */
  userId?: string;
  /** Anything else the result depends on (voice readiness, the guild's emoji ids). */
  extra?: string;
  /**
   * The exclusion-list signature the result is computed under. Left out, it is
   * read from the config at call time, so callers need not pass it.
   */
  exclusions?: string;
}

/** What a computation for {@link memoRead} returns. */
export interface MemoComputed<T> {
  /** The result. */
  value: T;
  /**
   * The exclusion signature the result was actually computed under, when the
   * computation knows it. It is filed under this list rather than the key's.
   */
  exclusions?: string;
}

/** The store key: every part of `key` and the exclusion list. */
function idOf(key: UserMemoKey, exclusions: string): string {
  return [key.route, key.period, key.userId ?? "", key.extra ?? "", exclusions].join("\u0000");
}

/** Keep `value` as the most recently used result, dropping the least recently used beyond the bound. */
function keep(id: string, value: unknown, at: number): void {
  store.delete(id);
  store.set(id, { value, at });
  while (store.size > USER_MEMO_MAX_ENTRIES) store.delete(store.keys().next().value!);
}

/** Mark an entry as just used. */
function touch(id: string, entry: Entry): void {
  store.delete(id);
  store.set(id, entry);
}

/** How old an entry is at `now`: `fresh`, `stale` (servable while refreshed) or `expired`. */
function ageOf(entry: Entry, now: number): "fresh" | "stale" | "expired" {
  const age = now - entry.at;
  // A negative age (a clock set back, in tests) counts as expired.
  if (age < 0) return "expired";
  if (age < USER_MEMO_WINDOW_SECONDS) return "fresh";
  return age < USER_MEMO_MAX_STALE_SECONDS ? "stale" : "expired";
}

/**
 * Return the memoised result for `key` while it is fresh, or compute and keep
 * it. Synchronous, so it never serves a stale result: past the window it
 * computes again. The exclusion list in force is part of the key.
 *
 * @param key - What the result depends on.
 * @param compute - Builds the result; called at most once per key while the result is fresh.
 * @param now - The current time in unix seconds (tests pass one).
 * @returns The result, the same value for every call while it is fresh.
 */
export function userMemo<T>(key: UserMemoKey, compute: () => T, now: number = nowSec()): T {
  const id = idOf(key, key.exclusions ?? exclusionSignature());
  const hit = store.get(id);
  if (hit && ageOf(hit, now) === "fresh") {
    touch(id, hit);
    return hit.value as T;
  }
  const value = compute();
  keep(id, value, now);
  return value;
}

/**
 * Start (or join) the computation for a key and keep its result.
 *
 * @param key - The key, with `exclusions` filled in.
 * @param compute - The computation; `true` when nobody is waiting for it.
 * @param background - Passed to `compute`.
 * @param now - The time the result is filed at.
 */
function startCompute<T>(
  key: UserMemoKey & { exclusions: string },
  compute: (background: boolean) => Promise<MemoComputed<T>>,
  background: boolean,
  now: number,
): Promise<T> {
  const id = idOf(key, key.exclusions);
  const running = inflight.get(id);
  if (running) return running as Promise<T>;
  const startedIn = generation;
  const promise = (async () => {
    const out = await compute(background);
    if (startedIn === generation) keep(idOf(key, out.exclusions ?? key.exclusions), out.value, now);
    return out.value;
  })();
  inflight.set(id, promise);
  const done = () => {
    if (inflight.get(id) === promise) inflight.delete(id);
  };
  promise.then(done, done);
  return promise;
}

/**
 * Read a result through the memo, stale-while-revalidate.
 *
 * Fresh: returned as is. Stale (older than {@link USER_MEMO_WINDOW_SECONDS},
 * younger than {@link USER_MEMO_MAX_STALE_SECONDS}): returned at once, and one
 * background refresh of the key starts unless one is already running (its
 * failure is logged and the stale result stays). Missing or older: computed,
 * and callers asking at the same time share the one computation.
 *
 * @param key - What the result depends on.
 * @param compute - Builds the result. Its argument is true for a background refresh nobody waits for.
 * @param now - The current time in unix seconds (tests pass one).
 * @returns The result.
 * @throws What `compute` throws, when the caller had to wait for it.
 */
export async function memoRead<T>(
  key: UserMemoKey,
  compute: (background: boolean) => Promise<MemoComputed<T>>,
  now: number = nowSec(),
): Promise<T> {
  const full = { ...key, exclusions: key.exclusions ?? exclusionSignature() };
  const id = idOf(full, full.exclusions);
  const hit = store.get(id);
  const age = hit ? ageOf(hit, now) : "expired";
  if (hit && age !== "expired") {
    touch(id, hit);
    if (age === "stale" && !inflight.has(id)) {
      startCompute(full, compute, true, now).catch((error: unknown) =>
        console.warn(`[activity] background refresh of ${key.route} ${key.period} failed; serving the older result:`, error),
      );
    }
    return hit.value as T;
  }
  return startCompute(full, compute, false, now);
}

/**
 * Recompute a key now, whatever its age, and keep the result. Joins a
 * computation of the same key that is already running. Used by the warm
 * schedule.
 *
 * @param key - What the result depends on.
 * @param compute - Builds the result; called with `true` (nobody waits for it).
 * @param now - The time the result is filed at.
 * @returns The new result.
 */
export function refreshMemo<T>(
  key: UserMemoKey,
  compute: (background: boolean) => Promise<MemoComputed<T>>,
  now: number = nowSec(),
): Promise<T> {
  return startCompute({ ...key, exclusions: key.exclusions ?? exclusionSignature() }, compute, true, now);
}

/** Drop every memoised result (tests, and after a change that must show at once). Running computations are not stored. */
export function clearUserMemo(): void {
  generation += 1;
  store.clear();
  inflight.clear();
}

/**
 * How many results are kept right now.
 *
 * @internal For the tests of the size bound.
 */
export function userMemoSize(): number {
  return store.size;
}
