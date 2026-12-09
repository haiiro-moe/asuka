// Server-side render checks of the story player. Written without JSX (`createElement`) so the web
// tsconfig, which excludes *.test.ts, never has to know about bun:test.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ServerWrapped, WrappedLinkResponse } from "../../../../plugins/activity/types/wrapped.ts";
import { PersonalSlideView, STORY_TITLE, STORY_WINDOW_SIZE, ServerSlideView, StoryFrame } from "./slides.tsx";
import { personalSlides, storyLabel } from "./story.ts";

// useReducedMotion reads matchMedia during render; give the server render a quiet one.
(globalThis as { matchMedia?: unknown }).matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});

const res: WrappedLinkResponse = {
  data: {
    year: 2026,
    messages: 1200,
    voiceHours: 40,
    topEmoji: [],
    busiestHour: 21,
    busiestDay: "tuesday",
    soulmateId: null,
    mostRepliedToId: null,
    topChannelId: null,
    xpLevel: 3,
    club: null,
    presidency: {
      terms: 2,
      daysInOffice: 120,
      votes: 40,
      votePercent: 62,
      messagesInOffice: 900,
      perDay: 7.5,
      serverActivityPercent: 12,
      topEmojiInOffice: null,
    },
    titles: Array.from({ length: 9 }, (_, i) => ({ key: `t${i}`, label: `title ${i}`, detail: "1st of 9" })),
    voiceReady: true,
  },
  voiceReady: true,
  preview: false,
  displayName: "cakes",
  soulmateName: null,
  mostRepliedToName: null,
  topChannelName: null,
  topChannelParentName: null,
};
const server: ServerWrapped = {
  year: 2026,
  voiceReady: true,
  messages: 10,
  speakers: 2,
  voiceHours: null,
  topEmoji: [],
  unusedCustomEmoji: 0,
  topChannels: [],
  busiestHour: null,
  busiestWeekday: null,
  bestPair: null,
  bestClub: null,
  president: null,
};


function frame(preview = false): string {
  return renderToStaticMarkup(
    createElement(StoryFrame<string>, {
      label: storyLabel(2026, preview),
      who: "cakes",
      slides: personalSlides(res.data),
      render: (slide: string) => createElement(PersonalSlideView, { slide, res, cardUrl: "/card.png" }),
      cardUrl: "/card.png",
      cardFile: "wrapped-2026.png",
    }),
  );
}

test("the slide sits in a vertical scroll container", () => {
  const html = frame();
  expect(html).toContain("data-slide-scroll");
  expect(html).toMatch(/data-slide-scroll[^>]*overflow-y-auto|overflow-y-auto[^>]*data-slide-scroll/);
  expect(html).toContain("overscroll-contain");
});

test("prev and next are real, labelled, focusable buttons", () => {
  const html = frame();
  expect(html).toMatch(/<button[^>]*aria-label="previous slide"/);
  expect(html).toMatch(/<button[^>]*aria-label="next slide"/);
  expect(html).not.toMatch(/<button[^>]*aria-label="(previous|next) slide"[^>]*tabindex="-1"/);
});

/** Renders one personal slide of `r`. */
function personal(slide: string, r: WrappedLinkResponse = res): string {
  return renderToStaticMarkup(createElement(PersonalSlideView, { slide, res: r, cardUrl: "/card.png" }));
}

/** Renders one server slide of `d`. */
function serverSlide(slide: string, d: ServerWrapped): string {
  return renderToStaticMarkup(createElement(ServerSlideView, { slide, data: d, preview: false, cardUrl: "/card.png" }));
}

test("nine titles fill two titles slides (seven, then two), every title with its detail, the count on the first only", () => {
  expect(personalSlides(res.data).filter((s) => s.startsWith("titles"))).toEqual(["titles", "titles-2"]);
  const first = personal("titles");
  const second = personal("titles-2");
  expect(first.match(/★/g)?.length).toBe(7);
  expect(second.match(/★/g)?.length).toBe(2);
  for (let i = 0; i < 9; i++) expect(i < 7 ? first : second).toContain(`★ title ${i}`);
  expect((first + second).match(/1st of 9/g)?.length).toBe(9);
  expect(first).not.toContain("more</p>");
  expect(first).toContain(">9<");
  expect(first).toContain("You took 9 titles this year.");
  expect(second).not.toContain("You took");
  expect(second).toContain("titles 8 to 9 of 9");
  expect(first).toContain('<p class="cmd">titles</p>');
  expect(second).toContain('<p class="cmd">titles</p>');
});

test("the hour chart draws all 24 hours from the counts, the busiest in gold", () => {
  const hourly = Array.from({ length: 24 }, (_, i) => (i === 21 ? 50 : i + 1));
  const html = personal("hour", { ...res, data: { ...res.data, hourlyMessages: hourly } as WrappedLinkResponse["data"] });
  expect(html.match(/<i /g)?.length).toBe(24);
  expect(html.match(/class="now"/g)?.length).toBe(1);
  expect(html).toContain('aria-label="messages by hour of the day, utc; busiest 21:00"');
  expect(html).not.toContain("bg-highlight-med");
  expect(html).not.toContain("height:0%");
});

test("without counts the hour chart still draws 24 dim stand-ins and the busiest", () => {
  const html = personal("hour");
  expect(html.match(/<i /g)?.length).toBe(24);
  expect(html).toContain("bg-highlight-med");
  expect(html).not.toContain("height:0%");
});

test("the server emoji slide ranks five and leads with the top emoji, big", () => {
  const topEmoji = Array.from({ length: 6 }, (_, i) => ({ emoji: `custom:${i + 1}`, name: `e${i}`, count: 60 - i }));
  const html = serverSlide("emoji", { ...server, topEmoji, totalEmojiUses: 12345 });
  expect(html.match(/class="row"/g)?.length).toBe(5);
  expect(html).not.toContain(":e5:");
  expect(html).toContain('aria-label=":e0:"');
  expect(html).toContain("12,345 times");
});

test("the server story has no president slide, even for an old snapshot that carries one", () => {
  const old: ServerWrapped = {
    ...server,
    president: { name: "d", terms: 1, daysInOffice: 9, serverActivityPercent: 1, elections: 1, candidates: 2 },
  };
  expect(serverSlide("president", old)).toBe("");
});

test("the days slide prints dates in the house style", () => {
  const html = serverSlide("days", {
    ...server,
    busiestDay: { date: "2026-03-07", messages: 4210 },
    quietestDay: { date: "2026-08-14", messages: 12 },
    mostTalkersDay: { date: "2026-03-09", talkers: 48 },
    longestRun: { days: 214, from: "2026-01-01", to: "2026-08-02" },
  });
  expect(html).toContain("7 Mar 2026");
  expect(html).toContain("14 Aug 2026");
  expect(html).toContain("48 members wrote");
  expect(html).toContain("1 Jan to 2 Aug 2026");
  expect(html).not.toContain("2026-03-07");
});

test("the records slide names the first writer and leaves the longest call out while voice is not ready", () => {
  const d: ServerWrapped = {
    ...server,
    voiceReady: false,
    firstMessage: { name: "sol", at: Date.UTC(2026, 0, 1, 0, 3) / 1000 },
    longestCall: { minutes: 185, names: ["mika", "rin"] },
    emojiOfTheYear: { emoji: "custom:9", name: "blob", firstHalf: 12, secondHalf: 80 },
    risingChannel: { name: "art", parentName: null, fromShare: 0.04, toShare: 0.11 },
  };
  const html = serverSlide("records", d);
  expect(html).toContain("sol opened the year on 1 Jan 2026 at 00:03 UTC.");
  expect(html).toContain(":blob:");
  expect(html).toContain("#art");
  expect(html).toContain("4% to 11% of messages");
  expect(html).not.toContain("longest call");
  expect(serverSlide("records", { ...d, voiceReady: true })).toContain("3h 05m");
});

test("the message slide gives the reaction count, author, channel and date", () => {
  const html = serverSlide("message", {
    ...server,
    mostReactedMessage: {
      message: { id: "1", content: "hi", flags: 0, attachments: [], embeds: [], stickers: [], components: [] },
      authorName: "mika",
      authorAvatar: null,
      channelName: "general",
      reactions: 31,
      at: Date.UTC(2026, 4, 2) / 1000,
    },
  });
  expect(html).toContain(">31<");
  expect(html).toContain("mika wrote it in #general on 2 May 2026, and 31 members reacted.");
});

test("no slide text uses an exclamation mark", () => {
  const all = ["intro", "messages", "hour", "president", "titles", "titles-2", "outro"].map((s) => personal(s)).join("");
  expect(all).not.toContain("!");
});

test("a preview's intro carries the preview line in subtle text, a real link's does not", () => {
  const intro = (preview: boolean) =>
    renderToStaticMarkup(createElement(PersonalSlideView, { slide: "intro", res: { ...res, preview }, cardUrl: "/card.png" }));
  expect(intro(true)).toMatch(/<p class="[^"]*text-subtle[^"]*">A preview for the admin, not sent to anyone\.<\/p>/);
  expect(intro(true)).not.toMatch(/class="[^"]*c1[^"]*">A preview/);
  expect(intro(false)).not.toContain("A preview for the admin");
});

test("a preview's server intro carries the preview line", () => {
  const html = renderToStaticMarkup(
    createElement(ServerSlideView, { slide: "intro", data: server, preview: true, cardUrl: "/card.png" }),
  );
  expect(html).toContain("A preview for the admin, not sent to anyone.");
});

test("the window label of a preview says so", () => {
  const html = frame(true);
  expect(html).toContain("fish: ~/wrapped/2026 (preview)");
  expect(frame(false)).not.toContain("(preview)");
});

test("the story page has one visually hidden, generic h1", () => {
  const html = frame();
  expect(html.match(/<h1/g)?.length).toBe(1);
  expect(html).toContain(`<h1 class="sr-only">${STORY_TITLE}</h1>`);
  expect(STORY_TITLE).not.toContain("cakes");
});

test("the 9:19.5 shape applies only on wide screens at least 800px tall", () => {
  const classes = STORY_WINDOW_SIZE.split(" ");
  const shaped = classes.filter((c) => c.includes("aspect-"));
  expect(shaped).toEqual(["desk:[@media(min-height:800px)]:aspect-[9/19.5]"]);
  expect(classes).toContain("desk:[@media(max-height:799.98px)]:w-[min(420px,100%)]");
  expect(classes).toContain("desk:[@media(max-height:799.98px)]:h-[calc(100dvh-48px)]");
  expect(classes).not.toContain("desk:w-auto");
});

test("the pair slide names the pair and no longer claims they opted in", () => {
  const withPair: ServerWrapped = {
    ...server,
    bestPair: { aId: "1", aName: "mika", bId: "2", bName: "rin", replies: 5, voiceHours: 2 },
  };
  const html = renderToStaticMarkup(createElement(ServerSlideView, { slide: "pair", data: withPair, preview: false, cardUrl: "/card.png" }));
  expect(html).toContain("mika");
  expect(html).toContain("rin");
  expect(html).not.toContain("opted in");
  expect(html).not.toContain("named here");
});
