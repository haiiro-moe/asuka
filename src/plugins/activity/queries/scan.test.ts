import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, initDb, schema } from "../../../db/index.ts";
import type { MessageFacts } from "../facts.ts";
import { recordMessage } from "../record.ts";
import { channelHealth, drift, relations } from "./admin.ts";
import { periodScan, timeBounds, visibleChannel } from "./scan.ts";
import { awards, channelFavourites, rhythm, sharing } from "./user.ts";

const DAY = 86400;
/** Monday 2027-01-04 00:00 UTC. */
const MON = 1_799_020_800;
const m = schema.activityMessages;

function setExcluded(list: string) {
  db.update(schema.guildConfig).set({ activityExcludedChannelIds: list }).where(eq(schema.guildConfig.id, 1)).run();
}

let seq = 0;
function msg(over: Partial<MessageFacts> = {}): string {
  const messageId = over.messageId ?? `s${++seq}`;
  recordMessage({
    messageId,
    userId: "u1",
    channelId: "c1",
    parentChannelId: null,
    ts: MON,
    replyToUserId: null,
    replyToMessageId: null,
    mentionedUserIds: [],
    attachmentKinds: [],
    linkDomains: [],
    stickerCount: 0,
    length: 5,
    emoji: [],
    source: "live",
    ...over,
  });
  return messageId;
}

function reset() {
  for (const t of [schema.activityMentions, schema.activityEmoji, schema.activityMessages]) db.delete(t).run();
  setExcluded("");
}

beforeAll(() => initDb());
beforeEach(reset);
afterAll(reset);

test("timeBounds is null on an empty table and the extremes otherwise", () => {
  expect(timeBounds(m, m.ts)).toBeNull();
  msg({ ts: MON + 5 });
  msg({ ts: MON - 5 });
  expect(timeBounds(m, m.ts)).toEqual({ min: MON - 5, max: MON + 5 });
});

test("periodScan reads a period reaching the first row as a full scan, keeping only a needed upper bound", () => {
  expect(periodScan(m, m.ts, { from: 0, to: MON }).whole).toBe(true);
  msg({ ts: MON });
  msg({ ts: MON + DAY });

  const all = periodScan(m, m.ts, { from: 0, to: MON + 2 * DAY });
  expect(all.whole).toBe(true);
  expect(all.ts).toBeUndefined();

  // The last row is at `to`, so the upper bound stays.
  const capped = periodScan(m, m.ts, { from: MON, to: MON + DAY });
  expect(capped.whole).toBe(true);
  expect(capped.ts).toBeDefined();

  const narrow = periodScan(m, m.ts, { from: MON + 1, to: MON + 2 * DAY });
  expect(narrow.whole).toBe(false);
  expect(narrow.ts).toBeDefined();
});

test("visibleChannel hides excluded channels and the threads under them", () => {
  expect(visibleChannel()("x", "y")).toBe(true);
  setExcluded(" c2 , c3");
  const visible = visibleChannel();
  expect(visible("c1", null)).toBe(true);
  expect(visible("c2", null)).toBe(false);
  expect(visible("t1", "c3")).toBe(false);
  expect(visible("t1", "c1")).toBe(true);
});

test("whole-period reads give the same results as the narrow path, upper bound and exclusion included", () => {
  // Two channels, a thread under each, replies, a late message at the end bound.
  const a = msg({ channelId: "c1", ts: MON + 3600, userId: "u1", attachmentKinds: ["image"], linkDomains: ["tenor.com"] });
  msg({ channelId: "t1", parentChannelId: "c1", ts: MON + 2 * 3600, userId: "u2", replyToMessageId: a, replyToUserId: "u1" });
  const b = msg({ channelId: "c2", ts: MON + 6 * 3600, userId: "u3", stickerCount: 2 });
  msg({ channelId: "t2", parentChannelId: "c2", ts: MON + 7 * 3600, userId: "u1", replyToMessageId: b, replyToUserId: "u3" });
  msg({ channelId: "c1", ts: MON + DAY, userId: "u2", attachmentKinds: ["video", "image"] });
  for (let i = 0; i < 10; i++) msg({ channelId: "c1", ts: MON + DAY + 60 * (i + 1), userId: "u2", replyToMessageId: a, replyToUserId: "u1" });
  const end = MON + 2 * DAY;
  msg({ channelId: "c1", ts: end, userId: "u3" });
  // The first row, in a channel that is excluded below, so it never counts.
  msg({ channelId: "c2", ts: 1, userId: "u3" });
  setExcluded("c2");

  // `whole` (from 0, a full scan) against the ts-index path (from just after the first row):
  // both hold the same visible rows.
  const whole = { from: 0, to: end };
  const narrow = { from: 2, to: end };
  expect(periodScan(m, m.ts, whole).whole).toBe(true);
  expect(periodScan(m, m.ts, narrow).whole).toBe(false);

  expect(channelFavourites(whole)).toEqual(channelFavourites(narrow));
  expect(channelFavourites(whole)).toEqual([
    { channelId: "c1", parentChannelId: null, count: 12 },
    { channelId: "t1", parentChannelId: "c1", count: 1 },
  ]);
  expect(rhythm(whole, false)).toEqual(rhythm(narrow, false));
  expect(rhythm(whole, false).messages.cells.flat().reduce((s, n) => s + n, 0)).toBe(13);
  expect(sharing(whole)).toEqual(sharing(narrow));
  expect(awards(whole, false)).toEqual(awards(narrow, false));
  expect(awards(whole, false).find((x) => x.key === "fastest-replier")).toEqual({ key: "fastest-replier", userId: "u2", value: 86400 + 300 - 3600 });
  expect(channelHealth(whole)).toEqual(channelHealth(narrow));
  expect(channelHealth(whole).map((r) => r.channelId)).toEqual(["c1", "t1"]);
  expect(relations(whole, "replies")).toEqual(relations(narrow, "replies"));
  expect(relations(whole, "replies")).toEqual([{ a: "u1", b: "u2", weight: 11 }]);
});

test("drift takes each member's latest visible message", () => {
  const now = MON + 100 * DAY;
  msg({ userId: "u1", channelId: "c1", ts: now - 45 * DAY });
  // A later message in an excluded channel does not count.
  msg({ userId: "u1", channelId: "c2", ts: now - 5 * DAY });
  msg({ userId: "u2", channelId: "c1", ts: now - 5 * DAY });
  setExcluded("c2");
  expect(drift({ from: now - 30 * DAY, to: now }, false)).toEqual([{ userId: "u1", lastActiveAt: now - 45 * DAY }]);
});
