// Tests of the swipe's pure logic (swipe.ts): the radial dither, the mask frames and sheets, the
// gesture decisions and the wheel.
import { describe, expect, test } from "bun:test";
import { bayer } from "../../ui/dither.ts";
import {
  SWIPE,
  storyHeld,
  WHEEL_IDLE,
  bounceLevels,
  canScroll,
  dragAxis,
  dragLevel,
  farCorner,
  firstLevels,
  frameMask,
  handoff,
  levelOf,
  litAt,
  maskFrame,
  maskGrid,
  radialDistance,
  releaseDecision,
  releaseSpeed,
  sheetKey,
  sheetLayout,
  sheetPixels,
  snapOrigin,
  stepInterval,
  swipeKey,
  trimSamples,
  wheelStep,
} from "./swipe.ts";

/** Lit cells of a frame. */
const count = (f: Uint8Array) => f.reduce((n, v) => n + v, 0);

describe("litAt", () => {
  test("nothing at 0, everything at 1", () => {
    for (let x = 0; x < 4; x++)
      for (let y = 0; y < 4; y++) {
        expect(litAt(0, 0, x, y, 0.22)).toBe(false);
        expect(litAt(1, 1, x, y, 0.22)).toBe(true);
      }
  });
  test("inside the band a cell is lit by its Bayer threshold", () => {
    const band = 0.2;
    const t = 0.5;
    const d = t * (1 + band) - 0.5 * band; // the cell sits at the middle of the band
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) expect(litAt(t, d, x, y, band)).toBe(0.5 > bayer(x, y));
  });
  test("half the cells of a 4x4 block at the middle of the band", () => {
    let lit = 0;
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) if (litAt(0.5, 0.5 * 1.2 - 0.1, x, y, 0.2)) lit++;
    expect(lit).toBe(8);
  });
});

describe("radial distance", () => {
  test("the farthest corner from the origin", () => {
    expect(farCorner({ x: 0, y: 0 }, 30, 40)).toBe(50);
    expect(farCorner({ x: 15, y: 20 }, 30, 40)).toBe(25);
    expect(farCorner({ x: 30, y: 0 }, 30, 40)).toBe(50);
    expect(farCorner({ x: 0, y: 0 }, 0, 0)).toBe(1);
  });
  test("0 at the origin, 1 at the farthest corner", () => {
    const o = { x: 10, y: 10 };
    const far = farCorner(o, 100, 200);
    expect(radialDistance(10, 10, o, far)).toBe(0);
    expect(radialDistance(100, 200, o, far)).toBeCloseTo(1);
    expect(radialDistance(10, 110, o, far)).toBeCloseTo(100 / far);
  });
});

describe("snapOrigin", () => {
  test("snaps to the centre of the press's cell", () => {
    expect(snapOrigin({ x: 13, y: 2 }, 100, 100, 8)).toEqual({ x: 12, y: 4 });
    expect(snapOrigin({ x: 16, y: 31.9 }, 100, 100, 8)).toEqual({ x: 20, y: 28 });
  });
  test("keeps the origin inside the box", () => {
    expect(snapOrigin({ x: -40, y: 500 }, 100, 100, 8)).toEqual({ x: 4, y: 100 });
    expect(snapOrigin({ x: 100, y: 100 }, 100, 100, 8)).toEqual({ x: 100, y: 100 });
  });
  test("the middle without a finger", () => {
    expect(snapOrigin(null, 96, 64, 8)).toEqual({ x: 52, y: 36 });
    expect(snapOrigin({ x: Number.NaN, y: 3 }, 96, 64, 8)).toEqual({ x: 52, y: 4 });
  });
});

describe("levelOf", () => {
  test("rounds progress to the nearest of 16 levels", () => {
    expect(levelOf(0)).toBe(0);
    expect(levelOf(-1)).toBe(0);
    expect(levelOf(Number.NaN)).toBe(0);
    expect(levelOf(1 / 32 - 0.001)).toBe(0);
    expect(levelOf(1 / 32)).toBe(1);
    expect(levelOf(0.5)).toBe(8);
    expect(levelOf(1)).toBe(16);
    expect(levelOf(2)).toBe(16);
    expect(levelOf(0.5, 10)).toBe(5);
  });
});

describe("maskFrame", () => {
  const grid = maskGrid(40, 64, 8); // 5 x 8 cells
  const origins = [snapOrigin({ x: 3, y: 60 }, 40, 64), snapOrigin(null, 40, 64), snapOrigin({ x: 39, y: 0 }, 40, 64)];
  test("the grid covers the box", () => {
    expect(grid).toEqual({ cols: 5, rows: 8, cell: 8, width: 40, height: 64 });
    expect(maskGrid(41, 65, 8)).toMatchObject({ cols: 6, rows: 9 });
  });
  for (const o of origins) {
    test(`from ${o.x},${o.y}: level 0 nothing, the last level all, monotonic growth`, () => {
      expect(count(maskFrame(grid, o, 0))).toBe(0);
      expect(count(maskFrame(grid, o, SWIPE.levels))).toBe(grid.cols * grid.rows);
      let prev = maskFrame(grid, o, 0);
      for (let k = 1; k <= SWIPE.levels; k++) {
        const f = maskFrame(grid, o, k);
        for (let i = 0; i < f.length; i++) if (prev[i]) expect(f[i]).toBe(1);
        expect(count(f)).toBeGreaterThanOrEqual(count(prev));
        prev = f;
      }
    });
    test(`from ${o.x},${o.y}: every frame matches litAt`, () => {
      const far = farCorner(o, grid.width, grid.height);
      for (let k = 0; k <= SWIPE.levels; k++) {
        const f = maskFrame(grid, o, k);
        for (let y = 0; y < grid.rows; y++)
          for (let x = 0; x < grid.cols; x++) {
            const d = radialDistance((x + 0.5) * 8, (y + 0.5) * 8, o, far);
            expect(f[y * grid.cols + x]).toBe(litAt(k / SWIPE.levels, d, x, y, SWIPE.band) ? 1 : 0);
          }
      }
    });
  }
  test("the circle grows from the origin: its cell lights first, the far corner later", () => {
    const o = snapOrigin({ x: 3, y: 60 }, 40, 64); // the bottom left cell
    const first = firstLevels(grid, o);
    const at = (x: number, y: number) => first[y * grid.cols + x]!;
    expect(at(0, 7)).toBe(Math.min(...first));
    expect(at(0, 7)).toBeLessThan(at(4, 0));
  });
});

describe("sheets", () => {
  const grid = maskGrid(24, 32, 8); // 3 x 4 cells
  const layout = sheetLayout(grid);
  const o = snapOrigin(null, 24, 32);
  test("17 frames, four a row, one pixel a cell", () => {
    expect(layout).toMatchObject({ frames: 17, perRow: 4, sheetRows: 5, width: 12, height: 20 });
  });
  test("each frame of the sheet is the mask frame at its level", () => {
    const px = sheetPixels(layout, o);
    for (let k = 0; k < layout.frames; k++) {
      const f = maskFrame(grid, o, k);
      const ox = (k % 4) * grid.cols;
      const oy = Math.floor(k / 4) * grid.rows;
      for (let y = 0; y < grid.rows; y++)
        for (let x = 0; x < grid.cols; x++) expect(px[((oy + y) * layout.width + ox + x) * 4 + 3]).toBe(f[y * grid.cols + x] ? 255 : 0);
    }
  });
  test("frameMask scales the sheet by the cell and offsets to the frame", () => {
    expect(frameMask(layout, 0)).toEqual({ size: "96px 160px", position: "0px 0px" });
    expect(frameMask(layout, 5)).toEqual({ size: "96px 160px", position: "-24px -32px" });
    expect(frameMask(layout, 16)).toEqual({ size: "96px 160px", position: "0px -128px" });
    expect(frameMask(layout, 99).position).toBe("0px -128px");
  });
  test("a 430x900 slide stays small and builds fast", () => {
    const big = sheetLayout(maskGrid(430, 900));
    expect(big.width * big.height).toBeLessThan(130_000); // 216 x 565 image pixels, under 0.5 MB of RGBA
    const t0 = performance.now();
    sheetPixels(big, snapOrigin({ x: 100, y: 700 }, 430, 900));
    expect(performance.now() - t0).toBeLessThan(100);
  });
  test("cache key by size and snapped origin", () => {
    expect(sheetKey(390.4, 600, { x: 12, y: 4 })).toBe("390x600@12,4");
  });
});

describe("dragAxis", () => {
  test("vertical after 6px up or down", () => {
    expect(dragAxis(0, 6)).toBe("pending");
    expect(dragAxis(0, 7)).toBe("vertical");
    expect(dragAxis(3, -7)).toBe("vertical");
    expect(dragAxis(7, 7)).toBe("vertical");
  });
  test("mostly sideways is ignored once past 12px, not before", () => {
    expect(dragAxis(10, 2)).toBe("pending");
    expect(dragAxis(13, 2)).toBe("ignore");
    expect(dragAxis(-13, 6)).toBe("ignore");
    expect(dragAxis(9, 8)).toBe("ignore");
  });
});

describe("handoff", () => {
  test("a slide that fits sends everything to the transition", () => {
    expect(handoff(20, 0, 0, 0)).toEqual({ scrollTop: 0, overflow: 20 });
    expect(handoff(-20, 0, 0, 0)).toEqual({ scrollTop: 0, overflow: -20 });
  });
  test("a tall slide scrolls first, the rest swipes", () => {
    expect(handoff(30, 0, 100, 200)).toEqual({ scrollTop: 130, overflow: 0 });
    expect(handoff(30, 0, 190, 200)).toEqual({ scrollTop: 200, overflow: 20 });
    expect(handoff(-30, 0, 10, 200)).toEqual({ scrollTop: 0, overflow: -20 });
  });
  test("starting at the edge in that direction swipes at once", () => {
    expect(handoff(15, 0, 200, 200)).toEqual({ scrollTop: 200, overflow: 15 });
    expect(handoff(-15, 0, 0, 200)).toEqual({ scrollTop: 0, overflow: -15 });
  });
  test("travel already swiping keeps growing without scrolling", () => {
    expect(handoff(10, 20, 200, 200)).toEqual({ scrollTop: 200, overflow: 30 });
  });
  test("pulling back closes the reveal first, then scrolls", () => {
    expect(handoff(-15, 20, 200, 200)).toEqual({ scrollTop: 200, overflow: 5 });
    expect(handoff(-20, 20, 200, 200)).toEqual({ scrollTop: 200, overflow: 0 });
    expect(handoff(-50, 20, 200, 200)).toEqual({ scrollTop: 170, overflow: 0 });
  });
  test("pulling back past the start on a slide that fits swipes the other way", () => {
    expect(handoff(-50, 20, 0, 0)).toEqual({ scrollTop: 0, overflow: -30 });
  });
  test("canScroll", () => {
    expect(canScroll(0, 0, 1)).toBe(false);
    expect(canScroll(0, 100, 1)).toBe(true);
    expect(canScroll(99.5, 100, 1)).toBe(false);
    expect(canScroll(0, 100, -1)).toBe(false);
    expect(canScroll(50, 100, -1)).toBe(true);
    expect(canScroll(50, 100, 0)).toBe(false);
  });
});

describe("dragLevel", () => {
  const h = 700;
  test("full reveal at 55% of the height", () => {
    expect(dragLevel(0, h, true)).toBe(0);
    expect(dragLevel(-40, h, true)).toBe(0);
    expect(dragLevel(h * 0.55, h, true)).toBe(16);
    expect(dragLevel(h, h, true)).toBe(16);
    expect(dragLevel(h * 0.275, h, true)).toBe(8);
  });
  test("capped to a small bounce without a target", () => {
    expect(bounceLevels()).toBe(2);
    expect(dragLevel(h, h, false)).toBe(2);
    expect(dragLevel(h * 0.55 * 0.06, h, false)).toBe(1);
  });
  test("0 for a box without height", () => {
    expect(dragLevel(100, 0, true)).toBe(0);
  });
});

describe("release", () => {
  test("speed over the samples, in the drag direction", () => {
    const up = [
      { t: 0, y: 500 },
      { t: 100, y: 400 },
    ];
    expect(releaseSpeed(up, "next")).toBe(1);
    expect(releaseSpeed(up, "prev")).toBe(-1);
    expect(releaseSpeed([{ t: 0, y: 1 }], "next")).toBe(0);
    expect(releaseSpeed([], "next")).toBe(0);
  });
  test("samples older than 110 ms are dropped, two always kept", () => {
    const s = [
      { t: 0, y: 0 },
      { t: 50, y: 0 },
      { t: 100, y: 0 },
      { t: 200, y: 0 },
    ];
    expect(trimSamples(s).map((x) => x.t)).toEqual([100, 200]);
    expect(trimSamples([{ t: 0, y: 0 }, { t: 900, y: 0 }]).length).toBe(2);
  });
  test("commits by distance", () => {
    expect(releaseDecision(6, 0, true, false)).toBe("commit"); // 6/16 = 0.375
    expect(releaseDecision(5, 0, true, false)).toBe("back"); // 0.3125
    expect(releaseDecision(16, 0, true, false)).toBe("commit");
  });
  test("commits by a flick with something uncovered", () => {
    expect(releaseDecision(1, 0.45, true, false)).toBe("commit");
    expect(releaseDecision(1, 0.44, true, false)).toBe("back");
    expect(releaseDecision(0, 2, true, false)).toBe("back");
  });
  test("pulling back fast never commits", () => {
    expect(releaseDecision(12, -0.3, true, false)).toBe("back");
    expect(releaseDecision(12, -0.29, true, false)).toBe("commit");
  });
  test("a bounce and a cancelled gesture go back", () => {
    expect(releaseDecision(2, 3, false, false)).toBe("back");
    expect(releaseDecision(16, 3, true, true)).toBe("back");
  });
  test("step interval from speed", () => {
    expect(stepInterval(0)).toBe(56);
    expect(stepInterval(-2)).toBe(56);
    expect(stepInterval(Number.NaN)).toBe(56);
    expect(stepInterval(0.8)).toBeCloseTo(28.8);
    expect(stepInterval(1)).toBe(22);
    expect(stepInterval(5)).toBe(14);
  });
});

describe("wheelStep", () => {
  test("a slide that can scroll scrolls natively and spends the gesture", () => {
    const r = wheelStep(WHEEL_IDLE, 100, 0, true);
    expect(r).toMatchObject({ native: true, move: 0 });
    // its momentum, arriving at the edge, does not move
    const r2 = wheelStep(r.state, 100, 100, false);
    expect(r2.move).toBe(0);
  });
  test("one gesture moves once", () => {
    let s = WHEEL_IDLE;
    const moves: number[] = [];
    for (let t = 0; t < 1000; t += 16) {
      const r = wheelStep(s, 12, t, false);
      s = r.state;
      if (r.move) moves.push(r.move);
    }
    expect(moves).toEqual([1]);
  });
  test("a new gesture after 450 ms of quiet moves again", () => {
    const a = wheelStep(WHEEL_IDLE, -40, 0, false);
    expect(a.move).toBe(-1);
    expect(wheelStep(a.state, -40, 449, false).move).toBe(0);
    expect(wheelStep(a.state, -40, 450, false).move).toBe(-1);
  });
  test("small deltas add up", () => {
    const a = wheelStep(WHEEL_IDLE, 20, 0, false);
    expect(a.move).toBe(0);
    expect(wheelStep(a.state, 20, 30, false).move).toBe(1);
  });
});

describe("swipeKey", () => {
  test("down goes on, up goes back, the rest as keyAction", () => {
    expect(swipeKey("ArrowDown")).toBe("next");
    expect(swipeKey("ArrowUp")).toBe("prev");
    expect(swipeKey("ArrowRight")).toBe("next");
    expect(swipeKey("ArrowLeft")).toBe("prev");
    expect(swipeKey(" ")).toBe("toggle");
    expect(swipeKey("a")).toBeNull();
  });
});

describe("storyHeld", () => {
  test("is false without a slide area or without a marked element", () => {
    expect(storyHeld(null)).toBe(false);
    expect(storyHeld({ querySelector: () => null })).toBe(false);
  });

  test("is true while an element marked data-story-hold is on the slide, and asks for that marker", () => {
    let asked = "";
    const root = { querySelector: (s: string) => ((asked = s), {}) };
    expect(storyHeld(root)).toBe(true);
    expect(asked).toBe("[data-story-hold]");
  });
});
