/**
 * Render tests for the Wrapped cards: the personal card with the top emoji as an image,
 * the server card with its top-five emoji panel, and every fallback (no emoji, an emoji
 * whose image is unavailable, no president, an older snapshot without the new fields).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as emojiAssets from "../emoji-assets.ts";
import { EMOJI_NAME_MAX, emojiImages, emojiLabel, emojiName, twemojiFileName, unicodeEmojiDataUri, unicodeEmojiName } from "./emoji.ts";
import { renderWrappedCardPng, renderWrappedServerCardPng } from "./index.tsx";
import {
  FRIEND_NAME_MAX,
  TAGS_MAX,
  WrappedCard,
  bestFriendLabel,
  wrappedCardHeight,
  wrappedTagLabels,
  wrappedTagRows,
  wrappedTagWidth,
} from "./components/wrapped-card.tsx";
import { cellWidth } from "./components/anilist-media-card.tsx";
import { CARD_GEOMETRY } from "./components/profile-card.tsx";
import { wrappedServerCardHeight } from "./components/wrapped-server-card.tsx";
import type { ServerWrapped, WrappedData } from "../../plugins/activity/types/wrapped.ts";

/** A 1x1 PNG, enough for resvg to decode. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** True for a non-empty PNG buffer. */
function isPng(png: Buffer | null): boolean {
  return !!png && png.length > 100 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
}

/** A personal snapshot with the given top emoji. */
function personal(topEmoji: WrappedData["topEmoji"]): WrappedData {
  return {
    year: 2026,
    messages: 1234,
    voiceHours: 12.5,
    topEmoji,
    busiestHour: 22,
    busiestDay: "friday",
    soulmateId: null,
    mostRepliedToId: null,
    topChannelId: null,
    xpLevel: 14,
    club: null,
    presidency: null,
    titles: [],
    voiceReady: true,
  };
}

/** A server snapshot with the given top emoji and no president. */
function server(topEmoji: ServerWrapped["topEmoji"], extra: Partial<ServerWrapped> = {}): ServerWrapped {
  return {
    year: 2026,
    voiceReady: true,
    messages: 48210,
    speakers: 212,
    voiceHours: 903.4,
    topEmoji,
    unusedCustomEmoji: 3,
    topChannels: [{ channelId: "c1", name: "general", parentName: null, count: 9000 }],
    busiestHour: 21,
    busiestWeekday: "saturday",
    bestPair: null,
    bestClub: { name: "go club", founderName: null, members: 12, messages: 400 },
    ...extra,
  };
}

const five = [
  { emoji: "custom:1", name: "pog", count: 812 },
  { emoji: "😂", name: null, count: 700 },
  { emoji: "custom:3", name: "sadge", count: 300 },
  { emoji: "👍", name: null, count: 120 },
  { emoji: "custom:5", name: "copium", count: 3 },
];

let spy: ReturnType<typeof spyOn> | null = null;
afterEach(() => {
  spy?.mockRestore();
  spy = null;
});

/** Make every custom emoji have an image. */
function withImages(): void {
  spy = spyOn(emojiAssets, "emojiPngDataUri").mockImplementation(async (key: string) => (key.startsWith("custom:") ? PNG : null));
}

describe("emoji helpers", () => {
  test("emojiLabel names custom emoji and codepoints unicode ones", () => {
    expect(emojiLabel({ emoji: "custom:1", name: "pog" })).toBe(":pog:");
    expect(emojiLabel({ emoji: "custom:1", name: null })).toBe("custom emoji");
    expect(emojiLabel({ emoji: "😂", name: null })).toBe("u+1f602");
    expect(emojiLabel({ emoji: "❤️", name: null })).toBe("u+2764");
  });

  test("emojiImages keeps only emoji with an image and survives a throw", async () => {
    spy = spyOn(emojiAssets, "emojiPngDataUri").mockImplementation(async (key: string) => {
      if (key === "custom:bad") throw new Error("disk");
      return key === "custom:1" ? PNG : null;
    });
    expect(await emojiImages(["custom:1", "custom:bad", "custom:2", "\u{10FFFF}", "custom:1"])).toEqual({ "custom:1": PNG });
  });
});

describe("twemoji images", () => {
  test("maps a stored key to Twemoji's file name", () => {
    expect(twemojiFileName("😂")).toBe("1f602");
    expect(twemojiFileName("👍🏽")).toBe("1f44d-1f3fd"); // skin tone
    expect(twemojiFileName("🇯🇵")).toBe("1f1ef-1f1f5"); // flag
    expect(twemojiFileName("👨‍👩‍👧‍👦")).toBe("1f468-200d-1f469-200d-1f467-200d-1f466"); // ZWJ family
    expect(twemojiFileName("#⃣")).toBe("23-20e3"); // keycap
    expect(twemojiFileName("7️⃣")).toBe("37-20e3"); // keycap given with its fe0f
  });

  test("a heart with and without U+FE0F is the same file", () => {
    expect(twemojiFileName("❤")).toBe("2764");
    expect(twemojiFileName("❤️")).toBe("2764");
  });

  test("names that Twemoji spells with fe0f are found from the stored key", () => {
    expect(twemojiFileName("🏳‍🌈")).toBe("1f3f3-fe0f-200d-1f308");
    expect(twemojiFileName("❤‍🔥")).toBe("2764-fe0f-200d-1f525");
  });

  test("an emoji Twemoji does not have is null", async () => {
    expect(twemojiFileName("\u{10FFFF}")).toBeNull();
    expect(twemojiFileName("")).toBeNull();
    expect(await unicodeEmojiDataUri("\u{10FFFF}")).toBeNull();
    expect(await unicodeEmojiDataUri("custom:1")).toBeNull();
    expect(await emojiImages(["\u{10FFFF}"])).toEqual({});
  });

  test("the data URI is a base64 SVG and is cached", async () => {
    const uri = await unicodeEmojiDataUri("😂");
    expect(uri).toStartWith("data:image/svg+xml;base64,");
    expect(Buffer.from(uri!.split(",")[1]!, "base64").toString()).toContain("<svg");
    expect(await unicodeEmojiDataUri("😂")).toBe(uri);
    expect(Object.keys(await emojiImages(["😂", "👍", "custom:9"]))).toEqual(["😂", "👍"]);
  });
});

describe("emoji names", () => {
  test("unicode names are English and lowercase", () => {
    expect(unicodeEmojiName("😂")).toBe("face with tears of joy");
    expect(unicodeEmojiName("🇯🇵")).toBe("flag japan"); // flag
    expect(unicodeEmojiName("👨‍👩‍👧‍👦")).toBe("family man, woman, girl, boy"); // ZWJ family
    expect(unicodeEmojiName("#⃣")).toBe("keycap #"); // keycap, stored without fe0f
    expect(unicodeEmojiName("7️⃣")).toBe("keycap 7"); // keycap given with fe0f
    expect(unicodeEmojiName("🏳‍🌈")).toBe("rainbow flag");
    expect(unicodeEmojiName("❤‍🔥")).toBe("heart on fire");
  });

  test("a heart is found with and without fe0f", () => {
    expect(unicodeEmojiName("❤")).toBe("red heart");
    expect(unicodeEmojiName("❤️")).toBe("red heart");
  });

  test("a skin tone gives the base name", () => {
    expect(unicodeEmojiName("👍🏽")).toBe("thumbs up");
    expect(unicodeEmojiName("👍")).toBe("thumbs up");
  });

  test("an unknown emoji has no name, not a codepoint", () => {
    expect(unicodeEmojiName("\u{10FFFF}")).toBeNull();
    expect(unicodeEmojiName("")).toBeNull();
    expect(emojiName({ emoji: "\u{10FFFF}", name: null })).toBeNull();
  });

  test("a custom emoji uses its stored name, lowercase, no colons", () => {
    expect(emojiName({ emoji: "custom:1", name: "Pog_Champ" })).toBe("pog_champ");
    expect(emojiName({ emoji: "custom:1", name: null })).toBe("custom emoji");
    expect(emojiName({ emoji: "custom:1", name: "" })).toBe("custom emoji");
  });

  test("a long name is cut to the column with an ellipsis", () => {
    const long = emojiName({ emoji: "custom:1", name: "a_really_long_emoji_name_indeed" })!;
    expect(long).toHaveLength(EMOJI_NAME_MAX);
    expect(long.endsWith("…")).toBe(true);
    expect(emojiName({ emoji: "😂", name: null })).toBe("face with tears of joy"); // exactly 22
    expect(emojiName({ emoji: "👨‍👩‍👧‍👦", name: null })!.length).toBeLessThanOrEqual(EMOJI_NAME_MAX);
  });
});

describe("personal card", () => {
  test("renders with a custom emoji image", async () => {
    withImages();
    expect(isPng(await renderWrappedCardPng(personal([{ emoji: "custom:1", name: "pog", count: 312 }]), "kex"))).toBe(true);
  });

  test("renders with no emoji", async () => {
    expect(isPng(await renderWrappedCardPng(personal([]), "kex"))).toBe(true);
  });

  test("renders when the emoji image is unavailable, and for a unicode emoji", async () => {
    expect(isPng(await renderWrappedCardPng(personal([{ emoji: "custom:1", name: "pog", count: 1 }]), "kex"))).toBe(true);
    expect(isPng(await renderWrappedCardPng(personal([{ emoji: "😂", name: null, count: 40 }]), "kex"))).toBe(true);
  });

  test("renders a non-empty PNG with a unicode top emoji image", async () => {
    const png = await renderWrappedCardPng(personal([{ emoji: "😂", name: null, count: 40 }]), "kex");
    const plain = await renderWrappedCardPng(personal([]), "kex");
    expect(isPng(png)).toBe(true);
    expect(png!.equals(plain!)).toBe(false);
  });

  test("the height does not depend on the emoji", () => {
    expect(wrappedCardHeight(personal([]))).toBe(wrappedCardHeight(personal([{ emoji: "😂", name: null, count: 1 }])));
  });
});

/** `n` titles with the given label (or distinct short ones), as in a snapshot. */
function titlesOf(n: number, label?: string): WrappedData["titles"] {
  return Array.from({ length: n }, (_, i) => ({ key: `t${i}`, label: label ?? `title ${i}`, detail: "d" }));
}

/** Every string in a rendered element tree's props and children, flattened (not entering function components). */
function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) for (const n of node) strings(n, out);
  else if (node && typeof node === "object") for (const v of Object.values(node)) strings(v, out);
  return out;
}

/** Height in px of a PNG, from its IHDR. */
function pngHeight(png: Buffer): number {
  return png.readUInt32BE(20);
}

describe("personal card title tags", () => {
  test("no titles: no tags, and no section in the height", () => {
    expect(wrappedTagLabels([])).toEqual([]);
    expect(wrappedTagRows([])).toEqual([]);
    expect(wrappedTagRows(undefined)).toEqual([]);
    expect(wrappedCardHeight({ voiceHours: 1, titles: [] })).toBe(wrappedCardHeight({ voiceHours: 1 }));
  });

  test("a tag is its text in 8px cells plus 7px padding and the hairline each side", () => {
    expect(cellWidth("★ night owl")).toBe(11);
    expect(wrappedTagWidth("★ night owl")).toBe(11 * 8 + 14 + 2);
  });

  test("one title is one row of one starred, lowercase tag", () => {
    expect(wrappedTagRows([{ label: "Night Owl" }])).toEqual([["★ night owl"]]);
    const base = wrappedCardHeight({ voiceHours: 1, titles: [] });
    // one section gap (12) plus one 20px tag.
    expect(wrappedCardHeight({ voiceHours: 1, titles: titlesOf(1) })).toBe(base + CARD_GEOMETRY.gap + 20);
  });

  test("two longest tags fill a row (520 of 526px); a third starts the next row", () => {
    const longest = "x".repeat(28);
    expect(wrappedTagWidth(`★ ${longest}`)).toBe(256);
    expect(256 + 8 + 256).toBeLessThanOrEqual(CARD_GEOMETRY.contentWidth);
    expect(256 + 8 + 256 + 8 + 256).toBeGreaterThan(CARD_GEOMETRY.contentWidth);
    expect(wrappedTagRows(titlesOf(2, longest)).map((r) => r.length)).toEqual([2]);
    expect(wrappedTagRows(titlesOf(3, longest)).map((r) => r.length)).toEqual([2, 1]);
    const base = wrappedCardHeight({ voiceHours: 1, titles: [] });
    expect(wrappedCardHeight({ voiceHours: 1, titles: titlesOf(2, longest) })).toBe(base + 12 + 20);
    // two rows: 2 x 20 + 8 between, plus the section gap.
    expect(wrappedCardHeight({ voiceHours: 1, titles: titlesOf(3, longest) })).toBe(base + 12 + 48);
  });

  test("a row never goes past the content width", () => {
    for (const n of [1, 2, 5, 8, 9, 30]) {
      for (const row of wrappedTagRows(titlesOf(n, "voice chat connoisseur"))) {
        const used = row.reduce((s, t) => s + wrappedTagWidth(t), 0) + 8 * (row.length - 1);
        expect(used).toBeLessThanOrEqual(CARD_GEOMETRY.contentWidth);
      }
    }
  });

  test("eight titles are all tags; more fold into one +n more tag, in order", () => {
    expect(TAGS_MAX).toBe(8);
    const eight = wrappedTagLabels(titlesOf(8));
    expect(eight).toHaveLength(8);
    expect(eight[0]).toBe("★ title 0");
    expect(eight.some((t) => t.includes("more"))).toBe(false);
    const nine = wrappedTagLabels(titlesOf(9));
    expect(nine).toHaveLength(9);
    expect(nine.slice(0, 8)).toEqual(eight);
    expect(nine[8]).toBe("+1 more");
    expect(wrappedTagLabels(titlesOf(12)).at(-1)).toBe("+4 more");
  });

  test("a label is cleaned of emoji and cut with an ellipsis; an empty one is skipped", () => {
    expect(wrappedTagLabels([{ label: "night owl 🦉" }])).toEqual(["★ night owl"]);
    const cut = wrappedTagLabels([{ label: "x".repeat(40) }])[0]!;
    expect(cellWidth(cut)).toBe(30);
    expect(cut.endsWith("…")).toBe(true);
    expect(wrappedTagLabels([{ label: "🦉" }, { label: "magnet" }])).toEqual(["★ magnet"]);
  });

  test("the drawn card carries every tag text, no tags for none", () => {
    const withTags = strings(WrappedCard({ data: { ...personal([]), titles: titlesOf(3) }, displayName: "kex", avatarDataUri: null }));
    for (const t of ["★ title 0", "★ title 1", "★ title 2"]) expect(withTags).toContain(t);
    const without = strings(WrappedCard({ data: personal([]), displayName: "kex", avatarDataUri: null }));
    expect(without.some((s) => s.startsWith("★"))).toBe(false);
  });

  test("renders a non-empty PNG of the computed height with 0, 3 and 12 titles", async () => {
    for (const n of [0, 3, 12]) {
      const data = { ...personal([]), titles: titlesOf(n, "voice chat connoisseur") };
      const png = await renderWrappedCardPng(data, "kex");
      expect(isPng(png)).toBe(true);
      expect(pngHeight(png!)).toBe(wrappedCardHeight(data));
    }
  });
});

describe("personal card best friend row", () => {
  test("label: cleaned like the member's name; null for no name, an empty one or only emoji", () => {
    expect(bestFriendLabel("rin")).toBe("rin");
    expect(bestFriendLabel("  mika ✨  the   cat ")).toBe("mika the cat");
    expect(bestFriendLabel(null)).toBeNull();
    expect(bestFriendLabel(undefined)).toBeNull();
    expect(bestFriendLabel("")).toBeNull();
    expect(bestFriendLabel("✨")).toBeNull();
  });

  test("a long name is cut to the column with an ellipsis", () => {
    const cut = bestFriendLabel("n".repeat(80))!;
    expect(cellWidth(cut)).toBe(FRIEND_NAME_MAX);
    expect(cut.endsWith("…")).toBe(true);
    expect(bestFriendLabel("n".repeat(FRIEND_NAME_MAX))).toBe("n".repeat(FRIEND_NAME_MAX));
    // wide glyphs count as two cells, so the cut keeps the same pixel width.
    expect(cellWidth(bestFriendLabel("你".repeat(40))!)).toBeLessThanOrEqual(FRIEND_NAME_MAX);
  });

  test("the row is drawn with a name and left out without one", () => {
    const data = personal([]);
    const yes = strings(WrappedCard({ data, displayName: "kex", avatarDataUri: null, bestFriendName: "rin" }));
    expect(yes).toContain("best friend");
    expect(yes).toContain("rin");
    for (const name of [null, undefined, "", "✨"]) {
      const no = strings(WrappedCard({ data, displayName: "kex", avatarDataUri: null, bestFriendName: name }));
      expect(no).not.toContain("best friend");
    }
  });

  test("the row adds one stat row (18px and an 8px gap) to the height, only with a name", () => {
    const data = personal([]);
    expect(wrappedCardHeight(data, "rin")).toBe(wrappedCardHeight(data) + 18 + 8);
    expect(wrappedCardHeight(data, null)).toBe(wrappedCardHeight(data));
    expect(wrappedCardHeight(data, "✨")).toBe(wrappedCardHeight(data));
    const noVoice = { ...data, voiceHours: null };
    expect(wrappedCardHeight(noVoice, "rin")).toBe(wrappedCardHeight(noVoice) + 26);
  });

  test("renders a non-empty PNG of the computed height, alone and with 12 title tags", async () => {
    const data = personal([]);
    const alone = await renderWrappedCardPng(data, "kex", null, "rin");
    expect(isPng(alone)).toBe(true);
    expect(pngHeight(alone!)).toBe(wrappedCardHeight(data, "rin"));
    const full = { ...data, titles: titlesOf(12, "voice chat connoisseur") };
    const png = await renderWrappedCardPng(full, "kex", null, "n".repeat(80));
    expect(isPng(png)).toBe(true);
    expect(pngHeight(png!)).toBe(wrappedCardHeight(full, "n".repeat(80)));
    expect(pngHeight(png!)).toBeGreaterThan(pngHeight(alone!));
  });
});

describe("server card", () => {
  test("renders a top five with the top emoji's image as the title", async () => {
    withImages();
    expect(isPng(await renderWrappedServerCardPng(server(five)))).toBe(true);
  });

  test("draws unicode emoji as Twemoji images, taller than with no images", async () => {
    const unicode = [
      { emoji: "😂", name: null, count: 9 },
      { emoji: "🏳‍🌈", name: null, count: 5 },
    ];
    const png = await renderWrappedServerCardPng(server(unicode));
    expect(isPng(png)).toBe(true);
    const missing = await renderWrappedServerCardPng(server([{ emoji: "\u{10FFFF}", name: null, count: 9 }]));
    expect(isPng(missing)).toBe(true);
    // The title image adds height; the missing emoji has no title image.
    expect(png!.readUInt32BE(20)).toBeGreaterThan(missing!.readUInt32BE(20));
  });

  test("renders with no emoji", async () => {
    expect(isPng(await renderWrappedServerCardPng(server([])))).toBe(true);
  });

  test("renders when no emoji image is available", async () => {
    expect(isPng(await renderWrappedServerCardPng(server(five)))).toBe(true);
  });

  test("renders without a president, and with the busiest day", async () => {
    withImages();
    const data = server(five, { busiestDay: { date: "2026-03-07", messages: 1204 } });
    expect(data.president).toBeUndefined();
    expect(isPng(await renderWrappedServerCardPng(data))).toBe(true);
  });

  test("an old snapshot with a president still renders and never draws it", async () => {
    const old = server(five.slice(0, 3), {
      president: { name: "someone", terms: 1, daysInOffice: 90, serverActivityPercent: 10, elections: 1, candidates: 2 },
    });
    expect(isPng(await renderWrappedServerCardPng(old))).toBe(true);
  });

  test("renders a PNG with a unicode top emoji and with a custom one, each with its name", async () => {
    const unicode = await renderWrappedServerCardPng(server([{ emoji: "😂", name: null, count: 9 }]));
    expect(isPng(unicode)).toBe(true);
    withImages();
    const custom = await renderWrappedServerCardPng(server([{ emoji: "custom:1", name: "pog", count: 9 }]));
    expect(isPng(custom)).toBe(true);
  });

  test("the name line adds exactly one text line to a lone title image", () => {
    const one = (emoji: string, name: string | null) => wrappedServerCardHeight(server([{ emoji, name, count: 1 }]), true);
    const withName = one("custom:1", "pog");
    const withoutName = one("\u{10FFFF}", null); // unicode emoji with no name: no line
    // 86 + 4 + 18 against 86, inside the same card chrome.
    expect(withName - withoutName).toBe(4 + 18);
    // Without the title image the panel is only the list: one 18px row.
    expect(wrappedServerCardHeight(server([{ emoji: "custom:1", name: "pog", count: 1 }]), false)).toBe(withoutName - (86 - 18));
  });

  test("a top five taller than the title column keeps the list height", () => {
    const five5 = server(five);
    // list = 5 x 18 + 4 x 4 = 106; title column = 86 + 4 + 18 = 108.
    expect(wrappedServerCardHeight(five5, true) - wrappedServerCardHeight(five5, false)).toBe(108 - 106);
  });

  test("the height grows with the busiest day, the panel and its title image", () => {
    const base = server([]);
    const withDay = server([], { busiestDay: { date: "2026-03-07", messages: 5 } });
    expect(wrappedServerCardHeight(withDay)).toBeGreaterThan(wrappedServerCardHeight(base));
    expect(wrappedServerCardHeight(server(five))).toBeGreaterThan(wrappedServerCardHeight(base));
    expect(wrappedServerCardHeight(server(five), true)).toBeGreaterThanOrEqual(wrappedServerCardHeight(server(five)));
    expect(wrappedServerCardHeight({ ...base, voiceHours: null })).toBeLessThan(wrappedServerCardHeight(base));
  });
});
