// Server-side render checks of MessageView: every block type from fixtures, disabled controls,
// placeholders, and the rule that every rendered src is one of our own paths. Written without JSX
// (`createElement`), like slides.test.ts, so the web tsconfig never has to know about bun:test.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MostReactedMessage, StoredMessage } from "../../../../plugins/activity/types/wrapped.ts";
import type { StoredComponent, StoredEmbed, StoredMediaItem } from "../../../../plugins/activity/types/stored-message.ts";
import { Component, MessageView, formatBytes, formatDate, linkText, safeHref, safeSrc } from "./MessageView.tsx";

// useReducedMotion reads matchMedia during render; give the server render a quiet one.
(globalThis as { matchMedia?: unknown }).matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});

const id = (n: number) => n.toString(16).padStart(64, "0");
const media = (n: number) => `/api/wrapped-media/${id(n)}`;
const EVIL = "https://evil.example/x.png";

const item = (n: number | null, extra: Partial<StoredMediaItem> = {}): StoredMediaItem => ({
  url: n === null ? null : media(n),
  contentType: "image/png",
  kind: "image",
  width: 100,
  height: 80,
  name: `file${n ?? "x"}.png`,
  size: 2048,
  tooLarge: false,
  ...extra,
});

const att = (n: number | null, extra: Partial<StoredMessage["attachments"][number]> = {}): StoredMessage["attachments"][number] => ({
  name: `att${n ?? "x"}.png`,
  url: n === null ? null : media(n),
  contentType: "image/png",
  kind: "image",
  size: 2048,
  width: 640,
  height: 480,
  description: null,
  tooLarge: false,
  ...extra,
});

const embed = (extra: Partial<StoredEmbed>): StoredEmbed => ({
  type: "rich",
  accent: null,
  title: null,
  description: null,
  url: null,
  timestamp: null,
  author: null,
  footer: null,
  provider: null,
  fields: [],
  image: null,
  thumbnail: null,
  video: null,
  ...extra,
});

function wrap(message: Partial<StoredMessage>, extra: Partial<MostReactedMessage> = {}): MostReactedMessage {
  return {
    message: { id: "1", content: "", flags: 0, attachments: [], embeds: [], stickers: [], components: [], ...message },
    authorName: "cakes",
    authorAvatar: media(99),
    channelName: "general",
    reactions: 42,
    at: Date.parse("2026-03-07T12:00:00Z") / 1000,
    ...extra,
  };
}

const render = (value: MostReactedMessage) => renderToStaticMarkup(createElement(MessageView, { value }));
const renderComponent = (c: StoredComponent) => renderToStaticMarkup(createElement(Component, { c }));

/** Every `src` and `poster` in some markup. */
const srcs = (html: string) => [...html.matchAll(/\s(?:src|poster)="([^"]*)"/g)].map((m) => m[1]!);
const OURS = /^\/api\/(wrapped-media\/[0-9a-f]{64}|emoji\/\d{1,25}\.png)$/;

const classic = wrap({
  content: "**hello** @cakes <:blob:555555555555555555>",
  attachments: [
    att(1, { description: "a cat" }),
    att(2, { name: "clip.mp4", kind: "video", contentType: "video/mp4" }),
    att(3, { name: "voice.ogg", kind: "audio", contentType: "audio/ogg" }),
    att(4, { name: "report.pdf", kind: "file", contentType: "application/pdf", size: 3 * 1024 * 1024 }),
    att(null, { name: "huge.mov", kind: "video", contentType: "video/quicktime", size: 200 * 1024 * 1024, tooLarge: true }),
    att(null, { name: "notes.zip", kind: "file", contentType: "application/zip", size: 999 }),
    att(5, { name: "SPOILER_secret.png" }),
  ],
  stickers: [
    { name: "wave", url: media(6) },
    { name: "dance", url: null },
  ],
  embeds: [
    embed({
      accent: "love",
      title: "release",
      url: "https://example.org/post",
      description: "a *description*",
      timestamp: "2026-03-07T12:00:00.000Z",
      author: { name: "site", url: "https://example.org", icon: item(7) },
      footer: { text: "footer text", icon: item(8) },
      provider: { name: "example", url: "https://example.org" },
      fields: [
        { name: "inline one", value: "1", inline: true },
        { name: "wide", value: "2", inline: false },
      ],
      image: item(9),
      thumbnail: item(10),
    }),
    embed({ type: "video", title: "a video", url: "https://www.youtube.com/watch?v=x", thumbnail: item(11), video: { media: null, url: "https://www.youtube.com/watch?v=x" } }),
    embed({ type: "gifv", thumbnail: item(12), video: { media: item(13, { kind: "video", contentType: "video/mp4" }), url: "https://tenor.com/view/x" } }),
    embed({ type: "image", thumbnail: item(14) }),
  ],
  components: [{ type: 1, components: [{ type: 2, style: 3, label: "yes", emoji: null, url: null }] }],
});

const v2 = wrap({
  flags: 1 << 15,
  components: [
    {
      type: 17,
      accent: "foam",
      spoiler: false,
      components: [
        { type: 10, content: "## a heading" },
        { type: 9, components: [{ type: 10, content: "section text" }], accessory: { type: 11, media: item(20), description: "thumb", spoiler: false } },
        { type: 9, components: [{ type: 10, content: "with a button" }], accessory: { type: 2, style: 5, label: "open", emoji: { id: null, name: "🔗", animated: false }, url: "https://example.org/x" } },
        { type: 14, divider: true, spacing: 2 },
        { type: 12, items: [{ media: item(21), description: "one", spoiler: false }, { media: item(22, { kind: "video", contentType: "video/mp4" }), description: "two", spoiler: true }] },
        { type: 13, spoiler: false, file: item(23, { name: "report.pdf", kind: "file", contentType: "application/pdf" }) },
        { type: 13, spoiler: false, file: item(null, { name: "data.zip", kind: "file", contentType: "application/zip" }) },
        { type: 14, divider: false, spacing: 1 },
        { type: 99, unknown: true },
      ],
    },
    { type: 1, components: [{ type: 2, style: 1, label: "vote", emoji: { id: "555555555555555555", name: "blob", animated: false }, url: null }, { type: 2, style: 4, label: "danger", emoji: null, url: null }] },
    { type: 1, components: [{ type: 3, placeholder: "pick", options: [{ label: "one", description: null, emoji: null, default: true }] }] },
    { type: 1, components: [{ type: 8, placeholder: null, options: [] }] },
    { type: 17, accent: null, spoiler: true, components: [{ type: 10, content: "hidden box" }] },
  ],
});

describe("helpers", () => {
  test("safeSrc allows only our media and emoji paths", () => {
    expect(safeSrc(media(1))).toBe(media(1));
    expect(safeSrc("/api/emoji/123.png")).toBe("/api/emoji/123.png");
    for (const bad of [EVIL, "//evil.example/x", "/api/wrapped-media/../../etc", `/api/wrapped-media/${id(0xabcdef).toUpperCase()}`, "javascript:alert(1)", "data:image/png;base64,AAAA", null, 4]) {
      expect(safeSrc(bad)).toBeNull();
    }
  });
  test("safeHref allows http(s) only", () => {
    expect(safeHref("https://example.org/a")).toBe("https://example.org/a");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("/relative")).toBeNull();
  });
  test("formatting", () => {
    expect(formatBytes(12)).toBe("12 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(340 * 1024)).toBe("340 KB");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3 MB");
    expect(formatBytes(null)).toBe("size unknown");
    expect(formatDate(Date.parse("2026-09-04T23:00:00Z"))).toBe("4 Sep 2026");
    expect(linkText("https://www.example.org/a/")).toBe("example.org/a");
    expect(linkText(`https://example.org/${"x".repeat(80)}`).length).toBe(48);
  });
});

describe("classic message", () => {
  const html = render(classic);

  test("author line, channel, date and reaction count", () => {
    expect(html).toContain('class="mv"');
    expect(html).toContain("cakes");
    expect(html).toContain("#general · 7 Mar 2026");
    expect(html).toContain("42 members reacted");
    expect(html).toContain(`src="${media(99)}"`);
  });

  test("text goes through DiscordMarkdown", () => {
    expect(html).toContain("<strong>hello</strong>");
  });

  test("attachments: image, video, audio, file card, placeholders, spoiler", () => {
    expect(html).toContain(`<img class="mv-img mv-full" src="${media(1)}" alt="a cat"`);
    expect(html).toMatch(new RegExp(`<video class="mv-video mv-full" src="${media(2)}" width="640" height="480" controls="" preload="metadata"`));
    expect(html).toMatch(new RegExp(`<audio src="${media(3)}" controls="" preload="metadata"`));
    expect(html).toContain("report.pdf");
    expect(html).toContain(`href="${media(4)}"`);
    expect(html).toContain("huge.mov");
    expect(html).toContain("too large to keep, 200.0 MB");
    expect(html).toContain("notes.zip");
    expect(html).not.toContain(media(5));
    expect(html).toContain("spoiler, press to reveal");
  });

  test("stickers: an image, and a placeholder with the name", () => {
    expect(html).toContain(`src="${media(6)}" alt="sticker: wave"`);
    expect(html).toContain('aria-label="sticker: dance"');
  });

  test("embeds: bar, author, title link, description, fields, image, thumbnail, footer, time stamp", () => {
    expect(html).toContain("mv-bar mv-tone-love");
    expect(html).toContain(`src="${media(7)}"`);
    expect(html).toContain('href="https://example.org/post"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain("<em>description</em>");
    expect(html).toContain("inline one");
    expect(html).toContain('class="mv-field mv-field-wide"');
    expect(html).toContain(`src="${media(9)}"`);
    expect(html).toContain(`src="${media(10)}"`);
    expect(html).toContain("footer text · 7 Mar 2026");
  });

  test("a video embed shows its cached poster and a text out-link", () => {
    expect(html).toContain(`src="${media(11)}"`);
    expect(html).toContain("» youtube.com/watch?v=x");
  });

  test("a GIF plays as a muted loop; a bare image link is the image", () => {
    expect(html).toMatch(new RegExp(`<video class="mv-video mv-full" src="${media(13)}" width="100" height="80" autoplay="" loop="" muted=""`, "i"));
    expect(html).toContain(`src="${media(14)}"`);
  });

  test("a classic row of buttons is drawn disabled", () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span>yes<\/span><\/button>/);
  });
});

describe("Components V2 message", () => {
  const html = render(v2);

  test("container with its accent bar, text, sections, separator, gallery, files", () => {
    expect(html).toContain("mv-bar mv-tone-foam");
    expect(html).toContain("a heading");
    expect(html).toContain("section text");
    expect(html).toContain(`<img class="mv-img mv-thumb" src="${media(20)}" alt="thumb"`);
    expect(html).toContain('<hr class="mv-sep mv-sep-big"/>');
    expect(html).toContain('class="mv-gap"');
    expect(html).toContain("mv-gallery mv-gallery-2");
    expect(html).toContain(`<img class="mv-img mv-tile" src="${media(21)}" alt="one"`);
    expect(html).not.toContain(media(22));
    expect(html).toContain(`href="${media(23)}"`);
    expect(html).toContain("data.zip");
  });

  test("buttons and selects are disabled; a link button's target is only a title", () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons.length).toBe(5);
    for (const b of buttons) expect(b).toContain('disabled=""');
    expect(html).toContain('title="https://example.org/x"');
    expect(html).not.toContain('href="https://example.org/x"');
    expect(html).toContain("one");
    expect(html).toContain("select a channel…");
  });

  test("an unknown component type is a labelled placeholder", () => {
    expect(html).toContain("a part this page cannot draw (component type 99)");
  });

  test("a spoiler container is covered", () => {
    expect(html).not.toContain("hidden box");
  });

  test("a Components V2 message shows its tree, not its attachments or content", () => {
    const withExtras = render(wrap({ ...v2.message, attachments: [att(30)], embeds: [embed({ title: "should not show" })] }));
    expect(withExtras).not.toContain(media(30));
    expect(withExtras).not.toContain("should not show");
  });
});

describe("self-hosted only", () => {
  test("every rendered src is one of our paths", () => {
    for (const html of [render(classic), render(v2)]) {
      const all = srcs(html);
      expect(all.length).toBeGreaterThan(2);
      for (const s of all) expect(s).toMatch(OURS);
    }
  });

  test("a foreign URL anywhere is refused and drawn as a placeholder", () => {
    const hostile = wrap(
      {
        content: "x",
        attachments: [att(null, { url: EVIL, name: "evil.png" })],
        stickers: [{ name: "evil", url: EVIL }],
        embeds: [embed({ title: "t", url: "javascript:alert(1)", image: item(null, { url: EVIL }), thumbnail: item(null, { url: EVIL }), author: { name: "a", url: null, icon: item(null, { url: EVIL }) } })],
        components: [{ type: 1, components: [{ type: 2, style: 5, label: "go", emoji: null, url: "javascript:alert(1)" }] }],
      },
      { authorAvatar: EVIL },
    );
    const html = render(hostile);
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("javascript:");
    for (const s of srcs(html)) expect(s).toMatch(OURS);
    expect(html).toContain("evil.png");
  });

  test("a component whose media is foreign renders no src", () => {
    const html = renderComponent({ type: 12, items: [{ media: item(null, { url: EVIL }), description: null, spoiler: false }] });
    expect(srcs(html)).toEqual([]);
  });
});

describe("robustness", () => {
  test("an empty or malformed value renders without throwing", () => {
    expect(render({ message: undefined } as unknown as MostReactedMessage)).toBe("");
    const odd = wrap({ components: [{ type: 17 } as unknown as StoredComponent, null as unknown as StoredComponent], embeds: [null as unknown as StoredEmbed] }, { authorName: null, channelName: null, at: 0 });
    const html = render({ ...odd, message: { ...odd.message, flags: 1 << 15 } });
    expect(html).toContain("someone");
    expect(html).toContain("#unknown");
  });

  test("one reaction is singular", () => {
    expect(render(wrap({ content: "x" }, { reactions: 1 }))).toContain("1 member reacted");
  });
});

describe("MessageView media sizing", () => {
  test("media are limited by the slide's measured room, not a fixed height, and never cropped", async () => {
    const css = await Bun.file(new URL("./message-view.css", import.meta.url)).text();
    expect(css).not.toContain("max-height: 320px");
    for (const cls of ["mv-full", "mv-tile", "mv-sticker"]) {
      const rule = css.match(new RegExp(`\\.${cls} \\{[^}]*\\}`))?.[0] ?? "";
      expect(rule).toContain("max-height: var(--mv-media-max, none)");
      expect(rule).toContain("object-fit: contain");
    }
  });

  test("a video carries its stored pixel size, so its shape is known before it loads", () => {
    const html = render(classic);
    expect(html).toMatch(/<video class="mv-video mv-full"[^>]* width="640" height="480"/);
  });
});
