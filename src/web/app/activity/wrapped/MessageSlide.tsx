/**
 * The server story's `message` slide body: the year's most reacted message fitted to the room the slide
 * actually has, because story slides never scroll (a scrolling slide fights the vertical swipe).
 *
 * The body is a column: a header (the big reaction readout), the message frame ({@link MessageView}) and
 * a narrator line. It is laid out in three steps, all measured in the browser and decided by
 * {@link planMessageFit}:
 *
 * 1. **full**: the message fits as it is, or with its media scaled down to no less than
 *    {@link COMFORT_MEDIA} px and no less than {@link FULL_SHARE} of what the compact header would
 *    leave them; nothing changes but the media limit.
 * 2. **compact**: the readout and the narrator line fold into one line
 *    (`» 31 reactions · mika in #general · 2 May 2026`) and the media are scaled to the room left.
 *    Media are always shown whole (`object-fit: contain`), never cropped.
 * 3. **clip**: it still does not fit (long text, several files, a big Components V2 layout). The frame is
 *    cut at the bottom of the room with a dithered edge ({@link ditherEdgeMask}) and a
 *    `view whole message` button opens {@link MessageOverlay}, the message at full size in a haiiro window
 *    over the dither veil.
 *
 * The media limit is the CSS custom property `--mv-media-max` on the frame (read by `message-view.css`).
 * The layout mode is the `data-fit` attribute on the body (`full`, `compact` or `clip`); both are written
 * straight to the DOM in a layout effect, so the slide never paints a wrong state first.
 *
 * @module
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { MostReactedMessage } from "../../../../plugins/activity/types/wrapped.ts";
import { InkButton } from "../../ui/index.ts";
import { MessageView } from "./MessageView.tsx";

/** The smaller media limit the frame is measured at, in px. */
export const PROBE_LOW = 96;
/** The larger media limit the frame is measured at, in px. */
export const PROBE_HIGH = 192;
/** Media are never scaled below this many px tall; a message that would need less is clipped instead. */
export const MIN_MEDIA = 96;
/** The full header is kept only when the media can stay at least this many px tall... */
export const COMFORT_MEDIA = 200;
/** ...and at least this share of the height they would get under the compact header. */
export const FULL_SHARE = 2 / 3;

/** What {@link planMessageFit} needs, measured in CSS px. */
export interface FitMeasure {
  /** The height of the slide body (the room for header, frame and footer). */
  room: number;
  /** The gap between the parts of the body. */
  gap: number;
  /** The full header (the big readout). */
  header: number;
  /** The narrator line. */
  footer: number;
  /** The one compact header line. */
  compactHeader: number;
  /** The `view whole message` button row. */
  button: number;
  /** The message frame's height with no media limit. */
  natural: number;
  /** The frame's height with the media limited to {@link PROBE_LOW}. */
  atLow: number;
  /** The frame's height with the media limited to {@link PROBE_HIGH}. */
  atHigh: number;
}

/** The layout {@link planMessageFit} picks. */
export interface FitPlan {
  /** `full` header and footer, one `compact` header line, or compact and `clip`ped. */
  mode: "full" | "compact" | "clip";
  /** The media limit in px for `--mv-media-max`, or null for none. */
  mediaMax: number | null;
  /** The frame's height in px when clipped, else null. */
  frameMax: number | null;
}

/**
 * The media limit at which the frame is `avail` px tall, from two measurements: the frame grows by
 * about `slope` px per px of limit (one px per media item stacked in a column, less when an item is
 * smaller than the limit), so the limit is found on that line.
 *
 * @param avail - The height the frame may take.
 * @param atLow - The frame's height at {@link PROBE_LOW}.
 * @param atHigh - The frame's height at {@link PROBE_HIGH}.
 * @returns The limit in px (it may be below {@link MIN_MEDIA}), or null when no media scale with the
 *   limit (a text-only message or media smaller than {@link PROBE_LOW}).
 */
export function mediaLimitFor(avail: number, atLow: number, atHigh: number): number | null {
  const slope = (atHigh - atLow) / (PROBE_HIGH - PROBE_LOW);
  if (!(slope >= 0.25)) return null;
  return Math.floor(PROBE_LOW + (avail - atLow) / slope);
}

/**
 * Decide how the message slide is laid out (see the module comment): the full header when the message
 * fits, with its media scaled no lower than {@link COMFORT_MEDIA} and {@link FULL_SHARE} of the compact
 * limit; else the compact header, with the
 * media scaled to the room; else compact and clipped, the media scaled to the clipped room but never
 * below {@link MIN_MEDIA}.
 *
 * @param m - The measurements.
 * @param forceClip - Clip whatever the measurements say (used when the frame still overflows once the
 *   plan is applied, because the media did not scale as linearly as measured).
 * @returns The plan.
 */
export function planMessageFit(m: FitMeasure, forceClip = false): FitPlan {
  const fullRoom = m.room - m.header - m.footer - 2 * m.gap;
  const compactRoom = m.room - m.compactHeader - m.gap;
  if (!forceClip) {
    if (m.natural <= fullRoom) return { mode: "full", mediaMax: null, frameMax: null };
    const fullLimit = mediaLimitFor(fullRoom, m.atLow, m.atHigh);
    const compactLimit = mediaLimitFor(compactRoom, m.atLow, m.atHigh);
    const keepsMost = compactLimit === null || m.natural <= compactRoom || (fullLimit ?? 0) >= FULL_SHARE * compactLimit;
    if (fullLimit !== null && fullLimit >= COMFORT_MEDIA && keepsMost) return { mode: "full", mediaMax: fullLimit, frameMax: null };
    if (m.natural <= compactRoom) return { mode: "compact", mediaMax: null, frameMax: null };
    if (compactLimit !== null && compactLimit >= MIN_MEDIA) return { mode: "compact", mediaMax: compactLimit, frameMax: null };
  }
  const clipRoom = Math.max(0, compactRoom - m.button - m.gap);
  const clipLimit = mediaLimitFor(clipRoom, m.atLow, m.atHigh);
  return {
    mode: "clip",
    mediaMax: clipLimit === null ? null : Math.max(MIN_MEDIA, Math.min(clipLimit, clipRoom)),
    frameMax: clipRoom,
  };
}

/**
 * The room the frame has under a plan, to check the plan once it is applied.
 *
 * @param m - The measurements.
 * @param mode - The plan's mode.
 * @returns The frame's room in px.
 */
export function frameRoom(m: FitMeasure, mode: FitPlan["mode"]): number {
  if (mode === "full") return m.room - m.header - m.footer - 2 * m.gap;
  if (mode === "compact") return m.room - m.compactHeader - m.gap;
  return Math.max(0, m.room - m.compactHeader - m.button - 2 * m.gap);
}

/** The 4x4 Bayer matrix (thresholds 0-15). */
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** How many of the 16 Bayer cells are solid in each band row, top (sparse) to bottom (solid). */
export const EDGE_DENSITY = [3, 7, 11, 16] as const;

/**
 * The dithered cut edge as an SVG for `mask-image`: one 8px-wide column of four 8px rows, each a 4x4
 * Bayer pattern of 2px pixels, sparse at the top and solid at the bottom. Used as the mask of a band in
 * the slide's surface colour laid over the frame's bottom edge, so the cut reads as the message
 * dissolving into the slide in hard pixels (no gradient, no blur). Self-contained, no request.
 *
 * @returns A `url("data:image/svg+xml,...")` value.
 */
export function ditherEdgeMask(): string {
  const rects: string[] = [];
  EDGE_DENSITY.forEach((density, row) => {
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        if (BAYER[y]![x]! < density) rects.push(`<rect x='${x * 2}' y='${row * 8 + y * 2}' width='2' height='2'/>`);
      }
    }
  });
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='8' height='32' shape-rendering='crispEdges'>${rects.join("")}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const EDGE_MASK = ditherEdgeMask();

/** Props of {@link MessageSlide}. */
export interface MessageSlideProps {
  /** The message. */
  value: MostReactedMessage;
  /** The full header: the big reaction readout. */
  header: ReactNode;
  /** The narrator line under the message. */
  footer: ReactNode;
  /** The compact line's count, like `31 reactions`. */
  compactCount: string;
  /** The compact line's rest, like `mika in #general · 2 May 2026`. */
  compactRest: string;
}

/**
 * The fitted message slide body (see the module comment). It fills the slide's box (the slide is a
 * `fill` slide), never scrolls, and re-fits when its box or the message's size changes (fonts, media
 * metadata, a revealed spoiler).
 *
 * @param props - See {@link MessageSlideProps}.
 */
export function MessageSlide({ value, header, footer, compactCount, compactRest }: MessageSlideProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const compactRef = useRef<HTMLParagraphElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    if (!root || !frame) return;
    const fit = () => {
      const mv = frame.firstElementChild as HTMLElement | null;
      if (!mv || !headRef.current || !footRef.current || !compactRef.current || !moreRef.current) return;
      const setLimit = (px: number | null) =>
        px === null ? frame.style.removeProperty("--mv-media-max") : frame.style.setProperty("--mv-media-max", `${px}px`);
      // Measure every part in each mode, synchronously, before the browser paints.
      frame.style.maxHeight = "";
      root.dataset.fit = "full";
      const header = headRef.current.offsetHeight;
      const footer = footRef.current.offsetHeight;
      root.dataset.fit = "clip";
      const compactHeader = compactRef.current.offsetHeight;
      const button = moreRef.current.offsetHeight;
      const room = root.clientHeight;
      const gap = parseFloat(getComputedStyle(root).rowGap) || 0;
      setLimit(null);
      const natural = mv.offsetHeight;
      setLimit(PROBE_LOW);
      const atLow = mv.offsetHeight;
      setLimit(PROBE_HIGH);
      const atHigh = mv.offsetHeight;
      const m: FitMeasure = { room, gap, header, footer, compactHeader, button, natural, atLow, atHigh };
      const apply = (p: FitPlan) => {
        root.dataset.fit = p.mode;
        setLimit(p.mediaMax);
        frame.style.maxHeight = p.frameMax === null ? "" : `${p.frameMax}px`;
      };
      const plan = planMessageFit(m);
      apply(plan);
      // The media may not scale as linearly as measured: clip when the frame still overflows.
      if (plan.mode !== "clip" && mv.offsetHeight > frameRoom(m, plan.mode) + 0.5) apply(planMessageFit(m, true));
    };
    fit();
    // Re-fit in the next frame on a size change (never inside the observer, so it cannot loop).
    let raf = 0;
    const later = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    };
    const ro = new ResizeObserver(later);
    ro.observe(root);
    if (frame.firstElementChild) ro.observe(frame.firstElementChild);
    frame.addEventListener("loadedmetadata", later, true);
    void document.fonts?.ready.then(later);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      frame.removeEventListener("loadedmetadata", later, true);
    };
  }, [value]);

  return (
    <div ref={rootRef} className="ms">
      <div ref={headRef} className="ms-full">
        {header}
      </div>
      <p ref={compactRef} className="ms-compact">
        <span className="c3">» {compactCount}</span> · {compactRest}
      </p>
      <div ref={frameRef} className="ms-frame">
        <MessageView value={value} />
        <span className="ms-edge" aria-hidden="true" style={{ maskImage: EDGE_MASK, WebkitMaskImage: EDGE_MASK }} />
      </div>
      <div ref={moreRef} className="ms-more">
        <InkButton ref={buttonRef} tone="foam" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          view whole message
        </InkButton>
      </div>
      <div ref={footRef} className="ms-full">
        {footer}
      </div>
      {open && (
        <MessageOverlay
          value={value}
          onClose={() => {
            setOpen(false);
            buttonRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], audio[controls], [tabindex]:not([tabindex="-1"])';

/** Props of {@link MessageOverlay}. */
export interface MessageOverlayProps {
  /** The message. */
  value: MostReactedMessage;
  /** Called on Escape, the close button and a press on the veil. */
  onClose: () => void;
}

/**
 * The whole message at full size: a haiiro window (`.modal-root > .veil + .window.modal`, the system's
 * modal markup) over the dither veil, rendered in place inside the story's slide area rather than
 * portalled, so the story can see it. Its root carries `data-no-tap` (the swipe ignores gestures that
 * start in it) and `data-story-hold` (autoplay holds while it is open). The window's content is the only
 * scroll container (`overscroll-behavior: contain`); wheel, pointer and touch events stop natively at the
 * root and key events through React, so nothing inside it moves the story. Escape, the `close` button and a press on the veil close
 * it; Tab is trapped inside; focus starts on the content (so the arrow keys scroll it) and the caller
 * returns it to the opening button.
 *
 * @param props - See {@link MessageOverlayProps}.
 */
export function MessageOverlay({ value, onClose }: MessageOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    contentRef.current?.focus();
    // Gestures stop at the root natively, so no bubbling listener of the story (React or native) sees them.
    const stop = (e: Event) => e.stopPropagation();
    const kinds = ["pointerdown", "pointerup", "pointermove", "pointercancel", "wheel", "touchstart", "touchmove", "touchend"] as const;
    for (const k of kinds) root.addEventListener(k, stop, { passive: true });
    return () => {
      for (const k of kinds) root.removeEventListener(k, stop);
    };
  }, []);

  // Keys go through React (a spoiler inside handles Enter) and stop here: React's stopPropagation also
  // stops the native event, so the story's window key listener never sees it.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      closeRef.current();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...(boxRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
      (el) => el.offsetParent !== null || el === document.activeElement,
    );
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    const inside = active !== null && items.includes(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={rootRef}
      className="modal-root ms-overlay"
      data-no-tap=""
      data-story-hold=""
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <div className="veil" onClick={() => closeRef.current()} />
      <section ref={boxRef} className="window modal" role="dialog" aria-modal="true" aria-label="the whole message">
        <span className="section-header">view: ~/wrapped/message</span>
        <div ref={contentRef} className="content" tabIndex={-1}>
          <MessageView value={value} />
        </div>
        <div className="foot">
          <span>
            <span className="kbd">esc</span> close
          </span>
          <span className="r">
            <InkButton tone="flat" onClick={() => closeRef.current()}>
              close
            </InkButton>
          </span>
        </div>
      </section>
    </div>
  );
}
