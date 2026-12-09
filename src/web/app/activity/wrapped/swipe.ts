/**
 * Swiping between Wrapped slides with a dither reveal: drag up for the next slide, down for the
 * previous one. The slides never move; the incoming slide is uncovered through a dithered circle that
 * grows from where the finger went down (from the middle of the slide when there is no finger:
 * autoplay, keys, the wheel, the hidden buttons), in discrete levels that follow the drag's travel. A
 * release commits by distance or by speed, or springs back; the remaining levels then step on a
 * timer, never eased.
 *
 * The dither maths follow fishnet's realm transition (`src/lib/onesoul/transition.ts` and
 * `transition-mask.ts` in github.com/Kex1016/fishnet): a 4x4 Bayer matrix and a threshold over a band
 * that moves out from the origin, the distance measured to the farthest corner.
 *
 * Everything above the "DOM" section is pure and tested with `bun test` (`swipe.test.ts`). The DOM
 * section draws a mask sprite sheet on a canvas and applies one frame to an element; `StoryFrame` in
 * `slides.tsx` drives it.
 *
 * @module
 */
import { bayer } from "../../ui/dither.ts";
import { keyAction, type KeyAction } from "./story.ts";

/** The swipe's tuning, as approved with the mockup (`scratch/mockup/swipe-dither.html` of the plan). */
export const SWIPE = {
  /** One dither cell, in CSS pixels. */
  cell: 8,
  /** Levels from nothing uncovered (0) to all of it (`levels`); a sheet has `levels + 1` frames. */
  levels: 16,
  /** Width of the dithered band at the edge of the circle, as a share of the distance to the farthest corner. */
  band: 0.22,
  /** Drag travel that uncovers the whole slide, as a share of the slide height. */
  travel: 0.55,
  /** A release at or past this share of the travel commits. */
  commit: 0.33,
  /** A release at least this fast in the drag direction commits, in px/ms. */
  flick: 0.45,
  /** A release pulling back faster than this, in px/ms, never commits. */
  pullBack: 0.3,
  /** Vertical movement that decides a drag's direction, in px. */
  decidePx: 6,
  /** A drag still mostly horizontal after this much movement is ignored, in px. */
  axisPx: 12,
  /** Window of pointer samples the release speed is measured over, in ms. */
  velocityMs: 110,
  /** Fastest and slowest interval between the remaining levels after a release, in ms. */
  stepMinMs: 14,
  stepMaxMs: 56,
  /** How much a step interval shortens per px/ms of release speed, in ms. */
  stepPerSpeed: 34,
  /** At the first or the last slide the reveal stops at this share (a small bounce). */
  bounce: 0.14,
  /** The speed autoplay, the arrow keys and the wheel step at: a medium flick, in px/ms. */
  medium: 0.8,
  /** The speed a bounce springs back at, in px/ms. */
  bounceBack: 0.4,
  /** A wheel gesture is over after this long without wheel events, in ms. */
  wheelQuietMs: 450,
  /** Wheel delta that makes a gesture a move, in px. */
  wheelPx: 30,
  /** Sprite frames per row of a sheet. */
  perRow: 4,
  /** Sheets kept in the cache (one per box size and snapped origin). */
  cached: 4,
} as const;

/** Which slide a transition uncovers: `next` (a drag up) or `prev` (a drag down). */
export type SwipeDir = "next" | "prev";

/** +1 for `next` (a higher slide index), -1 for `prev`. */
export function dirSign(dir: SwipeDir): 1 | -1 {
  return dir === "next" ? 1 : -1;
}

/* ------------------------------------------------------------------------------------------------ */
/* The dither                                                                                        */

/**
 * Whether a cell is uncovered at a progress. The band sweeps out from the origin (distance 0) to past
 * the farthest corner as `t` goes from 0 to 1; inside the band a cell is lit when its position in the
 * band is above its Bayer threshold, so the circle's edge is ordered dither. `t <= 0` lights nothing
 * and `t >= 1` lights everything.
 *
 * @param t - Progress, 0 to 1.
 * @param d - The cell's distance from the origin, 0 to 1 (see {@link radialDistance}).
 * @param x - The cell's column (for the Bayer matrix).
 * @param y - The cell's row.
 * @param band - The band width ({@link SWIPE}.band).
 */
export function litAt(t: number, d: number, x: number, y: number, band: number): boolean {
  if (t <= 0) return false;
  if (t >= 1) return true;
  return (t * (1 + band) - d) / band > bayer(x, y);
}

/** A point in a slide box, in CSS px from its top left corner. */
export interface Point {
  x: number;
  y: number;
}

/**
 * The distance from an origin to the farthest corner of a box (at least 1), the radius at which the
 * circle has covered everything.
 *
 * @param o - The origin.
 * @param width - The box width.
 * @param height - The box height.
 */
export function farCorner(o: Point, width: number, height: number): number {
  return Math.max(Math.hypot(o.x, o.y), Math.hypot(width - o.x, o.y), Math.hypot(o.x, height - o.y), Math.hypot(width - o.x, height - o.y), 1);
}

/**
 * A point's distance from the origin over the distance to the farthest corner: 0 at the origin, 1 at
 * the farthest corner.
 *
 * @param x - The point's x.
 * @param y - The point's y.
 * @param o - The origin.
 * @param far - {@link farCorner} for the origin and box.
 */
export function radialDistance(x: number, y: number, o: Point, far: number): number {
  return Math.hypot(x - o.x, y - o.y) / far;
}

/**
 * Keeps an origin inside the box and snaps it to the centre of its dither cell, so nearby presses
 * share one cached sheet. A missing or non-finite origin is the middle of the box.
 *
 * @param o - Where the finger went down, from the box's top left, or null without a finger.
 * @param width - The box width.
 * @param height - The box height.
 * @param cell - The cell size.
 */
export function snapOrigin(o: Point | null, width: number, height: number, cell: number = SWIPE.cell): Point {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const x = o && Number.isFinite(o.x) ? o.x : w / 2;
  const y = o && Number.isFinite(o.y) ? o.y : h / 2;
  const snap = (v: number, max: number) => {
    const c = Math.min(Math.max(0, Math.ceil(max / cell) - 1), Math.max(0, Math.floor(Math.min(max, Math.max(0, v)) / cell)));
    return (c + 0.5) * cell;
  };
  return { x: snap(x, w), y: snap(y, h) };
}

/**
 * Quantises a progress to a level, `0..levels`, rounding to the nearest.
 *
 * @param t - Progress (clamped to 0..1).
 * @param levels - Levels in a full reveal.
 */
export function levelOf(t: number, levels: number = SWIPE.levels): number {
  if (!(t > 0)) return 0;
  return Math.round(Math.min(1, t) * levels);
}

/** The cell grid a slide box is cut into. */
export interface MaskGrid {
  /** Columns of cells (the width over the cell size, rounded up). */
  cols: number;
  /** Rows of cells. */
  rows: number;
  /** Cell size, in CSS px. */
  cell: number;
  /** The box size, in CSS px. */
  width: number;
  height: number;
}

/**
 * The grid for a slide box: enough cells to cover it.
 *
 * @param width - The box width, in CSS px.
 * @param height - The box height, in CSS px.
 * @param cell - Cell size.
 */
export function maskGrid(width: number, height: number, cell: number = SWIPE.cell): MaskGrid {
  return { cols: Math.max(1, Math.ceil(width / cell)), rows: Math.max(1, Math.ceil(height / cell)), cell, width, height };
}

/**
 * For every cell, row by row, the first level at which it is lit ({@link litAt} at `level / levels`),
 * from 1 to `levels`. A cell is lit at every level from that one on, so the frames only ever grow. One
 * pass over the cells serves every frame of a sheet.
 *
 * @param grid - The cell grid.
 * @param origin - The circle's centre, in CSS px.
 * @param levels - Levels in a full reveal.
 * @param band - The band width.
 */
export function firstLevels(grid: MaskGrid, origin: Point, levels: number = SWIPE.levels, band: number = SWIPE.band): Uint8Array {
  const out = new Uint8Array(grid.cols * grid.rows);
  const far = farCorner(origin, grid.width, grid.height);
  for (let y = 0; y < grid.rows; y++) {
    const yc = (y + 0.5) * grid.cell;
    for (let x = 0; x < grid.cols; x++) {
      const d = radialDistance((x + 0.5) * grid.cell, yc, origin, far);
      let k = 1;
      while (k < levels && !litAt(k / levels, d, x, y, band)) k++;
      out[y * grid.cols + x] = k;
    }
  }
  return out;
}

/**
 * One mask frame: 1 for every cell uncovered at `level / levels`, row by row. Level 0 is all 0, the
 * last level all 1, and a cell once lit stays lit at every higher level.
 *
 * @param grid - The cell grid.
 * @param origin - The circle's centre.
 * @param level - The level, `0..levels`.
 * @param levels - Levels in a full reveal.
 * @param band - The band width.
 */
export function maskFrame(grid: MaskGrid, origin: Point, level: number, levels: number = SWIPE.levels, band: number = SWIPE.band): Uint8Array {
  const first = firstLevels(grid, origin, levels, band);
  return first.map((k) => (level >= k && level > 0 ? 1 : 0));
}

/** Where the frames sit in a sprite sheet: one pixel per cell, {@link SWIPE}.perRow frames a row. */
export interface SheetLayout {
  /** The cell grid of one frame. */
  grid: MaskGrid;
  /** Frames in the sheet (`levels + 1`). */
  frames: number;
  /** Frames per sheet row. */
  perRow: number;
  /** Sheet rows of frames. */
  sheetRows: number;
  /** The sheet's size in image pixels. */
  width: number;
  height: number;
}

/**
 * The layout of a sheet for a grid.
 *
 * @param grid - The cell grid.
 * @param levels - Levels in a full reveal.
 * @param perRow - Frames a row.
 */
export function sheetLayout(grid: MaskGrid, levels: number = SWIPE.levels, perRow: number = SWIPE.perRow): SheetLayout {
  const frames = levels + 1;
  const sheetRows = Math.ceil(frames / perRow);
  return { grid, frames, perRow, sheetRows, width: grid.cols * perRow, height: grid.rows * sheetRows };
}

/**
 * Writes the whole sheet's alpha into RGBA pixels (255 uncovered, 0 covered; colour left 0): frame
 * `k` shows the cells lit at level `k`. Writes into `rgba` when given (an `ImageData`'s data), so the
 * canvas path allocates nothing else.
 *
 * @param layout - The sheet layout.
 * @param origin - The circle's centre.
 * @param rgba - Output, `width * height * 4` bytes; a new array when omitted.
 * @param band - The band width.
 */
export function sheetPixels(
  layout: SheetLayout,
  origin: Point,
  rgba: Uint8ClampedArray = new Uint8ClampedArray(layout.width * layout.height * 4),
  band: number = SWIPE.band,
): Uint8ClampedArray {
  const { grid, frames, perRow, width } = layout;
  const first = firstLevels(grid, origin, frames - 1, band);
  for (let k = 1; k < frames; k++) {
    const ox = (k % perRow) * grid.cols;
    const oy = Math.floor(k / perRow) * grid.rows;
    for (let y = 0; y < grid.rows; y++) {
      const row = y * grid.cols;
      let p = ((oy + y) * width + ox) * 4 + 3;
      for (let x = 0; x < grid.cols; x++, p += 4) rgba[p] = first[row + x]! <= k ? 255 : 0;
    }
  }
  return rgba;
}

/**
 * The CSS `mask-size` and `mask-position` that show frame `k` of a sheet scaled up to the cell size.
 *
 * @param layout - The sheet layout.
 * @param k - The frame (clamped to the sheet).
 */
export function frameMask(layout: SheetLayout, k: number): { size: string; position: string } {
  const f = Math.min(layout.frames - 1, Math.max(0, Math.round(k)));
  const { cols, rows, cell } = layout.grid;
  const col = f % layout.perRow;
  const row = Math.floor(f / layout.perRow);
  return {
    size: `${layout.width * cell}px ${layout.height * cell}px`,
    position: `${-col * cols * cell}px ${-row * rows * cell}px`,
  };
}

/**
 * The cache key of a sheet: the box size and the snapped origin.
 *
 * @param width - The box width.
 * @param height - The box height.
 * @param origin - A snapped origin ({@link snapOrigin}).
 */
export function sheetKey(width: number, height: number, origin: Point): string {
  return `${Math.round(width)}x${Math.round(height)}@${origin.x},${origin.y}`;
}


/* ------------------------------------------------------------------------------------------------ */
/* The gesture                                                                                       */

/** What the first movement of a press means. */
export type DragAxis = "pending" | "vertical" | "ignore";

/**
 * Decides a press's axis from its movement so far: vertical once it moved more than
 * {@link SWIPE}.decidePx up or down and at least as far as sideways; ignored when it moved more than
 * {@link SWIPE}.axisPx and is still mostly sideways; otherwise not decided yet.
 *
 * @param dx - Horizontal movement since the press, in px.
 * @param dy - Vertical movement since the press, in px.
 */
export function dragAxis(dx: number, dy: number): DragAxis {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ay > SWIPE.decidePx && ay >= ax) return "vertical";
  if (Math.hypot(dx, dy) > SWIPE.axisPx) return "ignore";
  return "pending";
}

/** A drag's split between scrolling the slide and the transition. */
export interface Handoff {
  /** The slide's new scroll offset. */
  scrollTop: number;
  /**
   * Travel driving the transition, in px: positive toward the next slide (the finger going up),
   * negative toward the previous one, 0 while the drag only scrolls.
   */
  overflow: number;
}

/**
 * Splits one pointer move between scrolling the slide and the transition. A move first gives back any
 * transition travel in the other direction, then scrolls the slide as far as it can, and only the rest
 * becomes transition travel. So a drag on a tall slide scrolls it to its edge first, a drag that
 * starts at the edge swipes at once, and pulling back first closes the reveal and then scrolls.
 *
 * @param delta - The move in scroll units: positive when the finger goes up (`previousY - y`).
 * @param overflow - Transition travel so far (see {@link Handoff}.overflow).
 * @param scrollTop - The slide's scroll offset.
 * @param maxScroll - Its largest scroll offset (`scrollHeight - clientHeight`, 0 when it fits).
 */
export function handoff(delta: number, overflow: number, scrollTop: number, maxScroll: number): Handoff {
  let rest = delta;
  let over = overflow;
  // Give back travel in the other direction first.
  if (over !== 0 && Math.sign(rest) !== Math.sign(over)) {
    const next = over + rest;
    if (Math.sign(next) === Math.sign(over) || next === 0) return { scrollTop, overflow: next };
    rest = next;
    over = 0;
  }
  if (over !== 0) return { scrollTop, overflow: over + rest };
  const max = Math.max(0, maxScroll);
  const top = Math.min(max, Math.max(0, scrollTop + rest));
  return { scrollTop: top, overflow: rest - (top - scrollTop) };
}

/**
 * Whether a slide can still scroll toward a direction (a pixel of slack for fractional offsets).
 *
 * @param scrollTop - Its scroll offset.
 * @param maxScroll - Its largest scroll offset.
 * @param sign - +1 down the slide (toward next), -1 up.
 */
export function canScroll(scrollTop: number, maxScroll: number, sign: number): boolean {
  if (sign > 0) return scrollTop < maxScroll - 1;
  if (sign < 0) return scrollTop > 1;
  return false;
}

/**
 * The level a drag shows: its travel over {@link SWIPE}.travel of the height, quantised; at the first
 * or last slide (no target) capped at the {@link SWIPE}.bounce share.
 *
 * @param along - Travel in the drag's direction, in px (negative counts as 0).
 * @param height - The slide height.
 * @param hasTarget - False at the first slide going back or the last slide going on.
 * @param levels - Levels in a full reveal.
 */
export function dragLevel(along: number, height: number, hasTarget: boolean, levels: number = SWIPE.levels): number {
  if (!(height > 0) || !(along > 0)) return 0;
  let t = Math.min(1, along / (height * SWIPE.travel));
  if (!hasTarget) t = Math.min(t, SWIPE.bounce);
  return levelOf(t, levels);
}

/** The most levels a bounce shows. */
export function bounceLevels(levels: number = SWIPE.levels): number {
  return levelOf(SWIPE.bounce, levels);
}

/** One pointer sample: time and y, in ms and px. */
export interface Sample {
  t: number;
  y: number;
}

/**
 * Drops samples older than {@link SWIPE}.velocityMs before the newest, always keeping two.
 *
 * @param samples - Oldest first; changed in place and returned.
 */
export function trimSamples(samples: Sample[]): Sample[] {
  const last = samples[samples.length - 1];
  if (!last) return samples;
  while (samples.length > 2 && last.t - samples[0]!.t > SWIPE.velocityMs) samples.shift();
  return samples;
}

/**
 * The finger's speed in a direction over the samples, in px/ms: positive when it moves the way the
 * direction goes (up for `next`), negative when it pulls back, 0 without two samples apart in time.
 *
 * @param samples - Oldest first.
 * @param dir - The drag's direction.
 */
export function releaseSpeed(samples: readonly Sample[], dir: SwipeDir): number {
  const a = samples[0];
  const b = samples[samples.length - 1];
  if (!a || !b || !(b.t > a.t)) return 0;
  return (-(b.y - a.y) * dirSign(dir)) / (b.t - a.t);
}

/** What a release does: finish the transition, or step back. */
export type Release = "commit" | "back";

/**
 * Decides a release. It commits when there is a slide to go to, the gesture was not cancelled, the
 * finger is not pulling back faster than {@link SWIPE}.pullBack, and either the reveal is at least
 * {@link SWIPE}.commit of the way or the release is a flick of at least {@link SWIPE}.flick px/ms with
 * something uncovered.
 *
 * @param level - The level shown at release.
 * @param speed - The release speed in the drag direction ({@link releaseSpeed}).
 * @param hasTarget - False at the first or last slide (a bounce always goes back).
 * @param cancelled - True for `pointercancel`.
 * @param levels - Levels in a full reveal.
 */
export function releaseDecision(
  level: number,
  speed: number,
  hasTarget: boolean,
  cancelled: boolean,
  levels: number = SWIPE.levels,
): Release {
  if (!hasTarget || cancelled || !(levels > 0)) return "back";
  const t = level / levels;
  if (!(speed > -SWIPE.pullBack)) return "back";
  if (t >= SWIPE.commit || (speed >= SWIPE.flick && t > 0.02)) return "commit";
  return "back";
}

/**
 * The interval between the remaining levels after a release: `56 - speed * 34` ms, kept within 14
 * and 56, so a faster release finishes faster. A negative speed counts as 0.
 *
 * @param speed - The release speed, in px/ms.
 */
export function stepInterval(speed: number): number {
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  return Math.min(SWIPE.stepMaxMs, Math.max(SWIPE.stepMinMs, SWIPE.stepMaxMs - s * SWIPE.stepPerSpeed));
}

/** Where a wheel gesture is. */
export interface WheelState {
  /** Delta gathered in the current gesture. */
  acc: number;
  /** Time of the last wheel event, in ms. */
  last: number;
  /** True once the gesture has moved or scrolled: the rest of it does nothing. */
  spent: boolean;
}

/** A fresh {@link WheelState}. */
export const WHEEL_IDLE: WheelState = { acc: 0, last: -Infinity, spent: false };

/**
 * One wheel event. A gesture is a run of wheel events less than {@link SWIPE}.wheelQuietMs apart.
 * While the slide can scroll that way the browser scrolls it (`native`) and the gesture is spent, so
 * its momentum never runs on into a slide change. Otherwise the gesture's delta adds up, and once past
 * {@link SWIPE}.wheelPx it moves one slide (`move`, +1 or -1) and is spent.
 *
 * @param s - The state before the event.
 * @param deltaY - The event's vertical delta, in px.
 * @param now - The event time, in ms.
 * @param scrollable - Whether the slide can scroll in the delta's direction.
 */
export function wheelStep(
  s: WheelState,
  deltaY: number,
  now: number,
  scrollable: boolean,
): { state: WheelState; native: boolean; move: 0 | 1 | -1 } {
  const fresh = now - s.last >= SWIPE.wheelQuietMs;
  const base: WheelState = fresh ? { acc: 0, last: now, spent: false } : { ...s, last: now };
  if (scrollable) return { state: { ...base, acc: 0, spent: true }, native: true, move: 0 };
  if (base.spent) return { state: base, native: false, move: 0 };
  const acc = base.acc + deltaY;
  if (Math.abs(acc) > SWIPE.wheelPx) return { state: { acc: 0, last: now, spent: true }, native: false, move: acc > 0 ? 1 : -1 };
  return { state: { ...base, acc }, native: false, move: 0 };
}

/**
 * Maps a key to a story action: the up and down arrows move like a swipe (down goes on, up goes back),
 * everything else as in `keyAction` (left and right arrows, Space).
 *
 * @param key - The event's `key`.
 */
export function swipeKey(key: string): KeyAction | null {
  if (key === "ArrowDown") return "next";
  if (key === "ArrowUp") return "prev";
  return keyAction(key);
}

/** Lines of a slide an up or down arrow scrolls before it moves to another slide, in px. */
export const KEY_SCROLL_PX = 48;

/* ------------------------------------------------------------------------------------------------ */
/* DOM                                                                                               */

/** A drawn sprite sheet: its layout and a URL of the PNG. */
export interface Sheet {
  layout: SheetLayout;
  url: string;
}

/** The one canvas every sheet is drawn on (created on first use). */
let sheetCanvas: HTMLCanvasElement | null = null;

/**
 * Draws the sheet for a box size and origin on a canvas, one pixel per cell, and returns it as a PNG
 * data URL: one pass over the cells ({@link firstLevels}), one `putImageData`, one `toDataURL`.
 * Returns null when there is no canvas or drawing fails, so the caller falls back.
 *
 * @param width - The slide box width, in CSS px.
 * @param height - Its height.
 * @param origin - The circle's centre, snapped ({@link snapOrigin}).
 */
export function drawSheet(width: number, height: number, origin: Point): Sheet | null {
  try {
    if (!(width > 0) || !(height > 0)) return null;
    const layout = sheetLayout(maskGrid(width, height));
    const canvas = (sheetCanvas ??= document.createElement("canvas"));
    canvas.width = layout.width;
    canvas.height = layout.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const img = ctx.createImageData(layout.width, layout.height);
    sheetPixels(layout, origin, img.data);
    ctx.putImageData(img, 0, 0);
    const url = canvas.toDataURL("image/png");
    return url.startsWith("data:image/png") ? { layout, url } : null;
  } catch {
    return null;
  }
}

/** Whether this browser takes an image as a CSS mask (standard or `-webkit-` prefixed). */
export function masksWork(): boolean {
  try {
    return CSS.supports("mask-image", "url(a.png)") || CSS.supports("-webkit-mask-image", "url(a.png)");
  } catch {
    return false;
  }
}

/** The mask properties {@link showLevel} writes, so {@link clearLevel} can remove them all. */
const MASK_PROPS = [
  "mask-image",
  "mask-size",
  "mask-position",
  "mask-repeat",
  "-webkit-mask-image",
  "-webkit-mask-size",
  "-webkit-mask-position",
  "-webkit-mask-repeat",
  "visibility",
] as const;

/**
 * Shows a layer through frame `level` of a sheet: hidden at level 0, unmasked at the last level,
 * masked in between. Writes inline styles only.
 *
 * @param el - The incoming layer.
 * @param sheet - The direction's sheet, or null for a plain stepped layer without a mask.
 * @param level - The level to show.
 */
export function showLevel(el: HTMLElement, sheet: Sheet | null, level: number): void {
  const s = el.style;
  if (level <= 0) {
    s.setProperty("visibility", "hidden");
    return;
  }
  s.setProperty("visibility", "visible");
  if (!sheet) return;
  const { size, position } = frameMask(sheet.layout, level);
  const image = `url("${sheet.url}")`;
  for (const p of ["", "-webkit-"]) {
    s.setProperty(`${p}mask-image`, image);
    s.setProperty(`${p}mask-size`, size);
    s.setProperty(`${p}mask-position`, position);
    s.setProperty(`${p}mask-repeat`, "no-repeat");
  }
}

/**
 * Removes everything {@link showLevel} wrote.
 *
 * @param el - The layer.
 */
export function clearLevel(el: HTMLElement): void {
  for (const p of MASK_PROPS) el.style.removeProperty(p);
}

/** The part of an element that {@link storyHeld} reads. */
export interface HoldRoot {
  /** First descendant matching `selector`, or null. */
  querySelector(selector: string): unknown;
}

/**
 * Whether something on the slide asks autoplay to wait: an element marked `data-story-hold`, such as the
 * full-size message window. The marker is what an open overlay carries, so a slide change cannot happen
 * behind it; it goes when the overlay closes and autoplay goes on.
 *
 * @param root - The slide area, or null before it is mounted.
 */
export function storyHeld(root: HoldRoot | null): boolean {
  return !!root && root.querySelector("[data-story-hold]") != null;
}
