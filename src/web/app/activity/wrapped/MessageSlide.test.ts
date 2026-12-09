// Checks of the message slide's fit rules (planMessageFit, mediaLimitFor, frameRoom), its dithered cut
// edge, and the server render of the slide body and the overlay. Written without JSX (`createElement`),
// like slides.test.ts, so the web tsconfig never has to know about bun:test.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MostReactedMessage } from "../../../../plugins/activity/types/wrapped.ts";
import {
  COMFORT_MEDIA,
  EDGE_DENSITY,
  MIN_MEDIA,
  MessageOverlay,
  MessageSlide,
  PROBE_HIGH,
  PROBE_LOW,
  ditherEdgeMask,
  frameRoom,
  mediaLimitFor,
  planMessageFit,
  type FitMeasure,
} from "./MessageSlide.tsx";

// useReducedMotion reads matchMedia during render; give the server render a quiet one.
(globalThis as { matchMedia?: unknown }).matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});

/**
 * A measurement where the frame is `base` px without media and holds `stacked` media items that are
 * `natural` px tall unscaled (the probes cut them to the probe height).
 */
function measure(room: number, base: number, stacked: number, natural: number): FitMeasure {
  const at = (limit: number) => base + stacked * Math.min(natural, limit);
  return { room, gap: 16, header: 86, footer: 40, compactHeader: 20, button: 24, natural: at(Infinity), atLow: at(PROBE_LOW), atHigh: at(PROBE_HIGH) };
}

describe("mediaLimitFor", () => {
  test("solves the line through the two probes", () => {
    // one stacked item: the frame is 100 + limit
    expect(mediaLimitFor(400, 100 + PROBE_LOW, 100 + PROBE_HIGH)).toBe(300);
    // two stacked items: each gets half the spare room
    expect(mediaLimitFor(500, 100 + 2 * PROBE_LOW, 100 + 2 * PROBE_HIGH)).toBe(200);
  });
  test("is null when nothing scales", () => {
    expect(mediaLimitFor(400, 300, 300)).toBeNull();
    expect(mediaLimitFor(400, 300, 310)).toBeNull();
  });
});

describe("planMessageFit", () => {
  test("a message that fits keeps the full header and no limit", () => {
    expect(planMessageFit(measure(500, 120, 0, 0))).toEqual({ mode: "full", mediaMax: null, frameMax: null });
    expect(planMessageFit(measure(500, 100, 1, 200))).toEqual({ mode: "full", mediaMax: null, frameMax: null });
  });

  test("a tall gif on a short slide scales and folds the header", () => {
    // 390x664-like: room 466, a 740px gif under a short text
    const m = measure(466, 135, 1, 740);
    const plan = planMessageFit(m);
    expect(plan.mode).toBe("compact");
    expect(plan.frameMax).toBeNull();
    expect(plan.mediaMax).toBe(466 - 20 - 16 - 135);
    expect(135 + plan.mediaMax!).toBeLessThanOrEqual(frameRoom(m, "compact"));
  });

  test("on a tall slide the gif scales under the full header when it keeps most of its height", () => {
    const m = measure(702, 135, 1, 740);
    const plan = planMessageFit(m);
    expect(plan.mode).toBe("full");
    expect(plan.mediaMax).toBe(702 - 86 - 40 - 32 - 135);
    expect(plan.mediaMax!).toBeGreaterThanOrEqual(COMFORT_MEDIA);
  });

  test("the full header is dropped when keeping it would cost the media more than a third", () => {
    // full leaves 210 (>= COMFORT_MEDIA), compact 320: 210 < 2/3 of 320
    const m = measure(135 + 210 + 86 + 40 + 32, 135, 1, 900);
    expect(planMessageFit(m).mode).toBe("compact");
  });

  test("a text-only message that fits only without the full header is compact", () => {
    const m = measure(466, 400, 0, 0);
    expect(planMessageFit(m)).toEqual({ mode: "compact", mediaMax: null, frameMax: null });
  });

  test("long text with three images is clipped, media no smaller than the minimum", () => {
    const m = measure(466, 380, 3, 300);
    const plan = planMessageFit(m);
    expect(plan.mode).toBe("clip");
    expect(plan.mediaMax).toBe(MIN_MEDIA);
    expect(plan.frameMax).toBe(466 - 20 - 24 - 32);
    expect(plan.frameMax).toBe(frameRoom(m, "clip"));
  });

  test("a big layout without scalable media is clipped with no limit", () => {
    const plan = planMessageFit(measure(466, 600, 0, 0));
    expect(plan).toEqual({ mode: "clip", mediaMax: null, frameMax: 466 - 20 - 24 - 32 });
  });

  test("forceClip clips a message the measurements said would fit", () => {
    expect(planMessageFit(measure(500, 120, 0, 0), true).mode).toBe("clip");
  });

  test("a room too small for anything clips to zero, never negative", () => {
    const plan = planMessageFit(measure(30, 300, 0, 0));
    expect(plan.mode).toBe("clip");
    expect(plan.frameMax).toBe(0);
  });
});

describe("ditherEdgeMask", () => {
  test("is a self-contained svg data uri with denser rows downwards", () => {
    const mask = ditherEdgeMask();
    expect(mask.startsWith('url("data:image/svg+xml,')).toBe(true);
    expect(mask).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    const svg = decodeURIComponent(mask.slice('url("data:image/svg+xml,'.length, -2));
    const rows = [0, 0, 0, 0];
    for (const m of svg.matchAll(/y='(\d+)'/g)) rows[Math.floor(Number(m[1]) / 8)]!++;
    expect(rows).toEqual([...EDGE_DENSITY]);
    expect(svg).not.toMatch(/gradient|blur|opacity/i);
  });
});

const id = (n: number) => n.toString(16).padStart(64, "0");
const value: MostReactedMessage = {
  message: { id: "1", content: "hello", flags: 0, attachments: [], embeds: [], stickers: [], components: [] },
  authorName: "mika",
  authorAvatar: `/api/wrapped-media/${id(99)}`,
  channelName: "general",
  reactions: 31,
  at: Date.parse("2026-05-02T12:00:00Z") / 1000,
};

describe("MessageSlide render", () => {
  const html = renderToStaticMarkup(
    createElement(MessageSlide, {
      value,
      header: createElement("p", null, "31 reactions"),
      footer: createElement("p", { className: "nar" }, "mika wrote it"),
      compactCount: "31 reactions",
      compactRest: "mika in #general · 2 May 2026",
    }),
  );
  test("draws the header, compact line, frame, edge, button and footer", () => {
    expect(html).toContain('class="ms"');
    expect(html).toContain("» 31 reactions</span> · mika in #general · 2 May 2026");
    expect(html).toContain('class="ms-frame"');
    expect(html).toContain('class="ms-edge"');
    expect(html).toContain("view whole message");
    expect(html).toContain("mika wrote it");
    expect(html).toContain('aria-haspopup="dialog"');
  });
  test("starts without a data-fit (full by CSS) and without the overlay", () => {
    expect(html).not.toContain("data-fit");
    expect(html).not.toContain("modal-root");
  });
});

describe("MessageOverlay render", () => {
  const html = renderToStaticMarkup(createElement(MessageOverlay, { value, onClose() {} }));
  test("is a labelled modal dialog over the veil that the story leaves alone", () => {
    expect(html).toContain('class="modal-root ms-overlay"');
    expect(html).toContain('data-no-tap=""');
    expect(html).toContain('data-story-hold=""');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="the whole message"');
    expect(html).toContain('class="veil"');
    expect(html).toMatch(/<button[^>]*>close<\/button>/);
  });
  test("shows the message itself", () => {
    expect(html).toContain('class="mv"');
    expect(html).toContain("hello");
  });
});
