/**
 * The pure logic of the Wrapped story pages (`/wrapped/:token` and `/wrapped/s/:token`): which slides a
 * snapshot gets, how autoplay steps through them, the dither veil's frames and the small labels the
 * slides print. No React and no DOM here, so all of it is tested with `bun test`.
 *
 * @module
 */
import type { ServerWrapped, WrappedData, WrappedEmoji } from "../../../../plugins/activity/types/wrapped.ts";

/** Autoplay steps on one slide; one step is one second, so a slide stays six seconds. */
export const STEPS_PER_SLIDE = 6;

/** How long one autoplay step lasts, in milliseconds. */
export const STEP_MS = 1000;

/** How long the dither veil runs on a slide change, in milliseconds (three frames of 100 ms). */
export const VEIL_MS = 300;

/** Where a story is: the slide shown, the autoplay step on it, and whether autoplay is paused. */
export interface StoryState {
  /** Index of the current slide, `0..count-1`. */
  slide: number;
  /** Autoplay steps spent on the current slide, `0..STEPS_PER_SLIDE-1`. */
  step: number;
  /** While true, {@link tick} does nothing. */
  paused: boolean;
}

/**
 * One second of autoplay: adds a step, and after {@link STEPS_PER_SLIDE} steps moves to the next slide
 * with the step back at 0. Paused, or on the last slide, it returns `s` unchanged.
 *
 * @param s - The current state.
 * @param count - How many slides the story has.
 */
export function tick(s: StoryState, count: number): StoryState {
  if (s.paused || s.slide >= count - 1) return s;
  const step = s.step + 1;
  if (step >= STEPS_PER_SLIDE) return { ...s, slide: s.slide + 1, step: 0 };
  return { ...s, step };
}

/**
 * Jumps to a slide, clamped to `0..count-1`, with the step reset to 0. The pause is kept.
 *
 * @param s - The current state.
 * @param slide - The wanted slide index (may be out of range).
 * @param count - How many slides the story has.
 */
export function go(s: StoryState, slide: number, count: number): StoryState {
  const last = Math.max(0, count - 1);
  return { ...s, slide: Math.min(last, Math.max(0, Math.trunc(slide))), step: 0 };
}

/**
 * The dither veil's frame for the time since a slide change: 1 (sparse) from 0 to under 100 ms, 2 (dense,
 * the slide swaps here) from 100 to under 200 ms, 3 (sparse) from 200 to under 300 ms, and 0 (no veil)
 * otherwise. Stepped, never eased.
 *
 * @param msSinceChange - Milliseconds since the slide change started.
 */
export function veilFrame(msSinceChange: number): 0 | 1 | 2 | 3 {
  if (msSinceChange < 0 || msSinceChange >= VEIL_MS) return 0;
  if (msSinceChange < 100) return 1;
  if (msSinceChange < 200) return 2;
  return 3;
}

/**
 * How full one segment of the progress bar is, in percent: slides already seen are full, later ones
 * empty, the current one filled in sixths by its step. The last slide's segment is full once reached,
 * since autoplay stops there.
 *
 * @param s - The current state.
 * @param index - The segment's slide index.
 * @param count - How many slides the story has.
 */
export function segmentFill(s: StoryState, index: number, count: number): number {
  if (index < s.slide) return 100;
  if (index > s.slide) return 0;
  if (index >= count - 1) return 100;
  return Math.round((s.step / STEPS_PER_SLIDE) * 100);
}

/** What a key does on a story page. */
export type KeyAction = "prev" | "next" | "toggle";

/**
 * Maps a `KeyboardEvent.key` to a story action: left arrow goes back, right arrow goes on, Space plays or
 * pauses. Anything else is null.
 *
 * @param key - The event's `key`.
 */
export function keyAction(key: string): KeyAction | null {
  if (key === "ArrowLeft") return "prev";
  if (key === "ArrowRight") return "next";
  if (key === " " || key === "Spacebar") return "toggle";
  return null;
}

/** A pointer that moved further than this, in CSS pixels, was a scroll or a drag, not a tap. */
export const TAP_MOVE_PX = 10;

/** A pointer held longer than this, in milliseconds, was a press, not a tap. */
export const TAP_MAX_MS = 300;

/** The share of the slide's width, from the left, that goes back; the rest goes on. */
export const PREV_ZONE = 0.35;

/**
 * Decides what a pointer gesture on the slide area does, so tapping never blocks scrolling. A tap is a
 * press that moved at most {@link TAP_MOVE_PX} and lasted at most {@link TAP_MAX_MS}; in the left
 * {@link PREV_ZONE} of the width it goes back, anywhere else (the 35% line included) it goes on.
 * Anything else, and a width that is not a positive number, is `none`.
 *
 * @param dx - Horizontal movement between pointer down and up, in CSS pixels.
 * @param dy - Vertical movement, in CSS pixels.
 * @param ms - Time between pointer down and up.
 * @param x - Where the pointer went down, from the slide area's left edge.
 * @param width - The slide area's width.
 */
export function classifyTap(dx: number, dy: number, ms: number, x: number, width: number): "prev" | "next" | "none" {
  if (!(width > 0)) return "none";
  if (Math.hypot(dx, dy) > TAP_MOVE_PX || ms > TAP_MAX_MS) return "none";
  return x < width * PREV_ZONE ? "prev" : "next";
}

/* ------------------------------------------------------------------------------------------------ */

/**
 * How many titles one titles slide lists; more titles get more titles slides. Chosen by measurement, not
 * taste: with the count readout and the narrator line, seven titles whose detail lines all wrap to two
 * lines fit one slide without scrolling at 390x664 (a phone browser with its toolbars), 390x700 and
 * 430x900. Eight fit 390x700 with no room left and scroll at 664. See `docs/activity/web-wrapped.md`.
 */
export const TITLES_SHOWN = 7;

/**
 * How many titles slides a member's titles need, {@link TITLES_SHOWN} to a slide: 0 for none.
 *
 * @param count - The member's titles.
 * @param max - Titles per slide; defaults to {@link TITLES_SHOWN}.
 */
export function titlesPages(count: number, max: number = TITLES_SHOWN): number {
  if (!(count > 0) || !(max > 0)) return 0;
  return Math.ceil(count / max);
}

/**
 * Which of a member's titles one titles slide lists: the half-open range `start..end` of the
 * snapshot's `titles`. Every title lands on exactly one slide, so none goes unexplained.
 *
 * @param count - The member's titles.
 * @param page - The titles slide, 0 for the first (see {@link titlesPage}).
 * @param max - Titles per slide; defaults to {@link TITLES_SHOWN}.
 */
export function titlesShown(count: number, page = 0, max: number = TITLES_SHOWN): { start: number; end: number } {
  const total = Math.max(0, count);
  const start = Math.min(total, Math.max(0, Math.trunc(page)) * max);
  return { start, end: Math.min(total, start + max) };
}

/** A titles slide's id: `titles`, then `titles-2`, `titles-3`, ... (see {@link titlesSlide}). */
export type TitlesSlide = "titles" | `titles-${number}`;

/**
 * The slide id of a titles slide: `titles` for the first, `titles-2`, `titles-3`, ... after it, so
 * every slide id in a story stays unique.
 *
 * @param page - The titles slide, 0 for the first.
 */
export function titlesSlide(page: number): TitlesSlide {
  return page <= 0 ? "titles" : `titles-${page + 1}`;
}

/**
 * Reads a slide id back as a titles slide: 0 for `titles`, 1 for `titles-2`, and so on; null for any
 * other slide.
 *
 * @param slide - A slide id from {@link personalSlides}.
 */
export function titlesPage(slide: string): number | null {
  if (slide === "titles") return 0;
  const m = /^titles-(\d+)$/.exec(slide);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 2 ? n - 1 : null;
}

/* ------------------------------------------------------------------------------------------------ */

/** The slides a personal story can have, in the order they play. */
export type PersonalSlide =
  | "intro"
  | "messages"
  | "hour"
  | "emoji"
  | "voice"
  | "soulmate"
  | "club"
  | "president"
  | TitlesSlide
  | "outro";

/**
 * The slides of a member's story, in order. Intro and outro are always there. A slide is left out when
 * its part of the snapshot is empty, so the story never shows a made-up zero:
 *
 * - `messages` needs at least one message, `hour` a busiest hour, `emoji` a top emoji;
 * - `voice` is skipped while `voiceHours` is null (voice withheld until two whole months of data);
 * - `soulmate` needs a soulmate or a most-replied-to member;
 * - `club` only when `data.club`, `president` only when `data.presidency`;
 * - the titles slides only with titles, one per {@link TITLES_SHOWN} titles (`titles`, `titles-2`, ...).
 *
 * @param data - The link holder's snapshot.
 */
export function personalSlides(data: WrappedData): PersonalSlide[] {
  const out: PersonalSlide[] = ["intro"];
  if (data.messages > 0) out.push("messages");
  if (data.busiestHour !== null) out.push("hour");
  if (data.topEmoji.length > 0) out.push("emoji");
  if (data.voiceHours !== null) out.push("voice");
  if (data.soulmateId !== null || data.mostRepliedToId !== null) out.push("soulmate");
  if (data.club) out.push("club");
  if (data.presidency) out.push("president");
  for (let page = 0; page < titlesPages(data.titles.length); page++) out.push(titlesSlide(page));
  out.push("outro");
  return out;
}

/** The slides of the server story, in the order they play. */
export type ServerSlide =
  | "intro"
  | "totals"
  | "emoji"
  | "channels"
  | "rhythm"
  | "days"
  | "pair"
  | "club"
  | "records"
  | "message"
  | "outro";

/**
 * True when the server snapshot has anything for the `days` slide: a busiest or quietest day, a
 * most-talkers day or a longest run.
 *
 * @param data - The server snapshot.
 */
export function hasDays(data: ServerWrapped): boolean {
  return !!(data.busiestDay || data.quietestDay || data.mostTalkersDay || data.longestRun);
}

/**
 * True when the server snapshot has anything for the `records` slide: a longest call, a first message,
 * an emoji of the year or a rising channel. The longest call counts only while voice is ready, so a
 * voice-less snapshot never shows one.
 *
 * @param data - The server snapshot.
 */
export function hasRecords(data: ServerWrapped): boolean {
  return !!((data.voiceReady && data.longestCall) || data.firstMessage || data.emojiOfTheYear || data.risingChannel);
}

/**
 * The server story's slides. Intro, totals, emoji, channels, rhythm and outro are always there; the
 * others only when their part of the snapshot is there:
 *
 * - `days` per {@link hasDays}; `pair` with a best pair; `club` with a best club;
 * - `records` per {@link hasRecords}; `message` with the year's most reacted message.
 *
 * Snapshots stored before December 2026 have none of the new fields and still play, without those
 * slides. Their `president` is no longer shown.
 *
 * @param data - The server snapshot.
 */
export function serverSlides(data: ServerWrapped): ServerSlide[] {
  const out: ServerSlide[] = ["intro", "totals", "emoji", "channels", "rhythm"];
  if (hasDays(data)) out.push("days");
  if (data.bestPair) out.push("pair");
  if (data.bestClub) out.push("club");
  if (hasRecords(data)) out.push("records");
  if (data.mostReactedMessage) out.push("message");
  out.push("outro");
  return out;
}

/* ------------------------------------------------------------------------------------------------ */

/**
 * The 24 hourly message counts a snapshot may carry as `hourlyMessages` (hour 0 first, UTC). The field
 * is not in the shared types yet, so it is read through a local optional property; anything that is
 * not 24 finite, non-negative numbers counts as absent (older snapshots).
 *
 * @param data - A member's or the server's snapshot.
 */
export function hourlyOf(data: WrappedData | ServerWrapped): number[] | null {
  const v = (data as { hourlyMessages?: unknown }).hourlyMessages;
  if (!Array.isArray(v) || v.length !== 24) return null;
  return v.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) ? (v as number[]) : null;
}

/** How tall the stand-in columns are, as a share of the busiest one, when the hourly counts are absent. */
export const FLAT_HOUR = 0.06;

/**
 * The column heights of the busiest-hour chart. With the 24 real counts they are drawn as they are
 * (`measured`); without them (older snapshots) every hour is a short, even stand-in column and only
 * the busiest hour stands at full height, so the axis still reads as a whole day.
 *
 * @param busiest - The busiest UTC hour, 0 to 23.
 * @param hourly - The 24 counts from {@link hourlyOf}, or null.
 */
export function hourColumns(busiest: number, hourly: number[] | null): { values: number[]; measured: boolean } {
  if (hourly) return { values: hourly, measured: true };
  return { values: Array.from({ length: 24 }, (_, i) => (i === busiest ? 1 : FLAT_HOUR)), measured: false };
}

/* ------------------------------------------------------------------------------------------------ */

/**
 * A UTC hour as a clock reading, `07:00`.
 *
 * @param hour - 0 to 23.
 */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/**
 * An English ordinal: `1st`, `2nd`, `3rd`, `4th`, `11th`, `21st`.
 *
 * @param n - A whole number.
 */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  const unit = n % 10;
  return `${n}${unit === 1 ? "st" : unit === 2 ? "nd" : unit === 3 ? "rd" : "th"}`;
}

/** A number with thousands separators, `12,345`. */
export function formatNumber(n: number): string {
  return n.toLocaleString("en-GB");
}

/** The first letter in upper case, for a weekday at the start of a sentence: `Tuesday`. */
export function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * How an emoji is written as text, for accessible names: a unicode emoji as itself, a custom one as
 * `:name:` (`:custom:` when its name is unknown). The slides themselves draw emoji with `<Emoji/>`.
 *
 * @param e - An emoji from a snapshot.
 */
export function emojiLabel(e: Pick<WrappedEmoji, "emoji" | "name">): string {
  if (e.emoji.startsWith("custom:")) return `:${e.name ?? "custom"}:`;
  return e.emoji;
}

/**
 * The name of an emoji key (such as `presidency.topEmojiInOffice`), taken from a list of known emoji
 * when one matches; null when none does. Passed to `<Emoji name>`, so a custom emoji whose image fails
 * still reads `:name:`.
 *
 * @param key - The unicode emoji or `custom:<id>`.
 * @param known - Emoji with names, for example the snapshot's `topEmoji`.
 */
export function emojiName(key: string, known: readonly Pick<WrappedEmoji, "emoji" | "name">[]): string | null {
  return known.find((e) => e.emoji === key)?.name ?? null;
}

/** How many emoji the server story's emoji slide ranks. */
export const SERVER_EMOJI_SHOWN = 5;

/**
 * A length of time in minutes as the slides write it: `42m` under an hour, `3h 05m` from one hour.
 *
 * @param minutes - Whole or fractional minutes; negative and non-finite values count as 0.
 */
export function minutesLabel(minutes: number): string {
  const m = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * A share of the server's messages as a whole percent, `11%`. The snapshot stores a share as a
 * fraction from 0 to 1.
 *
 * @param share - The fraction.
 */
export function sharePercent(share: number): string {
  return `${Number.isFinite(share) ? Math.round(share * 100) : 0}%`;
}

/**
 * Names as a short list: `mika`, `mika and rin`, `mika, rin and sol`, then `mika, rin, sol and 2
 * others`. A null name (a member the bot no longer knows) reads `someone who left`.
 *
 * @param names - The names, in the snapshot's order.
 * @param max - How many to name before counting the rest; at least 1.
 */
export function namesLine(names: readonly (string | null)[], max = 3): string {
  const all = names.map((n) => n ?? "someone who left");
  if (all.length === 0) return "";
  const keep = Math.max(1, max);
  if (all.length > keep) {
    const rest = all.length - keep;
    return `${all.slice(0, keep).join(", ")} and ${rest === 1 ? "1 other" : `${rest} others`}`;
  }
  if (all.length === 1) return all[0]!;
  return `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

/**
 * The Jacquard 24 size of a big readout: 86px (a crisp multiple of 43) for up to seven characters,
 * 64px for longer ones so they fit the phone column. Never smaller than 64px.
 *
 * @param text - The readout as printed.
 */
export function readoutSize(text: string): 86 | 64 {
  return [...text].length <= 7 ? 86 : 64;
}

/* ------------------------------------------------------------------------------------------------ */

/**
 * The story window's label, written like a prompt: `fish: ~/wrapped/2026`, `fish: ~/wrapped/server/2026`,
 * with ` (preview)` after it for an admin's private preview link.
 *
 * @param year - The story's UTC year.
 * @param preview - The response's `preview` flag.
 * @param kind - `member` (default) for `/wrapped/:token`, `server` for `/wrapped/s/:token`.
 */
export function storyLabel(year: number, preview: boolean, kind: "member" | "server" = "member"): string {
  const path = kind === "server" ? `~/wrapped/server/${year}` : `~/wrapped/${year}`;
  return `fish: ${path}${preview ? " (preview)" : ""}`;
}

/**
 * The narrator line the intro slide adds for an admin's private preview, or null for a real link.
 *
 * @param preview - The response's `preview` flag.
 */
export function previewLine(preview: boolean): string | null {
  return preview ? "A preview for the admin, not sent to anyone." : null;
}

/** The part of an `HTMLMediaElement` that {@link mediaIsPlaying} reads. */
export interface MediaLike {
  /** True while the media is paused. */
  paused: boolean;
  /** True once the media has played to its end. */
  ended: boolean;
  /** True for a looping clip. */
  loop: boolean;
  /** True when the viewer has playback controls on it. */
  controls: boolean;
}

/**
 * Whether the viewer is playing a video or audio file on the slide, so autoplay should hold. Only
 * media with controls that is playing and not looping counts: a looping, control-less clip (a GIF
 * shown as video) never holds the story. Media that has stopped, ended or been paused lets autoplay
 * go on, and a slide change that removes the element does the same, since nothing is found.
 *
 * @param root - The slide area, or null before it is mounted; anything with `querySelectorAll`.
 */
export function mediaIsPlaying(root: { querySelectorAll(selector: string): Iterable<MediaLike> } | null): boolean {
  if (!root) return false;
  for (const el of root.querySelectorAll("video, audio")) {
    if (el.controls && !el.paused && !el.ended && !el.loop) return true;
  }
  return false;
}
