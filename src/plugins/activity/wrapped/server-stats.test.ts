/**
 * Tests for the server story's records added in December 2026 (days, hours,
 * emoji, rising channel, first message, longest call), the most reacted
 * message hook, and loading snapshots stored before those fields existed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { db, initDb, schema } from "../../../db/index.ts";
import { closeVoiceSegment, openVoiceSegment, recordMessage, recordReactionAdd } from "../record.ts";
import { wrappedRoutes } from "../api/wrapped.ts";
import type { ServerWrapped, WrappedData } from "../types/wrapped.ts";
import { buildWrapped } from "./data.ts";
import * as motY from "./message-of-the-year.ts";
import { upsertWrappedLink } from "./links.ts";
import { buildServerSnapshot, buildServerWrapped, getOrCreateServerToken, getServerWrappedByToken, storeServerWrapped } from "./server.ts";
import type { ServerNameLookup } from "./server.ts";
import { at, fakeClient, fakeCtx, msg, resetWrappedTables, setConfig } from "./testing.ts";

beforeAll(() => {
  initDb();
});

beforeEach(() => {
  resetWrappedTables();
});

afterEach(() => {
  // Undo any spy on the most reacted message hook.
  (motY.fetchMostReactedMessage as unknown as { mockRestore?: () => void }).mockRestore?.();
});

afterAll(() => {
  resetWrappedTables();
});

/** Names for the test ids: members `name-<id>`, channels `<id>-name`, thread t1 under c1. */
const names: ServerNameLookup = {
  member: (id) => `name-${id}`,
  channel: (id) => (id === "t1" ? { name: "t1-name", parentName: "c1-name" } : { name: `${id}-name`, parentName: null }),
};

/** `n` messages by `userId` from `ts`, one minute apart. */
function messages(userId: string, n: number, ts: number, over: Parameters<typeof msg>[2] = {}) {
  for (let i = 0; i < n; i++) recordMessage(msg(userId, ts + i * 60, over));
}

/** Open and close a voice segment. */
function voice(userId: string, channelId: string, from: number, to: number) {
  openVoiceSegment(userId, { channelId, muted: false, deafened: false, streaming: false, video: false }, from);
  closeVoiceSegment(userId, to);
}

/** Four days in March: a busy Monday, a quiet Tuesday, a crowded Wednesday, and a lone Tuesday later. */
function seedDays() {
  messages("u1", 10, at("2026-03-02T21:00:00Z"), { emoji: [{ emoji: "😂", name: null, count: 2 }] });
  messages("u2", 5, at("2026-03-02T21:20:00Z"));
  recordMessage(msg("u1", at("2026-03-03T09:00:00Z")));
  for (const u of ["u1", "u2", "u3"]) recordMessage(msg(u, at("2026-03-04T12:00:00Z")));
  messages("u2", 2, at("2026-03-10T15:00:00Z"));
}

test("day records, hours, first message and total emoji uses", () => {
  seedDays();
  recordReactionAdd({ messageId: "x", userId: "u3", emoji: "🔥", name: null, channelId: "c1", messageAuthorId: "u1", ts: at("2026-03-02T22:00:00Z") });
  const s = buildServerWrapped(2026, { names })!;
  expect(s.busiestDay).toEqual({ date: "2026-03-02", messages: 15 });
  expect(s.quietestDay).toEqual({ date: "2026-03-03", messages: 1 });
  expect(s.mostTalkersDay).toEqual({ date: "2026-03-04", talkers: 3 });
  expect(s.longestRun).toEqual({ days: 3, from: "2026-03-02", to: "2026-03-04" });
  const hours = new Array(24).fill(0);
  hours[21] = 15;
  hours[9] = 1;
  hours[12] = 3;
  hours[15] = 2;
  expect(s.hourlyMessages).toEqual(hours);
  expect(s.busiestHour).toBe(21);
  expect(s.quietestHour).toBe(0);
  expect(s.busiestWeekday).toBe("monday");
  expect(s.firstMessage).toEqual({ name: "name-u1", at: at("2026-03-02T21:00:00Z") });
  // 10 messages with 2 each, plus one reaction.
  expect(s.totalEmojiUses).toBe(21);
  // The president is no longer built.
  expect("president" in s).toBe(false);
});

test("ties go to the earliest day; excluded channels are left out of the records", () => {
  messages("u1", 3, at("2026-02-01T12:00:00Z"), { channelId: "cx" });
  messages("u1", 2, at("2026-03-01T12:00:00Z"));
  messages("u2", 2, at("2026-03-05T12:00:00Z"));
  let s = buildServerWrapped(2026, { names })!;
  expect(s.busiestDay).toEqual({ date: "2026-02-01", messages: 3 });
  expect(s.firstMessage!.at).toBe(at("2026-02-01T12:00:00Z"));

  setConfig({ activityExcludedChannelIds: "cx" });
  s = buildServerWrapped(2026, { names })!;
  expect(s.busiestDay).toEqual({ date: "2026-03-01", messages: 2 });
  expect(s.quietestDay).toEqual({ date: "2026-03-01", messages: 2 });
  expect(s.longestRun).toEqual({ days: 1, from: "2026-03-01", to: "2026-03-01" });
  expect(s.firstMessage).toEqual({ name: "name-u1", at: at("2026-03-01T12:00:00Z") });
  expect(s.messages).toBe(4);
});

test("top emoji lists five", () => {
  const emoji = ["😂", "🔥", "😭", "👍", "💀", "🙂"].map((e, i) => ({ emoji: e, name: null, count: 10 - i }));
  recordMessage(msg("u1", at("2026-03-02T12:00:00Z"), { emoji }));
  const s = buildServerWrapped(2026, { names })!;
  expect(s.topEmoji.map((e) => e.emoji)).toEqual(["😂", "🔥", "😭", "👍", "💀"]);
});

test("emoji of the year: the custom emoji that grew most, with 20 uses", () => {
  const now = at("2026-07-01T00:00:00Z"); // the halves meet on 1 Apr 12:00
  const e = (id: string, name: string, count: number) => ({ emoji: [{ emoji: `custom:${id}`, name, count }] });
  recordMessage(msg("u1", at("2026-02-01T12:00:00Z"), e("1", "rise", 5)));
  recordMessage(msg("u1", at("2026-05-01T12:00:00Z"), e("1", "rise", 15)));
  recordReactionAdd({ messageId: "y", userId: "u2", emoji: "custom:1", name: "rise", channelId: "c1", messageAuthorId: "u1", ts: at("2026-05-02T12:00:00Z") });
  recordMessage(msg("u1", at("2026-02-02T12:00:00Z"), e("2", "steady", 30)));
  recordMessage(msg("u1", at("2026-02-03T12:00:00Z"), e("3", "small", 1)));
  recordMessage(msg("u1", at("2026-05-03T12:00:00Z"), e("3", "small", 10)));
  const s = buildServerWrapped(2026, { names, now })!;
  expect(s.emojiOfTheYear).toEqual({ emoji: "custom:1", name: "rise", firstHalf: 5, secondHalf: 16 });
});

test("emoji of the year is null when no custom emoji grew", () => {
  recordMessage(msg("u1", at("2026-02-02T12:00:00Z"), { emoji: [{ emoji: "custom:2", name: "steady", count: 30 }] }));
  expect(buildServerWrapped(2026, { names, now: at("2026-07-01T00:00:00Z") })!.emojiOfTheYear).toBeNull();
});

test("rising channel: share of messages between the halves, 500 messages, threads by their own name", () => {
  const now = at("2026-07-01T00:00:00Z");
  messages("u1", 500, at("2026-02-01T00:00:00Z"));
  messages("u2", 100, at("2026-02-10T00:00:00Z"), { channelId: "c2" });
  messages("u2", 500, at("2026-05-01T00:00:00Z"), { channelId: "c2" });
  messages("u3", 50, at("2026-05-10T00:00:00Z"), { channelId: "t1", parentChannelId: "c1" });
  expect(buildServerWrapped(2026, { names, now })!.risingChannel).toEqual({ name: "c2-name", parentName: null, fromShare: 0.1667, toShare: 0.9091 });
});

test("rising channel: a thread carries its parent's name; a small channel does not count", () => {
  const now = at("2026-07-01T00:00:00Z");
  messages("u1", 500, at("2026-02-01T00:00:00Z"));
  messages("u3", 600, at("2026-05-10T00:00:00Z"), { channelId: "t1", parentChannelId: "c1" });
  expect(buildServerWrapped(2026, { names, now })!.risingChannel).toEqual({ name: "t1-name", parentName: "c1-name", fromShare: 0, toShare: 1 });

  resetWrappedTables();
  messages("u1", 500, at("2026-02-01T00:00:00Z"));
  messages("u3", 499, at("2026-05-10T00:00:00Z"), { channelId: "c2" });
  expect(buildServerWrapped(2026, { names, now })!.risingChannel).toBeNull();
});

test("longest call: two or more in one channel without a break, with everyone in it; none while voice is not ready", () => {
  recordMessage(msg("u1", at("2026-03-01T12:00:00Z")));
  const d = at("2026-03-02T00:00:00Z");
  voice("u1", "v1", d + 10 * 3600, d + 12 * 3600);
  voice("u2", "v1", d + 10.5 * 3600, d + 11.5 * 3600);
  voice("u3", "v1", d + 11 * 3600, d + 13 * 3600);
  voice("u4", "v2", d + 20 * 3600, d + 21 * 3600);
  voice("u5", "v2", d + 20 * 3600, d + 20.5 * 3600);
  expect(buildServerWrapped(2026, { names, voiceReady: true })!.longestCall).toEqual({
    minutes: 90,
    names: ["name-u1", "name-u2", "name-u3"],
  });
  expect(buildServerWrapped(2026, { names, voiceReady: false })!.longestCall).toBeNull();
});

test("buildServerSnapshot adds the most reacted message, and a failed fetch leaves it null", async () => {
  seedDays();
  const s = (await buildServerSnapshot(2026, { names }))!;
  expect(s.mostReactedMessage).toBeNull();
  expect(s.messages).toBe(21);

  const message = {
    message: { id: "m", content: "hi", flags: 0, attachments: [], embeds: [], stickers: [], components: [] },
    authorName: "name-u1",
    authorAvatar: null,
    channelName: "c1-name",
    reactions: 5,
    at: at("2026-03-02T21:00:00Z"),
  };
  spyOn(motY, "fetchMostReactedMessage").mockResolvedValue(message);
  expect((await buildServerSnapshot(2026, { names }))!.mostReactedMessage).toEqual(message);

  // The bot's Discord source reaches the fetch, so a real run can read the message.
  const messageSource = { client: {} as never, guildId: "g1" };
  const spy = spyOn(motY, "fetchMostReactedMessage").mockResolvedValue(message);
  await buildServerSnapshot(2026, { names, messageSource });
  expect(spy).toHaveBeenLastCalledWith(2026, messageSource);

  spyOn(motY, "fetchMostReactedMessage").mockRejectedValue(new Error("discord down"));
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect((await buildServerSnapshot(2026, { names }))!.mostReactedMessage).toBeNull();
  err.mockRestore();
  expect(await buildServerSnapshot(2020, { names })).toBeNull();
});

test("a server snapshot stored before the new fields still loads and serves", async () => {
  const old = {
    year: 2026,
    voiceReady: false,
    messages: 9,
    speakers: 3,
    voiceHours: null,
    topEmoji: [{ emoji: "😂", name: null, count: 1 }],
    unusedCustomEmoji: 0,
    topChannels: [],
    busiestHour: 21,
    busiestWeekday: "monday",
    bestPair: null,
    bestClub: null,
    president: { name: "p", terms: 1, daysInOffice: 10, serverActivityPercent: 5, elections: 1, candidates: 2 },
  } as ServerWrapped;
  storeServerWrapped(2026, old);
  const token = getOrCreateServerToken(2026);
  expect(getServerWrappedByToken(token)!.data).toEqual(old);

  const { client } = fakeClient();
  const route = wrappedRoutes.find((r) => r.path === "/api/activity/wrapped/s/:token")!;
  const res = await route.handle(new Request("http://x/"), { ...fakeCtx(client), session: null, params: { token } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: ServerWrapped };
  expect(body.data.president!.name).toBe("p");
  expect(body.data.busiestDay).toBeUndefined();
});

test("a personal snapshot stored before hourlyMessages still loads; a new one has all 24 hours", async () => {
  messages("u1", 3, at("2026-03-02T10:00:00Z"));
  messages("u1", 1, at("2026-03-02T23:00:00Z"));
  const fresh = buildWrapped("u1", 2026)!;
  const hours = new Array(24).fill(0);
  hours[10] = 3;
  hours[23] = 1;
  expect(fresh.hourlyMessages).toEqual(hours);
  expect(fresh.busiestHour).toBe(10);

  const { hourlyMessages: _dropped, ...old } = fresh;
  const token = upsertWrappedLink("u1", 2026, old as WrappedData);
  const { client } = fakeClient();
  const route = wrappedRoutes.find((r) => r.path === "/api/activity/wrapped/t/:token")!;
  const res = await route.handle(new Request("http://x/"), { ...fakeCtx(client), session: null, params: { token } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: WrappedData };
  expect(body.data.hourlyMessages).toBeUndefined();
  expect(body.data.busiestHour).toBe(10);
  // The stored row is untouched.
  expect(db.select().from(schema.activityWrappedLinks).all().length).toBe(1);
});
