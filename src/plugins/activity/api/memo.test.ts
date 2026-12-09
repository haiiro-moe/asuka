import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { MemoComputed } from "./memo.ts";
import {
  USER_MEMO_MAX_STALE_SECONDS,
  USER_MEMO_WINDOW_SECONDS,
  clearUserMemo,
  memoRead,
  refreshMemo,
  userMemoSize,
} from "./memo.ts";

/** A promise with its resolve and reject in hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A computation that counts its calls and records whether each was in the background. */
function counter(values: unknown[]) {
  const calls: boolean[] = [];
  const compute = async (background: boolean): Promise<MemoComputed<unknown>> => {
    calls.push(background);
    return { value: values[Math.min(calls.length - 1, values.length - 1)] };
  };
  return { calls, compute };
}

/** The key used by most tests; the exclusion list is fixed so the config is not read. */
const KEY = { route: "user/x", period: "all", exclusions: "" };
const T0 = 1_000_000;

beforeEach(() => clearUserMemo());
afterEach(() => clearUserMemo());

test("a fresh result is served without computing again", async () => {
  const { calls, compute } = counter(["a", "b"]);
  expect(await memoRead(KEY, compute, T0)).toBe("a");
  expect(await memoRead(KEY, compute, T0 + USER_MEMO_WINDOW_SECONDS - 1)).toBe("a");
  expect(calls).toEqual([false]);
});

test("a stale result is served at once and refreshed once in the background", async () => {
  const gate = deferred<MemoComputed<string>>();
  const calls: boolean[] = [];
  const compute = (background: boolean) => {
    calls.push(background);
    return calls.length === 1 ? Promise.resolve({ value: "a" }) : gate.promise;
  };
  await memoRead(KEY, compute, T0);
  const stale = T0 + USER_MEMO_WINDOW_SECONDS;
  expect(await memoRead(KEY, compute, stale)).toBe("a");
  // A second stale read while the refresh runs does not start another.
  expect(await memoRead(KEY, compute, stale)).toBe("a");
  expect(calls).toEqual([false, true]);
  gate.resolve({ value: "b" });
  await Bun.sleep(0);
  expect(await memoRead(KEY, compute, stale + 1)).toBe("b");
  expect(calls).toEqual([false, true]);
});

test("a stale read returns before a slow refresh finishes", async () => {
  await memoRead(KEY, async () => ({ value: "old" }), T0);
  const slow = deferred<MemoComputed<string>>();
  const result = await memoRead(KEY, () => slow.promise, T0 + USER_MEMO_WINDOW_SECONDS + 5);
  expect(result).toBe("old");
  slow.resolve({ value: "new" });
  await Bun.sleep(0);
  expect(await memoRead(KEY, async () => ({ value: "unused" }), T0 + USER_MEMO_WINDOW_SECONDS + 6)).toBe("new");
});

test("a result older than the stale limit is not served: the caller waits for a new one", async () => {
  const { calls, compute } = counter(["a", "b"]);
  await memoRead(KEY, compute, T0);
  expect(await memoRead(KEY, compute, T0 + USER_MEMO_MAX_STALE_SECONDS)).toBe("b");
  expect(calls).toEqual([false, false]);
});

test("callers of a missing key at the same time share one computation", async () => {
  const gate = deferred<MemoComputed<string>>();
  let runs = 0;
  const compute = () => {
    runs += 1;
    return gate.promise;
  };
  const first = memoRead(KEY, compute, T0);
  const second = memoRead(KEY, compute, T0);
  gate.resolve({ value: "shared" });
  expect(await Promise.all([first, second])).toEqual(["shared", "shared"]);
  expect(runs).toBe(1);
});

test("a failed background refresh is logged and the older result stays", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await memoRead(KEY, async () => ({ value: "old" }), T0);
    const stale = T0 + USER_MEMO_WINDOW_SECONDS;
    expect(await memoRead<string>(KEY, async () => Promise.reject(new Error("boom")), stale)).toBe("old");
    await Bun.sleep(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("background refresh of user/x all failed");
    expect(await memoRead(KEY, async () => ({ value: "unused" }), stale + 1)).toBe("old");
  } finally {
    warn.mockRestore();
  }
});

test("a failed computation reaches the waiting caller, and the next call tries again", async () => {
  await expect(memoRead(KEY, async () => Promise.reject(new Error("boom")), T0)).rejects.toThrow("boom");
  expect(await memoRead(KEY, async () => ({ value: "ok" }), T0)).toBe("ok");
});

test("a result is filed under the exclusion list it reports, never under the one asked for", async () => {
  let runs = 0;
  const compute = async (): Promise<MemoComputed<string>> => {
    runs += 1;
    return { value: `built under b (${runs})`, exclusions: "b" };
  };
  // Asked under list "a", but the computation saw list "b" (it changed in between).
  expect(await memoRead({ ...KEY, exclusions: "a" }, compute, T0)).toBe("built under b (1)");
  // Under "b" it is a hit.
  expect(await memoRead({ ...KEY, exclusions: "b" }, compute, T0)).toBe("built under b (1)");
  // Under "a" it was never stored, so it is computed again.
  await memoRead({ ...KEY, exclusions: "a" }, compute, T0);
  expect(runs).toBe(2);
});

test("other periods, users and extras are separate entries", async () => {
  const { calls, compute } = counter(["a"]);
  await memoRead(KEY, compute, T0);
  await memoRead({ ...KEY, period: "30d" }, compute, T0);
  await memoRead({ ...KEY, userId: "u1" }, compute, T0);
  await memoRead({ ...KEY, extra: "true" }, compute, T0);
  expect(calls.length).toBe(4);
  expect(userMemoSize()).toBe(4);
});

test("refreshMemo recomputes a fresh entry in the background lane", async () => {
  const { calls, compute } = counter(["a", "b"]);
  await memoRead(KEY, compute, T0);
  expect(await refreshMemo(KEY, compute, T0 + 1)).toBe("b");
  expect(calls).toEqual([false, true]);
  expect(await memoRead(KEY, compute, T0 + 2)).toBe("b");
});

test("a computation that started before clearUserMemo is not stored after it", async () => {
  const gate = deferred<MemoComputed<string>>();
  const pending = memoRead(KEY, () => gate.promise, T0);
  clearUserMemo();
  gate.resolve({ value: "from before" });
  expect(await pending).toBe("from before");
  expect(userMemoSize()).toBe(0);
});
