import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Cron } from "croner";
import type { ApiContext, BotContext } from "../../../core/plugin.ts";
import { initDb } from "../../../db/index.ts";
import { adminRoutes, adminWarmables } from "../api/admin.ts";
import { clearUserMemo } from "../api/memo.ts";
import { userRoutes, userWarmables } from "../api/user.ts";
import * as adminQueries from "../queries/admin.ts";
import * as userQueries from "../queries/user.ts";
import type { Warmable } from "./cached.ts";
import { ReadPool } from "./pool.ts";
import { WARM_CRON, WARM_PERIODS, warmCycle, warmSchedules, warmTargets } from "./warm.ts";

/** A bot context with an empty guild cache. */
const CTX = {
  client: { guilds: { cache: new Map([["g1", { channels: { cache: new Map() }, emojis: { cache: new Map() } }]]) } },
  guildId: "g1",
  params: {},
  session: { userId: "u1", role: "admin" },
} as unknown as ApiContext;

/** A pool that says it is not inline; the fake targets never call it. */
const WORKER_POOL = { inline: false } as unknown as ReadPool;

/** An inline pool, for refreshing real views in the test process. */
const INLINE_POOL = new ReadPool({ mode: "inline" });

/** A fake view that records its refreshes. */
function fakeView(route: string, seen: string[], fail = false): Warmable {
  return {
    label: route,
    periodFree: false,
    refresh: async (raw) => {
      seen.push(`${route} ${raw}`);
      if (fail) throw new Error("boom");
    },
  };
}

beforeAll(() => {
  initDb();
});

beforeEach(() => clearUserMemo());
afterEach(() => clearUserMemo());

test("one cycle refreshes every heavy user and admin view for 30d, year and all; the graveyard once", () => {
  const labels = warmTargets().map((t) => t.label);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels.filter((l) => l.startsWith("user/emoji-graveyard"))).toEqual(["user/emoji-graveyard (any period)"]);
  for (const route of ["user/rhythm", "user/emoji", "user/emoji-trend", "user/reacted", "user/channels", "user/voice", "user/sharing", "user/awards", "admin/drift", "admin/channels", "admin/clubs-events"]) {
    for (const period of WARM_PERIODS) expect(labels).toContain(`${route} ${period}`);
  }
  // Every relations kind.
  for (const kind of ["replies", "mentions", "voice"]) expect(labels).toContain(`admin/relations ${kind} all`);
  // Cheap admin views and the per-member inspect are not warmed.
  for (const route of ["admin/moderation", "admin/offenders", "admin/newcomers", "admin/economy", "admin/bot", "admin/inspect"]) {
    expect(labels.some((l) => l.startsWith(route))).toBe(false);
  }
  expect(labels).toHaveLength(8 * 3 + 1 + (3 + 3) * 3);
});

test("the schedule is a static cron that fires every nine minutes within the hour", () => {
  expect(warmSchedules.map((s) => [s.name, s.cron])).toEqual([["activity-warm", "*/9 * * * *"]]);
  const runs = new Cron(WARM_CRON).nextRuns(3, new Date("2026-12-09T10:00:30Z"));
  const gaps = runs.slice(1).map((d, i) => (d.getTime() - runs[i]!.getTime()) / 60_000);
  expect(gaps).toEqual([9, 9]);
});

test("a cycle refreshes each target in order, pauses between them, and logs a failure without stopping", async () => {
  const seen: string[] = [];
  const lines: string[] = [];
  const targets = [fakeView("a", seen), fakeView("b", seen, true), fakeView("c", seen)].map((view) => ({ label: `${view.label} all`, view, period: "all" }));
  const started = performance.now();
  const report = await warmCycle(CTX, { pool: WORKER_POOL, targets, staggerMs: 30, log: (l) => lines.push(l) });
  expect(performance.now() - started).toBeGreaterThanOrEqual(55);
  expect(seen).toEqual(["a all", "b all", "c all"]);
  expect(report).toEqual({ skipped: false, refreshed: 2, failed: 1 });
  expect(lines).toEqual(["[activity] warming b all failed: boom"]);
});

test("a cycle never overlaps the one before it", async () => {
  const seen: string[] = [];
  let release!: () => void;
  const slow: Warmable = { label: "slow", periodFree: false, refresh: () => new Promise<void>((r) => (release = r)) };
  const first = warmCycle(CTX, { pool: WORKER_POOL, targets: [{ label: "slow all", view: slow, period: "all" }], staggerMs: 0 });
  const second = await warmCycle(CTX, { pool: WORKER_POOL, targets: [{ label: "a all", view: fakeView("a", seen), period: "all" }], staggerMs: 0 });
  expect(second.skipped).toBe(true);
  expect(seen).toEqual([]);
  release();
  expect((await first).refreshed).toBe(1);
});

test("while reads run inline a cycle is skipped, and that is logged once", async () => {
  const lines: string[] = [];
  const seen: string[] = [];
  const targets = [{ label: "a all", view: fakeView("a", seen), period: "all" }];
  expect((await warmCycle(CTX, { pool: INLINE_POOL, targets, log: (l) => lines.push(l) })).skipped).toBe(true);
  expect((await warmCycle(CTX, { pool: INLINE_POOL, targets, log: (l) => lines.push(l) })).skipped).toBe(true);
  expect(seen).toEqual([]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("warm cycle skipped");
});

test("a warmed user view is served to the next request without running the query", async () => {
  const awards = userWarmables.find((w) => w.label === "user/awards")!;
  const spy = spyOn(userQueries, "awards");
  try {
    await awards.refresh("all", CTX as BotContext, INLINE_POOL);
    expect(spy).toHaveBeenCalledTimes(1);
    const route = userRoutes.find((r) => r.path === "/api/activity/user/awards")!;
    const res = await route.handle(new Request("http://x/api/activity/user/awards?period=all"), CTX);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("a warmed admin view is served to the next request without running the query", async () => {
  const channels = adminWarmables.find((w) => w.label === "admin/channels")!;
  const spy = spyOn(adminQueries, "channelHealth");
  try {
    await channels.refresh("year", CTX as BotContext, INLINE_POOL);
    const route = adminRoutes.find((r) => r.path === "/api/activity/admin/channels")!;
    const res = await route.handle(new Request("http://x/api/activity/admin/channels?period=year"), CTX);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});
