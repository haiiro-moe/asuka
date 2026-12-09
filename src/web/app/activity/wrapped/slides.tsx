/**
 * The pieces of the Wrapped story pages: the phone-shaped frame ({@link StoryShell}), the player around
 * the slides ({@link StoryFrame}: progress bar, play and pause, swiping with the dither reveal, arrow
 * keys, autoplay, and `save image` / `copy link` on the last slide), and the slides of the personal story
 * ({@link PersonalSlideView}) and the server story ({@link ServerSlideView}).
 *
 * The rules come from `story.ts`; this file only draws. Everything is haiiro markup from the bundle
 * (`window`, `progress_track`, `veil`, `stat-panel`, `fx-cols`, `fx-rank`, `mirror`, `fx-axis`, `nar`);
 * Tailwind is used for layout only.
 *
 * @module
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { ServerWrapped, WrappedLinkResponse } from "../../../../plugins/activity/types/wrapped.ts";
import { ActivityColumns, ActivityRank, type ActivityRankRow } from "../charts.tsx";
import { formatIsoDate, formatIsoRange, formatUtcDate, formatUtcTime, hourName } from "../format.ts";
import { Blobs, Emoji, ErrorLine, InkButton, Loading, PromptLine, Saved, Window, cx, useReducedMotion } from "../../ui/index.ts";
import { MessageSlide } from "./MessageSlide.tsx";
import {
  SERVER_EMOJI_SHOWN,
  STEP_MS,
  VEIL_MS,
  mediaIsPlaying,
  TITLES_SHOWN,
  capitalise,
  emojiLabel,
  emojiName,
  formatNumber,
  go,
  hourColumns,
  hourLabel,
  hourlyOf,
  minutesLabel,
  namesLine,
  ordinal,
  previewLine,
  readoutSize,
  segmentFill,
  sharePercent,
  tick,
  titlesPage,
  titlesPages,
  titlesShown,
  type StoryState,
} from "./story.ts";
import {
  KEY_SCROLL_PX,
  SWIPE,
  WHEEL_IDLE,
  bounceLevels,
  canScroll,
  clearLevel,
  dragAxis,
  dragLevel,
  drawSheet,
  handoff,
  masksWork,
  releaseDecision,
  releaseSpeed,
  sheetKey,
  showLevel,
  snapOrigin,
  stepInterval,
  swipeKey,
  trimSamples,
  wheelStep,
  type Point,
  type Sample,
  type Sheet,
  storyHeld,
} from "./swipe.ts";
import "./swipe.css";

/* ------------------------------------------------------------------------------------------------ */
/* The frame                                                                                         */

/**
 * The story window's size classes. On a phone (below 721px) it fills the viewport height at full width
 * (at most 420px). Wider and at least 800px tall, it is centred and keeps a 9:19.5 shape, at most 910px
 * tall and 420px wide. Wider but shorter (a landscape phone, a short laptop) the shape would shrink the
 * column to a strip, so it takes `min(420px, 100%)` and the available height instead, and the slide
 * scrolls. The two wide cases use exclusive height queries, so neither depends on class order.
 */
export const STORY_WINDOW_SIZE = [
  "m-0 flex h-[calc(100dvh-10px)] w-full min-w-0 max-w-[420px] shrink-0 flex-col",
  "desk:[@media(max-height:799.98px)]:h-[calc(100dvh-48px)] desk:[@media(max-height:799.98px)]:w-[min(420px,100%)]",
  "desk:[@media(min-height:800px)]:aspect-[9/19.5] desk:[@media(min-height:800px)]:h-[min(calc(100dvh-48px),910px)] desk:[@media(min-height:800px)]:w-auto",
].join(" ");

/** The story page's one heading, visually hidden: generic, so it names nobody. */
export const STORY_TITLE = "wrapped: a year on the server";

/** Props of {@link StoryShell}. */
export interface StoryShellProps {
  /** The window label, like a prompt: `fish: ~/wrapped/2026`. */
  label: string;
  /** Accessible name of the window. */
  ariaLabel?: string;
  /** Extra classes on the window's content box. */
  contentClassName?: string;
  children: ReactNode;
}

/**
 * The page around a story: the `.fx` scope, the blob backdrop, a visually hidden `h1` ({@link STORY_TITLE})
 * and one tall, phone-shaped Window, sized by {@link STORY_WINDOW_SIZE}.
 */
export function StoryShell({ label, ariaLabel, contentClassName, children }: StoryShellProps) {
  // The story is one screen: lock the page behind it so a drag that slips past the slide cannot scroll or
  // rubber-band the page (swipe.css `story-lock`).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("story-lock");
    return () => root.classList.remove("story-lock");
  }, []);
  return (
    <div className="fx min-h-screen">
      <Blobs />
      <main className="relative z-[1] flex min-h-[100dvh] items-start justify-center pt-[10px] desk:items-center desk:p-6">
        <h1 className="sr-only">{STORY_TITLE}</h1>
        <Window
          label={label}
          ariaLabel={ariaLabel}
          className={STORY_WINDOW_SIZE}
          contentClassName={cx("flex min-h-0 flex-1 flex-col gap-3 overflow-hidden", contentClassName)}
        >
          {children}
        </Window>
      </main>
    </div>
  );
}

/** Props of {@link StoryFrame}. */
export interface StoryFrameProps<T extends string> {
  /** The window label: `fish: ~/wrapped/2026`. */
  label: string;
  /** The place in the header prompt, `@ <who> » wrapped`. */
  who: string;
  /** The slides, in order (from `personalSlides` or `serverSlides`). */
  slides: T[];
  /** Draws one slide. */
  render: (slide: T) => ReactNode;
  /** The card PNG behind `save image`. */
  cardUrl: string;
  /** The file name `save image` downloads as. */
  cardFile: string;
}

/** The classes both slide layers share: the scroll box of a slide, filling the slide area. `touch-none` is needed here and not only on the area: the touch behaviour is decided by `touch-action` from the touched element up to its nearest scrolling ancestor, which is this box, so the area around it does not count (iOS Safari follows that rule); the slide is scrolled by hand in StoryFrame instead. */
const LAYER =
  "absolute inset-0 touch-none overflow-y-auto overscroll-contain [scrollbar-color:var(--color-foam)_var(--color-muted)] [scrollbar-width:thin] -outline-offset-2";

/** How a slide change is drawn: the dither reveal, the quick veil (no CSS masks or canvas), or a cut (reduced motion). */
type ChangeFx = "mask" | "veil" | "cut";

/** Where a slide change is, kept in a ref (the pointer and timer code reads it between renders). */
interface Transition {
  /** `drag` while a finger drives it, `anim` while levels step on a timer or the veil runs. */
  phase: "idle" | "drag" | "anim";
  /** The slide being uncovered, or null for the bounce at the first or last slide. */
  target: number | null;
  /** The level shown, `0..SWIPE.levels`. */
  level: number;
  /** The level the running animation steps toward (`SWIPE.levels` finishes the change). */
  goal: number;
  /** The mask sheet (null outside the `mask` effect). */
  sheet: Sheet | null;
  /** Where the circle grows from (null: the middle), kept to redraw the sheet after a resize. */
  origin: Point | null;
  /** The pending timer. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The veil fallback: its target and whether the slide has swapped yet. */
  veil: { target: number; swapped: boolean } | null;
}

/** A press on the slide area, from pointer down to up. */
interface Press {
  id: number;
  /** Where it went down, in client px. */
  x0: number;
  y0: number;
  /** The last y seen, for the move deltas. */
  lastY: number;
  /** Where it went down inside the slide area: the circle's origin. */
  origin: Point;
  /** Recent samples, for the release speed. */
  samples: Sample[];
  /** Vertical (a swipe), ignored (sideways) or not decided yet. */
  axis: "pending" | "vertical" | "ignore";
  /** Transition travel, as in `handoff`: positive toward the next slide. */
  overflow: number;
  /** +1, -1, or 0 before any travel. */
  dir: number;
}

/**
 * The story player. Autoplay moves one step a second, six steps a slide, and can be paused (and holds
 * while a video or audio file plays, while the tab is hidden and while a finger is down); the progress
 * bar fills in those steps. Dragging up goes to the next slide and down to the previous one: the
 * incoming slide is uncovered through a dithered circle growing from where the finger went down, in
 * 16 stepped levels that follow the drag (see `swipe.ts`); a release commits by distance or speed, or
 * springs back. A slide taller than its box scrolls under the drag first, and only the travel past its
 * edge swipes. Autoplay, the arrow keys (up and left back, down and right on), the wheel and the real
 * `previous slide` / `next slide` buttons (hidden until focused) run the same reveal from the middle.
 * At the first and last slide a drag shows a small bounce. Space plays or pauses. Without CSS masks
 * or a canvas a change runs the quick dither veil instead. Under `prefers-reduced-motion` a change is
 * a cut and there is no autoplay (the play control is not shown). On the last slide the hint row
 * becomes `save image` and `copy link`.
 */
export function StoryFrame<T extends string>({ label, who, slides, render, cardUrl, cardFile }: StoryFrameProps<T>) {
  const count = slides.length;
  const reduced = useReducedMotion();
  const [state, setState] = useState<StoryState>({ slide: 0, step: 0, paused: false });
  const stateRef = useRef(state);
  stateRef.current = state;
  const slideRef = useRef(0);
  const [incoming, setIncoming] = useState<number | "edge" | null>(null);
  const [moved, setMoved] = useState(false);
  const [veil, setVeil] = useState<0 | 1 | 2 | 3>(0);
  const areaRef = useRef<HTMLDivElement>(null);

  // iOS Safari can start a page scroll with the first touchmove even where `touch-action` should stop it, and
  // React's touch handlers are passive, so cancel it natively (non-passive) for touches on the slide. Marked
  // overlays (`data-no-tap`, the whole-message window) keep their own scrolling.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const cancel = (e: TouchEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest("[data-no-tap]")) return;
      if (e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", cancel, { passive: false });
    return () => el.removeEventListener("touchmove", cancel);
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLDivElement>(null);
  const edgeRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<Press | null>(null);
  const wheelRef = useRef(WHEEL_IDLE);
  const fxRef = useRef<ChangeFx | null>(null);
  const sheetsRef = useRef(new Map<string, Sheet>());
  const trRef = useRef<Transition>({ phase: "idle", target: null, level: 0, goal: 0, sheet: null, origin: null, timer: undefined, veil: null });
  const tr = trRef.current;

  /** The effect a change uses: a cut under reduced motion, else the reveal unless masks failed. */
  const fx = (): ChangeFx => (reduced ? "cut" : (fxRef.current ??= masksWork() ? "mask" : "veil"));

  /** The sheet for an origin (null for the middle) at the current size, from the cache or drawn now. */
  const sheetFor = (at: Point | null): Sheet | null => {
    const el = areaRef.current;
    if (!el) return null;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const o = snapOrigin(at, w, h);
    const key = sheetKey(w, h, o);
    const cache = sheetsRef.current;
    let sheet = cache.get(key) ?? null;
    if (sheet) cache.delete(key);
    else sheet = drawSheet(w, h, o);
    if (!sheet) {
      fxRef.current = "veil";
      return null;
    }
    cache.set(key, sheet);
    while (cache.size > SWIPE.cached) cache.delete(cache.keys().next().value!);
    return sheet;
  };

  /** The layer the transition draws on: the incoming slide, or the plain base layer of a bounce. */
  const layerEl = () => (tr.target === null ? edgeRef.current : inRef.current);

  /** Shows a level on the incoming layer (only records it outside the `mask` effect). */
  const show = (level: number) => {
    tr.level = level;
    const el = layerEl();
    if (el && tr.sheet) showLevel(el, tr.sheet, level);
  };

  /** Makes `target` the shown slide at once (keeping keyboard focus on the slide box). */
  const cut = (target: number) => {
    const focused = !!scrollRef.current?.contains(document.activeElement);
    slideRef.current = target;
    flushSync(() => {
      setState((s) => go(s, target, count));
      setIncoming(null);
      setMoved(true);
    });
    if (focused) scrollRef.current?.focus({ preventScroll: true });
  };

  /**
   * Sets up a change toward `dir` (+1 next, -1 previous) with the circle at `at` (null: the middle):
   * the target, and under the `mask` effect the sheet and the incoming layer. False when the mask
   * could not be drawn (the effect has then fallen back to the veil).
   */
  const prepare = (dir: number, at: Point | null): boolean => {
    const old = layerEl();
    if (old) clearLevel(old);
    const target = slideRef.current + dir;
    tr.target = target >= 0 && target < count ? target : null;
    tr.level = 0;
    tr.sheet = null;
    tr.origin = at;
    if (fx() !== "mask") return true;
    tr.sheet = sheetFor(at);
    if (!tr.sheet) return false;
    flushSync(() => setIncoming(tr.target ?? "edge"));
    return true;
  };

  /** Ends a change: commits to the target or puts everything back. */
  const finish = (commit: boolean) => {
    clearTimeout(tr.timer);
    tr.phase = "idle";
    const el = layerEl();
    const target = tr.target;
    tr.target = null;
    tr.level = 0;
    tr.sheet = null;
    if (commit && target !== null) cut(target);
    else flushSync(() => setIncoming(null));
    if (el) clearLevel(el);
  };

  /** Steps the level toward `to`, one level per {@link stepInterval}, then calls `then` or finishes. */
  const animateTo = (to: number, speed: number, then?: () => void) => {
    clearTimeout(tr.timer);
    tr.phase = "anim";
    tr.goal = to;
    const ms = stepInterval(speed);
    const step = () => {
      if (tr.level !== to) show(tr.level + Math.sign(to - tr.level));
      if (tr.level === to) {
        if (then) then();
        else finish(to === SWIPE.levels && tr.target !== null);
        return;
      }
      tr.timer = setTimeout(step, ms);
    };
    step();
  };

  /** The veil fallback: three frames of `VEIL_MS / 3`, the slide swapping on the dense one. */
  const runVeil = (target: number) => {
    const frame = VEIL_MS / 3;
    const v = { target, swapped: false };
    tr.phase = "anim";
    tr.veil = v;
    setVeil(1);
    tr.timer = setTimeout(() => {
      setVeil(2);
      v.swapped = true;
      cut(target);
      tr.timer = setTimeout(() => {
        setVeil(3);
        tr.timer = setTimeout(() => {
          setVeil(0);
          tr.veil = null;
          tr.phase = "idle";
        }, frame);
      }, frame);
    }, frame);
  };

  /** Finishes a running change at once (a new press, key or move during one). */
  const finishNow = () => {
    if (tr.phase !== "anim") return;
    clearTimeout(tr.timer);
    const v = tr.veil;
    if (v) {
      tr.veil = null;
      tr.phase = "idle";
      setVeil(0);
      if (!v.swapped) cut(v.target);
      return;
    }
    finish(tr.goal === SWIPE.levels && tr.target !== null);
  };

  /** Moves one slide without a finger (autoplay, keys, wheel, buttons): the reveal from the middle. */
  const move = (dir: 1 | -1) => {
    if (tr.phase === "drag") return;
    finishNow();
    const target = slideRef.current + dir;
    const has = target >= 0 && target < count;
    const effect = fx();
    if (effect === "mask" && prepare(dir, null)) {
      if (has) animateTo(SWIPE.levels, SWIPE.medium);
      else animateTo(bounceLevels(), SWIPE.medium, () => animateTo(0, SWIPE.bounceBack));
      return;
    }
    tr.target = null;
    if (!has) return;
    if (effect === "cut") cut(target);
    else runVeil(target);
  };

  /** After a resize mid-change: redraws the sheet for the new size, so the frame still covers the box. */
  const refit = () => {
    const el = areaRef.current;
    const grid = tr.sheet?.layout.grid;
    if (!el || !grid || (grid.width === el.clientWidth && grid.height === el.clientHeight)) return;
    tr.sheet = sheetFor(tr.origin);
    if (tr.sheet) show(tr.level);
  };

  // The latest closures for the listeners added once (wheel, keys, autoplay, resize).
  const api = useRef({ move, sheetFor, fx, refit });
  api.current = { move, sheetFor, fx, refit };

  // Autoplay: one step a second, never under reduced motion; holds while the tab is hidden, media
  // plays, an element marked `data-story-hold` is open (the whole-message window), a finger is down or a change runs. Moving on runs the reveal like a medium flick.
  useEffect(() => {
    if (reduced || state.paused) return;
    const t = setInterval(() => {
      if (document.hidden || mediaIsPlaying(areaRef.current) || storyHeld(areaRef.current) || pressRef.current || trRef.current.phase !== "idle") return;
      const s = stateRef.current;
      const next = tick(s, count);
      if (next.slide !== s.slide) api.current.move(1);
      else setState(next);
    }, STEP_MS);
    return () => clearInterval(t);
  }, [reduced, state.paused, count]);

  // Arrow keys move (up and down scroll a tall slide first), Space plays or pauses. Space on a
  // focused button keeps its own meaning; keys on a field or a media player are theirs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const action = swipeKey(e.key);
      if (!action) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input, textarea, select, video, audio, [contenteditable='true']")) return;
      if (action === "toggle") {
        if (reduced || target?.closest("button, a")) return;
        e.preventDefault();
        setState((s) => ({ ...s, paused: !s.paused }));
        return;
      }
      e.preventDefault();
      const sign = action === "next" ? 1 : -1;
      const sc = scrollRef.current;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && sc && canScroll(sc.scrollTop, sc.scrollHeight - sc.clientHeight, sign)) {
        sc.scrollTop += sign * KEY_SCROLL_PX;
        return;
      }
      api.current.move(sign);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reduced]);

  // The wheel scrolls a tall slide natively; otherwise one wheel gesture is one move. Not passive, so
  // it can stop the page from scrolling instead.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch zoom
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * area.clientHeight : e.deltaY;
      const sign = Math.sign(dy);
      if (!sign) return;
      const sc = scrollRef.current;
      const scrollable = !!sc && canScroll(sc.scrollTop, sc.scrollHeight - sc.clientHeight, sign);
      const r = wheelStep(wheelRef.current, dy, e.timeStamp, scrollable);
      wheelRef.current = r.state;
      if (r.native) return;
      e.preventDefault();
      if (r.move && trRef.current.phase === "idle" && !pressRef.current) api.current.move(r.move);
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, []);

  // Draws the middle sheet when the browser is idle, and again (debounced) after a resize, dropping
  // sheets of other sizes. Swipe sheets are drawn when a drag's direction is decided.
  useEffect(() => {
    const area = areaRef.current;
    if (!area || reduced || typeof ResizeObserver === "undefined") return;
    const sheets = sheetsRef.current;
    let wait: ReturnType<typeof setTimeout> | undefined;
    let idle = 0;
    const warm = () => {
      const prefix = `${area.clientWidth}x${area.clientHeight}@`;
      for (const key of [...sheets.keys()]) if (!key.startsWith(prefix)) sheets.delete(key);
      if (api.current.fx() === "mask") api.current.sheetFor(null);
    };
    const ro = new ResizeObserver(() => {
      api.current.refit();
      clearTimeout(wait);
      wait = setTimeout(() => {
        if (typeof requestIdleCallback === "function") idle = requestIdleCallback(warm, { timeout: 2000 });
        else warm();
      }, 150);
    });
    ro.observe(area);
    return () => {
      ro.disconnect();
      clearTimeout(wait);
      if (idle && typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
    };
  }, [reduced]);

  // Stop any timer on unmount.
  useEffect(() => () => clearTimeout(trRef.current.timer), []);

  const prev = () => move(-1);
  const next = () => move(1);
  const togglePause = () => setState((s) => ({ ...s, paused: !s.paused }));
  const cur = Math.min(state.slide, Math.max(0, count - 1));
  const last = cur === count - 1;

  // A press: remember it, but only a vertical drag becomes a swipe. Presses on controls are theirs.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("button, a, input, textarea, select, video, audio, [role='button'], [data-no-tap]")) return;
    const sc = scrollRef.current;
    // a press on the scroll bar scrolls
    if (sc && e.clientX - sc.getBoundingClientRect().left >= sc.clientWidth) return;
    finishNow();
    if (tr.phase !== "idle") return;
    const r = e.currentTarget.getBoundingClientRect();
    pressRef.current = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      lastY: e.clientY,
      origin: { x: e.clientX - r.left, y: e.clientY - r.top },
      samples: [{ t: e.timeStamp, y: e.clientY }],
      axis: "pending",
      overflow: 0,
      dir: 0,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // capture is a nicety; the drag still works inside the area
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = pressRef.current;
    if (!p || e.pointerId !== p.id || p.axis === "ignore") return;
    if (p.axis === "pending") {
      p.axis = dragAxis(e.clientX - p.x0, e.clientY - p.y0);
      if (p.axis !== "vertical") return;
      tr.phase = "drag";
    }
    p.samples.push({ t: e.timeStamp, y: e.clientY });
    trimSamples(p.samples);
    const delta = p.lastY - e.clientY;
    p.lastY = e.clientY;
    const sc = scrollRef.current;
    const h = handoff(delta, p.overflow, sc?.scrollTop ?? 0, sc ? sc.scrollHeight - sc.clientHeight : 0);
    if (sc && h.scrollTop !== sc.scrollTop) sc.scrollTop = h.scrollTop;
    p.overflow = h.overflow;
    const dir = Math.sign(p.overflow);
    if (dir === 0) {
      if (tr.level !== 0) show(0);
      return;
    }
    if (dir !== p.dir) {
      p.dir = dir;
      prepare(dir, p.origin);
    }
    show(dragLevel(Math.abs(p.overflow), e.currentTarget.clientHeight, tr.target !== null));
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const p = pressRef.current;
    if (!p || e.pointerId !== p.id) return;
    pressRef.current = null;
    if (p.axis !== "vertical") return;
    if (p.dir === 0) {
      finish(false);
      return;
    }
    const speed = releaseSpeed(trimSamples(p.samples), p.dir > 0 ? "next" : "prev");
    const decision = releaseDecision(tr.level, speed, tr.target !== null, e.type === "pointercancel");
    const effect = tr.sheet ? "mask" : fx();
    if (effect === "mask") {
      if (decision === "commit") animateTo(SWIPE.levels, Math.max(0, speed));
      else animateTo(0, Math.max(0, -speed));
      return;
    }
    const target = tr.target;
    finish(false);
    if (decision !== "commit" || target === null) return;
    if (effect === "cut") cut(target);
    else runVeil(target);
  };

  const inc = typeof incoming === "number" && incoming !== cur ? incoming : null;
  const layers = inc === null ? [cur] : [Math.min(cur, inc), Math.max(cur, inc)];

  return (
    <StoryShell label={label} ariaLabel="wrapped story">
      <div className="flex min-h-[32px] items-center gap-3">
        <PromptLine user={who} cmd="wrapped" as="span" className="min-w-0 flex-1 truncate" />
        {!reduced && (
          <InkButton tone="flat" onClick={togglePause} aria-label={state.paused ? "play the story" : "pause the story"}>
            {state.paused ? "play" : "pause"}
          </InkButton>
        )}
      </div>

      <div className="flex gap-1" aria-hidden="true">
        {slides.map((s, i) => (
          <div key={s} className="progress_track min-w-0 flex-1">
            <div className="progress_fill" style={{ width: `${segmentFill(state, i, count)}%` }} />
          </div>
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        slide {cur + 1} of {count}
      </p>

      <div
        ref={areaRef}
        className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        {/* Keyed by slide, in slide order: the incoming layer becomes the current one without a remount. */}
        {layers.map((i) =>
          i === cur ? (
            <div
              key={i}
              ref={scrollRef}
              data-slide-scroll=""
              tabIndex={0}
              role="group"
              aria-label={`slide ${cur + 1} of ${count}`}
              className={cx(LAYER, "z-0")}
            >
              {slides[i] !== undefined && render(slides[i])}
            </div>
          ) : (
            <div key={i} ref={inRef} aria-hidden="true" inert className={cx(LAYER, "sw-in pointer-events-none z-[1]")}>
              {slides[i] !== undefined && render(slides[i])}
            </div>
          ),
        )}
        <div ref={edgeRef} aria-hidden="true" className="sw-in sw-edge pointer-events-none absolute inset-0 z-[1]" />
        {veil !== 0 && <div className={cx("veil pointer-events-none z-[2]", veil === 2 && "heavy")} aria-hidden="true" />}
        {cur === 0 && !moved && count > 1 && (
          <p className="pointer-events-none absolute inset-x-0 bottom-2 z-0 text-center text-label text-subtle" aria-hidden="true">
            swipe up
          </p>
        )}
        <div className="pointer-events-none absolute inset-x-1 bottom-1 z-10 flex justify-between">
          <InkButton tone="text" aria-label="previous slide" className="pointer-events-auto sr-only focus:not-sr-only" onClick={prev}>
            back
          </InkButton>
          <InkButton tone="text" aria-label="next slide" className="pointer-events-auto sr-only focus:not-sr-only" onClick={next}>
            next
          </InkButton>
        </div>
      </div>

      {last ? (
        <CardActions cardUrl={cardUrl} cardFile={cardFile} />
      ) : (
        <p className="text-label text-subtle">
          swipe up to go on, down to go back <span className="kbd">↑</span> <span className="kbd">↓</span>
          {!reduced && (
            <>
              {" "}
              <span className="kbd">space</span>
            </>
          )}
        </p>
      )}
    </StoryShell>
  );
}

/** `save image` (downloads the card PNG) and `copy link` (copies the page address), with their result. */
function CardActions({ cardUrl, cardFile }: { cardUrl: string; cardFile: string }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      const res = await fetch(cardUrl, { credentials: "omit" });
      const type = res.headers.get("content-type") ?? "";
      // When the card cannot be drawn the route answers with JSON instead of a PNG.
      if (!res.ok || !type.startsWith("image/")) throw new Error("no image");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = cardFile;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNote({ ok: true, text: "image saved." });
    } catch {
      setNote({ ok: false, text: "The card would not draw. You try again later." });
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    setNote(null);
    try {
      await navigator.clipboard.writeText(location.href);
      setNote({ ok: true, text: "link copied." });
    } catch {
      setNote({ ok: false, text: "Copying is blocked here. You copy the address bar instead." });
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <InkButton tone="gold" busy={saving} busyLabel="saving" onClick={save}>
          save image
        </InkButton>
        <InkButton tone="pine" onClick={copy}>
          copy link
        </InkButton>
        {note?.ok && <Saved>{note.text}</Saved>}
      </div>
      {note && !note.ok && (
        <p className="nar love" role="alert">
          {note.text}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Loading                                                                                           */

/** Where a public story fetch is. `missing` is the uniform 404 of an unknown or truncated token. */
export type PublicLoad<T> =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error" }
  | { state: "ready"; value: T };

/**
 * Fetches a public story route without the cookie session (`credentials: "omit"`; the token in the URL
 * is the authorisation). A 404 is `missing`; any other failure, or a body that fails `valid`, is
 * `error`, which `retry` fetches again.
 *
 * @param url - The same-origin API path.
 * @param valid - Checks the parsed body's shape.
 */
export function usePublicJson<T>(url: string, valid: (v: unknown) => v is T): { load: PublicLoad<T>; retry: () => void } {
  const [load, setLoad] = useState<PublicLoad<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const validRef = useRef(valid);
  validRef.current = valid;
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    fetch(url, { credentials: "omit" })
      .then(async (res) => {
        if (res.status === 404) return { state: "missing" } as const;
        if (!res.ok) return { state: "error" } as const;
        const body: unknown = await res.json();
        return validRef.current(body) ? ({ state: "ready", value: body } as const) : ({ state: "error" } as const);
      })
      .catch(() => ({ state: "error" }) as const)
      .then((next) => {
        if (live) setLoad(next);
      });
    return () => {
      live = false;
    };
  }, [url, attempt]);
  return { load, retry: () => setAttempt((n) => n + 1) };
}

/**
 * The story frame with one narrator line in it, for a story that is loading, does not exist or failed
 * to load. Never a blank page.
 */
export function StoryNotice({ label, load, retry }: { label: string; load: PublicLoad<unknown>; retry: () => void }) {
  return (
    <StoryShell label={label} ariaLabel="wrapped story" contentClassName="justify-center px-2">
      {load.state === "loading" ? (
        <Loading>You open the envelope</Loading>
      ) : load.state === "missing" ? (
        <ErrorLine>This link opens nothing. You check that you copied all of it.</ErrorLine>
      ) : (
        <ErrorLine onRetry={retry}>The story would not load. You try again in a moment.</ErrorLine>
      )}
    </StoryShell>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Slide parts                                                                                       */

/**
 * One slide: a `» label` prompt, then its parts. It sits in the scroll container: it is at least as tall
 * as the slide box and centred in it (`margin-block: auto`), and a slide taller than the box starts at
 * its top and scrolls, so nothing is ever clipped. Below 641px of viewport height the gaps, columns,
 * mirror bars, stat cells and rank rows tighten. A `fill` slide (the outro) takes exactly the box, so
 * its card shrinks to fit.
 */
function Slide({ label, fill, children }: { label: string; fill?: boolean; children: ReactNode }) {
  return (
    <div
      className={cx(
        "flex flex-col px-1",
        fill ? "h-full" : "min-h-full",
        "[@media(max-height:640px)]:[&_.fx-cols]:h-12 [@media(max-height:640px)]:[&_.mirror>.dn]:h-6 [@media(max-height:640px)]:[&_.mirror>.up]:h-6",
        "[@media(max-height:640px)]:[&_.stat-panel>div]:p-2 [@media(max-height:640px)]:[&_.fx-rank_.row]:min-h-0 [@media(max-height:640px)]:[&_.fx-rank_.row]:py-[2px]",
      )}
    >
      <div
        className={cx(
          "flex flex-col gap-4 [@media(max-height:640px)]:gap-2",
          fill ? "min-h-0 flex-1 py-2" : "my-auto py-1",
        )}
      >
        <p className="cmd">{label}</p>
        {children}
      </div>
    </div>
  );
}

/**
 * A big readout in Jacquard 24 with an optional IBM unit after it. On a tall screen it is 86px (64px
 * for long readouts, see `readoutSize`); it scales down with the viewport height on short screens,
 * never below 28px.
 */
function Readout({ value, unit, tone = "c3" }: { value: string; unit?: string; tone?: "c3" | "c6" | "c7" | null }) {
  return (
    <p
      className={cx(
        "disp break-all",
        tone,
        readoutSize(value) === 86 ? "text-[length:clamp(28px,13dvh,86px)]" : "text-[length:clamp(28px,10dvh,64px)]",
      )}
    >
      {value}
      {unit && <span className="ml-2 font-mono text-nav text-subtle">{unit}</span>}
    </p>
  );
}

/**
 * An emoji as a slide's big readout: a custom emoji as its 86px image, a unicode emoji as text at the
 * readout size. Its text form (`:name:`) is the accessible name.
 */
function EmojiReadout({ emoji, name }: { emoji: string; name: string | null }) {
  return (
    <p className="disp text-[length:clamp(28px,13dvh,86px)] leading-none" aria-label={emojiLabel({ emoji, name })}>
      <Emoji emoji={emoji} name={name} size={86} />
    </p>
  );
}

/**
 * An emoji in a rank row or a stat cell: `<Emoji/>` at the body text size (16px) unless `size` says
 * otherwise.
 */
function EmojiCell({ emoji, name, size = 16 }: { emoji: string; name: string | null; size?: 16 | 24 | 32 }) {
  return <Emoji emoji={emoji} name={name} size={size} />;
}

/** A name or other long text in IBM at 32px, white. */
function Big({ children }: { children: ReactNode }) {
  return <p className="text-nav break-words">{children}</p>;
}

/** A narrator line: sentence case, rose. */
function Nar({ children }: { children: ReactNode }) {
  return <p className="nar">{children}</p>;
}

/**
 * The intro's marker for an admin's private preview ({@link previewLine}): a small narrator line in
 * subtle (not muted, which is too faint for 12px text). Nothing for a real link.
 */
function PreviewNote({ preview }: { preview: boolean }) {
  const line = previewLine(preview);
  return line ? <p className="text-label text-subtle">{line}</p> : null;
}

/** One cell of {@link Stats}. */
interface Stat {
  /** The cell's lowercase label; also its React key, so unique within one panel. */
  label: string;
  /** The figure: text, or markup such as an `<Emoji/>`. */
  value: ReactNode;
  /** A small subtle line under the figure. */
  note?: string;
}

/** The hairline stat panel, two cells a row; an odd last cell spans the row. */
function Stats({ items }: { items: (Stat | false | null | undefined)[] }) {
  const cells = items.filter((s): s is Stat => !!s);
  if (cells.length === 0) return null;
  return (
    <div className="stat-panel grid-cols-2">
      {cells.map((s) => (
        <div key={s.label} className="kv odd:last:col-span-2">
          <span className="kv_label">{s.label}</span>
          <span className="kv_value break-words">{s.value}</span>
          {s.note && <span className="text-label text-subtle">{s.note}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * The 24 UTC hours as columns on the `fx-axis` line, the busiest one in gold. With the snapshot's
 * hourly counts (`hourlyMessages`) every hour is drawn to scale in foam. Without them (older
 * snapshots) the other hours are short, even stand-ins in the dim `highlight-med` tone, so the chart
 * never pretends to know their sizes (see `hourColumns`).
 *
 * @param props.hour - The busiest UTC hour.
 * @param props.hourly - The 24 counts from `hourlyOf`, or null.
 */
function HourColumns({ hour, hourly }: { hour: number; hourly: number[] | null }) {
  const { values, measured } = hourColumns(hour, hourly);
  return (
    <div className={measured ? undefined : "[&_.fx-cols>i:not(.now)]:bg-highlight-med"}>
      <ActivityColumns
        values={values}
        nowIndex={hour}
        axis={["00", "06", "12", "18", "23"]}
        ariaLabel={`messages by hour of the day, utc; busiest ${hourName(hour)}`}
      />
    </div>
  );
}

/**
 * A ranked list with its bars kept on the phone column (the bundle hides them below 721px) and the
 * second line (`thread in #parent`) on its own line.
 */
function Rank({ rows }: { rows: ActivityRankRow[] }) {
  return (
    <div className="[&_.bar]:block [&_.note]:block [&_.note]:truncate [&_.note]:text-label [&_.note]:text-subtle [&_.row]:grid-cols-[3ch_0px_minmax(0,1fr)_minmax(0,0.8fr)_8ch] [&_.row]:gap-x-2">
      <ActivityRank rows={rows} />
    </div>
  );
}

/**
 * The mirror bars: the server's messages per day over the year (foam, up) against the same during the
 * member's presidency (iris, down), from `serverActivityPercent`.
 */
function MirrorPair({ percent, them }: { percent: number; them: string }) {
  const year = 100;
  const office = Math.max(0, 100 + percent);
  const max = Math.max(year, office, 1);
  return (
    <div className="flex items-stretch gap-3">
      <div className="mirror [&_i]:w-10" aria-hidden="true">
        <div className="dn">
          <i style={{ height: `${(year / max) * 100}%` }} />
        </div>
        <div className="base" />
        <div className="up">
          <i style={{ height: `${(office / max) * 100}%` }} />
        </div>
      </div>
      <div className="flex flex-col justify-between py-1 text-label">
        <span className="c6">the year, per day</span>
        <span className="c7">{them}, per day</span>
      </div>
    </div>
  );
}

/** How the server's pace changed during the member's presidency, as a narrator sentence. */
function activityLine(percent: number): string {
  const held = "while you held the chair";
  if (percent > 0) return `The server was ${percent}% busier per day ${held}.`;
  if (percent < 0) return `The server was ${-percent}% quieter per day ${held}.`;
  return `The server kept its usual pace ${held}.`;
}

/** What the busiest hour says about someone, as a narrator sentence. */
function hourLine(hour: number): string {
  if (hour < 5) return "You were up late: most of your messages landed after midnight.";
  if (hour < 12) return "You were a morning writer.";
  if (hour < 18) return "Afternoons were your time.";
  return "Evenings were your time.";
}

/** Hours with at most one decimal: `40.5`. */
function hours(h: number): string {
  return h.toLocaleString("en-GB", { maximumFractionDigits: 1 });
}

/** `n thing` or `n things`. */
function plural(n: number, one: string, many: string): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** A channel as the slides write it: `#name`, or for a thread its own name with `thread in #parent`. */
function channelParts(name: string | null, parentName: string | null): { label: string; sub?: string } {
  if (parentName !== null) return { label: name ?? "a thread", sub: `thread in #${parentName}` };
  return { label: name !== null ? `#${name}` : "a channel" };
}

/**
 * The card image of the outro in a hairline frame. The PNG is fetched with `credentials: "omit"` (like
 * every request of these pages, so no cookie goes with it) and shown from a blob URL, which is revoked
 * when the slide goes. A dither placeholder stands in while it loads and when the card will not draw
 * (the route then answers JSON, not an image).
 */
function StoryCard({ src, alt }: { src: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    setUrl(null);
    setFailed(false);
    fetch(src, { credentials: "omit" })
      .then(async (res) => {
        const type = res.headers.get("content-type") ?? "";
        if (!res.ok || !type.startsWith("image/")) throw new Error("no image");
        const blob = await res.blob();
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [src]);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      {url && !failed ? (
        <img
          src={url}
          alt={alt}
          decoding="async"
          className="block h-auto max-h-full w-auto max-w-full border border-ink-muted object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className="dith block aspect-[4/5] h-full max-h-[320px] border border-ink-muted"
          role="img"
          aria-label={failed ? alt : `${alt}, loading`}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* The personal story                                                                                */

/**
 * One titles slide: up to {@link TITLES_SHOWN} titles, each as `★ label` with its detail line, so every
 * title the member earned is explained on some slide. The first slide also carries the count of all
 * titles as its readout and the narrator line; later slides say which titles they hold
 * (`titles 8 to 9 of 9`). Every one is labelled `titles`. The parts sit in one tight column (gap 4px,
 * the detail in the 12px label size) so {@link TITLES_SHOWN} titles fit a small phone without scrolling.
 *
 * @param props.titles - All of the member's titles, in the snapshot's order.
 * @param props.page - Which titles slide, 0 for the first.
 */
function TitlesSlideView({ titles, page }: { titles: WrappedLinkResponse["data"]["titles"]; page: number }) {
  const count = titles.length;
  const { start, end } = titlesShown(count, page);
  if (start >= end) return null;
  const pages = titlesPages(count);
  return (
    <Slide label="titles">
      <div className="flex flex-col gap-1">
        {page === 0 && <Readout value={formatNumber(count)} unit={count === 1 ? "title" : "titles"} />}
        {pages > 1 && (
          <p className="text-label text-subtle">
            {end - start === 1 ? `title ${start + 1}` : `titles ${start + 1} to ${end}`} of {formatNumber(count)}
          </p>
        )}
        <ul className="flex flex-col gap-1">
          {titles.slice(start, end).map((t) => (
            <li key={t.key} className="flex flex-col">
              <span className="c3">★ {t.label}</span>
              <span className="text-label text-subtle">{t.detail}</span>
            </li>
          ))}
        </ul>
        {page === 0 && <Nar>You took {count === 1 ? "a title" : `${formatNumber(count)} titles`} this year.</Nar>}
        {page > 0 && page === pages - 1 && <Nar>That is every title you took.</Nar>}
      </div>
    </Slide>
  );
}

/** Props of {@link PersonalSlideView}. */
export interface PersonalSlideViewProps {
  /** The slide to draw (from `personalSlides`). */
  slide: string;
  /** The public link response: the snapshot plus resolved names. */
  res: WrappedLinkResponse;
  /** The card PNG URL for the outro. */
  cardUrl: string;
}

/**
 * One slide of a member's story. The voice slide never appears while `voiceHours` is null, and the
 * soulmate slide then leaves out the shared-call part. When `res.preview` is true (an admin's private
 * preview) the intro carries the preview line.
 */
export function PersonalSlideView({ slide, res, cardUrl }: PersonalSlideViewProps) {
  const d = res.data;
  const page = titlesPage(slide);
  if (page !== null) return <TitlesSlideView titles={d.titles} page={page} />;
  switch (slide) {
    case "intro":
      return (
        <Slide label={`wrapped ${d.year}`}>
          <Readout value={String(d.year)} />
          <Big>{res.displayName}</Big>
          <Nar>This is your year on the server, as the bot saw it. Swipe up to go on.</Nar>
          <PreviewNote preview={res.preview === true} />
        </Slide>
      );
    case "messages": {
      const ch = d.topChannelId !== null ? channelParts(res.topChannelName, res.topChannelParentName) : null;
      return (
        <Slide label="messages">
          <Readout value={formatNumber(d.messages)} />
          <Nar>
            You wrote {plural(d.messages, "message", "messages")} this year
            {d.busiestDay ? `, most of them on ${capitalise(d.busiestDay)}s` : ""}.
          </Nar>
          <Stats
            items={[
              { label: "level", value: String(d.xpLevel) },
              d.busiestDay !== null && { label: "busiest day", value: d.busiestDay },
              ch && { label: "top channel", value: ch.label, note: ch.sub },
            ]}
          />
        </Slide>
      );
    }
    case "hour": {
      const h = d.busiestHour ?? 0;
      return (
        <Slide label="busiest hour, utc">
          <Readout value={hourLabel(h)} />
          <HourColumns hour={h} hourly={hourlyOf(d)} />
          <Nar>{hourLine(h)} All times are UTC.</Nar>
        </Slide>
      );
    }
    case "emoji": {
      const top = d.topEmoji[0];
      if (!top) return null;
      return (
        <Slide label="top emoji">
          <EmojiReadout emoji={top.emoji} name={top.name} />
          <Nar>You reached for it {plural(top.count, "time", "times")}.</Nar>
          {d.topEmoji.length > 1 && (
            <Rank rows={d.topEmoji.map((e) => ({ label: <EmojiCell emoji={e.emoji} name={e.name} />, value: e.count }))} />
          )}
        </Slide>
      );
    }
    case "voice": {
      const h = d.voiceHours ?? 0;
      const days = Math.floor(h / 24);
      return (
        <Slide label="voice">
          <Readout value={hours(h)} unit="h" tone="c6" />
          <Nar>
            You spent {hours(h)} {h === 1 ? "hour" : "hours"} in voice this year.
            {days >= 1 ? ` That is ${plural(days, "whole day", "whole days")} of talking.` : ""}
          </Nar>
        </Slide>
      );
    }
    case "soulmate": {
      const voice = d.voiceHours !== null;
      const other = d.mostRepliedToId !== null && d.mostRepliedToId !== d.soulmateId;
      const repliedName = res.mostRepliedToName ?? "a member who left";
      if (d.soulmateId === null) {
        return (
          <Slide label="most replied to">
            <Big>{repliedName}</Big>
            <Nar>You replied to them more than anyone.</Nar>
          </Slide>
        );
      }
      return (
        <Slide label="soulmate">
          <Big>{res.soulmateName ?? "a member who left"}</Big>
          <Nar>
            {voice
              ? "You replied to, mentioned and shared calls with them more than anyone."
              : "You replied to and mentioned them more than anyone."}
          </Nar>
          {other && <Stats items={[{ label: "most replied to", value: repliedName }]} />}
        </Slide>
      );
    }
    case "club": {
      const c = d.club;
      if (!c) return null;
      const of = `of ${plural(c.clubs, "club", "clubs")}`;
      return (
        <Slide label="your club">
          <Big>{c.name}</Big>
          <Nar>
            You run {c.name}. It finished {ordinal(c.messagesRank)} {of} by messages.
          </Nar>
          <Stats
            items={[
              { label: "members", value: formatNumber(c.members), note: `${ordinal(c.membersRank)} ${of}` },
              { label: "messages", value: formatNumber(c.messages), note: `${ordinal(c.messagesRank)} ${of}` },
              c.voiceRank !== null && { label: "voice", value: ordinal(c.voiceRank), note: of },
            ]}
          />
        </Slide>
      );
    }
    case "president": {
      const p = d.presidency;
      if (!p) return null;
      return (
        <Slide label="presidency">
          <Readout value={formatNumber(p.daysInOffice)} unit={p.daysInOffice === 1 ? "day" : "days"} />
          <Nar>
            You held the chair for {plural(p.daysInOffice, "day", "days")}
            {p.terms > 1 ? ` over ${formatNumber(p.terms)} terms` : ""}.
          </Nar>
          <Stats
            items={[
              p.votes !== null && {
                label: "votes",
                value: formatNumber(p.votes),
                note: p.votePercent !== null ? `${p.votePercent}% of the vote` : undefined,
              },
              { label: "messages in office", value: formatNumber(p.messagesInOffice), note: `${hours(p.perDay)} a day` },
              p.topEmojiInOffice !== null && {
                label: "emoji in office",
                value: <EmojiCell emoji={p.topEmojiInOffice} name={emojiName(p.topEmojiInOffice, d.topEmoji)} />,
              },
            ]}
          />
          <MirrorPair percent={p.serverActivityPercent} them="your terms" />
          <Nar>{activityLine(p.serverActivityPercent)}</Nar>
        </Slide>
      );
    }
    case "outro":
      return (
        <Slide label={`that was ${d.year}`} fill>
          <StoryCard src={cardUrl} alt={`wrapped card, ${d.year}`} />
          <Nar>That was your year. Save the card, or send the link to someone.</Nar>
        </Slide>
      );
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* The server story                                                                                  */

/** Props of {@link ServerSlideView}. */
export interface ServerSlideViewProps {
  /** The slide to draw (from `serverSlides`). */
  slide: string;
  /** The server snapshot. */
  data: ServerWrapped;
  /** True for an admin's private preview (the response's `preview`); the intro then says so. */
  preview?: boolean;
  /** The server card PNG URL for the outro. */
  cardUrl: string;
}

/**
 * One slide of the server story. Only the best pair, the best club's founder, the year's first writer,
 * the people in the longest call and the author of the most reacted message are named, by display
 * name. Voice figures are left out while they are null (the longest call also while voice is not
 * ready), and every new part is skipped when an older snapshot lacks it. A stored `president` is no
 * longer drawn. A preview's intro carries the preview line.
 */
export function ServerSlideView({ slide, data: d, preview = false, cardUrl }: ServerSlideViewProps) {
  switch (slide) {
    case "intro":
      return (
        <Slide label={`wrapped ${d.year}`}>
          <Readout value={String(d.year)} />
          <Big>the server</Big>
          <Nar>This is the server's year, all of it, as the bot saw it. Swipe up to go on.</Nar>
          <PreviewNote preview={preview} />
        </Slide>
      );
    case "totals":
      return (
        <Slide label="totals">
          <Readout value={formatNumber(d.messages)} />
          <Nar>
            {plural(d.speakers, "of you", "of you")} wrote {plural(d.messages, "message", "messages")}
            {d.voiceHours !== null ? ` and spent ${hours(d.voiceHours)} hours in voice` : ""}.
          </Nar>
          <Stats
            items={[
              { label: "messages", value: formatNumber(d.messages) },
              { label: "speakers", value: formatNumber(d.speakers) },
              d.voiceHours !== null && { label: "voice hours", value: hours(d.voiceHours) },
            ]}
          />
        </Slide>
      );
    case "emoji": {
      const top = d.topEmoji[0];
      const unused =
        d.unusedCustomEmoji === 0
          ? "Every custom emoji got used at least once."
          : `${d.unusedCustomEmoji === 1 ? "One custom emoji" : `${formatNumber(d.unusedCustomEmoji)} custom emoji`} went unused all year.`;
      const rows = d.topEmoji.slice(0, SERVER_EMOJI_SHOWN);
      const total = d.totalEmojiUses ?? null;
      return (
        <Slide label="emoji">
          {top ? <EmojiReadout emoji={top.emoji} name={top.name} /> : <Big>no emoji</Big>}
          {rows.length > 0 && (
            <Rank rows={rows.map((e) => ({ label: <EmojiCell emoji={e.emoji} name={e.name} />, value: e.count }))} />
          )}
          <Nar>
            {top ? "" : "Nobody reached for an emoji this year. "}
            {total !== null && total > 0 ? `The server reached for an emoji ${plural(total, "time", "times")}. ` : ""}
            {unused}
          </Nar>
        </Slide>
      );
    }
    case "channels": {
      const rows = d.topChannels.map((c) => {
        const parts = channelParts(c.name, c.parentName);
        return { label: parts.label, sub: parts.sub, value: c.count };
      });
      return (
        <Slide label="channels">
          {rows.length > 0 ? <Rank rows={rows} /> : null}
          <Nar>{rows[0] ? `The loudest room was ${rows[0].label}.` : "Nobody wrote in a channel this year."}</Nar>
        </Slide>
      );
    }
    case "rhythm": {
      const quiet = d.quietestHour ?? null;
      return (
        <Slide label="rhythm, utc">
          {d.busiestHour !== null && (
            <>
              <Readout value={hourLabel(d.busiestHour)} />
              <HourColumns hour={d.busiestHour} hourly={hourlyOf(d)} />
            </>
          )}
          <Nar>
            {d.busiestHour !== null ? `The server peaked at ${hourLabel(d.busiestHour)} UTC` : "The server had no busiest hour"}
            {d.busiestWeekday ? `, and ${capitalise(d.busiestWeekday)}s were the busiest.` : "."}
            {quiet !== null ? ` It was quietest at ${hourLabel(quiet)}.` : ""}
          </Nar>
          {quiet !== null && (
            <Stats
              items={[
                d.busiestHour !== null && { label: "busiest hour", value: hourLabel(d.busiestHour) },
                { label: "quietest hour", value: hourLabel(quiet) },
              ]}
            />
          )}
        </Slide>
      );
    }
    case "days": {
      const busy = d.busiestDay ?? null;
      const quiet = d.quietestDay ?? null;
      const talk = d.mostTalkersDay ?? null;
      const run = d.longestRun ?? null;
      if (!busy && !quiet && !talk && !run) return null;
      return (
        <Slide label="days">
          {busy && (
            <>
              <Readout value={formatIsoDate(busy.date, false)} />
              <Nar>
                The busiest day was {formatIsoDate(busy.date)}, with {plural(busy.messages, "message", "messages")}.
              </Nar>
            </>
          )}
          <Stats
            items={[
              quiet && {
                label: "quietest day",
                value: formatIsoDate(quiet.date),
                note: plural(quiet.messages, "message", "messages"),
              },
              talk && {
                label: "most talkers",
                value: formatIsoDate(talk.date),
                note: `${plural(talk.talkers, "member", "members")} wrote`,
              },
              run && { label: "longest run", value: plural(run.days, "day", "days"), note: formatIsoRange(run.from, run.to) },
            ]}
          />
          {run && run.days > 1 && (
            <Nar>For {plural(run.days, "day", "days")} in a row, someone always had something to say.</Nar>
          )}
        </Slide>
      );
    }
    case "pair": {
      const p = d.bestPair;
      if (!p) return null;
      const a = p.aName ?? "someone";
      const b = p.bName ?? "someone";
      return (
        <Slide label="the best pair">
          <Big>
            {a} <span className="c4">&amp;</span> {b}
          </Big>
          <Nar>
            {a} and {b} replied to each other {plural(p.replies, "time", "times")}
            {p.voiceHours !== null ? ` and spent ${hours(p.voiceHours)} hours in calls together` : ""}.
          </Nar>
          <Stats
            items={[
              { label: "replies", value: formatNumber(p.replies) },
              p.voiceHours !== null && { label: "voice hours", value: hours(p.voiceHours) },
            ]}
          />
        </Slide>
      );
    }
    case "club": {
      const c = d.bestClub;
      if (!c) return null;
      return (
        <Slide label="the best club">
          <Big>{c.name}</Big>
          <Nar>
            {c.name} was the loudest club{c.founderName ? `, founded by ${c.founderName}` : ""}.
          </Nar>
          <Stats
            items={[
              { label: "messages", value: formatNumber(c.messages) },
              { label: "members", value: formatNumber(c.members) },
              c.founderName !== null && { label: "founder", value: c.founderName },
            ]}
          />
        </Slide>
      );
    }
    case "records": {
      const call = d.voiceReady ? (d.longestCall ?? null) : null;
      const first = d.firstMessage ?? null;
      const eoy = d.emojiOfTheYear ?? null;
      const rising = d.risingChannel ?? null;
      const ch = rising ? channelParts(rising.name, rising.parentName) : null;
      if (!call && !first && !eoy && !rising) return null;
      return (
        <Slide label="records">
          {first && (
            <Nar>
              {first.name ?? "Someone who has since left"} opened the year on {formatUtcDate(first.at)} at{" "}
              {formatUtcTime(first.at)} UTC.
            </Nar>
          )}
          <Stats
            items={[
              call && {
                label: "longest call",
                value: minutesLabel(call.minutes),
                note: namesLine(call.names) || undefined,
              },
              eoy && {
                label: "emoji of the year",
                value: <EmojiCell emoji={eoy.emoji} name={eoy.name} size={32} />,
                note: `${formatNumber(eoy.firstHalf)} uses, then ${formatNumber(eoy.secondHalf)}`,
              },
              ch &&
                rising && {
                  label: "rising channel",
                  value: ch.label,
                  note: [ch.sub, `${sharePercent(rising.fromShare)} to ${sharePercent(rising.toShare)} of messages`]
                    .filter(Boolean)
                    .join(", "),
                },
            ]}
          />
          {eoy && <Nar>The emoji of the year is the one that rose fastest from the first half to the second.</Nar>}
        </Slide>
      );
    }
    case "message": {
      const m = d.mostReactedMessage ?? null;
      if (!m) return null;
      const who = m.authorName ?? "Someone who has since left";
      const where = m.channelName ? `#${m.channelName}` : "a channel";
      // Fitted to the slide's box (MessageSlide): the slide never scrolls.
      return (
        <Slide label="the most reacted message" fill>
          <MessageSlide
            value={m}
            header={<Readout value={formatNumber(m.reactions)} unit={m.reactions === 1 ? "reaction" : "reactions"} />}
            footer={
              <Nar>
                {who} wrote it in {where} on {formatUtcDate(m.at)}, and {plural(m.reactions, "member", "members")} reacted.
              </Nar>
            }
            compactCount={plural(m.reactions, "reaction", "reactions")}
            compactRest={`${m.authorName ?? "someone who has since left"} in ${where} · ${formatUtcDate(m.at)}`}
          />
        </Slide>
      );
    }
    case "outro":
      return (
        <Slide label={`that was ${d.year}`} fill>
          <StoryCard src={cardUrl} alt={`server wrapped card, ${d.year}`} />
          <Nar>
            Your own envelope is in your DMs, if you opted in. If it is not there, type{" "}
            <span className="c3">/wrapped me</span> on the server.
          </Nar>
        </Slide>
      );
    default:
      return null;
  }
}
