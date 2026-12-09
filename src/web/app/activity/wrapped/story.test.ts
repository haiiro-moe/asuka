import { describe, expect, test } from "bun:test";
import type { ServerWrapped, WrappedData } from "../../../../plugins/activity/types/wrapped.ts";
import {
  STEPS_PER_SLIDE,
  TITLES_SHOWN,
  classifyTap,
  mediaIsPlaying,
  emojiName,
  hasDays,
  hasRecords,
  hourColumns,
  hourlyOf,
  FLAT_HOUR,
  minutesLabel,
  namesLine,
  sharePercent,
  SERVER_EMOJI_SHOWN,
  titlesPage,
  titlesPages,
  titlesSlide,
  previewLine,
  storyLabel,
  titlesShown,
  emojiLabel,
  go,
  hourLabel,
  keyAction,
  ordinal,
  personalSlides,
  readoutSize,
  segmentFill,
  serverSlides,
  tick,
  veilFrame,
  type StoryState,
} from "./story.ts";

/** A member with a full year: every optional part present. */
function fullData(over: Partial<WrappedData> = {}): WrappedData {
  return {
    year: 2026,
    messages: 1200,
    voiceHours: 40.5,
    topEmoji: [{ emoji: "🐟", name: null, count: 30 }],
    busiestHour: 21,
    busiestDay: "tuesday",
    soulmateId: "2",
    mostRepliedToId: "3",
    topChannelId: "10",
    xpLevel: 12,
    club: { clubId: 1, name: "tea", members: 5, messages: 300, messagesRank: 1, membersRank: 2, voiceRank: 1, clubs: 4 },
    presidency: {
      terms: 1,
      daysInOffice: 90,
      votes: 12,
      votePercent: 60,
      messagesInOffice: 400,
      perDay: 4.4,
      serverActivityPercent: 12,
      topEmojiInOffice: "🐟",
    },
    titles: [{ key: "night-owl", label: "night owl", detail: "1st of 43, most after midnight" }],
    voiceReady: true,
    ...over,
  };
}

/** A member with almost nothing: no messages, no voice, no counterpart. */
function emptyData(): WrappedData {
  return fullData({
    messages: 0,
    voiceHours: null,
    topEmoji: [],
    busiestHour: null,
    busiestDay: null,
    soulmateId: null,
    mostRepliedToId: null,
    topChannelId: null,
    club: null,
    presidency: null,
    titles: [],
    voiceReady: false,
  });
}

function serverData(over: Partial<ServerWrapped> = {}): ServerWrapped {
  return {
    year: 2026,
    voiceReady: true,
    messages: 50000,
    speakers: 120,
    voiceHours: 900.5,
    topEmoji: [{ emoji: "🐟", name: null, count: 300 }],
    unusedCustomEmoji: 4,
    topChannels: [{ channelId: "1", name: "general", parentName: null, count: 20000 }],
    busiestHour: 20,
    busiestWeekday: "friday",
    bestPair: { aId: "1", aName: "a", bId: "2", bName: "b", replies: 300, voiceHours: 10 },
    bestClub: { name: "tea", founderName: "c", members: 9, messages: 900 },
    president: { name: "d", terms: 1, daysInOffice: 90, serverActivityPercent: 5, elections: 2, candidates: 5 },
    ...over,
  };
}

describe("personalSlides", () => {
  test("includes every slide in order for a full year", () => {
    expect(personalSlides(fullData())).toEqual([
      "intro",
      "messages",
      "hour",
      "emoji",
      "voice",
      "soulmate",
      "club",
      "president",
      "titles",
      "outro",
    ]);
  });

  test("omits club, president and titles when the data has none", () => {
    const slides = personalSlides(fullData({ club: null, presidency: null, titles: [] }));
    expect(slides).toEqual(["intro", "messages", "hour", "emoji", "voice", "soulmate", "outro"]);
  });

  test("skips the voice slide when voice hours are withheld", () => {
    expect(personalSlides(fullData({ voiceHours: null }))).not.toContain("voice");
  });

  test("shows a zero voice figure only when it is a real zero", () => {
    expect(personalSlides(fullData({ voiceHours: 0 }))).toContain("voice");
  });

  test("a member with almost nothing still gets the intro and the outro", () => {
    expect(personalSlides(emptyData())).toEqual(["intro", "outro"]);
  });

  test("keeps the soulmate slide when only a most-replied-to member is known", () => {
    expect(personalSlides(fullData({ soulmateId: null }))).toContain("soulmate");
  });
});

/** The server snapshot fields added in December 2026, all present. */
function newServerFields(): Partial<ServerWrapped> {
  return {
    busiestDay: { date: "2026-03-07", messages: 4210 },
    quietestDay: { date: "2026-08-14", messages: 12 },
    mostTalkersDay: { date: "2026-03-07", talkers: 48 },
    longestRun: { days: 214, from: "2026-01-01", to: "2026-08-02" },
    quietestHour: 6,
    totalEmojiUses: 12345,
    emojiOfTheYear: { emoji: "custom:9", name: "blob", firstHalf: 12, secondHalf: 80 },
    longestCall: { minutes: 185, names: ["mika", "rin"] },
    firstMessage: { name: "sol", at: Date.UTC(2026, 0, 1, 0, 3) / 1000 },
    risingChannel: { name: "art", parentName: null, fromShare: 0.04, toShare: 0.11 },
    mostReactedMessage: {
      message: { id: "1", content: "hi", flags: 0, attachments: [], embeds: [], stickers: [], components: [] },
      authorName: "mika",
      authorAvatar: null,
      channelName: "general",
      reactions: 31,
      at: Date.UTC(2026, 4, 2) / 1000,
    },
  };
}

describe("serverSlides", () => {
  test("has every slide in order when every part is present, and never a president slide", () => {
    expect(serverSlides(serverData(newServerFields()))).toEqual([
      "intro",
      "totals",
      "emoji",
      "channels",
      "rhythm",
      "days",
      "pair",
      "club",
      "records",
      "message",
      "outro",
    ]);
  });

  test("an older snapshot without the new fields still plays, without them and without its president", () => {
    expect(serverSlides(serverData())).toEqual(["intro", "totals", "emoji", "channels", "rhythm", "pair", "club", "outro"]);
  });

  test("skips pair and club when they are null, and the new slides when their fields are null", () => {
    const nulls: Partial<ServerWrapped> = {
      busiestDay: null,
      quietestDay: null,
      mostTalkersDay: null,
      longestRun: null,
      emojiOfTheYear: null,
      longestCall: null,
      firstMessage: null,
      risingChannel: null,
      mostReactedMessage: null,
    };
    expect(serverSlides(serverData({ bestPair: null, bestClub: null, president: null, ...nulls }))).toEqual([
      "intro",
      "totals",
      "emoji",
      "channels",
      "rhythm",
      "outro",
    ]);
  });

  test("one field is enough for the days and records slides", () => {
    expect(hasDays(serverData({ longestRun: { days: 3, from: "2026-01-01", to: "2026-01-03" } }))).toBe(true);
    expect(hasDays(serverData({ quietestDay: { date: "2026-01-01", messages: 1 } }))).toBe(true);
    expect(hasDays(serverData())).toBe(false);
    expect(hasRecords(serverData({ firstMessage: { name: null, at: 1 } }))).toBe(true);
    expect(hasRecords(serverData({ risingChannel: { name: "a", parentName: null, fromShare: 0, toShare: 1 } }))).toBe(true);
    expect(hasRecords(serverData())).toBe(false);
  });

  test("a longest call never makes a records slide while voice is not ready", () => {
    const call = { longestCall: { minutes: 90, names: ["a"] } };
    expect(hasRecords(serverData({ ...call, voiceReady: false }))).toBe(false);
    expect(hasRecords(serverData({ ...call, voiceReady: true }))).toBe(true);
  });

  test("the emoji slide ranks five", () => {
    expect(SERVER_EMOJI_SHOWN).toBe(5);
  });
});

describe("hour columns", () => {
  const hourly = Array.from({ length: 24 }, (_, i) => i * 2);

  test("hourlyOf reads 24 counts and rejects anything else", () => {
    expect(hourlyOf({ ...fullData(), hourlyMessages: hourly } as WrappedData)).toEqual(hourly);
    expect(hourlyOf(fullData())).toBeNull();
    expect(hourlyOf({ ...fullData(), hourlyMessages: [1, 2, 3] } as WrappedData)).toBeNull();
    expect(hourlyOf({ ...serverData(), hourlyMessages: [...hourly.slice(1), -1] } as ServerWrapped)).toBeNull();
    expect(hourlyOf({ ...serverData(), hourlyMessages: [...hourly.slice(1), "x"] } as unknown as ServerWrapped)).toBeNull();
  });

  test("all 24 hours are drawn from the real counts", () => {
    const cols = hourColumns(23, hourly);
    expect(cols).toEqual({ values: hourly, measured: true });
    expect(cols.values).toHaveLength(24);
  });

  test("without counts every hour is a short stand-in and the busiest stands full height", () => {
    const cols = hourColumns(5, null);
    expect(cols.measured).toBe(false);
    expect(cols.values).toHaveLength(24);
    expect(cols.values[5]).toBe(1);
    expect(cols.values.filter((v) => v === FLAT_HOUR)).toHaveLength(23);
    expect(cols.values.every((v) => v > 0)).toBe(true);
  });
});

describe("tick", () => {
  const start: StoryState = { slide: 0, step: 0, paused: false };

  test("six ticks move to the next slide", () => {
    let s = start;
    for (let i = 0; i < STEPS_PER_SLIDE; i++) s = tick(s, 10);
    expect(s).toEqual({ slide: 1, step: 0, paused: false });
  });

  test("one tick adds a step", () => {
    expect(tick(start, 10)).toEqual({ slide: 0, step: 1, paused: false });
  });

  test("a paused state is unchanged", () => {
    const paused = { slide: 2, step: 3, paused: true };
    expect(tick(paused, 10)).toBe(paused);
  });

  test("the last slide never advances", () => {
    let s: StoryState = { slide: 9, step: 0, paused: false };
    for (let i = 0; i < 20; i++) s = tick(s, 10);
    expect(s.slide).toBe(9);
  });
});

describe("go", () => {
  const s: StoryState = { slide: 3, step: 4, paused: true };

  test("clamps to the first and last slide", () => {
    expect(go(s, -3, 7).slide).toBe(0);
    expect(go(s, 99, 7).slide).toBe(6);
  });

  test("resets the step and keeps the pause", () => {
    expect(go(s, 4, 7)).toEqual({ slide: 4, step: 0, paused: true });
  });
});

describe("veilFrame", () => {
  test("three frames over 300 ms, then nothing", () => {
    expect(veilFrame(0)).toBe(1);
    expect(veilFrame(99)).toBe(1);
    expect(veilFrame(100)).toBe(2);
    expect(veilFrame(150)).toBe(2);
    expect(veilFrame(250)).toBe(3);
    expect(veilFrame(300)).toBe(0);
    expect(veilFrame(-1)).toBe(0);
  });
});

describe("segmentFill", () => {
  test("past segments are full, later ones empty, the current one stepped", () => {
    const s: StoryState = { slide: 2, step: 3, paused: false };
    expect(segmentFill(s, 1, 5)).toBe(100);
    expect(segmentFill(s, 3, 5)).toBe(0);
    expect(segmentFill(s, 2, 5)).toBe(50);
  });

  test("the last slide's segment is full once reached", () => {
    expect(segmentFill({ slide: 4, step: 0, paused: false }, 4, 5)).toBe(100);
  });
});

describe("keyAction", () => {
  test("arrows move and space toggles", () => {
    expect(keyAction("ArrowLeft")).toBe("prev");
    expect(keyAction("ArrowRight")).toBe("next");
    expect(keyAction(" ")).toBe("toggle");
    expect(keyAction("Enter")).toBeNull();
  });
});

describe("labels", () => {
  test("hourLabel pads the UTC hour", () => {
    expect(hourLabel(7)).toBe("07:00");
    expect(hourLabel(21)).toBe("21:00");
  });

  test("ordinal", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "101st",
      "111th",
    ]);
  });

  test("emojiLabel shows a custom emoji by name and a unicode one as itself", () => {
    expect(emojiLabel({ emoji: "custom:99", name: "fish" })).toBe(":fish:");
    expect(emojiLabel({ emoji: "custom:99", name: null })).toBe(":custom:");
    expect(emojiLabel({ emoji: "🐟", name: null })).toBe("🐟");
  });

  test("emojiName resolves a custom key's name from the known emoji", () => {
    const known = [{ emoji: "custom:99", name: "fish", count: 1 }];
    expect(emojiName("custom:99", known)).toBe("fish");
    expect(emojiName("custom:7", known)).toBeNull();
    expect(emojiName("🐟", known)).toBeNull();
  });

  test("minutesLabel writes minutes, then hours and padded minutes", () => {
    expect(minutesLabel(42)).toBe("42m");
    expect(minutesLabel(60)).toBe("1h 00m");
    expect(minutesLabel(185)).toBe("3h 05m");
    expect(minutesLabel(-3)).toBe("0m");
    expect(minutesLabel(Number.NaN)).toBe("0m");
  });

  test("sharePercent turns a fraction into a whole percent", () => {
    expect(sharePercent(0.04)).toBe("4%");
    expect(sharePercent(0.105)).toBe("11%");
    expect(sharePercent(1)).toBe("100%");
    expect(sharePercent(Number.NaN)).toBe("0%");
  });

  test("namesLine lists names, counts the rest and names a departed member plainly", () => {
    expect(namesLine([])).toBe("");
    expect(namesLine(["mika"])).toBe("mika");
    expect(namesLine(["mika", "rin"])).toBe("mika and rin");
    expect(namesLine(["mika", "rin", "sol"])).toBe("mika, rin and sol");
    expect(namesLine(["mika", "rin", "sol", "ash"])).toBe("mika, rin, sol and 1 other");
    expect(namesLine(["mika", null, "sol", "ash", "kai"])).toBe("mika, someone who left, sol and 2 others");
  });

  test("readoutSize keeps short readouts at 86px and never goes below 64px", () => {
    expect(readoutSize("2026")).toBe(86);
    expect(readoutSize("1,234,567")).toBe(64);
  });
});

describe("classifyTap", () => {
  test("a short tap in the left 35% goes back", () => {
    expect(classifyTap(0, 0, 100, 10, 400)).toBe("prev");
    expect(classifyTap(3, -4, 200, 139, 400)).toBe("prev");
  });

  test("a short tap in the right 65% goes on", () => {
    expect(classifyTap(0, 0, 100, 300, 400)).toBe("next");
  });

  test("the 35% boundary belongs to the right zone", () => {
    expect(classifyTap(0, 0, 100, 140, 400)).toBe("next");
    expect(classifyTap(0, 0, 100, 139.9, 400)).toBe("prev");
  });

  test("a movement over the threshold is a scroll or drag, not a tap", () => {
    expect(classifyTap(0, 11, 100, 300, 400)).toBe("none");
    expect(classifyTap(-11, 0, 100, 10, 400)).toBe("none");
    expect(classifyTap(8, 8, 100, 10, 400)).toBe("none");
    expect(classifyTap(0, 10, 100, 300, 400)).toBe("next");
  });

  test("a long press is not a tap", () => {
    expect(classifyTap(0, 0, 301, 300, 400)).toBe("none");
    expect(classifyTap(0, 0, 300, 300, 400)).toBe("next");
  });

  test("a zero or bad width does not throw and does nothing", () => {
    expect(classifyTap(0, 0, 100, 0, 0)).toBe("none");
    expect(classifyTap(0, 0, 100, 5, Number.NaN)).toBe("none");
  });
});

describe("titles slides", () => {
  test("seven titles to a slide", () => {
    expect(TITLES_SHOWN).toBe(7);
    expect([0, 1, 7, 8, 14, 15, 40].map((n) => titlesPages(n))).toEqual([0, 1, 1, 2, 2, 3, 6]);
  });

  test("titlesShown gives each slide its own range, covering every title once", () => {
    expect(titlesShown(0)).toEqual({ start: 0, end: 0 });
    expect(titlesShown(3)).toEqual({ start: 0, end: 3 });
    expect(titlesShown(9, 0)).toEqual({ start: 0, end: 7 });
    expect(titlesShown(9, 1)).toEqual({ start: 7, end: 9 });
    expect(titlesShown(9, 2)).toEqual({ start: 9, end: 9 });
    expect(titlesShown(7, 0)).toEqual({ start: 0, end: 7 });
    const seen: number[] = [];
    for (let p = 0; p < titlesPages(41); p++) {
      const { start, end } = titlesShown(41, p);
      for (let i = start; i < end; i++) seen.push(i);
    }
    expect(seen).toEqual(Array.from({ length: 41 }, (_, i) => i));
  });

  test("slide ids round-trip and never collide", () => {
    expect([0, 1, 2].map(titlesSlide)).toEqual(["titles", "titles-2", "titles-3"]);
    expect([0, 1, 2].map((p) => titlesPage(titlesSlide(p)))).toEqual([0, 1, 2]);
    expect(titlesPage("titles-1")).toBeNull();
    expect(titlesPage("outro")).toBeNull();
    expect(titlesPage("titlesx")).toBeNull();
  });

  test("personalSlides adds one titles slide per seven titles, before the outro", () => {
    const titles = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `t${i}`, label: `t${i}`, detail: "d" }));
    expect(personalSlides(fullData({ titles: titles(7) })).filter((s) => titlesPage(s) !== null)).toEqual(["titles"]);
    const fifteen = personalSlides(fullData({ titles: titles(15) }));
    expect(fifteen.slice(-4)).toEqual(["titles", "titles-2", "titles-3", "outro"]);
    expect(new Set(fifteen).size).toBe(fifteen.length);
    const eight = personalSlides(fullData({ titles: titles(8) }));
    expect(eight.slice(-3)).toEqual(["titles", "titles-2", "outro"]);
  });

  test("no titles, no titles slide", () => {
    expect(personalSlides(fullData({ titles: [] })).some((s) => titlesPage(s) !== null)).toBe(false);
  });
});

describe("preview marker", () => {
  test("storyLabel names the year, the server story, and a preview", () => {
    expect(storyLabel(2026, false)).toBe("fish: ~/wrapped/2026");
    expect(storyLabel(2026, true)).toBe("fish: ~/wrapped/2026 (preview)");
    expect(storyLabel(2026, false, "server")).toBe("fish: ~/wrapped/server/2026");
    expect(storyLabel(2026, true, "server")).toBe("fish: ~/wrapped/server/2026 (preview)");
  });

  test("previewLine is a narrator line only for a preview", () => {
    expect(previewLine(true)).toBe("A preview for the admin, not sent to anyone.");
    expect(previewLine(false)).toBeNull();
  });
});

describe("mediaIsPlaying", () => {
  const media = (extra: Partial<{ paused: boolean; ended: boolean; loop: boolean; controls: boolean }> = {}) => ({
    paused: false,
    ended: false,
    loop: false,
    controls: true,
    ...extra,
  });
  const root = (...items: ReturnType<typeof media>[]) => ({ querySelectorAll: () => items });

  test("is false with no slide area or no media", () => {
    expect(mediaIsPlaying(null)).toBe(false);
    expect(mediaIsPlaying(root())).toBe(false);
  });

  test("holds while a video or audio file with controls plays", () => {
    expect(mediaIsPlaying(root(media()))).toBe(true);
    expect(mediaIsPlaying(root(media({ paused: true }), media()))).toBe(true);
  });

  test("lets autoplay go on when media is paused or has ended", () => {
    expect(mediaIsPlaying(root(media({ paused: true })))).toBe(false);
    expect(mediaIsPlaying(root(media({ ended: true })))).toBe(false);
  });

  test("a looping clip or one without controls never holds the story", () => {
    expect(mediaIsPlaying(root(media({ loop: true })))).toBe(false);
    expect(mediaIsPlaying(root(media({ controls: false })))).toBe(false);
  });
});
