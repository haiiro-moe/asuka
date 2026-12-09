/**
 * The server-wide Wrapped: the whole server's year as one public story at
 * `/wrapped/s/<token>`.
 *
 * Members are named only in the year's records: the best pair, the best club's
 * founder, who sent the year's first message, who was in the longest call and
 * the author of the most reacted message. The Wrapped DM opt-in plays no part
 * here: it decides only who is sent a DM, never who is in the data. Names are
 * resolved when the snapshot is built and stored in it, so opening the public
 * story never calls Discord.
 *
 * Every number is aggregated in SQL; the year's messages are read once
 * (`queries/wrapped/year-scan.ts`, shared with the titles). See
 * docs/activity/wrapped.md.
 *
 * @packageDocumentation
 */
import { and, count, eq, gte, isNotNull, lt, ne, sql } from "drizzle-orm";
import { env } from "../../../config/env.ts";
import type { BotContext } from "../../../core/plugin.ts";
import { nowSec } from "../../../core/util.ts";
import { db, schema } from "../../../db/index.ts";
import { notExcluded } from "../exclusion.ts";
import { voicePairs, voiceSpansIn } from "../queries/voice-overlap.ts";
import { emojiGrowth, risingChannel, totalEmojiUses } from "../queries/wrapped/server.ts";
import { longestVoiceCall } from "../queries/wrapped/voice.ts";
import { messagesAtPositions } from "../queries/wrapped/year-scan.ts";
import type { ServerDayRow, YearScan } from "../queries/wrapped/year-scan.ts";
import { voiceReadinessForYear } from "../voice-ready.ts";
import type { ServerWrapped } from "../types/wrapped.ts";
import { clubYearStats, elapsedYear, emojiTotals, yearPeriod } from "./extras.ts";
import type { ClubYearStats } from "./extras.ts";
import { VOICE_OVERLAP_SECONDS_PER_POINT } from "./data.ts";
import { newToken } from "./links.ts";
import { fetchMostReactedMessage } from "./message-of-the-year.ts";
import type { MessageSource } from "./message-of-the-year.ts";
import { getPreviewServerByToken } from "./preview.ts";
import { yearScan } from "./titles.ts";

/** Weekday names by `(day + 4) % 7` of a unix day, as SQLite's `strftime('%w')` (0 = Sunday). */
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** How many emoji the server story lists. */
export const SERVER_TOP_EMOJI = 5;
/** Uses a custom emoji needs over the elapsed year to be the emoji of the year. */
export const EMOJI_OF_THE_YEAR_MIN_USES = 20;
/** Messages a channel needs over the elapsed year to be the rising channel. */
export const RISING_CHANNEL_MIN_MESSAGES = 500;

/** Seconds in a day. */
const DAY = 86400;

/** Looks up display names while a snapshot is built. Returns null for unknown ids. */
export interface ServerNameLookup {
  /** A member's display name. */
  member(userId: string): string | null;
  /** A channel's plain name and, for a thread, its parent channel's name. */
  channel(channelId: string): { name: string | null; parentName: string | null } | null;
}

/** What {@link buildServerWrapped} reads besides the database. All optional. */
export interface ServerWrappedDeps {
  /** Ids of the guild's custom emoji, for `unusedCustomEmoji` (default none). */
  guildEmojiIds?: string[];
  /** Name lookup (default: every name null). */
  names?: ServerNameLookup;
  /** Whether voice figures may be shown (default: `voiceReadinessForYear(year)`, checked once). */
  voiceReady?: boolean;
  /** Year aggregates already computed by a run. */
  clubs?: ClubYearStats[];
  /** The year's message scan a run already made (`WrappedShared.scan`); made here when left out. */
  scan?: YearScan;
  /** Where to fetch the most reacted message from (the bot client and guild); left out, that field stays null. */
  messageSource?: MessageSource;
  /** The current time, unix seconds, for the halves of the elapsed year (default now). */
  now?: number;
}

/** A lookup that knows no names. */
const NO_NAMES: ServerNameLookup = { member: () => null, channel: () => null };

/** A unix day start as `YYYY-MM-DD`. */
function isoDay(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/** The first row with the best value by `better` (strictly better replaces), so ties keep the earliest. */
function pick<T>(rows: T[], better: (a: T, b: T) => boolean): T | null {
  let best: T | null = null;
  for (const row of rows) if (best === null || better(row, best)) best = row;
  return best;
}

/**
 * The day records of a year: the busiest and quietest day (by messages), the
 * day with the most distinct writers and the longest run of consecutive days
 * with a message. Ties go to the earliest day.
 *
 * @param days - Every UTC day with a message, in date order.
 */
export function dayRecords(days: ServerDayRow[]): Pick<ServerWrapped, "busiestDay" | "quietestDay" | "mostTalkersDay" | "longestRun"> {
  const busiest = pick(days, (a, b) => a.messages > b.messages);
  const quietest = pick(days, (a, b) => a.messages < b.messages);
  const talkers = pick(days, (a, b) => a.talkers > b.talkers);
  let run: { days: number; from: number; to: number } | null = null;
  let start = 0;
  for (let i = 0; i < days.length; i++) {
    if (i === 0 || days[i]!.day - days[i - 1]!.day !== DAY) start = i;
    const len = i - start + 1;
    if (run === null || len > run.days) run = { days: len, from: days[start]!.day, to: days[i]!.day };
  }
  return {
    busiestDay: busiest ? { date: isoDay(busiest.day), messages: busiest.messages } : null,
    quietestDay: quietest ? { date: isoDay(quietest.day), messages: quietest.messages } : null,
    mostTalkersDay: talkers ? { date: isoDay(talkers.day), talkers: talkers.talkers } : null,
    longestRun: run ? { days: run.days, from: isoDay(run.from), to: isoDay(run.to) } : null,
  };
}

/**
 * Build the server's Wrapped for a UTC calendar year.
 *
 * - `messages`, `speakers`, `hourlyMessages`, `busiestHour`, `quietestHour`,
 *   `busiestWeekday`, the day records (`busiestDay`, `quietestDay`,
 *   `mostTalkersDay`, `longestRun`) and `topChannels` (5, by the message's own
 *   channel, so a thread is a channel of its own and carries its parent's
 *   name): the year's message scan. Ties go to the earliest hour or day and
 *   to Monday first.
 * - `voiceHours`: all voice segments, clipped to the year; null while voice is
 *   not ready (`voice-ready.ts`), when voice is also left out of the best pair
 *   (`bestPair.voiceHours` null), `longestCall` and the "nobody did anything" check.
 * - `topEmoji` (5), `totalEmojiUses` and `unusedCustomEmoji`: text and reactions merged.
 * - `emojiOfTheYear`: the custom emoji whose use grew most between the halves of
 *   the elapsed year, with {@link EMOJI_OF_THE_YEAR_MIN_USES} uses.
 * - `risingChannel`: the channel whose share of messages grew most between the
 *   halves, with {@link RISING_CHANNEL_MIN_MESSAGES} messages.
 * - `firstMessage`: who wrote the year's first message and when (never what).
 * - `longestCall`: the longest stretch with two or more members in one voice
 *   channel, with the names of everyone in it.
 * - `bestPair`: the two members with the highest weight of replies between
 *   them (1 each) and voice time together (1 per 10 minutes). It is the top pair or nobody: no runner-up is named instead.
 * - `bestClub`: the approved club with the most messages, with its founder's name.
 * - `president` is no longer built (older snapshots keep it); `mostReactedMessage`
 *   needs Discord and is added by {@link buildServerSnapshot}.
 *
 * Excluded channels are left out everywhere.
 *
 * @param year - The UTC calendar year.
 * @param deps - Names, the guild's emoji and the year aggregates.
 * @returns The snapshot, or null when nobody wrote or spoke that year.
 */
export function buildServerWrapped(year: number, deps: ServerWrappedDeps = {}): ServerWrapped | null {
  const period = yearPeriod(year);
  const { from, to } = period;
  const now = deps.now ?? nowSec();
  const elapsed = elapsedYear(year, now);
  const mid = elapsed.from + Math.floor((elapsed.to - elapsed.from) / 2);
  const names = deps.names ?? NO_NAMES;
  const voiceReady = deps.voiceReady ?? voiceReadinessForYear(year).ready;
  const v = schema.activityVoice;

  const scan = deps.scan ?? yearScan(year, now);
  const messages = scan.messages;
  const vEnd = sql`coalesce(${v.endedAt}, ${v.lastSeenAt})`;
  const voiceSeconds = !voiceReady
    ? null
    : Number(
        db
          .select({ s: sql<number | null>`sum(max(0, min(${vEnd}, ${to}) - max(${v.startedAt}, ${from})))` })
          .from(v)
          .where(and(lt(v.startedAt, to), sql`${vEnd} > ${from}`, notExcluded(v.channelId)))
          .get()?.s ?? 0,
      );
  if (messages === 0 && !voiceSeconds) return null;

  const spans = [period];
  const emojiKeys = (deps.guildEmojiIds ?? []).map((id) => `custom:${id}`);
  const usedCustom = emojiTotals({ spans, keys: emojiKeys, limit: emojiKeys.length || 1 }).length;

  /** A channel's name, and its parent's name when it is a thread. */
  const channelNames = (channelId: string, parentId: string | null) => {
    const own = names.channel(channelId);
    const parentName = parentId ? (own?.parentName ?? names.channel(parentId)?.name ?? null) : null;
    return { name: own?.name ?? null, parentName };
  };
  const topChannels = scan.channels
    .slice(0, 5)
    .map((c) => ({ channelId: c.channelId, ...channelNames(c.channelId, c.parentId), count: c.firstHalf + c.secondHalf }));

  const hourly = scan.hourly;
  const busiestHour = messages > 0 ? hourly.indexOf(Math.max(...hourly)) : null;
  const quietestHour = messages > 0 ? hourly.indexOf(Math.min(...hourly)) : null;
  const perWeekday = new Array<number>(7).fill(0);
  for (const d of scan.days) perWeekday[(d.day / DAY + 4) % 7]! += d.messages;
  // Monday first on a tie, as the member snapshot does.
  const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];
  const busiestWeekdayIndex = messages > 0 ? pick(weekdayOrder, (a, b) => perWeekday[a]! > perWeekday[b]!) : null;

  const pair = bestPairOf(from, to, voiceReady);
  const bestPair = pair
    ? {
        aId: pair.aId,
        aName: names.member(pair.aId),
        bId: pair.bId,
        bName: names.member(pair.bId),
        replies: pair.replies,
        voiceHours: voiceReady ? Math.round(pair.seconds / 360) / 10 : null,
      }
    : null;

  const clubs = deps.clubs ?? clubYearStats(year, voiceReady);
  const top = clubs.filter((c) => c.messages > 0).sort((a, b) => b.messages - a.messages || a.clubId - b.clubId)[0];
  const bestClub = top ? { name: top.name, founderName: names.member(top.ownerId), members: top.members, messages: top.messages } : null;

  const first = messagesAtPositions(period, [1], scan.days).get(1);
  const call = voiceReady ? longestVoiceCall(voiceSpansIn(period)) : null;
  const rising = risingChannel(scan.channels, RISING_CHANNEL_MIN_MESSAGES);

  return {
    year,
    voiceReady,
    messages,
    speakers: scan.speakers,
    voiceHours: voiceSeconds === null ? null : Math.round(voiceSeconds / 360) / 10,
    topEmoji: emojiTotals({ spans, limit: SERVER_TOP_EMOJI }),
    unusedCustomEmoji: emojiKeys.length - usedCustom,
    topChannels,
    busiestHour,
    hourlyMessages: hourly,
    quietestHour,
    busiestWeekday: busiestWeekdayIndex === null ? null : WEEKDAYS[busiestWeekdayIndex]!,
    bestPair,
    bestClub,
    ...dayRecords(scan.days),
    totalEmojiUses: totalEmojiUses(period),
    emojiOfTheYear: emojiGrowth(elapsed, mid, EMOJI_OF_THE_YEAR_MIN_USES),
    longestCall: call ? { minutes: Math.round((call.end - call.start) / 60), names: call.userIds.map((id) => names.member(id)) } : null,
    firstMessage: first ? { name: names.member(first.userId), at: first.ts } : null,
    risingChannel: rising
      ? { ...channelNames(rising.channelId, rising.parentId), fromShare: rising.fromShare, toShare: rising.toShare }
      : null,
  };
}

/**
 * Build the server snapshot for a run or a preview: {@link buildServerWrapped}
 * plus the year's most reacted message, fetched from Discord and stored in full
 * (`fetchMostReactedMessage` in `message-of-the-year.ts`). A failed fetch is
 * logged and leaves `mostReactedMessage` null; it never stops the run.
 *
 * @param year - The UTC calendar year.
 * @param deps - As for {@link buildServerWrapped}.
 * @returns The snapshot, or null when nobody wrote or spoke that year.
 */
export async function buildServerSnapshot(year: number, deps: ServerWrappedDeps = {}): Promise<ServerWrapped | null> {
  const data = buildServerWrapped(year, deps);
  if (!data) return null;
  try {
    data.mostReactedMessage = await fetchMostReactedMessage(year, deps.messageSource);
  } catch (err) {
    console.error("[wrapped] the most reacted message could not be fetched:", err);
    data.mostReactedMessage = null;
  }
  return data;
}


/**
 * The pair with the highest weight that year: replies between them (either
 * way, one point each) plus, once voice is ready, voice overlap in the same
 * channel (one point per {@link VOICE_OVERLAP_SECONDS_PER_POINT} seconds). The
 * replies are one grouped SQL query; the voice overlap is the shared sweep
 * (`queries/voice-overlap.ts`). Ties go to the smaller ids.
 *
 * @internal Exported for the voice-overlap characterisation tests.
 * @param from - Start of the year, inclusive.
 * @param to - End of the year, exclusive.
 * @param voiceReady - Whether voice counts.
 * @returns The pair (`aId` the smaller id) with its replies and shared seconds,
 *   or null when no pair has any weight.
 */
export function bestPairOf(from: number, to: number, voiceReady: boolean): { aId: string; bId: string; replies: number; seconds: number } | null {
  const m = schema.activityMessages;
  const a = sql<string>`min(${m.userId}, ${m.replyToUserId})`;
  const b = sql<string>`max(${m.userId}, ${m.replyToUserId})`;
  const replies = db
    .select({ a, b, n: count() })
    .from(m)
    .where(
      and(
        gte(m.ts, from),
        lt(m.ts, to),
        isNotNull(m.replyToUserId),
        ne(m.replyToUserId, m.userId),
        notExcluded(m.channelId, m.parentChannelId),
      ),
    )
    .groupBy(a, b)
    .all();

  const pairs = new Map<string, { aId: string; bId: string; replies: number; seconds: number }>();
  const entry = (aId: string, bId: string) => {
    const key = `${aId}\u0000${bId}`;
    let e = pairs.get(key);
    if (!e) {
      e = { aId, bId, replies: 0, seconds: 0 };
      pairs.set(key, e);
    }
    return e;
  };
  for (const row of replies) entry(row.a, row.b).replies += row.n;
  if (voiceReady) {
    for (const pair of voicePairs(voiceSpansIn({ from, to }))) entry(pair.a, pair.b).seconds += pair.seconds;
  }

  let best: { aId: string; bId: string; replies: number; seconds: number } | null = null;
  let bestScore = 0;
  for (const e of pairs.values()) {
    if (e.replies + e.seconds <= 0) continue;
    const score = e.replies + (e.seconds * 1.0) / VOICE_OVERLAP_SECONDS_PER_POINT;
    const wins =
      best === null ||
      score > bestScore ||
      (score === bestScore && (e.aId < best.aId || (e.aId === best.aId && e.bId < best.bId)));
    if (wins) {
      best = e;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Build the default dependencies from the bot's guild cache: the custom emoji
 * ids and a name lookup. Members are fetched once first when the member cache
 * is incomplete, so names resolve from the cache.
 *
 * @param ctx - Bot context.
 */
export async function serverWrappedDeps(ctx: BotContext): Promise<ServerWrappedDeps> {
  const guild = ctx.client.guilds?.cache?.get(ctx.guildId);
  if (!guild) return {};
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch().catch(() => null);
  return {
    guildEmojiIds: [...guild.emojis.cache.keys()],
    messageSource: { client: ctx.client, guildId: ctx.guildId },
    names: {
      member: (id) => guild.members.cache.get(id)?.displayName ?? ctx.client.users.cache.get(id)?.displayName ?? null,
      channel: (id) => {
        const channel = guild.channels.cache.get(id);
        if (!channel) return null;
        return { name: channel.name, parentName: channel.isThread() ? (channel.parent?.name ?? null) : null };
      },
    },
  };
}

/**
 * The public URL of the server Wrapped.
 *
 * @param token - The year's server token.
 * @returns `${PUBLIC_URL}/wrapped/s/<token>`.
 */
export function serverWrappedUrl(token: string): string {
  return `${env.PUBLIC_URL}/wrapped/s/${token}`;
}

/** The stored server row of a year. */
export function getServerRow(year: number) {
  return db.select().from(schema.activityWrappedServer).where(eq(schema.activityWrappedServer.year, year)).get();
}

/**
 * The server Wrapped token of a year, making one (32 random bytes,
 * base64url) when the year has none. The token is kept for good.
 *
 * @param year - The UTC calendar year.
 */
export function getOrCreateServerToken(year: number): string {
  db.insert(schema.activityWrappedServer).values({ year, token: newToken(), createdAt: nowSec() }).onConflictDoNothing().run();
  return getServerRow(year)!.token;
}

/**
 * Store a year's server snapshot, keeping its token.
 *
 * @param year - The UTC calendar year.
 * @param data - The snapshot from {@link buildServerWrapped}.
 * @returns The token.
 */
export function storeServerWrapped(year: number, data: ServerWrapped): string {
  const token = getOrCreateServerToken(year);
  db.update(schema.activityWrappedServer)
    .set({ data: JSON.stringify(data) })
    .where(eq(schema.activityWrappedServer.year, year))
    .run();
  return token;
}

/**
 * Resolve a server Wrapped token, ready to serve: the year's real server story,
 * or an admin's private preview story (`preview: true`) while that preview
 * exists and is younger than 14 days.
 *
 * The snapshot is served as stored: the Wrapped DM opt-in never changes it.
 *
 * @param token - The token from the URL.
 * @returns The year and snapshot, or null for an unknown or truncated token, or
 *   a year with no snapshot yet.
 */
export function getServerWrappedByToken(token: string): { year: number; data: ServerWrapped; preview: boolean } | null {
  if (typeof token !== "string" || token.length !== 43) return null;
  const row = db.select().from(schema.activityWrappedServer).where(eq(schema.activityWrappedServer.token, token)).get();
  let found: { year: number; data: ServerWrapped; preview: boolean } | null = null;
  if (row?.data) found = { year: row.year, data: JSON.parse(row.data) as ServerWrapped, preview: false };
  else {
    const priv = getPreviewServerByToken(token);
    if (priv) found = { ...priv, data: structuredClone(priv.data), preview: true };
  }
  if (!found) return null;
  return found;
}

