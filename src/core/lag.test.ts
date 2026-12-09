import { afterEach, expect, test } from "bun:test";
import { resetRecentWork, startLagMonitor, timeRoute } from "./lag.ts";

/** Block the thread for `ms` milliseconds, like a synchronous query would. */
function block(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* spin */
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  resetRecentWork();
});

test("the lag monitor warns when a blocking call stalls the loop", async () => {
  const lines: string[] = [];
  stop = startLagMonitor({ intervalMs: 10, warnMs: 60, log: (l) => lines.push(l) });
  await sleep(30); // let it tick normally first
  expect(lines).toEqual([]);

  // Injected blocking call, as a heavy synchronous query would be.
  setTimeout(() => block(200), 0);
  await sleep(350);

  expect(lines.length).toBeGreaterThanOrEqual(1);
  expect(lines[0]).toMatch(/^\[lag\] event loop blocked for \d+ ms/);
  const ms = Number(/for (\d+) ms/.exec(lines[0]!)![1]);
  expect(ms).toBeGreaterThanOrEqual(150);
});

test("the lag line names work that finished during the stall", async () => {
  const lines: string[] = [];
  stop = startLagMonitor({ intervalMs: 10, warnMs: 60, log: (l) => lines.push(l) });
  await sleep(30);
  await timeRoute("GET", "/api/heavy", () => block(200), 100_000);
  await sleep(100);
  expect(lines.some((l) => l.includes("GET /api/heavy"))).toBe(true);
});

test("the lag monitor stays quiet while the loop is free", async () => {
  const lines: string[] = [];
  stop = startLagMonitor({ intervalMs: 10, warnMs: 60, log: (l) => lines.push(l) });
  await sleep(150);
  expect(lines).toEqual([]);
});

test("timeRoute logs only requests over the threshold and returns the result", async () => {
  const lines: string[] = [];
  const fast = await timeRoute("GET", "/api/fast", () => 1, 50, (l) => lines.push(l));
  const slow = await timeRoute("POST", "/api/slow", async () => {
    block(80);
    return 2;
  }, 50, (l) => lines.push(l));
  expect([fast, slow]).toEqual([1, 2]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^\[slow\] POST \/api\/slow \d+ ms$/);
});

test("timeRoute times a handler that throws and rethrows", async () => {
  const lines: string[] = [];
  await expect(
    timeRoute("GET", "/api/boom", () => {
      block(60);
      throw new Error("boom");
    }, 30, (l) => lines.push(l)),
  ).rejects.toThrow("boom");
  expect(lines).toHaveLength(1);
});
