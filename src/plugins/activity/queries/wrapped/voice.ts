/**
 * Voice figures for the Wrapped titles and the server story: the days each
 * member was in voice, the days only one member was, the year's first voice
 * call and the longest call.
 *
 * Callers use these only while voice is ready (`voice-ready.ts`). Excluded
 * channels are left out. A segment that is still open runs to its
 * `lastSeenAt`, as everywhere else in Wrapped.
 *
 * See docs/activity/wrapped.md.
 *
 * @packageDocumentation
 */
import { sql } from "drizzle-orm";
import { db, schema } from "../../../../db/index.ts";
import { notExcluded } from "../../exclusion.ts";
import type { Period } from "../../time.ts";
import type { VoiceSpan } from "../voice-overlap.ts";

/** Seconds in a day. */
const DAY = 86400;

/** Per member: distinct UTC days in voice, and days on which they were the only member in voice. */
export interface MemberVoiceDays {
  /** Distinct UTC days with any voice time. */
  days: number;
  /** Days on which nobody else was in voice at all. */
  aloneDays: number;
}

/**
 * Distinct UTC days in voice per member, and the days each was the only member
 * in voice that day. Each segment (clipped to the period) is spread over the
 * UTC days it touches with a recursive CTE; all counting is in SQL, one row per
 * member comes back.
 *
 * @param p - The period.
 * @returns Per member with any voice time in the period.
 */
export function memberVoiceDays(p: Period): Map<string, MemberVoiceDays> {
  const v = schema.activityVoice;
  const end = sql`coalesce(${v.endedAt}, ${v.lastSeenAt})`;
  const rows = db.all<{ id: string; days: number; alone: number }>(sql`
    with recursive seg(u, s, e) as (
      select ${v.userId}, max(${v.startedAt}, ${p.from}), min(${end}, ${p.to}) from ${v}
      where ${v.startedAt} < ${p.to} and ${end} > ${p.from} and ${notExcluded(v.channelId)}
    ),
    spread(u, d, last) as (
      select u, s / ${DAY}, (e - 1) / ${DAY} from seg where e > s
      union all
      select u, d + 1, last from spread where d < last
    ),
    member_days as (select distinct u, d from spread),
    lone as (select d, min(u) as u from member_days group by d having count(*) = 1)
    select member_days.u as id, count(*) as days,
      (select count(*) from lone where lone.u = member_days.u) as alone
    from member_days group by member_days.u
  `);
  return new Map(rows.map((r) => [r.id, { days: Number(r.days), aloneDays: Number(r.alone) }]));
}

/**
 * Who joined voice first in the period: the earliest segment that starts
 * inside it (ties share).
 *
 * @param p - The period.
 * @returns The members and when; null when no segment starts in the period.
 */
export function firstVoiceJoin(p: Period): { userIds: string[]; at: number } | null {
  const v = schema.activityVoice;
  const rows = db.all<{ id: string; at: number }>(sql`
    select ${v.userId} as id, ${v.startedAt} as at from ${v}
    where ${v.startedAt} = (
      select min(${v.startedAt}) from ${v}
      where ${v.startedAt} >= ${p.from} and ${v.startedAt} < ${p.to} and ${notExcluded(v.channelId)}
    ) and ${notExcluded(v.channelId)}
  `);
  if (rows.length === 0) return null;
  return { userIds: [...new Set(rows.map((r) => r.id))].sort(), at: Number(rows[0]!.at) };
}

/** A voice call: a stretch of time in which a channel held at least two members without a break. */
export interface VoiceCall {
  /** The voice channel. */
  channelId: string;
  /** When the second member arrived. */
  start: number;
  /** When fewer than two were left. */
  end: number;
  /** Everyone who was in the channel during the call, by id. */
  userIds: string[];
}

/**
 * The longest call in a set of voice spans. Per channel, a sweep over the
 * spans' start and end points finds the stretches in which at least two
 * distinct members were present; the longest wins (ties: the earliest). The
 * sweep runs in JavaScript over the spans, like the shared voice-overlap sweep
 * (`queries/voice-overlap.ts`), because "at least two at once" is not a
 * grouping.
 *
 * @param spans - Voice spans already cut to the period (`voiceSpansIn`).
 * @returns The longest call, or null when two members never overlapped.
 */
export function longestVoiceCall(spans: VoiceSpan[]): VoiceCall | null {
  const byChannel = new Map<string, VoiceSpan[]>();
  for (const s of spans) {
    if (s.end <= s.start) continue;
    const list = byChannel.get(s.channelId) ?? [];
    list.push(s);
    byChannel.set(s.channelId, list);
  }
  let best: VoiceCall | null = null;
  for (const [channelId, list] of [...byChannel].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Ends sort before starts at the same second, so back-to-back spans of one member do not overlap.
    const events = list
      .flatMap((s) => [
        { t: s.start, kind: 1, userId: s.userId },
        { t: s.end, kind: -1, userId: s.userId },
      ])
      .sort((a, b) => a.t - b.t || a.kind - b.kind);
    const present = new Map<string, number>();
    let callStart: number | null = null;
    for (const ev of events) {
      present.set(ev.userId, (present.get(ev.userId) ?? 0) + ev.kind);
      if (present.get(ev.userId) === 0) present.delete(ev.userId);
      if (callStart === null && present.size >= 2) callStart = ev.t;
      else if (callStart !== null && present.size < 2) {
        const call = { channelId, start: callStart, end: ev.t };
        if (call.end > call.start && (best === null || call.end - call.start > best.end - best.start || (call.end - call.start === best.end - best.start && call.start < best.start))) {
          best = { ...call, userIds: [] };
        }
        callStart = null;
      }
    }
  }
  if (best === null) return null;
  const call = best;
  call.userIds = [...new Set(spans.filter((s) => s.channelId === call.channelId && s.start < call.end && s.end > call.start).map((s) => s.userId))].sort();
  return call;
}
