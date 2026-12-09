/**
 * Server-wide figures for the Wrapped server story that do not come from the
 * year's message scan (`year-scan.ts`): total emoji use, the custom emoji that
 * grew most, and the pick of the channel whose share grew most from the
 * per-channel halves the scan returns.
 *
 * Every figure is aggregated in SQL; at most one row per emoji or channel comes
 * back. Excluded channels, and threads under them, are left out.
 *
 * See docs/activity/wrapped.md (The server snapshot).
 *
 * @packageDocumentation
 */
import { sql } from "drizzle-orm";
import { db, schema } from "../../../../db/index.ts";
import { notExcluded } from "../../exclusion.ts";
import type { Period } from "../../time.ts";
import type { ChannelHalves } from "./year-scan.ts";

/**
 * Every emoji use in the period: emoji in message text (each occurrence) plus
 * live reactions. Two indexed sums.
 *
 * @param p - The period.
 */
export function totalEmojiUses(p: Period): number {
  const e = schema.activityEmoji;
  const r = schema.activityReactions;
  const row = db.all<{ n: number | null }>(sql`
    select
      (select coalesce(sum(${e.count}), 0) from ${e}
        where ${e.ts} >= ${p.from} and ${e.ts} < ${p.to} and ${notExcluded(e.channelId, e.parentChannelId)})
      + (select count(*) from ${r}
        where ${r.addedAt} >= ${p.from} and ${r.addedAt} < ${p.to} and ${r.removedAt} is null
          and ${notExcluded(r.channelId, r.parentChannelId)}) as n
  `)[0];
  return Number(row?.n ?? 0);
}

/**
 * The custom emoji whose use grew most from the first half of the period to
 * the second (`second - first`, text and reactions merged), among custom emoji
 * used at least `minUses` times. Ties: more uses in all, then the key.
 *
 * @param p - The period (the elapsed year).
 * @param mid - Where the halves meet, unix seconds.
 * @param minUses - Fewest uses over the whole period.
 * @returns The emoji and its two halves; null when none grew.
 */
export function emojiGrowth(
  p: Period,
  mid: number,
  minUses: number,
): { emoji: string; name: string | null; firstHalf: number; secondHalf: number } | null {
  const e = schema.activityEmoji;
  const r = schema.activityReactions;
  const row = db.all<{ emoji: string; name: string | null; a: number; b: number }>(sql`
    select emoji, max(name) as name, sum(case when t < ${mid} then n else 0 end) as a, sum(case when t >= ${mid} then n else 0 end) as b
    from (
      select ${e.emoji} as emoji, ${e.name} as name, ${e.ts} as t, ${e.count} as n from ${e}
      where ${e.ts} >= ${p.from} and ${e.ts} < ${p.to} and ${e.emoji} >= 'custom:' and ${e.emoji} < 'custom;'
        and ${notExcluded(e.channelId, e.parentChannelId)}
      union all
      select ${r.emoji}, ${r.name}, ${r.addedAt}, 1 from ${r}
      where ${r.addedAt} >= ${p.from} and ${r.addedAt} < ${p.to} and ${r.removedAt} is null
        and ${r.emoji} >= 'custom:' and ${r.emoji} < 'custom;' and ${notExcluded(r.channelId, r.parentChannelId)}
    )
    group by emoji
    having a + b >= ${minUses} and b > a
    order by b - a desc, a + b desc, emoji asc
    limit 1
  `)[0];
  if (!row) return null;
  return { emoji: row.emoji, name: row.name ?? null, firstHalf: Number(row.a), secondHalf: Number(row.b) };
}

/**
 * The channel whose share of the server's messages rose most from the first
 * half of the elapsed year to the second, among channels with at least
 * `minMessages` messages. A thread is a channel of its own. Shares are
 * fractions from 0 to 1, four decimals. Ties: the larger channel, then the id.
 *
 * @param channels - Every channel's halves (`yearMessageScan(...).channels`).
 * @param minMessages - Fewest messages the channel needs over the elapsed year.
 * @returns The channel, its parent (for a thread) and both shares; null when no share rose.
 */
export function risingChannel(
  channels: ChannelHalves[],
  minMessages: number,
): { channelId: string; parentId: string | null; fromShare: number; toShare: number } | null {
  const totalA = channels.reduce((s, c) => s + c.firstHalf, 0);
  const totalB = channels.reduce((s, c) => s + c.secondHalf, 0);
  if (totalA === 0 || totalB === 0) return null;
  let best: { c: ChannelHalves; rise: number } | null = null;
  for (const c of channels) {
    if (c.firstHalf + c.secondHalf < minMessages) continue;
    const rise = c.secondHalf / totalB - c.firstHalf / totalA;
    if (rise <= 0) continue;
    const size = c.firstHalf + c.secondHalf;
    const bestSize = best ? best.c.firstHalf + best.c.secondHalf : 0;
    if (!best || rise > best.rise || (rise === best.rise && (size > bestSize || (size === bestSize && c.channelId < best.c.channelId)))) {
      best = { c, rise };
    }
  }
  if (!best) return null;
  const share = (n: number, total: number) => Math.round((n / total) * 10000) / 10000;
  return {
    channelId: best.c.channelId,
    parentId: best.c.parentId,
    fromShare: share(best.c.firstHalf, totalA),
    toShare: share(best.c.secondHalf, totalB),
  };
}
