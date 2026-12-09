// The converter from an API message to the stored copy: text cleaning, the whitelist, media
// rewriting (with a stubbed downloader), strict versus lenient media, caps and the budget.
import { describe, expect, test } from "bun:test";
import type { MediaResult } from "../../../core/media-cache.ts";
import type { StoredComponent, StoredEmbed } from "../types/stored-message.ts";
import {
  IS_COMPONENTS_V2,
  cleanMentions,
  formatStamp,
  hasSomethingToShow,
  mentionIdsOf,
  nearestTone,
  outLink,
  stickerUrl,
  toStoredMessage,
  type MediaFetcher,
  type MentionNames,
  type RawMessage,
} from "./stored-message.ts";

const U1 = "111111111111111111";
const U2 = "222222222222222222";
const C1 = "333333333333333333";
const C2 = "343434343434343434";
const R1 = "444444444444444444";
const E1 = "555555555555555555";

const names: MentionNames = {
  user: (id) => (id === U1 ? "cakes" : null),
  role: (id) => (id === R1 ? "mods" : null),
  channel: (id) => (id === C1 ? "general" : null),
};

/** A 64-hex id derived from a URL, so each stubbed file has a stable id. */
const idOf = (url: string) => new Bun.CryptoHasher("sha256").update(url).digest("hex");

/** Kinds by extension, for the stubbed downloader. */
function kindOf(url: string): { contentType: string; kind: "image" | "video" | "audio" | "file" } {
  const path = url.split("?")[0]!;
  if (path.endsWith(".mp4")) return { contentType: "video/mp4", kind: "video" };
  if (path.endsWith(".pdf")) return { contentType: "application/pdf", kind: "file" };
  if (path.endsWith(".ogg")) return { contentType: "audio/ogg", kind: "audio" };
  if (path.endsWith(".gif")) return { contentType: "image/gif", kind: "image" };
  return { contentType: "image/png", kind: "image" };
}

/** A stubbed downloader: every URL succeeds unless `fail` names it; `sizes` sets a file's size. */
function fakeMedia(opts: { fail?: Record<string, Extract<MediaResult, { ok: false }>["reason"]>; sizes?: Record<string, number> } = {}) {
  const calls: { url: string; maxBytes: number | undefined }[] = [];
  const fetcher: MediaFetcher = async (url, options) => {
    calls.push({ url, maxBytes: options.maxBytes });
    const reason = opts.fail?.[url];
    if (reason) return { ok: false, reason, contentType: reason === "type" ? "text/html" : null, detail: "stub" };
    const size = opts.sizes?.[url] ?? 100;
    if (options.maxBytes !== undefined && size > options.maxBytes) return { ok: false, reason: "too-large", contentType: null, detail: "stub" };
    const id = idOf(url);
    return { ok: true, id, url: `/api/wrapped-media/${id}`, size, ...kindOf(url) };
  };
  return { calls, fetcher };
}

const cached = (url: string) => `/api/wrapped-media/${idOf(url)}`;

/** A classic message: text with every mention kind, image + video + a zip, three embeds, two stickers and a poll. */
const classic: RawMessage = {
  id: "900000000000000001",
  type: 0,
  content: `hi <@${U1}> and <@!${U2}>, see <#${C1}> and <#${C2}> with <@&${R1}> </ping:666666666666666666> on <t:1767225600:D> <:blob:${E1}>`,
  flags: 0,
  timestamp: "2026-03-07T12:00:00.000Z",
  author: { id: U1, username: "cakes", global_name: "Cakes", avatar: null },
  attachments: [
    {
      id: "1",
      filename: "cat.png",
      url: "https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1",
      proxy_url: "https://media.discordapp.net/attachments/1/2/cat.png",
      content_type: "image/png",
      size: 2048,
      width: 640,
      height: 480,
      description: "a cat",
    },
    { id: "2", filename: "clip.mp4", url: "https://cdn.discordapp.com/attachments/1/2/clip.mp4", content_type: "video/mp4", size: 4096, width: 1280, height: 720 },
    { id: "3", filename: "notes.zip", url: "https://cdn.discordapp.com/attachments/1/2/notes.zip", content_type: "application/zip", size: 999 },
  ],
  embeds: [
    {
      type: "rich",
      title: `release by <@${U1}>`,
      url: "https://example.org/post",
      description: `by <@${U1}> in <#${C1}>`,
      color: 0xeb6f92,
      timestamp: "2026-03-07T12:00:00+00:00",
      author: { name: "site", url: "https://example.org", icon_url: "https://example.org/i.png", proxy_icon_url: "https://images-ext-1.discordapp.net/external/i.png" },
      footer: { text: "footer", icon_url: "https://example.org/f.png", proxy_icon_url: "https://images-ext-1.discordapp.net/external/f.png" },
      fields: [
        { name: "a", value: "1", inline: true },
        { name: "b", value: `<#${C1}>` },
      ],
      image: { url: "https://example.org/big.png", proxy_url: "https://images-ext-1.discordapp.net/external/big.png", width: 800, height: 400 },
      thumbnail: { url: "https://example.org/t.png", proxy_url: "https://images-ext-1.discordapp.net/external/t.png", width: 80, height: 80 },
      provider: { name: "example", url: "https://example.org" },
      secret_field: "dropped",
    },
    {
      type: "video",
      url: "https://www.youtube.com/watch?v=x",
      title: "a video",
      thumbnail: { url: "https://i.ytimg.com/vi/x/hq.jpg", proxy_url: "https://images-ext-2.discordapp.net/external/yt.jpg", width: 480, height: 360 },
      video: { url: "https://www.youtube.com/embed/x", width: 1280, height: 720 },
      provider: { name: "YouTube", url: "https://www.youtube.com" },
    },
    {
      type: "gifv",
      url: "https://tenor.com/view/x",
      thumbnail: { url: "https://media.tenor.com/x.png", proxy_url: "https://images-ext-1.discordapp.net/external/tenor.png" },
      video: { url: "https://media.tenor.com/x.mp4", proxy_url: "https://images-ext-1.discordapp.net/external/tenor.mp4" },
    },
  ],
  sticker_items: [
    { id: "777777777777777777", name: "wave", format_type: 1 },
    { id: "888888888888888888", name: "dance", format_type: 3 },
  ],
  poll: {
    question: { text: `best <@${U1}>?` },
    answers: [
      { answer_id: 1, poll_media: { text: "yes" } },
      { answer_id: 2, poll_media: { text: "no", emoji: { id: E1, name: "blob" } } },
    ],
    results: { answer_counts: [{ id: 1, count: 3 }, { id: 2, count: 1 }] },
  },
};

/** A Components V2 message: a container with every V2 block, then rows of buttons and selects. */
const v2: RawMessage = {
  id: "900000000000000002",
  type: 20,
  flags: IS_COMPONENTS_V2,
  content: "",
  author: { id: "999999999999999999", username: "asuka", bot: true },
  attachments: [
    { id: "10", filename: "thumb.png", url: "https://cdn.discordapp.com/attachments/1/10/thumb.png", content_type: "image/png", size: 100, width: 64, height: 64 },
    { id: "11", filename: "report.pdf", url: "https://cdn.discordapp.com/attachments/1/11/report.pdf", content_type: "application/pdf", size: 3000 },
    { id: "12", filename: "data.zip", url: "https://cdn.discordapp.com/attachments/1/12/data.zip", content_type: "application/zip", size: 5000 },
  ],
  components: [
    {
      type: 17,
      accent_color: 0x9ccfd8,
      components: [
        { type: 10, content: `## hello <@${U1}>` },
        {
          type: 9,
          components: [{ type: 10, content: "section text" }],
          accessory: { type: 11, media: { url: "attachment://thumb.png", attachment_id: "10" }, description: "thumb" },
        },
        {
          type: 9,
          components: [{ type: 10, content: "with a button" }],
          accessory: { type: 2, style: 5, label: "open", url: "https://example.org/x", emoji: { name: "🔗" } },
        },
        { type: 14, divider: true, spacing: 2 },
        {
          type: 12,
          items: [
            { media: { url: "https://example.org/g1.png", proxy_url: "https://images-ext-1.discordapp.net/external/g1.png", width: 100, height: 100, content_type: "image/png" } },
            { media: { url: "https://example.org/g2.mp4", proxy_url: "https://images-ext-1.discordapp.net/external/g2.mp4", content_type: "video/mp4" }, spoiler: true, description: "clip" },
          ],
        },
        { type: 13, file: { url: "attachment://report.pdf", attachment_id: "11" }, name: "report.pdf", size: 3000 },
        { type: 13, file: { url: "attachment://data.zip", attachment_id: "12" }, name: "data.zip", size: 5000 },
        { type: 14, divider: false },
        { type: 99, foo: "bar" },
      ],
    },
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: "vote", custom_id: "secret", emoji: { id: E1, name: "blob", animated: false } },
        { type: 2, style: 4, label: "danger", custom_id: "x" },
      ],
    },
    {
      type: 1,
      components: [
        { type: 3, custom_id: "s", placeholder: "pick", options: [{ label: "one", value: "1", default: true, description: "first" }, { label: "two", value: "2" }] },
      ],
    },
    { type: 1, components: [{ type: 8, custom_id: "c" }] },
  ],
};

describe("text", () => {
  test("mentions, channels, roles, commands and time stamps become plain text; custom emoji stay", () => {
    expect(cleanMentions(classic.content!, names)).toBe(
      `hi @cakes and @unknown-user, see #general and #unknown with @mods /ping on 1 Jan 2026 <:blob:${E1}>`,
    );
  });
  test("time stamp styles", () => {
    expect(formatStamp(1767225600, "t")).toBe("00:00 UTC");
    expect(formatStamp(1767225600, "T")).toBe("00:00:00 UTC");
    expect(formatStamp(1767225600, undefined)).toBe("1 Jan 2026 00:00 UTC");
    expect(formatStamp(1767225600, "R")).toBe("1 Jan 2026 00:00 UTC");
  });
  test("mentioned ids are collected from content, embeds and Components V2 text", () => {
    expect(mentionIdsOf(classic)).toEqual({ users: [U1, U2], roles: [R1], channels: [C1, C2] });
    expect(mentionIdsOf(v2).users).toEqual([U1]);
  });
});

describe("helpers", () => {
  test("nearestTone maps to a haiiro accent", () => {
    expect(nearestTone(0xeb6f92)).toBe("love");
    expect(nearestTone(0x9ccfd8)).toBe("foam");
    expect(nearestTone(0xf1c40f)).toBe("gold");
    expect(nearestTone(0)).toBeNull();
    expect(nearestTone(null)).toBeNull();
    expect(nearestTone("red")).toBeNull();
  });
  test("outLink keeps http(s) only", () => {
    expect(outLink("https://example.org/a b")).toBe("https://example.org/a%20b");
    expect(outLink("javascript:alert(1)")).toBeNull();
    expect(outLink("data:text/html,x")).toBeNull();
    expect(outLink(42)).toBeNull();
  });
  test("stickerUrl by format", () => {
    expect(stickerUrl("777777777777777777", 1)).toBe("https://cdn.discordapp.com/stickers/777777777777777777.png");
    expect(stickerUrl("777777777777777777", 4)).toBe("https://media.discordapp.net/stickers/777777777777777777.gif");
    expect(stickerUrl("777777777777777777", 3)).toBeNull();
    expect(stickerUrl("../x", 1)).toBeNull();
  });
});

describe("classic message", () => {
  test("is stored in full with every media URL pointing at our cache", async () => {
    const media = fakeMedia();
    const r = await toStoredMessage(classic, { names, media: media.fetcher });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.message;
    expect(m.id).toBe(classic.id);
    expect(m.flags).toBe(0);
    expect(m.content).toContain("hi @cakes and @unknown-user");
    expect(m.content).toContain("**poll: best @cakes?**");
    expect(m.content).toContain("- yes · 3 votes");
    expect(m.content).toContain(`- <:blob:${E1}> no · 1 vote`);

    expect(m.attachments).toEqual([
      { name: "cat.png", size: 2048, width: 640, height: 480, description: "a cat", url: cached("https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1"), contentType: "image/png", kind: "image", tooLarge: false },
      { name: "clip.mp4", size: 4096, width: 1280, height: 720, description: null, url: cached("https://cdn.discordapp.com/attachments/1/2/clip.mp4"), contentType: "video/mp4", kind: "video", tooLarge: false },
      { name: "notes.zip", size: 999, width: null, height: null, description: null, url: null, contentType: "application/zip", kind: "file", tooLarge: false },
    ]);
    // The zip is never fetched; the uploads are fetched from their own URL, not the proxy.
    expect(media.calls.map((c) => c.url)).not.toContain("https://cdn.discordapp.com/attachments/1/2/notes.zip");
    expect(media.calls.map((c) => c.url)).not.toContain("https://media.discordapp.net/attachments/1/2/cat.png");

    expect(m.stickers).toEqual([
      { name: "wave", url: cached("https://cdn.discordapp.com/stickers/777777777777777777.png") },
      { name: "dance", url: null },
    ]);

    const [rich, video, gif] = m.embeds as StoredEmbed[];
    expect(rich).toMatchObject({
      type: "rich",
      accent: "love",
      title: "release by @cakes",
      description: "by @cakes in #general",
      url: "https://example.org/post",
      timestamp: "2026-03-07T12:00:00.000Z",
      author: { name: "site", url: "https://example.org/", icon: { url: cached("https://images-ext-1.discordapp.net/external/i.png") } },
      footer: { text: "footer", icon: { url: cached("https://images-ext-1.discordapp.net/external/f.png") } },
      provider: { name: "example", url: "https://example.org/" },
      fields: [
        { name: "a", value: "1", inline: true },
        { name: "b", value: "#general", inline: false },
      ],
      image: { url: cached("https://images-ext-1.discordapp.net/external/big.png"), width: 800, height: 400, kind: "image" },
      thumbnail: { url: cached("https://images-ext-1.discordapp.net/external/t.png") },
      video: null,
    });
    expect(rich).not.toHaveProperty("secret_field");
    // Third-party originals are never fetched when Discord's proxy has them.
    for (const original of ["https://example.org/big.png", "https://example.org/t.png", "https://example.org/i.png", "https://i.ytimg.com/vi/x/hq.jpg"]) {
      expect(media.calls.map((c) => c.url)).not.toContain(original);
    }
    // A player link is never fetched: the thumbnail is its poster, the page is an out-link.
    expect(video).toMatchObject({ type: "video", thumbnail: { url: cached("https://images-ext-2.discordapp.net/external/yt.jpg") }, video: { media: null, url: "https://www.youtube.com/watch?v=x" } });
    expect(media.calls.map((c) => c.url)).not.toContain("https://www.youtube.com/embed/x");
    // A GIF as video is cached from the proxy and plays.
    expect(gif).toMatchObject({ type: "gifv", video: { media: { url: cached("https://images-ext-1.discordapp.net/external/tenor.mp4"), kind: "video" }, url: "https://tenor.com/view/x" } });
    expect(m.components).toEqual([]);
    expect(hasSomethingToShow(m)).toBe(true);
  });

  test("an upload that cannot be cached refuses the message", async () => {
    const media = fakeMedia({ fail: { "https://cdn.discordapp.com/attachments/1/2/clip.mp4": "failed" } });
    const r = await toStoredMessage(classic, { names, media: media.fetcher });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain("clip.mp4");
  });

  test("a sticker that cannot be cached refuses the message", async () => {
    const media = fakeMedia({ fail: { "https://cdn.discordapp.com/stickers/777777777777777777.png": "blocked" } });
    expect((await toStoredMessage(classic, { names, media: media.fetcher })).ok).toBe(false);
  });

  test("an embed image that cannot be cached leaves a placeholder", async () => {
    const media = fakeMedia({ fail: { "https://images-ext-1.discordapp.net/external/big.png": "failed" } });
    const r = await toStoredMessage(classic, { names, media: media.fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.message.embeds[0] as StoredEmbed).image).toMatchObject({ url: null, tooLarge: false });
  });

  test("an upload whose served type is off the list becomes a file card", async () => {
    const media = fakeMedia({ fail: { "https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1": "type" } });
    const r = await toStoredMessage(classic, { names, media: media.fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.message.attachments[0]).toMatchObject({ url: null, kind: "file", tooLarge: false });
  });

  test("a file declared over its cap is a placeholder and is not fetched", async () => {
    const big: RawMessage = {
      id: "1",
      content: "",
      attachments: [{ id: "1", filename: "huge.png", url: "https://cdn.discordapp.com/attachments/huge.png", content_type: "image/png", size: 26 * 1024 * 1024 }],
    };
    const media = fakeMedia();
    const r = await toStoredMessage(big, { names, media: media.fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.message.attachments[0]).toMatchObject({ name: "huge.png", url: null, tooLarge: true, kind: "image" });
    expect(media.calls).toEqual([]);
  });

  test("the message budget caps the total: a file past it is a placeholder", async () => {
    const MB = 1024 * 1024;
    const urls = ["https://cdn.discordapp.com/a/1.mp4", "https://cdn.discordapp.com/a/2.mp4", "https://cdn.discordapp.com/a/3.png"];
    const raw: RawMessage = {
      id: "1",
      content: "",
      attachments: [
        { id: "1", filename: "1.mp4", url: urls[0], content_type: "video/mp4", size: 90 * MB },
        { id: "2", filename: "2.mp4", url: urls[1], content_type: "video/mp4", size: 90 * MB },
        { id: "3", filename: "3.png", url: urls[2], content_type: "image/png", size: 1 * MB },
      ],
    };
    const media = fakeMedia({ sizes: { [urls[0]!]: 90 * MB, [urls[1]!]: 90 * MB, [urls[2]!]: 1 * MB } });
    const budget = { remaining: 150 * MB };
    const r = await toStoredMessage(raw, { names, media: media.fetcher, budget });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.message.attachments.map((a) => [a.name, a.tooLarge])).toEqual([
      ["1.mp4", false],
      ["2.mp4", true],
      ["3.png", false],
    ]);
    expect(budget.remaining).toBe(59 * MB);
    expect(media.calls.map((c) => c.url)).toEqual([urls[0]!, urls[2]!]);
    expect(media.calls[1]!.maxBytes).toBe(60 * MB);
  });

  test("a file used twice is fetched and counted once", async () => {
    const url = "https://cdn.discordapp.com/attachments/same.png";
    const raw: RawMessage = {
      id: "1",
      content: "",
      attachments: [
        { id: "1", filename: "a.png", url, content_type: "image/png", size: 100 },
        { id: "2", filename: "b.png", url, content_type: "image/png", size: 100 },
      ],
    };
    const media = fakeMedia();
    const budget = { remaining: 1000 };
    await toStoredMessage(raw, { names, media: media.fetcher, budget });
    expect(media.calls.length).toBe(1);
    expect(budget.remaining).toBe(900);
  });

  test("a forward shows the forwarded message, marked", async () => {
    const raw: RawMessage = {
      id: "1",
      content: "",
      message_reference: { type: 1 },
      message_snapshots: [{ message: { content: `from <@${U1}>`, attachments: [], embeds: [] } }],
    };
    const r = await toStoredMessage(raw, { names, media: fakeMedia().fetcher });
    expect(r.ok && r.message.content).toBe("-# » forwarded\nfrom @cakes");
  });

  test("an empty message has nothing to show", async () => {
    const r = await toStoredMessage({ id: "1", content: "  " }, { names, media: fakeMedia().fetcher });
    expect(r.ok && hasSomethingToShow(r.message)).toBe(false);
  });
});

describe("Components V2 message", () => {
  test("keeps the whole tree, whitelisted, with media rewritten and nothing else", async () => {
    const media = fakeMedia();
    const r = await toStoredMessage(v2, { names, media: media.fetcher });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.message;
    expect(m.flags).toBe(IS_COMPONENTS_V2);
    expect(m.attachments).toEqual([]);
    expect(m.embeds).toEqual([]);
    const [container, buttons, select, channelSelect] = m.components as StoredComponent[];
    expect(container).toEqual({
      type: 17,
      accent: "foam",
      spoiler: false,
      components: [
        { type: 10, content: "## hello @cakes" },
        {
          type: 9,
          components: [{ type: 10, content: "section text" }],
          accessory: {
            type: 11,
            description: "thumb",
            spoiler: false,
            media: { url: cached("https://cdn.discordapp.com/attachments/1/10/thumb.png"), contentType: "image/png", kind: "image", width: 64, height: 64, name: "thumb.png", size: 100, tooLarge: false },
          },
        },
        {
          type: 9,
          components: [{ type: 10, content: "with a button" }],
          accessory: { type: 2, style: 5, label: "open", emoji: { id: null, name: "🔗", animated: false }, url: "https://example.org/x" },
        },
        { type: 14, divider: true, spacing: 2 },
        {
          type: 12,
          items: [
            {
              description: null,
              spoiler: false,
              media: { url: cached("https://images-ext-1.discordapp.net/external/g1.png"), contentType: "image/png", kind: "image", width: 100, height: 100, name: "g1.png", size: 100, tooLarge: false },
            },
            {
              description: "clip",
              spoiler: true,
              media: { url: cached("https://images-ext-1.discordapp.net/external/g2.mp4"), contentType: "video/mp4", kind: "video", width: null, height: null, name: "g2.mp4", size: 100, tooLarge: false },
            },
          ],
        },
        {
          type: 13,
          spoiler: false,
          file: { url: cached("https://cdn.discordapp.com/attachments/1/11/report.pdf"), contentType: "application/pdf", kind: "file", width: null, height: null, name: "report.pdf", size: 100, tooLarge: false },
        },
        { type: 13, spoiler: false, file: { url: null, contentType: "application/zip", kind: "file", width: null, height: null, name: "data.zip", size: 5000, tooLarge: false } },
        { type: 14, divider: false, spacing: 1 },
        { type: 99, unknown: true },
      ],
    });
    expect(buttons).toEqual({
      type: 1,
      components: [
        { type: 2, style: 1, label: "vote", emoji: { id: E1, name: "blob", animated: false }, url: null },
        { type: 2, style: 4, label: "danger", emoji: null, url: null },
      ],
    });
    expect(select).toEqual({
      type: 1,
      components: [
        {
          type: 3,
          placeholder: "pick",
          options: [
            { label: "one", description: "first", emoji: null, default: true },
            { label: "two", description: null, emoji: null, default: false },
          ],
        },
      ],
    });
    expect(channelSelect).toEqual({ type: 1, components: [{ type: 8, placeholder: null, options: [] }] });
    expect(JSON.stringify(m)).not.toContain("custom_id");
    expect(JSON.stringify(m)).not.toContain("attachment://");
    expect(media.calls.map((c) => c.url)).not.toContain("https://cdn.discordapp.com/attachments/1/12/data.zip");
  });

  test("Components V2 media that cannot be cached refuses the message", async () => {
    const media = fakeMedia({ fail: { "https://images-ext-1.discordapp.net/external/g2.mp4": "failed" } });
    expect((await toStoredMessage(v2, { names, media: media.fetcher })).ok).toBe(false);
  });

  test("an attachment reference that matches no upload refuses the message", async () => {
    const raw: RawMessage = { id: "1", flags: IS_COMPONENTS_V2, components: [{ type: 11, media: { url: "attachment://missing.png" } }] };
    expect((await toStoredMessage(raw, { names, media: fakeMedia().fetcher })).ok).toBe(false);
  });

  test("a classic message keeps its rows of buttons but nothing else of the tree", async () => {
    const raw: RawMessage = {
      id: "1",
      content: "vote",
      components: [
        { type: 1, components: [{ type: 2, style: 3, label: "yes", custom_id: "y" }] },
        { type: 17, components: [] },
      ],
    };
    const r = await toStoredMessage(raw, { names, media: fakeMedia().fetcher });
    expect(r.ok && r.message.components).toEqual([{ type: 1, components: [{ type: 2, style: 3, label: "yes", emoji: null, url: null }] }]);
  });
});
