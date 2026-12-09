/**
 * The year's messages ranked by reactions: the personal "most reacted message"
 * titles and the server story's message of the year both read this ranking.
 *
 * A message counts by the number of distinct members who reacted to it and
 * still have a reaction on it, not counting its author. The message's time is
 * its row in `activity_messages` when there is one, otherwise the time inside
 * its Discord id (a snowflake), so messages by bots (which the log never
 * records) still rank. The author is the one the reaction rows recorded, or the
 * message row's. Excluded channels, and threads under them, are left out. No
 * message text is read: the log never stores it.
 *
 * See docs/activity/wrapped.md (Titles).
 *
 * @packageDocumentation
 */
import { sql } from "drizzle-orm";
import { db, schema } from "../../../../db/index.ts";
import { notExcluded } from "../../exclusion.ts";
import { yearPeriod } from "../../wrapped/extras.ts";

/** Discord's epoch (1 Jan 2015) in milliseconds: snowflake time starts here. */
const DISCORD_EPOCH_MS = 1420070400000;

/** A message and how many distinct members reacted to it (the author excluded). */
export interface ReactedCandidate {
  /** The message id. */
  messageId: string;
  /** The channel the message is in. */
  channelId: string;
  /** The message's author. */
  authorId: string;
  /** Distinct reactors other than the author. */
  reactions: number;
}

/**
 * The most reacted messages of a year, most first, ties by message id (the
 * older message first). One grouped SQL query over the year's live reactions.
 * Messages whose author is unknown are left out.
 *
 * @param year - The UTC calendar year (the message was sent in it).
 * @param limit - How many to return.
 * @returns Up to `limit` candidates; empty when nothing was reacted to.
 */
export function rankReactedMessages(year: number, limit: number): ReactedCandidate[] {
  if (limit <= 0) return [];
  const { from, to } = yearPeriod(year);
  const r = schema.activityReactions;
  const m = schema.activityMessages;
  const sent = sql`coalesce(${m.ts}, ((cast(${r.messageId} as integer) >> 22) + ${DISCORD_EPOCH_MS}) / 1000)`;
  const author = sql`coalesce(${r.messageAuthorId}, ${m.userId})`;
  const rows = db.all<{ messageId: string; channelId: string; authorId: string; reactions: number }>(sql`
    select ${r.messageId} as messageId, max(${r.channelId}) as channelId, max(${author}) as authorId,
      count(distinct ${r.userId}) as reactions
    from ${r} left join ${m} on ${m.messageId} = ${r.messageId}
    where ${r.removedAt} is null
      -- A reaction is never older than its message: this bound uses the index.
      and ${r.addedAt} >= ${from}
      and ${sent} >= ${from} and ${sent} < ${to}
      and ${author} is not null and ${r.userId} != ${author}
      and ${notExcluded(r.channelId, r.parentChannelId)}
    group by ${r.messageId}
    order by reactions desc, length(${r.messageId}) asc, ${r.messageId} asc
    limit ${limit}
  `);
  return rows.map((row) => ({
    messageId: row.messageId,
    channelId: row.channelId,
    authorId: row.authorId,
    reactions: Number(row.reactions),
  }));
}
