# Activity analytics: everyone-tier views

Queries in `src/plugins/activity/queries/user.ts`, routes in `api/user.ts`, shapes in
`types/user.ts`. Every route is `GET`, `access: "user"`, and takes `?period=` (`7d`, `week`, `30d`
(default), `term`, `year`, `all`); an unknown value answers 400 `{ "error": ... }`.

All buckets are UTC and weekday 0 is Monday. Excluded channels, and every thread under one, are
hidden from every view, including rows written before the channel was excluded. An empty log gives
empty arrays and a zero heatmap.

| Route | Query | Meaning |
|---|---|---|
| `/api/activity/user/rhythm` | `rhythm` | Two 7x24 heatmaps: messages per cell, and connected voice hours per cell (a segment is spread over the hours it covers); `voice` is `null` until voice is ready. `max` is the largest cell. |
| `/emoji` | `emojiLeaderboard` | Top emoji (20): text uses plus reactions still standing. Keys are the stored form: a unicode character or `custom:<id>`. |
| `/emoji-trend` | `emojiTrend` | Weekly uses of the top 5 emoji, 7-day buckets from the period start (from the first use for `all`). |
| `/emoji-graveyard` | `emojiGraveyard` | The guild's custom emoji never used in text or as a reaction, all time, as `GraveyardEmoji` `{ id, name }`. The route reads the ids from the guild cache and adds `name` from it (null when unknown). |
| `/reacted` | `mostReacted` | Top 10 messages by net reactions (added minus removed), with channel, thread parent (`parentChannelId`) and author id. The route returns `NamedReactedRow`: it adds `channelName` and `parentChannelName` from the guild channel cache (null when unknown, `parentChannelName` null for a normal channel), the same way `/channels` names its rows. |
| `/channels` | `channelFavourites` | Channels by messages. A thread ranks as a channel of its own (`parentChannelId` set); a thread under an excluded channel is hidden. The route adds `name` and `parentName` from the guild channel cache (null when unknown). |
| `/voice` | `voiceFavourites` | Empty until voice is ready. Voice channels (names added like `/channels`) by connected seconds inside the period; an open segment runs to its last heartbeat. |
| `/voice-status` | `voiceReadiness` | `{ ready, readyAt }`: whether the voice views are unlocked and, if not, when (null with no voice recorded). Takes no period. Pages use it to say "voice stats unlock on <date>". |
| `/sharing` | `sharing` | Images, videos, audio, stickers, gifs (tenor and giphy domains) and links per domain. |
| `/awards` | `awards` | See below. |

## Awards

Awards and the most-reacted leaderboard (`/reacted`, author ids) are the only views that name a member (user ids only). An award nobody
qualifies for is omitted.

- `night-owl`: most messages 00:00 to 04:59 UTC.
- `earliest-bird`: most messages 05:00 to 07:59 UTC.
- `longest-voice`: the longest closed voice segment, in seconds.
- `fastest-replier`: lowest median of reply time minus parent time, with at least 10 replies; replies
  whose parent was not recorded are skipped.
- `most-replied-to`: most replies received from other members.

Ties go to the lower user id.

Night owl and earliest bird come from one grouped read of the messages before 08:00 UTC. The
fastest replier comes from one join of the period's replies onto their parents (by the unique
`message_id`), whose per-reply delays come back for the medians; members with fewer than 10 are
dropped in code.

## Reading a period

The `activity_messages` log holds over a million rows on a real server, so how a period is read
matters more than the arithmetic. `queries/scan.ts` decides it, for these views and the admin ones
(`docs/activity/queries-admin.md`):

- **A period that reaches back to the table's first row** (`all`, or any `from` at or before the
  oldest `ts`) is read with one plain table scan (`NOT INDEXED`), and the `ts` bounds every row
  already meets are left out (the upper bound stays only if some row is at or after `to`).
  SQLite would otherwise walk the `ts` index over every row and fetch each one out of order,
  which measured two to four times slower than the scan on a 1.5 M row copy. `periodScan` reads
  the oldest and newest `ts` from the index (two lookups) to decide.
- **Any other period** keeps the `from <= ts < to` range, served by the `ts` index.
- **Exclusion after grouping.** `notExcluded` costs a lookup per row and per column. Where the
  channel and parent columns are already the group key (`channelFavourites`, the message counts
  of `channelHealth`), the query groups without it and drops the excluded groups afterwards
  (`visibleChannel`), with the same result. Elsewhere the cheap tests (hour band, "is a reply",
  "has attachments") come before `notExcluded` in the `WHERE`, so it runs on fewer rows.

Results are identical either way: every rewrite was compared view by view and period by period
against the previous queries on a production copy, with the real exclusion list, with none, and
with one that hides busy channels and a thread.
`queries/scan.test.ts` checks that a whole-period read and an index read of the same rows agree.

## Voice readiness

Everything derived from voice is withheld until the voice log holds two whole UTC months
(`voice-ready.ts`, `voiceReadiness()`). Until then `rhythm.voice` is `null`, `voiceFavourites`
returns `[]` and `awards` leaves out `longest-voice`; nothing is zero-filled. Message views are not
affected. The routes check readiness once per request; the query functions take it as a `voiceOk`
argument (default: a fresh check) so a caller can reuse one result.

## Memo

The heavy views (`awards`, `emoji`, `emoji-trend`, `emoji-graveyard`, `channels`, `sharing`,
`rhythm`, `reacted`, `voice`) keep their query result in a small in-memory memo (`api/memo.ts`),
keyed by route, `?period=`, the exclusion list and, for the voice views, whether voice is ready (for
`emoji-graveyard`, the guild's emoji ids). A result is fresh for ten minutes after it is computed and
is then served stale for up to an hour while one background refresh runs per key, so a burst of page
loads runs each query once and the numbers can be up to ten minutes old. The heavy views are warmed
every nine minutes, and the queries themselves run in the read worker, not on the main thread (see
[workers.md](workers.md)). Names from the guild
cache are added on every call, outside the memo. None of these views depends on who asks, so none
is keyed by user id (`userMemo` takes a `userId` for a view that would). The memo holds at most
256 results and drops the least recently used first.
