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

/** The ballot box, as the reaction key is stored (without U+FE0F) and as it may be written with it. */
const BALLOT_BOX = "\u{1F5F3}";
const BALLOT_BOX_VS16 = "\u{1F5F3}️";

/** A message and how many distinct members reacted to it (the author excluded). */
export interface ReactedCandidate {
  /** The message id. */
  messageId: string;
  /** The channel the message is in. */
  channelId: string;
  /**
   * The message's author; null when the log has none, which is a bot's or a webhook's message (the
   * capture records no author for those). Only {@link RankOptions.requireAuthor} rules these out.
   */
  authorId: string | null;
  /** Distinct reactors other than the author. */
  reactions: number;
}

/** What {@link rankReactedMessages} may be asked to leave out. */
export interface RankOptions {
  /**
   * Leave out messages with no known author (a bot's or a webhook's). The titles need this, since a title
   * goes to a member; the server's message of the year does not, so a bot's post can win it.
   */
  requireAuthor?: boolean;
}

/**
 * The most reacted messages of a year, most first. Ties break in three steps: more reactions in total
 * (every emoji, so a message that drew several emoji beats one that drew a single one), then more distinct
 * emoji, then the older message (the smaller id), so the order never changes between runs. One grouped SQL
 * query over the year's live reactions.
 *
 * @param year - The UTC calendar year (the message was sent in it).
 * @param limit - How many to return.
 * @param options - See {@link RankOptions}.
 * @returns Up to `limit` candidates; empty when nothing was reacted to.
 */
export function rankReactedMessages(year: number, limit: number, options: RankOptions = {}): ReactedCandidate[] {
  if (limit <= 0) return [];
  const { from, to } = yearPeriod(year);
  const r = schema.activityReactions;
  const m = schema.activityMessages;
  const sent = sql`coalesce(${m.ts}, ((cast(${r.messageId} as integer) >> 22) + ${DISCORD_EPOCH_MS}) / 1000)`;
  const author = sql`coalesce(${r.messageAuthorId}, ${m.userId})`;
  const knownAuthor = options.requireAuthor ? sql`and ${author} is not null` : sql``;
  const rows = db.all<{ messageId: string; channelId: string; authorId: string | null; reactions: number }>(sql`
    select ${r.messageId} as messageId, max(${r.channelId}) as channelId, max(${author}) as authorId,
      count(distinct ${r.userId}) as reactions, count(*) as total, count(distinct ${r.emoji}) as kinds
    from ${r} left join ${m} on ${m.messageId} = ${r.messageId}
    where ${r.removedAt} is null
      -- A reaction is never older than its message: this bound uses the index.
      and ${r.addedAt} >= ${from}
      and ${sent} >= ${from} and ${sent} < ${to}
      -- The author's own reaction does not count; with no known author there is none to leave out.
      and (${author} is null or ${r.userId} != ${author})
      ${knownAuthor}
      -- A ballot is a vote on an election candidate's card, not appreciation: it is not counted.
      and ${r.emoji} not in (${BALLOT_BOX}, ${BALLOT_BOX_VS16})
      and ${notExcluded(r.channelId, r.parentChannelId)}
    group by ${r.messageId}
    order by reactions desc, total desc, kinds desc, length(${r.messageId}) asc, ${r.messageId} asc
    limit ${limit}
  `);
  return rows.map((row) => ({
    messageId: row.messageId,
    channelId: row.channelId,
    authorId: row.authorId,
    reactions: Number(row.reactions),
  }));
}
