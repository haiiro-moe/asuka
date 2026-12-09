/**
 * Wrapped titles: first place at something that year, plus a few one-off
 * honours (the year's first message, a milestone message, a most reacted
 * message, being the only one to do something).
 *
 * Ranked titles go to rank 1 only; a tie shares the title. A quiet year awards
 * nothing: every message title (and every one-off honour) needs the winner to
 * have sent at least {@link MIN_MESSAGES} messages that year, every voice title
 * at least {@link MIN_VOICE_HOURS} hours in voice. A one-off honour whose
 * holder misses the minimum is not handed to anyone else. While voice is not
 * ready (`voice-ready.ts`) no voice title is awarded. Club titles go to the
 * club's owner, `president` to everyone who held the chair that year.
 *
 * Every figure is aggregated in SQL, one row per member, club, day, emoji or
 * message (`queries/wrapped/*`). The message titles share one pass over the
 * year's messages (`yearMessageScan`), so the whole set stays fast. Excluded
 * channels, and threads under them, are left out of every title.
 *
 * Every title carries a plain `detail` phrase the story prints under its
 * label. The full list with rules and minimums is in docs/activity/wrapped.md.
 *
 * @packageDocumentation
 */
import { and, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { db, schema } from "../../../db/index.ts";
import { notExcluded } from "../exclusion.ts";
import { voicePairs, voiceSpansIn } from "../queries/voice-overlap.ts";
import {
  mentionsReceived,
  messagesAtPositions,
  reactionsGiven,
  repliesReceived,
  soleCustomEmoji,
  yearMessageScan,
} from "../queries/wrapped/year-scan.ts";
import type { ServerDayRow, YearScan } from "../queries/wrapped/year-scan.ts";
import { rankReactedMessages } from "../queries/wrapped/reacted.ts";
import { nowSec } from "../../../core/util.ts";
import { firstVoiceJoin, memberVoiceDays } from "../queries/wrapped/voice.ts";
import type { Period } from "../time.ts";
import { voiceReadinessForYear } from "../voice-ready.ts";
import type { WrappedTitle } from "../types/wrapped.ts";
import { clubYearStats, elapsedYear, presidencyTermsIn, yearPeriod } from "./extras.ts";
import type { ClubYearStats, TermInYear } from "./extras.ts";

/** Messages a member needs that year to win a message title. */
export const MIN_MESSAGES = 100;
/** Hours in voice a member needs that year to win a voice title. */
export const MIN_VOICE_HOURS = 10;
/** Replies a member needs for the fastest-replier title. */
const MIN_REPLIES = 10;
/** Quiet days in a row, between two active days, that make a comeback. */
export const MIN_COMEBACK_DAYS = 14;
/** Share of a member's messages in one channel that makes a one-channel loyalist. */
export const LOYALIST_SHARE = 0.9;
/** Uses a custom emoji needs for its only user to get the "only one using" title. */
export const MIN_SOLE_EMOJI_USES = 25;
/** Distinct reactors a message needs to earn a "most reacted message" title. */
export const MIN_REACTORS = 3;
/** How many "most reacted message" titles there are (1st to 5th). */
export const MOST_REACTED_TITLES = 5;

/** A title and who won it. */
export interface TitleAward {
  /** The title key. */
  key: string;
  /** The lowercase label. */
  label: string;
  /** The detail phrase every winner gets. */
  detail: string;
  /** Winning member ids (several on a tie). */
  winners: string[];
}

/** Per-member (or per-club) values; `lowest` picks the smallest instead of the largest. */
interface Metric {
  key: string;
  label: string;
  /** What first place means, e.g. `most after midnight`, or a phrase made from the winning value. */
  what: string | ((best: number) => string);
  /** How many took part, for `1st of N`. */
  of: number;
  /** `clubs` writes `1st of N clubs`. */
  unit?: "clubs";
  values: Map<string, number>;
  lowest?: boolean;
  /** A voice title: skipped while voice is not ready. */
  voice?: boolean;
}

/** The winners of a metric: everyone at the best value (above 0 for highest-wins metrics). */
function award(metric: Metric): TitleAward | null {
  const entries = [...metric.values].filter(([, v]) => (metric.lowest ? v >= 0 : v > 0));
  if (entries.length === 0) return null;
  const best = metric.lowest ? Math.min(...entries.map(([, v]) => v)) : Math.max(...entries.map(([, v]) => v));
  const winners = entries.filter(([, v]) => v === best).map(([id]) => id).sort();
  const place = winners.length > 1 ? "joint 1st" : "1st";
  const of = `${metric.of}${metric.unit === "clubs" ? " clubs" : ""}`;
  const what = typeof metric.what === "function" ? metric.what(best) : metric.what;
  return { key: metric.key, label: metric.label, detail: `${place} of ${of}, ${what}`, winners };
}

/** Rows of `{ id, n }` as a map. */
function toMap(rows: { id: string | null; n: number | string | null }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) if (r.id !== null) out.set(r.id, Number(r.n ?? 0));
  return out;
}

/** A whole number with thousands separators, e.g. `1,000`. */
function num(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** A share as a whole percentage; `under 1%` for a small non-zero share. */
function pct(share: number): string {
  const p = Math.round(share * 100);
  return p === 0 && share > 0 ? "under 1%" : `${p}%`;
}

/** `1st`, `2nd`, `3rd`, `4th`, ... */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

/** Month names in the house date format (`4 Nov 2026`). */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A UTC moment as `4 Nov at 21:05 utc`. */
function dayAndTime(ts: number): string {
  const d = new Date(ts * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} at ${hh}:${mm} utc`;
}

/** A UTC day as `4 Nov`. */
function dayOf(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** A UTC hour on a 12-hour clock, e.g. `5 am`, `12 pm`. */
function hour12(h: number): string {
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n} ${h < 12 ? "am" : "pm"}`;
}

/**
 * Read the year's messages once for the titles and the server story
 * ({@link yearMessageScan}): member rows for members with {@link MIN_MESSAGES},
 * channels split at the middle of the elapsed year (1 Jan to now, or the whole
 * year once it is over).
 *
 * @param year - The UTC calendar year.
 * @param now - The current time, unix seconds.
 */
export function yearScan(year: number, now: number = nowSec()): YearScan {
  const elapsed = elapsedYear(year, now);
  return yearMessageScan(yearPeriod(year), MIN_MESSAGES, elapsed.from + Math.floor((elapsed.to - elapsed.from) / 2));
}

/**
 * The milestone positions up to `max`: 1,000, 5,000, 10,000, 25,000, 50,000,
 * 100,000, 250,000, 500,000, 1,000,000 and on in the same 1-2.5-5 steps (the
 * first step is 1,000 then 5,000).
 *
 * @param max - The year's message count, or any cap.
 */
export function milestonePositions(max: number): number[] {
  const out = [1000, 5000];
  for (let base = 10000; base <= max; base *= 10) out.push(base, base * 2.5, base * 5);
  return out.filter((n) => n <= max);
}

/**
 * Every title of a year and its winners.
 *
 * @param year - The UTC calendar year. The window is 1 Jan 00:00 UTC to the end
 *   of the year; for the current year that is the same as "up to now", since no
 *   row lies in the future.
 * @param shared - Year aggregates the caller already has (a run computes them once,
 *   including the message scan, {@link yearScan}).
 * @returns The awarded titles; a title nobody qualifies for is left out.
 */
export function titleAwards(
  year: number,
  shared: { clubs?: ClubYearStats[]; terms?: TermInYear[]; voiceReady?: boolean; scan?: YearScan } = {},
): TitleAward[] {
  // Voice titles need two whole months of voice data (voice-ready.ts).
  const voiceReady = shared.voiceReady ?? voiceReadinessForYear(year).ready;
  const period = yearPeriod(year);
  const { from, to } = period;

  // One pass over the year's messages, one row per member with 100+ messages.
  const scan = shared.scan ?? yearScan(year);
  const stats = scan.members;
  const talkers = stats.map((s) => s.userId);
  const talkerSet = new Set(talkers);
  const of = talkers.length;
  const per = (value: (s: (typeof stats)[number]) => number) => new Map(stats.map((s) => [s.userId, value(s)]));

  // Members with enough voice time, and their seconds (most-voice-hours).
  const v = schema.activityVoice;
  const vEnd = sql`coalesce(${v.endedAt}, ${v.lastSeenAt})`;
  const clipped = sql<number>`max(0, min(${vEnd}, ${to}) - max(${v.startedAt}, ${from}))`;
  const voiceSeconds = !voiceReady
    ? new Map<string, number>()
    : toMap(
        db
          .select({ id: v.userId, n: sql<number>`sum(${clipped})` })
          .from(v)
          .where(and(lt(v.startedAt, to), sql`${vEnd} > ${from}`, notExcluded(v.channelId)))
          .groupBy(v.userId)
          .having(sql`sum(${clipped}) >= ${MIN_VOICE_HOURS * 3600}`)
          .all(),
      );
  const voicers = [...voiceSeconds.keys()];
  const voicerSet = new Set(voicers);
  const voiceDays = voiceReady ? memberVoiceDays(period) : new Map<string, { days: number; aloneDays: number }>();
  const onlyVoicers = (values: Map<string, number>) => new Map([...values].filter(([id]) => voicerSet.has(id)));

  const replies = repliesReceived(period, talkers);
  const emoji = emojiUse(talkers, from, to);

  const metrics: Metric[] = [
    // The titles from before December 2026.
    { key: "night-owl", label: "night owl", what: "most after midnight", of, values: per((s) => s.night) },
    { key: "earliest-bird", label: "earliest bird", what: "most before 8:00 utc", of, values: per((s) => s.earlyMorning) },
    { key: "longest-voice", voice: true, label: "longest voice", what: "longest single call", of: voicers.length, values: longestVoice(voicers, from, to) },
    { key: "fastest-replier", label: "fastest replier", what: "quickest replies", of, values: fastestReplies(talkers, from, to), lowest: true },
    { key: "most-replied-to", label: "most replied to", what: "most replied to", of, values: new Map([...replies].map(([id, r]) => [id, r.replies])) },
    { key: "most-messages", label: "most messages", what: "most messages", of, values: per((s) => s.messages) },
    { key: "most-voice-hours", voice: true, label: "most voice hours", what: "most hours in voice", of: voicers.length, values: voiceSeconds },
    { key: "emoji-lord", label: "emoji lord", what: "most emoji", of, values: emoji },
    // Habits.
    { key: "longest-streak", label: "longest streak", what: (n) => `${num(n)} days in a row`, of, values: per((s) => s.longestStreak) },
    {
      key: "comeback",
      label: "comeback",
      what: (n) => `back after ${num(n)} quiet days`,
      of,
      values: per((s) => (s.longestSilence >= MIN_COMEBACK_DAYS ? s.longestSilence : 0)),
    },
    {
      key: "loyalist",
      label: "one-channel loyalist",
      what: (share) => `${pct(share)} of messages in one channel`,
      of,
      values: per((s) => (s.topChannelMessages / s.messages >= LOYALIST_SHARE ? s.topChannelMessages / s.messages : 0)),
    },
    { key: "channel-hopper", label: "channel hopper", what: (n) => `wrote in ${num(n)} channels`, of, values: per((s) => s.channels) },
    // Social.
    { key: "most-reactions-given", label: "most reactions given", what: (n) => `${num(n)} reactions given`, of, values: reactionsGiven(period, talkers) },
    {
      key: "most-voice-partners",
      voice: true,
      label: "most voice partners",
      what: (n) => `in voice with ${num(n)} members`,
      of: voicers.length,
      values: voiceReady ? voicePartners(period, voicerSet) : new Map(),
    },
    { key: "most-mentioned", label: "most mentioned", what: (n) => `mentioned ${num(n)} times`, of, values: mentionsReceived(period, talkers) },
    { key: "always-replies", label: "always replies", what: (share) => `${pct(share)} of messages were replies`, of, values: per((s) => s.replies / s.messages) },
    {
      key: "never-replies",
      label: "never replies",
      what: (share) => (share === 0 ? "never replied once" : `only ${pct(share)} of messages were replies`),
      of,
      values: per((s) => s.replies / s.messages),
      lowest: true,
    },
    // More.
    { key: "weekend-warrior", label: "weekend warrior", what: (share) => `${pct(share)} of messages on weekends`, of, values: per((s) => s.weekend / s.messages) },
    {
      key: "clockwork",
      label: "clockwork",
      what: (share) => `${pct(share)} of messages in the same hour of the day`,
      of,
      values: per((s) => s.busiestHourMessages / s.messages),
    },
    { key: "link-sharer", label: "link sharer", what: (n) => `${num(n)} messages with links`, of, values: per((s) => s.links) },
    { key: "picture-poster", label: "picture poster", what: (n) => `${num(n)} files posted`, of, values: per((s) => s.attachments) },
    { key: "sticker-lord", label: "sticker lord", what: (n) => `${num(n)} stickers sent`, of, values: per((s) => s.stickers) },
    {
      key: "voice-connoisseur",
      voice: true,
      label: "voice chat connoisseur",
      what: (n) => `in voice on ${num(n)} days`,
      of: voicers.length,
      values: onlyVoicers(new Map([...voiceDays].map(([id, d]) => [id, d.days]))),
    },
    { key: "the-regular", label: "the regular", what: (n) => `active on ${num(n)} days`, of, values: per((s) => s.activeDays) },
    { key: "day-one", label: "day one", what: (n) => `${num(n)} days in a row from the first week`, of, values: per((s) => s.firstWeekRun) },
    { key: "magnet", label: "magnet", what: (n) => `${num(n)} members replied to you`, of, values: new Map([...replies].map(([id, r]) => [id, r.repliers])) },
    // Only you, ranked: the most days as the only one in voice.
    {
      key: "only-in-voice",
      voice: true,
      label: "alone in voice",
      what: (n) => `the only one in voice on ${num(n)} ${n === 1 ? "day" : "days"}`,
      of: voicers.length,
      values: onlyVoicers(new Map([...voiceDays].map(([id, d]) => [id, d.aloneDays]))),
    },
  ];

  const honours: TitleAward[] = [
    ...firstsAndMilestones(year, period, scan.days, talkerSet, voiceReady ? voicerSet : null),
    ...mostReactedTitles(year, talkerSet),
    ...onlyYouTitles(period, scan, emoji, talkerSet),
  ];

  // Club titles: per club, then handed to the owner.
  const clubs = shared.clubs ?? clubYearStats(year, voiceReady);
  const clubMetric = (key: string, label: string, what: string, value: (c: ClubYearStats) => number, ok: (c: ClubYearStats) => boolean) => {
    const values = new Map<string, number>();
    for (const c of clubs) if (ok(c)) values.set(String(c.clubId), value(c));
    const won = award({ key, label, what, of: clubs.length, unit: "clubs", values });
    if (!won) return null;
    const owners = [...new Set(won.winners.map((id) => clubs.find((c) => String(c.clubId) === id)!.ownerId))].sort();
    return { ...won, winners: owners };
  };
  const clubAwards = [
    clubMetric("club-most-members", "biggest club", "most members", (c) => c.members, (c) => c.messages >= MIN_MESSAGES),
    clubMetric("club-most-messages", "loudest club", "most messages", (c) => c.messages, (c) => c.messages >= MIN_MESSAGES),
    voiceReady
      ? clubMetric("club-most-voice", "club in voice", "most voice", (c) => c.voiceSeconds ?? 0, (c) => (c.voiceSeconds ?? 0) >= MIN_VOICE_HOURS * 3600)
      : null,
  ];

  const presidents = [...new Set((shared.terms ?? presidencyTermsIn(year)).map((t) => t.userId))].sort();
  const presidentAward: TitleAward | null =
    presidents.length === 0 ? null : { key: "president", label: "president", detail: `held the chair in ${year}`, winners: presidents };

  return [...metrics.filter((m) => voiceReady || !m.voice).map(award), ...honours, ...clubAwards, presidentAward].filter(
    (a): a is TitleAward => a !== null,
  );
}

/**
 * The titles a member won in a year.
 *
 * @param userId - The member.
 * @param year - The UTC calendar year.
 * @param awards - {@link titleAwards} for the year, when the caller already has it.
 * @returns Their titles, in the fixed title order; empty for none.
 */
export function titlesFor(userId: string, year: number, awards: TitleAward[] = titleAwards(year)): WrappedTitle[] {
  return awards.filter((a) => a.winners.includes(userId)).map((a) => ({ key: a.key, label: a.label, detail: a.detail }));
}

/**
 * The year's first message, its first voice call (while voice is ready) and
 * the authors of the server's milestone messages. Each goes to whoever did
 * it, when they meet the minimum (else to nobody).
 *
 * @param year - The year, for the detail phrases.
 * @param period - The year as a period.
 * @param days - The year's days with messages (`yearMessageScan(...).days`).
 * @param talkers - Members with {@link MIN_MESSAGES} messages.
 * @param voicers - Members with {@link MIN_VOICE_HOURS} in voice; null while voice is not ready.
 */
function firstsAndMilestones(
  year: number,
  period: Period,
  days: ServerDayRow[],
  talkers: Set<string>,
  voicers: Set<string> | null,
): TitleAward[] {
  const out: TitleAward[] = [];
  const milestones = milestonePositions(days.reduce((sum, d) => sum + d.messages, 0));
  const at = messagesAtPositions(period, [1, ...milestones], days);
  const first = at.get(1);
  if (first && talkers.has(first.userId)) {
    out.push({
      key: "first-message",
      label: "first message of the year",
      detail: `first to write in ${year}, ${dayAndTime(first.ts)}`,
      winners: [first.userId],
    });
  }
  if (voicers) {
    const call = firstVoiceJoin(period);
    const winners = call ? call.userIds.filter((id) => voicers.has(id)) : [];
    if (call && winners.length > 0) {
      out.push({
        key: "first-voice-call",
        label: "first voice call of the year",
        detail: `first in voice in ${year}, ${dayAndTime(call.at)}`,
        winners,
      });
    }
  }
  for (const n of milestones) {
    const hit = at.get(n);
    if (!hit || !talkers.has(hit.userId)) continue;
    out.push({
      key: `milestone-${n}`,
      label: `the ${num(n)}th message`,
      detail: `wrote the server's ${num(n)}th message of ${year}`,
      winners: [hit.userId],
    });
  }
  return out;
}

/**
 * The authors of the year's 1st to 5th most reacted messages
 * (`rankReactedMessages`: distinct reactors, the author excluded; ties by
 * total reactions, then distinct emoji, then the older message). Only messages
 * with a known author rank here, since a title goes to a member. No message text
 * is read or shown.
 *
 * @param year - The UTC calendar year.
 * @param talkers - Members with {@link MIN_MESSAGES} messages.
 */
function mostReactedTitles(year: number, talkers: Set<string>): TitleAward[] {
  const awards: TitleAward[] = [];
  rankReactedMessages(year, MOST_REACTED_TITLES, { requireAuthor: true }).forEach((c, i) => {
    const place = i + 1;
    if (c.authorId === null || c.reactions < MIN_REACTORS || !talkers.has(c.authorId)) return;
    awards.push({
      key: `most-reacted-${place}`,
      label: place === 1 ? "most reacted message" : `${ordinal(place)} most reacted message`,
      detail: `${num(c.reactions)} members reacted, the ${place === 1 ? "most" : `${ordinal(place)} most`} in ${year}`,
      winners: [c.authorId],
    });
  });
  return awards;
}

/**
 * The "only you" honours: the only one who wrote on the server's quietest day,
 * the only member with 100+ messages who never used an emoji, the only member
 * whose busiest hour is a given hour, and the only member to use a given custom
 * emoji. (The only one in voice is a ranked title in {@link titleAwards}.)
 *
 * @param period - The year as a period.
 * @param scan - The year's message scan.
 * @param emoji - Emoji uses per member (members with none are absent).
 * @param talkers - Members with {@link MIN_MESSAGES} messages.
 */
function onlyYouTitles(
  period: Period,
  scan: YearScan,
  emoji: Map<string, number>,
  talkers: Set<string>,
): TitleAward[] {
  const out: TitleAward[] = [];

  // The quietest day with a message (ties: the earliest), when one member wrote alone.
  const { days, members: stats } = scan;
  if (days.length > 0) {
    const quietest = days.reduce((a, b) => (b.messages < a.messages ? b : a));
    if (quietest.loneUserId && talkers.has(quietest.loneUserId)) {
      out.push({
        key: "only-quietest-day",
        label: "alone on the quietest day",
        detail: `the only one to write on ${dayOf(quietest.day)}, the server's quietest day`,
        winners: [quietest.loneUserId],
      });
    }
  }

  const noEmoji = stats.filter((s) => (emoji.get(s.userId) ?? 0) === 0).map((s) => s.userId);
  if (noEmoji.length === 1) {
    out.push({
      key: "never-emoji",
      label: "no emoji",
      detail: `the only one of ${stats.length} who never used an emoji`,
      winners: noEmoji,
    });
  }

  const byHour = new Map<number, string[]>();
  for (const s of stats) byHour.set(s.busiestHour, [...(byHour.get(s.busiestHour) ?? []), s.userId]);
  // Of the hours that are exactly one member's busiest, the one the server is quietest in
  // (ties: the earliest): a single "5 am person" a year, not one per odd hour.
  const lone = [...byHour].filter(([, ids]) => ids.length === 1).sort(([a], [b]) => scan.hourly[a]! - scan.hourly[b]! || a - b)[0];
  if (lone) {
    const [h, ids] = lone;
    out.push({
      key: "only-hour",
      label: `the ${hour12(h)} person`,
      detail: `the only one whose busiest hour is ${String(h).padStart(2, "0")}:00 utc`,
      winners: ids,
    });
  }

  // One per member: their most used custom emoji that nobody else used.
  const seen = new Set<string>();
  for (const e of soleCustomEmoji(period, MIN_SOLE_EMOJI_USES)) {
    if (!talkers.has(e.userId) || seen.has(e.userId)) continue;
    seen.add(e.userId);
    const name = e.name ? `:${e.name}:` : "a custom emoji";
    out.push({
      key: `only-emoji-${e.emoji.slice("custom:".length)}`,
      label: `only one using ${name}`,
      detail: `the only one to use ${name}, ${num(e.uses)} times`,
      winners: [e.userId],
    });
  }
  return out;
}

/** Distinct members each voicer shared a voice channel with, from the shared overlap sweep. */
function voicePartners(period: Period, voicers: Set<string>): Map<string, number> {
  const partners = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    if (!voicers.has(a)) return;
    const set = partners.get(a) ?? new Set<string>();
    set.add(b);
    partners.set(a, set);
  };
  for (const pair of voicePairs(voiceSpansIn(period))) {
    add(pair.a, pair.b);
    add(pair.b, pair.a);
  }
  return new Map([...partners].map(([id, set]) => [id, set.size]));
}

/** Longest closed voice segment per member, clipped to the year, in seconds. */
function longestVoice(userIds: string[], from: number, to: number): Map<string, number> {
  if (userIds.length === 0) return new Map();
  const v = schema.activityVoice;
  return toMap(
    db
      .select({ id: v.userId, n: sql<number>`max(min(${v.endedAt}, ${to}) - max(${v.startedAt}, ${from}))` })
      .from(v)
      .where(and(inArray(v.userId, userIds), isNotNull(v.endedAt), lt(v.startedAt, to), sql`${v.endedAt} > ${from}`, notExcluded(v.channelId)))
      .groupBy(v.userId)
      .all(),
  );
}

/**
 * Median seconds between a reply and the message it answers, per member with
 * at least 10 replies that year. The median is taken in SQL (row_number over
 * each member's sorted reply times), so only one row per member comes back.
 */
function fastestReplies(userIds: string[], from: number, to: number): Map<string, number> {
  if (userIds.length === 0) return new Map();
  const r = alias(schema.activityMessages, "reply");
  const p = alias(schema.activityMessages, "parent");
  const rows = db.all<{ id: string; n: number }>(sql`
    with d as (
      select ${r.userId} as u, ${r.ts} - ${p.ts} as dt
      from ${schema.activityMessages} as "reply" join ${schema.activityMessages} as "parent" on ${p.messageId} = ${r.replyToMessageId}
      where ${r.ts} >= ${from} and ${r.ts} < ${to}
        and ${r.replyToUserId} is not null and ${r.replyToUserId} != ${r.userId}
        and ${r.ts} >= ${p.ts}
        and ${notExcluded(r.channelId, r.parentChannelId)}
        and ${inArray(r.userId, userIds)}
    ),
    ranked as (
      select u, dt, row_number() over (partition by u order by dt) as rn, count(*) over (partition by u) as c from d
    )
    select u as id, avg(dt) as n from ranked
    where c >= ${MIN_REPLIES} and rn in ((c + 1) / 2, (c + 2) / 2)
    group by u
  `);
  return toMap(rows);
}

/** Emoji uses per member (text count plus live reactions), one SQL query. */
function emojiUse(userIds: string[], from: number, to: number): Map<string, number> {
  if (userIds.length === 0) return new Map();
  const e = schema.activityEmoji;
  const r = schema.activityReactions;
  const rows = db.all<{ id: string; n: number }>(sql`
    select u as id, sum(n) as n from (
      select ${e.userId} as u, ${e.count} as n from ${e}
      where ${e.ts} >= ${from} and ${e.ts} < ${to} and ${notExcluded(e.channelId, e.parentChannelId)} and ${inArray(e.userId, userIds)}
      union all
      select ${r.userId} as u, 1 as n from ${r}
      where ${r.addedAt} >= ${from} and ${r.addedAt} < ${to} and ${r.removedAt} is null
        and ${notExcluded(r.channelId, r.parentChannelId)} and ${inArray(r.userId, userIds)}
    )
    group by u
  `);
  return toMap(rows);
}
