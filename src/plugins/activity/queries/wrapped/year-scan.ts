/**
 * The year's messages in one pass, for the Wrapped titles and the server
 * story.
 *
 * {@link yearMessageScan} is one SQL statement. The year's messages are read
 * once into a small per-member, per-day, per-hour, per-channel table
 * (`cells`), and every figure is aggregated from that: one row per member with
 * everything the message titles need (counts by time of day, weekend share,
 * replies, links, attachments, stickers, active days, channels, the busiest
 * hour and channel, the longest daily streak, the longest silence, the longest
 * run that started in the year's first week), plus one row for the server (per
 * day, per hour, per channel by half of the year, distinct writers). Adding a
 * title therefore adds no scan of the message log. Excluded channels, and
 * threads under them, are left out.
 *
 * The other helpers here are one grouped query each, over smaller tables.
 *
 * See docs/activity/wrapped.md (Titles, The server snapshot).
 *
 * @packageDocumentation
 */
import { inArray, sql } from "drizzle-orm";
import { db, schema } from "../../../../db/index.ts";
import { notExcluded } from "../../exclusion.ts";
import type { Period } from "../../time.ts";

/** Seconds in a day. */
const DAY = 86400;

/** A member's year of messages, as {@link yearMessageScan} returns it. */
export interface MemberYearStats {
  /** The member. */
  userId: string;
  /** Messages sent. */
  messages: number;
  /** Messages sent 00:00-04:59 UTC. */
  night: number;
  /** Messages sent 05:00-07:59 UTC. */
  earlyMorning: number;
  /** Messages sent on a Saturday or Sunday (UTC). */
  weekend: number;
  /** Messages that reply to another message. */
  replies: number;
  /** Messages with at least one link. */
  links: number;
  /** Files attached, all kinds. */
  attachments: number;
  /** Stickers sent. */
  stickers: number;
  /** Distinct UTC days with at least one message. */
  activeDays: number;
  /** Distinct channels written in (a thread is a channel of its own). */
  channels: number;
  /** The UTC hour (0-23) with the most messages; ties go to the earliest hour. */
  busiestHour: number;
  /** Messages in {@link MemberYearStats.busiestHour}. */
  busiestHourMessages: number;
  /** Messages in the channel the member wrote in most. */
  topChannelMessages: number;
  /** Longest run of consecutive UTC days with a message. */
  longestStreak: number;
  /** Longest run of quiet days between two active days (0 when there was no gap). */
  longestSilence: number;
  /** Longest run of consecutive active days that started in the period's first seven days; 0 when none did. */
  firstWeekRun: number;
}

/** One UTC day of the server's messages. */
export interface ServerDayRow {
  /** Start of the UTC day, unix seconds. */
  day: number;
  /** Messages that day. */
  messages: number;
  /** Distinct members who wrote that day. */
  talkers: number;
  /** The member, when exactly one wrote that day; null otherwise. */
  loneUserId: string | null;
}

/** One channel's messages, split at the middle of the elapsed year. */
export interface ChannelHalves {
  /** The channel (a thread is a channel of its own). */
  channelId: string;
  /** The parent channel, for a thread; null otherwise. */
  parentId: string | null;
  /** Messages on the days before the middle. */
  firstHalf: number;
  /** Messages on the days from the middle on. */
  secondHalf: number;
}

/** Everything {@link yearMessageScan} reads from the year's messages. */
export interface YearScan {
  /** Members with at least the minimum, by id. */
  members: MemberYearStats[];
  /** Every UTC day with a message, in date order. */
  days: ServerDayRow[];
  /** Messages per UTC hour of the day, index 0 = 00:00-00:59. */
  hourly: number[];
  /** Every channel with a message, most messages first (ties by id). */
  channels: ChannelHalves[];
  /** Messages in all. */
  messages: number;
  /** Distinct members who wrote. */
  speakers: number;
}

/**
 * Read a year's messages once and aggregate everything the titles and the
 * server story need from them.
 *
 * @param p - The period (a year).
 * @param minMessages - Members with fewer messages get no member row.
 * @param mid - Where the year splits in two for {@link ChannelHalves}, unix
 *   seconds; rounded down to a UTC day, so a day is never split.
 * @returns The scan; empty lists and zeros without messages.
 */
export function yearMessageScan(p: Period, minMessages: number, mid: number): YearScan {
  const m = schema.activityMessages;
  const firstWeekEnd = Math.floor(p.from / DAY) + 7;
  const midDay = Math.floor(mid / DAY);
  const rows = db.all<{ j: string | null; days: string | null; hours: string | null; chans: string | null; speakers: number | null }>(sql`
    with cells as materialized (
      select ${m.userId} as u,
        ${m.ts} / ${DAY} as d,
        (${m.ts} % ${DAY}) / 3600 as h,
        ${m.channelId} as c,
        max(${m.parentChannelId}) as par,
        count(*) as n,
        sum(${m.replyToMessageId} is not null) as rep,
        sum(${m.linkDomains} != '') as lnk,
        sum(case when ${m.attachmentKinds} = '' then 0
                 else length(${m.attachmentKinds}) - length(replace(${m.attachmentKinds}, ',', '')) + 1 end) as att,
        sum(${m.stickerCount}) as stk
      from ${m}
      where ${m.ts} >= ${p.from} and ${m.ts} < ${p.to} and ${notExcluded(m.channelId, m.parentChannelId)}
      group by 1, 2, 3, 4
    ),
    base as (
      select u, sum(n) as n,
        sum(case when h between 0 and 4 then n else 0 end) as night,
        sum(case when h between 5 and 7 then n else 0 end) as early,
        -- 1 Jan 1970 was a Thursday, so (d + 4) % 7 is the weekday with 0 = Sunday.
        sum(case when (d + 4) % 7 in (0, 6) then n else 0 end) as weekend,
        sum(rep) as rep, sum(lnk) as lnk, sum(att) as att, sum(stk) as stk,
        count(distinct d) as days, count(distinct c) as chans
      from cells group by u having sum(n) >= ${minMessages}
    ),
    hours as (
      select u, h, n, row_number() over (partition by u order by n desc, h asc) as rn
      from (select cells.u as u, h, sum(cells.n) as n from cells join base on base.u = cells.u group by cells.u, h)
    ),
    chans as (
      select u, max(n) as n from (select cells.u as u, c, sum(cells.n) as n from cells join base on base.u = cells.u group by cells.u, c) group by u
    ),
    days as (
      select u, d, d - row_number() over (partition by u order by d) as g, d - lag(d) over (partition by u order by d) as step
      from (select distinct cells.u as u, d from cells join base on base.u = cells.u)
    ),
    islands as (
      select u, min(d) as start, count(*) as len from days group by u, g
    ),
    runs as (
      select u, max(len) as streak, max(case when start < ${firstWeekEnd} then len else 0 end) as week_run
      from islands group by u
    ),
    silences as (
      select u, coalesce(max(step), 1) - 1 as silence from days group by u
    )
    select json_object(
        'userId', base.u, 'messages', base.n, 'night', base.night, 'earlyMorning', base.early, 'weekend', base.weekend,
        'replies', base.rep, 'links', base.lnk, 'attachments', base.att, 'stickers', base.stk,
        'activeDays', base.days, 'channels', base.chans,
        'busiestHour', hours.h, 'busiestHourMessages', hours.n, 'topChannelMessages', chans.n,
        'longestStreak', runs.streak, 'longestSilence', silences.silence, 'firstWeekRun', runs.week_run
      ) as j, null as days, null as hours, null as chans, null as speakers
    from base
    join hours on hours.u = base.u and hours.rn = 1
    join chans on chans.u = base.u
    join runs on runs.u = base.u
    join silences on silences.u = base.u
    union all
    select null,
      (select json_group_array(json_array(d, n, t, lone)) from (
        select d, sum(n) as n, count(distinct u) as t, case when count(distinct u) = 1 then min(u) end as lone from cells group by d
      )),
      (select json_group_array(json_array(h, n)) from (select h, sum(n) as n from cells group by h)),
      (select json_group_array(json_array(c, par, a, b)) from (
        select c, max(par) as par, sum(case when d < ${midDay} then n else 0 end) as a, sum(case when d >= ${midDay} then n else 0 end) as b
        from cells group by c
      )),
      (select count(distinct u) from cells)
  `);

  const members: MemberYearStats[] = [];
  let server: (typeof rows)[number] | undefined;
  for (const row of rows) {
    if (row.j === null) {
      server = row;
      continue;
    }
    const r = JSON.parse(row.j) as Record<string, number | string>;
    members.push({
      userId: String(r.userId),
      messages: Number(r.messages),
      night: Number(r.night),
      earlyMorning: Number(r.earlyMorning),
      weekend: Number(r.weekend),
      replies: Number(r.replies),
      links: Number(r.links),
      attachments: Number(r.attachments),
      stickers: Number(r.stickers),
      activeDays: Number(r.activeDays),
      channels: Number(r.channels),
      busiestHour: Number(r.busiestHour),
      busiestHourMessages: Number(r.busiestHourMessages),
      topChannelMessages: Number(r.topChannelMessages),
      longestStreak: Number(r.longestStreak),
      longestSilence: Math.max(0, Number(r.longestSilence)),
      firstWeekRun: Number(r.firstWeekRun ?? 0),
    });
  }
  members.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));

  const days = (JSON.parse(server?.days ?? "[]") as [number, number, number, string | null][])
    .map(([d, n, t, lone]) => ({ day: d * DAY, messages: n, talkers: t, loneUserId: lone ?? null }))
    .sort((a, b) => a.day - b.day);
  const hourly = new Array<number>(24).fill(0);
  for (const [h, n] of JSON.parse(server?.hours ?? "[]") as [number, number][]) hourly[h] = n;
  const channels = (JSON.parse(server?.chans ?? "[]") as [string, string | null, number, number][])
    .map(([channelId, parentId, firstHalf, secondHalf]) => ({ channelId: String(channelId), parentId: parentId ?? null, firstHalf, secondHalf }))
    .sort((a, b) => b.firstHalf + b.secondHalf - (a.firstHalf + a.secondHalf) || (a.channelId < b.channelId ? -1 : a.channelId > b.channelId ? 1 : 0));
  return {
    members,
    days,
    hourly,
    channels,
    messages: days.reduce((sum, d) => sum + d.messages, 0),
    speakers: Number(server?.speakers ?? 0),
  };
}


/**
 * Replies each member received that year and how many distinct members sent
 * them (replies to oneself are not counted). One grouped query.
 *
 * @param p - The period.
 * @param userIds - Only these members (the ones that met the minimum); empty gives an empty map.
 * @returns Per member: replies received and distinct repliers.
 */
export function repliesReceived(p: Period, userIds: string[]): Map<string, { replies: number; repliers: number }> {
  const out = new Map<string, { replies: number; repliers: number }>();
  if (userIds.length === 0) return out;
  const m = schema.activityMessages;
  const rows = db.all<{ id: string; replies: number; repliers: number }>(sql`
    select ${m.replyToUserId} as id, count(*) as replies, count(distinct ${m.userId}) as repliers
    from ${m}
    where ${m.ts} >= ${p.from} and ${m.ts} < ${p.to}
      and ${m.replyToUserId} is not null and ${m.replyToUserId} != ${m.userId}
      and ${inArray(m.replyToUserId, userIds)}
      and ${notExcluded(m.channelId, m.parentChannelId)}
    group by ${m.replyToUserId}
  `);
  for (const r of rows) out.set(r.id, { replies: Number(r.replies), repliers: Number(r.repliers) });
  return out;
}

/**
 * Mentions each member received that year (not counting their own). One grouped query.
 *
 * @param p - The period.
 * @param userIds - Only these members; empty gives an empty map.
 */
export function mentionsReceived(p: Period, userIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (userIds.length === 0) return out;
  const mt = schema.activityMentions;
  const rows = db.all<{ id: string; n: number }>(sql`
    select ${mt.toUserId} as id, count(*) as n from ${mt}
    where ${mt.ts} >= ${p.from} and ${mt.ts} < ${p.to} and ${mt.toUserId} != ${mt.fromUserId}
      and ${inArray(mt.toUserId, userIds)}
      and ${notExcluded(mt.channelId, mt.parentChannelId)}
    group by ${mt.toUserId}
  `);
  for (const r of rows) out.set(r.id, Number(r.n));
  return out;
}

/**
 * Live reactions each member added that year (removed ones do not count). One grouped query.
 *
 * @param p - The period.
 * @param userIds - Only these members; empty gives an empty map.
 */
export function reactionsGiven(p: Period, userIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (userIds.length === 0) return out;
  const r = schema.activityReactions;
  const rows = db.all<{ id: string; n: number }>(sql`
    select ${r.userId} as id, count(*) as n from ${r}
    where ${r.addedAt} >= ${p.from} and ${r.addedAt} < ${p.to} and ${r.removedAt} is null
      and ${inArray(r.userId, userIds)}
      and ${notExcluded(r.channelId, r.parentChannelId)}
    group by ${r.userId}
  `);
  for (const row of rows) out.set(row.id, Number(row.n));
  return out;
}

/**
 * Custom emoji that exactly one member used that year (text or reactions),
 * with that member and their uses. One grouped query.
 *
 * @param p - The period.
 * @param minUses - Only emoji used at least this often.
 * @returns One row per such emoji, most used first, ties by key.
 */
export function soleCustomEmoji(p: Period, minUses: number): { emoji: string; name: string | null; userId: string; uses: number }[] {
  const e = schema.activityEmoji;
  const r = schema.activityReactions;
  const rows = db.all<{ emoji: string; name: string | null; userId: string; uses: number }>(sql`
    select emoji, max(name) as name, min(u) as userId, sum(n) as uses from (
      select ${e.emoji} as emoji, ${e.name} as name, ${e.userId} as u, ${e.count} as n from ${e}
      where ${e.ts} >= ${p.from} and ${e.ts} < ${p.to} and ${e.emoji} >= 'custom:' and ${e.emoji} < 'custom;' and ${notExcluded(e.channelId, e.parentChannelId)}
      union all
      select ${r.emoji} as emoji, ${r.name} as name, ${r.userId} as u, 1 as n from ${r}
      where ${r.addedAt} >= ${p.from} and ${r.addedAt} < ${p.to} and ${r.removedAt} is null and ${r.emoji} >= 'custom:' and ${r.emoji} < 'custom;'
        and ${notExcluded(r.channelId, r.parentChannelId)}
    )
    group by emoji
    having count(distinct u) = 1 and sum(n) >= ${minUses}
    order by uses desc, emoji asc
  `);
  return rows.map((row) => ({ emoji: row.emoji, name: row.name ?? null, userId: row.userId, uses: Number(row.uses) }));
}

/**
 * The authors of the messages at the given positions of the year (1 = the
 * first message), in time order (ties by row id).
 *
 * The per-day message counts (`serverDays`, which the caller already has)
 * locate the UTC day each position falls on; one small indexed query per
 * position then reads that day's messages up to it. That avoids numbering the
 * whole year's messages.
 *
 * @param p - The period.
 * @param positions - 1-based positions, e.g. `[1, 1000, 5000]`.
 * @param days - The period's days with their message counts, in date order (`serverDays(p)`).
 * @returns Per position that exists: the author and when it was sent.
 */
export function messagesAtPositions(
  p: Period,
  positions: number[],
  days: { day: number; messages: number }[],
): Map<number, { userId: string; ts: number }> {
  const out = new Map<number, { userId: string; ts: number }>();
  const m = schema.activityMessages;
  for (const pos of [...positions].sort((a, b) => a - b)) {
    if (pos < 1) continue;
    let before = 0;
    const day = days.find((d) => {
      if (before + d.messages >= pos) return true;
      before += d.messages;
      return false;
    });
    if (!day) break;
    const row = db.all<{ userId: string; ts: number }>(sql`
      select ${m.userId} as userId, ${m.ts} as ts from ${m}
      where ${m.ts} >= ${Math.max(p.from, day.day)} and ${m.ts} < ${Math.min(p.to, day.day + DAY)}
        and ${notExcluded(m.channelId, m.parentChannelId)}
      order by ${m.ts}, ${m.id}
      limit 1 offset ${pos - before - 1}
    `)[0];
    if (row) out.set(pos, { userId: row.userId, ts: Number(row.ts) });
  }
  return out;
}
