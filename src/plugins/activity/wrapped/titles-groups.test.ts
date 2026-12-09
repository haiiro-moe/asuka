/**
 * Tests for the Wrapped titles added in December 2026 (habits, firsts,
 * milestones, most reacted, only you, social, more): winner, tie, below the
 * minimum, excluded channels and voice readiness, on small seeded databases.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { initDb } from "../../../db/index.ts";
import { closeVoiceSegment, openVoiceSegment, recordMessage, recordReactionAdd, recordReactionRemove } from "../record.ts";
import { rankReactedMessages } from "../queries/wrapped/reacted.ts";
import { milestonePositions, ordinal, titleAwards, titlesFor } from "./titles.ts";
import type { TitleAward } from "./titles.ts";
import { at, msg, resetWrappedTables, setConfig } from "./testing.ts";

beforeAll(() => {
  initDb();
});

beforeEach(() => {
  resetWrappedTables();
});

afterAll(() => {
  resetWrappedTables();
});

const DAY = 86400;

/** `n` messages by `userId` from `ts`, `step` seconds apart (one minute by default). */
function messages(userId: string, n: number, ts: number, over: Parameters<typeof msg>[2] = {}, step = 60) {
  for (let i = 0; i < n; i++) recordMessage(msg(userId, ts + i * step, over));
}

/** `perDay` messages a day by `userId` on `days` consecutive days from `iso` (12:00 UTC). */
function daily(userId: string, days: number, perDay: number, iso: string, over: Parameters<typeof msg>[2] = {}) {
  for (let d = 0; d < days; d++) messages(userId, perDay, at(iso) + d * DAY, over);
}

/** Open and close a voice segment. */
function voice(userId: string, channelId: string, from: number, to: number) {
  openVoiceSegment(userId, { channelId, muted: false, deafened: false, streaming: false, video: false }, from);
  closeVoiceSegment(userId, to);
}

/** A reaction by `userId` on `messageId` (by `author`) in `channelId`. */
function react(messageId: string, userId: string, author: string | null, ts: number, emoji = "😂", channelId = "c1", name: string | null = null) {
  recordReactionAdd({ messageId, userId, emoji, name, channelId, messageAuthorId: author, ts });
}

/** The award of `key` for 2026, or undefined. */
function awardOf(key: string, opts: Parameters<typeof titleAwards>[1] = {}): TitleAward | undefined {
  return titleAwards(2026, opts).find((a) => a.key === key);
}

/** The winners of `key` for 2026 (empty when nobody won it). */
function winners(key: string, opts: Parameters<typeof titleAwards>[1] = {}): string[] {
  return awardOf(key, opts)?.winners ?? [];
}

describe("habits", () => {
  test("longest streak: winner, tie, below the minimum, excluded channel", () => {
    daily("u1", 10, 10, "2026-03-01T12:00:00Z");
    daily("u2", 5, 20, "2026-04-01T12:00:00Z");
    daily("u3", 20, 4, "2026-05-01T12:00:00Z"); // 80 messages: below the minimum
    expect(awardOf("longest-streak")).toEqual({ key: "longest-streak", label: "longest streak", detail: "1st of 2, 10 days in a row", winners: ["u1"] });

    daily("u2", 10, 1, "2026-06-01T12:00:00Z");
    expect(awardOf("longest-streak")!.detail).toBe("joint 1st of 2, 10 days in a row");
    expect(winners("longest-streak")).toEqual(["u1", "u2"]);
  });

  test("longest streak leaves excluded channels out", () => {
    daily("u1", 10, 10, "2026-03-01T12:00:00Z");
    messages("u2", 100, at("2026-02-01T12:00:00Z"));
    daily("u2", 20, 1, "2026-04-01T12:00:00Z", { channelId: "cx" });
    expect(winners("longest-streak")).toEqual(["u2"]);
    setConfig({ activityExcludedChannelIds: "cx" });
    expect(winners("longest-streak")).toEqual(["u1"]);
  });

  test("comeback needs a silence of at least 14 days between two active days", () => {
    messages("u1", 50, at("2026-01-10T12:00:00Z"));
    messages("u1", 50, at("2026-03-01T12:00:00Z"));
    daily("u2", 2, 50, "2026-01-10T12:00:00Z");
    messages("u3", 50, at("2026-01-10T12:00:00Z"));
    messages("u3", 50, at("2026-01-20T12:00:00Z")); // 9 quiet days
    expect(awardOf("comeback")).toEqual({ key: "comeback", label: "comeback", detail: "1st of 3, back after 49 quiet days", winners: ["u1"] });
  });

  test("comeback: nobody with a short silence wins", () => {
    messages("u3", 50, at("2026-01-10T12:00:00Z"));
    messages("u3", 50, at("2026-01-20T12:00:00Z"));
    expect(awardOf("comeback")).toBeUndefined();
  });

  test("one-channel loyalist needs 90% in one channel; channel hopper writes in the most channels", () => {
    messages("u1", 91, at("2026-03-01T12:00:00Z"));
    messages("u1", 9, at("2026-03-02T12:00:00Z"), { channelId: "c2" });
    messages("u2", 89, at("2026-03-01T13:00:00Z"));
    messages("u2", 11, at("2026-03-02T13:00:00Z"), { channelId: "c2" });
    for (let c = 2; c <= 6; c++) messages("u3", 20, at("2026-03-03T12:00:00Z") + c * 3600, { channelId: `c${c}` });
    expect(awardOf("loyalist")).toEqual({ key: "loyalist", label: "one-channel loyalist", detail: "1st of 3, 91% of messages in one channel", winners: ["u1"] });
    expect(awardOf("channel-hopper")).toEqual({ key: "channel-hopper", label: "channel hopper", detail: "1st of 3, wrote in 5 channels", winners: ["u3"] });
  });

  test("one-channel loyalist: 89% is not enough", () => {
    messages("u2", 89, at("2026-03-01T13:00:00Z"));
    messages("u2", 11, at("2026-03-02T13:00:00Z"), { channelId: "c2" });
    expect(awardOf("loyalist")).toBeUndefined();
  });
});

describe("firsts", () => {
  test("first message of the year: winner, below the minimum, excluded channel", () => {
    messages("u2", 100, at("2026-01-01T00:05:00Z"));
    messages("u1", 100, at("2026-01-02T12:00:00Z"));
    expect(awardOf("first-message")).toEqual({
      key: "first-message",
      label: "first message of the year",
      detail: "first to write in 2026, 1 Jan at 00:05 utc",
      winners: ["u2"],
    });
    // u3 wrote first but only once: the title goes to nobody.
    recordMessage(msg("u3", at("2026-01-01T00:01:00Z"), { channelId: "cx" }));
    expect(awardOf("first-message")).toBeUndefined();
    setConfig({ activityExcludedChannelIds: "cx" });
    expect(winners("first-message")).toEqual(["u2"]);
  });

  test("first voice call of the year: only while voice is ready, 10 voice hours", () => {
    voice("u1", "v1", at("2026-02-01T10:00:00Z"), at("2026-02-01T22:00:00Z"));
    voice("u2", "v1", at("2026-02-02T10:00:00Z"), at("2026-02-02T22:00:00Z"));
    expect(awardOf("first-voice-call", { voiceReady: true })).toEqual({
      key: "first-voice-call",
      label: "first voice call of the year",
      detail: "first in voice in 2026, 1 Feb at 10:00 utc",
      winners: ["u1"],
    });
    expect(awardOf("first-voice-call", { voiceReady: false })).toBeUndefined();
  });
});

describe("milestones", () => {
  test("milestonePositions steps 1,000, 5,000, then 1-2.5-5", () => {
    expect(milestonePositions(999)).toEqual([]);
    expect(milestonePositions(30000)).toEqual([1000, 5000, 10000, 25000]);
    expect(milestonePositions(1_000_000)).toEqual([1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000]);
  });

  test("the author of the 1,000th message; excluded channels do not count", () => {
    messages("u1", 5, at("2026-01-05T00:00:00Z"), { channelId: "cx" });
    messages("u1", 995, at("2026-01-06T00:00:00Z"));
    messages("u2", 100, at("2026-01-08T00:00:00Z"));
    expect(awardOf("milestone-1000")).toEqual({
      key: "milestone-1000",
      label: "the 1,000th message",
      detail: "wrote the server's 1,000th message of 2026",
      winners: ["u1"],
    });
    expect(awardOf("milestone-5000")).toBeUndefined();
    setConfig({ activityExcludedChannelIds: "cx" });
    expect(winners("milestone-1000")).toEqual(["u2"]);
  });
});

describe("most reacted", () => {
  /** u1 and u2 with 100 messages each; ma (u1), mb (u2), mc (u1) reacted to. */
  function seedReactions() {
    const t = at("2026-03-01T12:00:00Z");
    recordMessage(msg("u1", t, { messageId: "ma" }));
    recordMessage(msg("u2", t + 1, { messageId: "mb", channelId: "c2" }));
    recordMessage(msg("u1", t + 2, { messageId: "mc" }));
    messages("u1", 98, t + 100);
    messages("u2", 99, t + 100);
    for (const r of ["r1", "r2", "r3", "r4", "r5"]) react("ma", r, "u1", t + 10);
    react("ma", "u1", "u1", t + 10); // the author's own reaction does not count
    react("ma", "r1", "u1", t + 11, "🔥"); // a second emoji by the same member counts once
    for (const r of ["r1", "r2", "r3", "r4", "r6"]) react("mb", r, "u2", t + 10, "😂", "c2");
    recordReactionRemove("mb", "r6", "😂", t + 20); // removed: does not count
    for (const r of ["r1", "r2"]) react("mc", r, "u1", t + 10);
  }

  test("ranks by distinct reactors, not counting the author or removed reactions", () => {
    seedReactions();
    expect(rankReactedMessages(2026, 5)).toEqual([
      { messageId: "ma", channelId: "c1", authorId: "u1", reactions: 5 },
      { messageId: "mb", channelId: "c2", authorId: "u2", reactions: 4 },
      { messageId: "mc", channelId: "c1", authorId: "u1", reactions: 2 },
    ]);
    expect(rankReactedMessages(2026, 1).map((c) => c.messageId)).toEqual(["ma"]);
    expect(rankReactedMessages(2025, 5)).toEqual([]);
  });

  test("one title per place, a message needs 3 reactors", () => {
    seedReactions();
    expect(awardOf("most-reacted-1")).toEqual({
      key: "most-reacted-1",
      label: "most reacted message",
      detail: "5 members reacted, the most in 2026",
      winners: ["u1"],
    });
    expect(awardOf("most-reacted-2")).toEqual({
      key: "most-reacted-2",
      label: "2nd most reacted message",
      detail: "4 members reacted, the 2nd most in 2026",
      winners: ["u2"],
    });
    expect(awardOf("most-reacted-3")).toBeUndefined();
  });

  test("ties go to the older message id; excluded channels are left out", () => {
    seedReactions();
    react("mb", "r7", "u2", at("2026-03-01T12:30:00Z"), "😂", "c2"); // mb now ties ma at 5
    expect(rankReactedMessages(2026, 2).map((c) => c.messageId)).toEqual(["ma", "mb"]);
    setConfig({ activityExcludedChannelIds: "c2" });
    expect(rankReactedMessages(2026, 5).map((c) => c.messageId)).toEqual(["ma", "mc"]);
  });

  test("equal reactors: more reactions in total win, then more distinct emoji, then the older message", () => {
    const t = at("2026-03-02T12:00:00Z");
    for (const id of ["m1", "m2", "m3", "m4"]) recordMessage(msg("u1", t, { messageId: id }));
    // Every message below has the same two reactors, r1 and r2.
    // m1 (oldest): one emoji each, 2 reactions in total.
    react("m1", "r1", "u1", t + 5, "😂");
    react("m1", "r2", "u1", t + 5, "😂");
    // m2: r1 used two emoji, 3 in total, 2 distinct emoji.
    react("m2", "r1", "u1", t + 5, "😂");
    react("m2", "r1", "u1", t + 5, "🔥");
    react("m2", "r2", "u1", t + 5, "😂");
    // m3: 3 in total too, but 3 distinct emoji, so it beats m2.
    react("m3", "r1", "u1", t + 5, "😂");
    react("m3", "r1", "u1", t + 5, "🔥");
    react("m3", "r2", "u1", t + 5, "⭐");
    // m4 is a copy of m2 sent later: same counts, so the older m2 comes first.
    react("m4", "r1", "u1", t + 5, "😂");
    react("m4", "r1", "u1", t + 5, "🔥");
    react("m4", "r2", "u1", t + 5, "😂");
    expect(rankReactedMessages(2026, 4).map((c) => [c.messageId, c.reactions])).toEqual([
      ["m3", 2],
      ["m2", 2],
      ["m4", 2],
      ["m1", 2],
    ]);
  });

  test("a bot's message (no known author) can win the server's message but never a title", () => {
    seedReactions();
    const sent = at("2026-04-01T12:00:00Z");
    const botId = ((BigInt(sent) * 1000n - 1420070400000n) << 22n).toString();
    for (const r of ["r1", "r2", "r3", "r4", "r5", "r6"]) react(botId, r, null, sent + 5);
    // The server's pick (the default) lets it rank first; with an author required it is not there.
    expect(rankReactedMessages(2026, 1)).toEqual([{ messageId: botId, channelId: "c1", authorId: null, reactions: 6 }]);
    expect(rankReactedMessages(2026, 1, { requireAuthor: true }).map((c) => c.messageId)).toEqual(["ma"]);
    // It does not take a title place from the members' messages.
    expect(awardOf("most-reacted-1")?.winners).toEqual(["u1"]);
  });

  test("ballots on an election card are votes, not reactions: they do not count", () => {
    seedReactions();
    const sent = at("2026-04-02T12:00:00Z");
    const card = ((BigInt(sent) * 1000n - 1420070400000n) << 22n).toString();
    for (const r of ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]) react(card, r, null, sent + 5, "\u{1F5F3}");
    for (const r of ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]) react(card, r, null, sent + 6, "\u{1F5F3}️");
    expect(rankReactedMessages(2026, 1).map((c) => c.messageId)).toEqual(["ma"]);
    react(card, "r1", null, sent + 7, "🔥"); // a real reaction on the same card still counts
    expect(rankReactedMessages(2026, 5).find((c) => c.messageId === card)?.reactions).toBe(1);
  });

  test("a message the log never recorded (a bot's) ranks by the time in its id", () => {
    const sent = at("2026-04-01T12:00:00Z");
    const id = ((BigInt(sent) * 1000n - 1420070400000n) << 22n).toString();
    for (const r of ["r1", "r2", "r3"]) react(id, r, "bot", sent + 5);
    const old = ((BigInt(at("2025-12-31T12:00:00Z")) * 1000n - 1420070400000n) << 22n).toString();
    for (const r of ["r1", "r2", "r3", "r4"]) react(old, r, "bot", at("2026-01-02T00:00:00Z"));
    expect(rankReactedMessages(2026, 5)).toEqual([{ messageId: id, channelId: "c1", authorId: "bot", reactions: 3 }]);
  });

  test("ordinal", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st"]);
  });
});

describe("only you", () => {
  test("the only one who wrote on the server's quietest day", () => {
    messages("u1", 100, at("2026-03-01T12:00:00Z"));
    messages("u2", 100, at("2026-03-01T14:00:00Z"));
    recordMessage(msg("u1", at("2026-03-05T12:00:00Z")));
    expect(awardOf("only-quietest-day")).toEqual({
      key: "only-quietest-day",
      label: "alone on the quietest day",
      detail: "the only one to write on 5 Mar, the server's quietest day",
      winners: ["u1"],
    });
  });

  test("the quietest day with two writers gives nobody the title", () => {
    messages("u1", 100, at("2026-03-01T12:00:00Z"));
    messages("u2", 100, at("2026-03-01T14:00:00Z"));
    recordMessage(msg("u1", at("2026-03-05T12:00:00Z")));
    recordMessage(msg("u2", at("2026-03-05T13:00:00Z")));
    expect(awardOf("only-quietest-day")).toBeUndefined();
  });

  test("the only member with 100+ messages who never used an emoji (text or reactions)", () => {
    messages("u1", 100, at("2026-03-01T12:00:00Z"), { emoji: [{ emoji: "😂", name: null, count: 1 }] });
    messages("u2", 100, at("2026-03-02T12:00:00Z"));
    messages("u3", 50, at("2026-03-03T12:00:00Z")); // below the minimum: not counted
    expect(awardOf("never-emoji")).toEqual({
      key: "never-emoji",
      label: "no emoji",
      detail: "the only one of 2 who never used an emoji",
      winners: ["u2"],
    });
    react("x", "u2", "u1", at("2026-03-04T12:00:00Z"));
    expect(awardOf("never-emoji")).toBeUndefined();
  });

  test("two members without emoji: nobody is the only one", () => {
    messages("u1", 100, at("2026-03-01T12:00:00Z"));
    messages("u2", 100, at("2026-03-02T12:00:00Z"));
    expect(awardOf("never-emoji")).toBeUndefined();
  });

  test("the only member whose busiest hour is a given hour (the quietest such hour)", () => {
    messages("u1", 100, at("2026-03-01T10:00:00Z"), {}, 30);
    messages("u2", 100, at("2026-03-02T10:00:00Z"), {}, 30);
    messages("u3", 100, at("2026-03-03T03:00:00Z"), {}, 30);
    messages("u4", 110, at("2026-03-04T20:00:00Z"), {}, 30);
    expect(titleAwards(2026).filter((a) => a.key === "only-hour")).toEqual([
      { key: "only-hour", label: "the 3 am person", detail: "the only one whose busiest hour is 03:00 utc", winners: ["u3"] },
    ]);
  });

  test("the only member to use a custom emoji, 25 uses or more", () => {
    messages("u1", 100, at("2026-03-01T12:00:00Z"));
    messages("u2", 100, at("2026-03-02T12:00:00Z"));
    messages("u1", 25, at("2026-03-03T12:00:00Z"), { emoji: [{ emoji: "custom:9", name: "solo", count: 1 }] });
    messages("u2", 30, at("2026-03-04T12:00:00Z"), { emoji: [{ emoji: "custom:8", name: "shared", count: 1 }] });
    react("y", "u1", "u2", at("2026-03-05T12:00:00Z"), "custom:8", "c1", "shared");
    messages("u2", 24, at("2026-03-06T12:00:00Z"), { emoji: [{ emoji: "custom:7", name: "few", count: 1 }] });
    const only = titleAwards(2026).filter((a) => a.key.startsWith("only-emoji-"));
    expect(only).toEqual([
      { key: "only-emoji-9", label: "only one using :solo:", detail: "the only one to use :solo:, 25 times", winners: ["u1"] },
    ]);
  });
});

describe("social", () => {
  test("reactions given, mentioned, always and never replies, magnet", () => {
    const t = at("2026-03-01T12:00:00Z");
    messages("u1", 50, t, { replyToUserId: "u2", replyToMessageId: "p", mentionedUserIds: ["u2"] });
    messages("u1", 50, t + 7200);
    messages("u2", 10, t + DAY, { replyToUserId: "u1", replyToMessageId: "q" });
    messages("u2", 90, t + DAY + 7200);
    messages("u3", 100, t + 2 * DAY);
    messages("u4", 1, t + 3 * DAY, { replyToUserId: "u1", replyToMessageId: "q" });
    react("z1", "u1", "u2", t);
    react("z2", "u1", "u2", t);
    react("z3", "u3", "u2", t);

    expect(awardOf("most-reactions-given")!).toEqual({
      key: "most-reactions-given",
      label: "most reactions given",
      detail: "1st of 3, 2 reactions given",
      winners: ["u1"],
    });
    expect(awardOf("most-mentioned")!.winners).toEqual(["u2"]);
    expect(awardOf("most-mentioned")!.detail).toBe("1st of 3, mentioned 50 times");
    expect(awardOf("always-replies")).toEqual({ key: "always-replies", label: "always replies", detail: "1st of 3, 50% of messages were replies", winners: ["u1"] });
    expect(awardOf("never-replies")).toEqual({ key: "never-replies", label: "never replies", detail: "1st of 3, never replied once", winners: ["u3"] });
    // u2 and u4 replied to u1; u1 replied to u2.
    expect(awardOf("magnet")).toEqual({ key: "magnet", label: "magnet", detail: "1st of 3, 2 members replied to you", winners: ["u1"] });
  });

  test("most voice partners, voice chat connoisseur, alone in voice; none while voice is not ready", () => {
    const d = at("2026-02-01T00:00:00Z");
    voice("u1", "v1", d, d + 11 * 3600);
    voice("u2", "v1", d + 3600, d + 11 * 3600);
    voice("u1", "v2", d + DAY, d + DAY + 3600);
    voice("u3", "v2", d + DAY + 1800, d + DAY + 12 * 3600);
    voice("u1", "v1", d + 3 * DAY, d + 3 * DAY + 3600);
    voice("u1", "v1", d + 4 * DAY, d + 4 * DAY + 3600);
    voice("u2", "v1", d + 5 * DAY, d + 5 * DAY + 3600);

    expect(awardOf("most-voice-partners", { voiceReady: true })).toEqual({
      key: "most-voice-partners",
      label: "most voice partners",
      detail: "1st of 3, in voice with 2 members",
      winners: ["u1"],
    });
    expect(awardOf("voice-connoisseur", { voiceReady: true })).toEqual({
      key: "voice-connoisseur",
      label: "voice chat connoisseur",
      detail: "1st of 3, in voice on 4 days",
      winners: ["u1"],
    });
    // u1 alone on days 3 and 4, u2 alone on day 5.
    expect(awardOf("only-in-voice", { voiceReady: true })).toEqual({
      key: "only-in-voice",
      label: "alone in voice",
      detail: "1st of 3, the only one in voice on 2 days",
      winners: ["u1"],
    });
    const voiceKeys = ["most-voice-partners", "voice-connoisseur", "only-in-voice", "first-voice-call", "longest-voice", "most-voice-hours"];
    expect(titleAwards(2026, { voiceReady: false }).filter((a) => voiceKeys.includes(a.key))).toEqual([]);
  });

  test("voice titles need 10 hours in voice", () => {
    const d = at("2026-02-01T00:00:00Z");
    voice("u1", "v1", d, d + 9 * 3600);
    voice("u2", "v1", d, d + 9 * 3600);
    expect(awardOf("most-voice-partners", { voiceReady: true })).toBeUndefined();
    expect(awardOf("voice-connoisseur", { voiceReady: true })).toBeUndefined();
  });
});

describe("more", () => {
  test("weekend warrior, clockwork, link sharer, picture poster, sticker lord", () => {
    // 7 Mar 2026 is a Saturday, 2 Mar a Monday.
    messages("u1", 100, at("2026-03-07T12:00:00Z"), {}, 30);
    messages("u2", 100, at("2026-03-02T00:00:00Z"), { linkDomains: ["example.com"] }, 600);
    messages("u3", 100, at("2026-03-03T00:00:00Z"), { attachmentKinds: ["image", "video"], stickerCount: 1 }, 900);
    expect(awardOf("weekend-warrior")).toEqual({ key: "weekend-warrior", label: "weekend warrior", detail: "1st of 3, 100% of messages on weekends", winners: ["u1"] });
    expect(awardOf("clockwork")).toEqual({
      key: "clockwork",
      label: "clockwork",
      detail: "1st of 3, 100% of messages in the same hour of the day",
      winners: ["u1"],
    });
    expect(awardOf("link-sharer")).toEqual({ key: "link-sharer", label: "link sharer", detail: "1st of 3, 100 messages with links", winners: ["u2"] });
    expect(awardOf("picture-poster")).toEqual({ key: "picture-poster", label: "picture poster", detail: "1st of 3, 200 files posted", winners: ["u3"] });
    expect(awardOf("sticker-lord")).toEqual({ key: "sticker-lord", label: "sticker lord", detail: "1st of 3, 100 stickers sent", winners: ["u3"] });
  });

  test("nobody posts a link, a file or a sticker: those titles are not awarded", () => {
    messages("u1", 100, at("2026-03-07T12:00:00Z"));
    expect(awardOf("link-sharer")).toBeUndefined();
    expect(awardOf("picture-poster")).toBeUndefined();
    expect(awardOf("sticker-lord")).toBeUndefined();
  });

  test("the regular and day one", () => {
    daily("u1", 10, 10, "2026-01-03T12:00:00Z");
    daily("u2", 30, 4, "2026-01-20T12:00:00Z");
    expect(awardOf("the-regular")).toEqual({ key: "the-regular", label: "the regular", detail: "1st of 2, active on 30 days", winners: ["u2"] });
    // u2's run starts after the first week, so only u1's counts.
    expect(awardOf("day-one")).toEqual({ key: "day-one", label: "day one", detail: "1st of 2, 10 days in a row from the first week", winners: ["u1"] });
  });
});

test("a member whose activity is all in an excluded channel wins nothing", () => {
  const t = at("2026-03-01T12:00:00Z");
  messages("u1", 100, t);
  messages("u2", 100, t + DAY);
  messages("u9", 400, at("2026-01-01T00:00:00Z"), {
    channelId: "cx",
    replyToUserId: "u1",
    replyToMessageId: "p",
    mentionedUserIds: ["u1"],
    linkDomains: ["example.com"],
    attachmentKinds: ["image"],
    stickerCount: 2,
    emoji: [{ emoji: "custom:5", name: "mine", count: 3 }],
  }, 3600);
  for (const r of ["r1", "r2", "r3", "r4"]) react("x9", r, "u9", t, "😂", "cx");
  messages("u1", 5, t + 2 * DAY, { channelId: "cx", replyToUserId: "u9", replyToMessageId: "q" });
  expect(titlesFor("u9", 2026).length).toBeGreaterThan(0);

  setConfig({ activityExcludedChannelIds: "cx" });
  expect(titlesFor("u9", 2026)).toEqual([]);
  for (const a of titleAwards(2026)) expect(a.winners).not.toContain("u9");
});
