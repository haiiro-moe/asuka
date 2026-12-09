# Activity analytics: Wrapped

Wrapped is a yearly, Spotify-Wrapped-style look back at the year on the server. Each member with
activity gets a personal, reusable link, `/wrapped/<token>`, that opens a story of their own
numbers, and the server gets one public story of the whole house, `/wrapped/s/<token>`. Members who
opted in get their link by DM. This page covers the server side: the snapshots, the links, the
three run steps, sign-ups, the DM, the cards, the `/wrapped` command and the routes. The story pages
are in the web app.

The tables (`activity_wrapped_runs`, `activity_wrapped_links`, `activity_wrapped_optins`,
`activity_wrapped_server`, `activity_wrapped_signup`) are described in [foundation.md](foundation.md).

## Rules

- **Nothing is automatic.** There is no schedule, and nothing runs, is sent or is posted at load or
  boot. Each step starts only when an admin starts it, from the dashboard or `/wrapped`.
- **Processing, sending and announcing are separate steps.** Processing writes to nobody but the
  admin who started it. DMs go out only in the send step, the announcement only in the send step
  (when asked) or the announce step.
- **DMs go only to members who opted in** (`/wrapped optin` or the sign-up button). Processing makes
  a link for every member with activity, but the send step writes only to opted-in members, and so
  does an admin's resend (`POST .../resend/:userId`), which refuses a member who is not opted in.
- **A link shows only its holder's snapshot.** It is reusable: opening it counts the open and
  never deletes it. An unknown, truncated or other member's token gets a 404 and no data.
- **Opt-in is for DMs only.** It decides whether the bot sends a member their DM and nothing else:
  everyone is in the data, the stats, the personal links, `/wrapped me` and the server story whether
  or not they opted in, and nobody can opt out of that. The exclusion list (excluded channels) is
  the only way to keep anything out of the data.
- **Naming on the server story**: members are named only in the year's records: the best pair, the
  best club's founder, who sent the first message (never what it said), who was in the longest call
  and the author of the most reacted message (see [wrapped-message.md](wrapped-message.md)), whoever opted in. No member's personal snapshot is part
  of it. Snapshots from before December 2026 also name the president; new ones do not.
- **Years are UTC calendar years**: from 1 Jan 00:00:00 UTC (inclusive) to the next 1 Jan
  (exclusive). A message at 23:59:59Z on 31 Dec counts for that year. Wrapped runs before the year
  is over (10-13 December), so a snapshot is the year to date: no row lies in the future, so the
  calendar bounds and "1 Jan to now" give the same counts. Only figures that split the year in two
  (the emoji of the year, the rising channel) use the elapsed year (`elapsedYear`: 1 Jan to now, or
  the whole year once it is over). Nothing is awarded that needs the year to be over.
- **Threads are channels**: anything ranked by channel groups by the message's own channel. Excluded
  channels, and threads under them, are left out of every number.
- **Voice needs two whole months of data.** Nothing derived from voice is shown until the voice log
  holds two whole UTC months (`src/plugins/activity/voice-ready.ts`); see "Voice readiness" below.
- **All aggregation is in SQL** (`group by`, joins, window functions for the median, streaks and
  runs); only one row per member, club, term, day, hour, channel or emoji comes back to JavaScript.
  The year's messages are read **once** per run (`yearMessageScan`, below) and that scan serves the
  message titles and the server story.

## Code

```
src/plugins/activity/
  types/wrapped.ts      WrappedData, WrappedClub, WrappedPresidency, WrappedTitle, ServerWrapped,
                        WrappedRunStatus, WrappedSignupState and the route response types
                        (types only; the web app imports them)
  wrapped/
    data.ts             buildWrapped, wrappedShared, yearBounds, activeMemberIds, leftMemberIds
    extras.ts           clubYearStats, clubFor, presidencyTermsIn, presidencyFor,
                        serverActivityPercent, emojiTotals, electionsIn
    titles.ts           titleAwards, titlesFor, yearScan, milestonePositions, ordinal and the
                        thresholds (MIN_MESSAGES, MIN_VOICE_HOURS, MIN_COMEBACK_DAYS, ...)
    server.ts           buildServerWrapped, buildServerSnapshot (adds the most reacted message),
                        dayRecords, serverWrappedDeps, getOrCreateServerToken,
                        storeServerWrapped, getServerWrappedByToken, serverWrappedUrl
    message-of-the-year.ts  fetchMostReactedMessage (see wrapped-message.md)
    links.ts            newToken, linkUrl, getLinkByToken, peekLinkByToken, upsertWrappedLink,
                        ensureWrappedLink, getWrappedLink, listFailedDms
    run.ts              startWrappedRun, startWrappedSend, postAnnouncement, resumeWrappedRun,
                        getWrappedStatus, latestRunPhase, resendWrappedDm, waitForWrappedRun,
                        wrappedRunTiming
    preview.ts          startWrappedPreview, resumeWrappedPreview, discardWrappedPreview,
                        getPreviewStatus, getPreviewServerByToken, parseMemberIds,
                        waitForWrappedPreviews
    signup.ts           postSignupMessage, closeSignups, reopenSignups, signupsClosed,
                        getSignupState
    dm.ts               sendWrappedDm, wrappedDmPayload
    optin.ts            isOptedIn, setOptIn, optedInCount, applyOptInChoice, signupMessage
    banner.ts           the "wrapped <year>" title banner above the sign-up, DM and announcement
    commands.ts         /wrapped
    listeners.ts        the wrapped:optin and wrapped:optout buttons
    testing.ts          test helpers (fake client, table reset)
  queries/wrapped/
    year-scan.ts        yearMessageScan (the one pass over the year's messages), messagesAtPositions,
                        repliesReceived, mentionsReceived, reactionsGiven, soleCustomEmoji
    reacted.ts          rankReactedMessages (the most reacted messages; also used by the message of the year)
    server.ts           totalEmojiUses, emojiGrowth, risingChannel
    voice.ts            memberVoiceDays, firstVoiceJoin, longestVoiceCall
  api/wrapped.ts        wrappedRoutes
src/core/images/components/wrapped-card.tsx          the member card (renderWrappedCardPng)
src/core/images/components/wrapped-server-card.tsx   the server card (renderWrappedServerCardPng)
```

## Voice readiness

`voiceReadiness(now)` (`voice-ready.ts`) says whether the voice log is old enough. Processing checks it
**once** when it starts (or resumes) and passes the answer down through `wrappedShared(year,
voiceReady)` and `buildServerWrapped(year, { voiceReady })`; the on-demand paths (`ensureWrappedLink`,
the server-link route) check it once per request. Both snapshots store the answer as `voiceReady`,
so a story never changes after it is sent, and the public responses repeat it at the top level.

The Wrapped paths (processing, the private preview, `wrappedShared`, `buildServerWrapped`, the
titles and club stats) ask `voiceReadinessForYear(year)`, which judges readiness at
`min(now, the year's last second)`. Processing 2026 after 1 Feb 2027 therefore does not show
voice when the log only became ready in 2027: a log that started on 15 Nov 2026 holds six weeks
of 2026, not two whole months.

While voice is **not** ready:

- `WrappedData.voiceHours` and `ServerWrapped.voiceHours` are `null` (never a made-up zero); the
  cards drop their voice row and the story pages skip the voice slide.
- The soulmate is chosen from replies and mentions only; the best pair from replies only, with
  `bestPair.voiceHours` null.
- The voice titles (`longest-voice`, `most-voice-hours`, `club-most-voice`, `first-voice-call`,
  `most-voice-partners`, `voice-connoisseur`, `only-in-voice`) are not awarded, a club's
  `voiceRank` is null and the club voice figures are not computed; the server story has no
  `longestCall`.
- Voice time alone does not make a member active, so a member with only voice gets no snapshot.
- Presidency numbers do not use voice and are unchanged.

When voice is ready, everything is as described below.

## The member snapshot

`buildWrapped(userId, year, shared?)` returns a `WrappedData`, or null when the member has no
message, live reaction or voice time that year. A run computes the year aggregates once
(`wrappedShared(year)`: club stats, presidency terms, title winners) and passes them in.

| Field | From |
|---|---|
| `messages` | their messages |
| `voiceHours` | their voice segments, clipped to the year, one decimal; null while voice is not ready |
| `topEmoji` | up to 3: emoji in their message text plus reactions they added and did not remove, merged by emoji key |
| `busiestHour` | UTC hour (0-23) with most messages |
| `hourlyMessages` | their messages in each of the 24 UTC hours (index 0 = 00:00), for the busiest-hour chart; absent on snapshots built before December 2026 |
| `busiestDay` | UTC weekday with most messages, lowercase (`tuesday`) |
| `topChannelId` | channel with most messages; a thread counts as a channel of its own (the public response adds its parent's name) |
| `mostRepliedToId` | who they replied to most (never themselves) |
| `soulmateId` | the counterpart with the highest weight: 1 per reply they sent, 1 per mention they sent, 1 per 10 minutes (`VOICE_OVERLAP_SECONDS_PER_POINT`) in the same voice channel at the same time |
| `xpLevel` | their current level from `members` |
| `club` | the club they own (see below), or null |
| `presidency` | their presidency that year (see below), or null |
| `titles` | the titles they won (see below) |
| `voiceReady` | whether voice figures were shown when the snapshot was taken |

The soulmate and most-replied-to fields keep only the other member's id, never a number about them.
Replies and mentions count in the member's direction only (what they sent). Reply pings are not
mention rows and bots are never recorded, so neither counts. Ties go to the lowest hour, the
earliest weekday (Monday first) and the lowest id.

### Club

`clubYearStats(year)` gives every **approved** club's members (accepted, now), messages and voice
seconds that year. Messages are attributed by the club's `channelId` and `threadId`, matching a
message's own channel or its parent; voice by `voiceChannelId` and `channelId`. `clubFor` picks the
club the member owns with the most messages and ranks it among all approved clubs by messages,
members and voice (competition rank: 1 + how many are strictly higher, so ties share).

### Presidency

Terms come from the elections history (`getPresidencyHistory` in `elections/service.ts`): a term runs
from its election's close to the next election's start, or to now while ongoing. `presidencyFor`
clips the member's terms to the year (and to now for the current year):

- `terms`: their terms overlapping the year; `daysInOffice`: whole days (floor of the clipped seconds).
- `votes` and `votePercent`: from the election of their latest term in the year; the percentage is
  their votes over all candidates' votes, rounded; null without a candidate row or votes.
- `messagesInOffice`: their messages during the terms; `perDay`: over `max(1, daysInOffice)`, one decimal.
- `serverActivityPercent`: the server's messages per day during the terms against its messages per
  day over the year so far (the whole year once it is over), minus 100%, rounded; 0 without data.
- `topEmojiInOffice`: their most used emoji key during the terms (text and reactions).

### Titles

`titleAwards(year)` gives every title and its winners; `titlesFor(userId, year)` filters one
member's, in the order below. Ranked titles go to rank 1 only, and a tie shares the title
(`joint 1st of N`). A quiet year awards nothing.

**Minimums.** Every title that comes from messages, reactions, mentions or emoji, and every
one-off honour (first message, milestones, most reacted, the "only you" titles), needs the winner to
have sent **100 messages** that year (`MIN_MESSAGES`); every voice title needs **10 hours in voice**
(`MIN_VOICE_HOURS`). A one-off honour whose holder misses the minimum is not handed to anyone else:
nobody gets it. `N` in `1st of N` is how many members met the minimum (or how many approved clubs
there are). Voice titles are awarded only while voice is ready. Excluded channels, and threads under
them, are left out of every title.

**Detail.** Every title has a `detail`: a short lowercase phrase the story prints under its label,
e.g. `1st of 43, most after midnight` or `1st of 32, 41 days in a row`. Dates use the house format
(`1 Jan at 00:34 utc`).

**Speed.** The message titles read one per-member table from `yearMessageScan` (one SQL statement:
the year's messages grouped once per member, day, hour and channel, then streaks, silences, busiest
hour and channel with window functions). The other titles are one grouped query each over the
smaller tables (reactions, mentions, emoji, voice). On the production copy (178,000 messages in
2026) the whole set takes about 1.4 s cold and 1 s warm.

| Key | Label | Winner | Minimum |
|---|---|---|---|
| `night-owl` | night owl | most messages 00:00-04:59 UTC | 100 messages |
| `earliest-bird` | earliest bird | most messages 05:00-07:59 UTC | 100 messages |
| `longest-voice` | longest voice | longest closed voice segment (clipped to the year) | 10 voice hours |
| `fastest-replier` | fastest replier | lowest median reply time, 10 replies or more | 100 messages |
| `most-replied-to` | most replied to | most replies received (not their own) | 100 messages |
| `most-messages` | most messages | most messages | 100 messages |
| `most-voice-hours` | most voice hours | most voice time | 10 voice hours |
| `emoji-lord` | emoji lord | most emoji uses (text and reactions) | 100 messages |
| **Habits** | | | |
| `longest-streak` | longest streak | longest run of consecutive UTC days with a message | 100 messages |
| `comeback` | comeback | longest silence between two active days, at least 14 quiet days (`MIN_COMEBACK_DAYS`) | 100 messages |
| `loyalist` | one-channel loyalist | highest share of messages in one channel, at least 90% (`LOYALIST_SHARE`); a thread is a channel of its own | 100 messages |
| `channel-hopper` | channel hopper | most distinct channels written in | 100 messages |
| **Social** | | | |
| `most-reactions-given` | most reactions given | most reactions added and not removed | 100 messages |
| `most-voice-partners` | most voice partners | most distinct members shared a voice channel with (the shared overlap sweep) | 10 voice hours |
| `most-mentioned` | most mentioned | most mentions received (not their own) | 100 messages |
| `always-replies` | always replies | highest share of messages that are replies | 100 messages |
| `never-replies` | never replies | lowest share of messages that are replies (0 is allowed: `never replied once`) | 100 messages |
| **More** | | | |
| `weekend-warrior` | weekend warrior | highest share of messages on Saturday and Sunday (UTC) | 100 messages |
| `clockwork` | clockwork | highest share of messages in their own busiest UTC hour | 100 messages |
| `link-sharer` | link sharer | most messages with a link | 100 messages |
| `picture-poster` | picture poster | most files attached (all kinds) | 100 messages |
| `sticker-lord` | sticker lord | most stickers sent | 100 messages |
| `voice-connoisseur` | voice chat connoisseur | most distinct UTC days in voice | 10 voice hours |
| `the-regular` | the regular | most distinct UTC days with a message | 100 messages |
| `day-one` | day one | longest run of consecutive active days that started in the year's first 7 days | 100 messages |
| `magnet` | magnet | most distinct members who replied to them | 100 messages |
| `only-in-voice` | alone in voice | most UTC days on which they were the only member in voice | 10 voice hours |
| **Firsts** | | | |
| `first-message` | first message of the year | wrote the year's first message (by time, then row id) | 100 messages |
| `first-voice-call` | first voice call of the year | the earliest voice segment that starts in the year (ties share) | 10 voice hours |
| **Milestones** | | | |
| `milestone-<n>` | the 1,000th message (and so on) | wrote the server's n-th message of the year, for n = 1,000, 5,000, 10,000, 25,000, 50,000, 100,000, 250,000, 500,000, 1,000,000 ... up to the year's total (`milestonePositions`); one title per milestone | 100 messages |
| **Most reacted** | | | |
| `most-reacted-1` ... `most-reacted-5` | most reacted message, 2nd most reacted message, ... | the author of the year's 1st to 5th most reacted message (`rankReactedMessages` with `requireAuthor`: distinct members with a live reaction, the author not counted; ties by total reactions, then distinct emoji, then the older message; messages with no known author are left out); no message text is read or shown | 100 messages; the message needs 3 reactors (`MIN_REACTORS`) |
| **Only you** | | | |
| `only-quietest-day` | alone on the quietest day | the only member who wrote on the server's quietest day with a message (ties: the earliest) | 100 messages |
| `never-emoji` | no emoji | the only member with 100+ messages who never used an emoji, in text or as a reaction | 100 messages |
| `only-hour` | the 5 am person (the hour varies) | the only member whose busiest UTC hour is that hour; when several hours have a single such member, the hour the server is quietest in (ties: the earliest), so one a year | 100 messages |
| `only-emoji-<id>` | only one using :name: | the only member who used that custom emoji (text or reactions), at least 25 uses (`MIN_SOLE_EMOJI_USES`); at most one per member (their most used) | 100 messages |
| **Clubs and chair** | | | |
| `club-most-members` | biggest club | the owner of the club with most members | the club wrote 100 messages |
| `club-most-messages` | loudest club | the owner of the club with most messages | the club wrote 100 messages |
| `club-most-voice` | club in voice | the owner of the club with most voice time | the club has 10 voice hours |
| `president` | president | everyone who held the chair that year | |

Day-based titles count UTC days. "Replies" are messages that reply to another message;
`most-replied-to` and `magnet` count replies to the member from someone else.

## The server snapshot

`buildServerWrapped(year, deps)` returns a `ServerWrapped`, or null when nobody wrote or spoke
that year. `deps` carries the guild's custom emoji ids and a name lookup; the run builds them from
the guild cache with `serverWrappedDeps(ctx)` (fetching members once when the cache is short), so
names are stored in the snapshot and the public story never calls Discord. Tests pass fakes. A run
also passes its year aggregates (clubs and the message scan, `WrappedShared`), so the year's
messages are read once for the titles and the server story together.

Runs and previews call `buildServerSnapshot(year, deps)`, which is `buildServerWrapped` plus the
most reacted message: it awaits `fetchMostReactedMessage(year)` (`message-of-the-year.ts`, see
[wrapped-message.md](wrapped-message.md)), which fetches the message from Discord and caches its
media. A failure there is logged and leaves `mostReactedMessage` null; it never stops the run. The
admin `server-link` route builds without it.

| Field | From |
|---|---|
| `messages`, `speakers` | all messages, distinct authors |
| `voiceHours` | all voice segments, clipped; null while voice is not ready |
| `voiceReady` | whether voice figures were shown when the snapshot was taken |
| `topEmoji` (5), `unusedCustomEmoji` | text and reactions merged; the guild's custom emoji with no use that year |
| `totalEmojiUses` | every emoji use: each occurrence in message text plus every live reaction |
| `emojiOfTheYear` | the custom emoji whose use grew most (`secondHalf - firstHalf`) between the halves of the elapsed year, with at least 20 uses in all; ties: more uses, then the key; null when none grew |
| `topChannels` (5) | by the message's own channel; a thread carries its parent's name |
| `risingChannel` | the channel whose share of the server's messages rose most from the first half of the elapsed year to the second (split at a UTC day), with at least 500 messages; a thread uses its own name with `parentName`; `fromShare`/`toShare` are fractions 0-1; null when no share rose |
| `busiestHour`, `quietestHour`, `hourlyMessages` | the 24 UTC hours by messages; the quietest may be an hour with none; ties: the earliest hour |
| `busiestWeekday` | UTC weekday by messages; ties: Monday first |
| `busiestDay`, `quietestDay` | the UTC day with most and with fewest messages (among days with at least one), `{ date: "YYYY-MM-DD", messages }`; ties: the earliest |
| `mostTalkersDay` | the UTC day with the most distinct writers, `{ date, talkers }` |
| `longestRun` | the longest run of consecutive UTC days with a message, `{ days, from, to }` (both inclusive) |
| `firstMessage` | who wrote the year's first message and when (`{ name, at }`), never what it said |
| `longestCall` | the longest stretch in which one voice channel held two or more members without a break (a segment still open counts to its last heartbeat), `{ minutes, names }` with everyone in the channel during it; null while voice is not ready or when two members never overlapped |
| `bestPair` | the pair with the highest weight of replies between them (1 each, either way) and voice time together (1 per 10 minutes). The top pair only; null when there is no pair (no runner-up is named instead). Opt-in plays no part: the snapshot is served as stored, so opting in or out later changes nothing (`getServerWrappedByToken`, used by both public routes) |
| `bestClub` | the approved club with most messages, with its founder's name |
| `mostReactedMessage` | the year's most reacted message in full, added by `buildServerSnapshot` (see above) |
| `president` | no longer built; snapshots stored before December 2026 still carry it (whoever held the chair longest), and it stays readable |

Every field added in December 2026 is optional in the type, so stored snapshots without them still
load and render; the story pages skip a slide whose field is absent.

The year's server row holds a reusable token (`getOrCreateServerToken`, 32 random bytes) that is
kept when a later run refreshes the snapshot, and `announcedAt`.

## Links

A link row is keyed by (`userId`, `year`) and holds the token, the JSON snapshot, the DM status
(`pending`, `sent`, `failed`, `skipped`), the open count and `processedRunId`.

- `newToken()`: 32 random bytes, base64url, 43 characters.
- `linkUrl(token)`: `${PUBLIC_URL}/wrapped/<token>`; `serverWrappedUrl(token)`: `${PUBLIC_URL}/wrapped/s/<token>`.
- `getLinkByToken(token)`: the member, year and snapshot; bumps `opens` and `lastOpenedAt`. Null
  for anything that is not an exact stored token. `peekLinkByToken` is the same without counting
  (the card image uses it).
- `upsertWrappedLink` creates a link or replaces its snapshot, keeping the token, DM status and
  opens. `ensureWrappedLink` returns an existing link as is, or builds the snapshot first.

## The three steps

Statuses: `processing` -> `processed` -> `sending` -> `done`, plus `failed` and `interrupted`.

1. **Process**, `startWrappedRun(ctx, { year, startedBy })`: returns `started` or `already-running`
   at once and works in the background. The member list is every member with activity that year
   whose latest membership change is not a leave (`activeMemberIds`, sorted; `total` is set before
   returning). When the work starts, that list is intersected with the guild's live member list
   (`guild.members.fetch()`), so a member who left before capture started (no `leave` row) gets no
   link and does not count in `total` or the titles; when the fetch fails the run goes on with the
   membership table alone and says so in `error`. Each member's snapshot is built and their link
   upserted and stamped with the run id (`processedRunId`); `processed` is saved after every
   member. A link whose DM was already `sent` keeps its snapshot (a delivered story never changes)
   and is only stamped; unsent links are rebuilt. A member whose snapshot throws is counted in
   `buildFailed` (the first error goes to `error`) and processing carries on, still ending
   `processed`. Then the server snapshot is built and stored, unless the year was already
   announced: an announced server story is never rebuilt. The run ends `processed` ("ready to send") and the starting admin gets the
   `wrapped.processed` DM with a button to `${PUBLIC_URL}/#/activity-admin`; when that DM fails the
   same card goes to the mod-log channel, and when that is unset too, nothing. That notice never
   fails the run. No member is written to and nothing is announced.
2. **Send**, `startWrappedSend(ctx, { startedBy, announce = true })`: allowed when the latest run is
   `processed` or `done` (a later send reaches members who opted in since and retries failed links),
   or `failed` when its processing had completed (`processed` equals `total`), so a send that crashed
   is retried without reprocessing the year;
   returns `started`, `already-running` or `not-processed`. Failed and skipped links of the year go
   back to pending; each pending link of an opted-in member is DM'd, one per second
   (`wrappedRunTiming.sendDelayMs`), and becomes `sent` or `failed`; a pending link of a member who
   has not opted in becomes `skipped`; links already sent are never sent again; members who left
   are passed over. `sent` counts every sent link of the year, `failed` the failures of this send.
   **Circuit breaker:** five failures in a row that are not a refusal of one member (closed DMs
   50007, unknown user 10013, opening DMs too fast 40003: `PER_MEMBER_DM_CODES` in `dm.ts`) stop
   the send; the run ends `failed` with the reason in `error`, and every link not yet tried stays
   `pending`, so the next send continues. A send clears `error` when it starts.
   The run ends `done`; then, when `announce` is on, `postAnnouncement` runs; then
   `wrapped.run-finished` goes to the mod-log channel. `announce` is stored on the run for a resume.
3. **Announce**, `postAnnouncement(ctx, year)`: posts `wrapped.announce` (banner and a link button to
   the server story) to the announcement channel, at most once per year. It claims the year first
   with an atomic update (`announcedAt` set only where it is null) and an in-process guard, so two
   concurrent calls post once; a failed post releases the claim so it can be retried. Returns
   `posted`, `already-announced`, `not-processed` (the latest run of that year is not `processed` or
   `done`, or there is no server snapshot; an admin preview alone does not count), `no-channel` (no
   announcement channel is set) or `failed` (the channel could not be reached or the post failed).

`getWrappedStatus()` returns the newest run as a `WrappedRunStatus` (with `buildFailed` and
`error`), or `idle`. `skipped` and
`optedIn` come from the links and opt-in tables, `announcedAt` from the year's server row. A
`processing` or `sending` run not updated for more than 120 seconds, and not running in this
process, reports `interrupted`.

`resumeWrappedRun(ctx)` continues the phase that was interrupted. Processing takes a fresh member
list and processes every member whose link this run has not processed, so a member who became
active meanwhile is included, one who left is not, and nobody is processed twice (`total` never
shrinks); it then ends `processed` as above. Sending DMs the links still pending, with the run's
stored `announce`; the announcement stays once per year. Starting a new processing run while the
latest is interrupted marks the old one `failed` first. A failure in either step ends the run
`failed` and posts `wrapped.run-failed` to the mod-log channel.

`resendWrappedDm(ctx, userId, year)` DMs one member again, for the resend control on the failed
list. It refuses without sending: `no-link` (no link that year), `left` (the member left),
`not-opted-in`, `already-sent` (the link was delivered; the member's own `/wrapped me` is the way
back to it, and the admin's `open link` still works) and `sending` (a send step runs for the year,
or this link's DM is in flight). So only a `failed` link, or one not yet sent, is resent. On
success the run's `sent` counter becomes the number of sent links of the year, so a link is never
counted twice.

The send step reads each link again right before its DM and skips one that is no longer `pending`
or whose DM is in flight elsewhere (an in-process set shared with the resend).

## Sign-ups

The sign-up message is the `wrapped.signup` card ("wrapped is coming") with the opt in and opt out
buttons, posted to the announcement channel. `activity_wrapped_signup` keeps one row per year.

- `postSignupMessage(ctx, { year, buttons })` posts it (`buttons: false` posts the same card without
  buttons, information only) and stores the channel and message ids, replacing the year's previous
  record and opening sign-ups. Returns `posted` or `no-channel`.
- `closeSignups(ctx, year)` edits the posted message so both buttons are disabled (same labels) and
  marks the year closed; `reopenSignups(ctx, year)` re-enables them. A deleted message or channel is
  logged and the state changes anyway; a year without a message can be closed too.
- While the latest year's sign-ups are closed (`signupsClosed()`), the buttons and `/wrapped optin` /
  `optout` change nothing and reply `wrapped.signup-closed`. `/wrapped me` always works.

## Messages

All in `src/core/messages.ts`, category `Wrapped`, editable in the web editor.

| Key | Params | Where |
|---|---|---|
| `wrapped.signup` | `{year}` | announcement channel, posted by an admin; buttons `wrapped:optin`, `wrapped:optout` |
| `wrapped.optin` | | ephemeral reply to opting in |
| `wrapped.already` | | ephemeral reply to opting in twice |
| `wrapped.optout` | | ephemeral reply to opting out |
| `wrapped.signup-closed` | | ephemeral reply to opting in or out while sign-ups are closed |
| `wrapped.dm` | `{year}`, `{url}` | the DM; link button `open wrapped` to `{url}` |
| `wrapped.me-ready` | `{year}`, `{url}` | `/wrapped me`; link button to `{url}` |
| `wrapped.me-not-ready` | | `/wrapped me` before any run |
| `wrapped.me-empty` | `{year}` | `/wrapped me` with no activity that year |
| `wrapped.processed` | `{year}`, `{links}`, `{optedIn}`, `{url}` | DM to the admin who started processing (mod-log fallback); link button `open the dashboard` |
| `wrapped.announce` | `{year}`, `{url}` | announcement channel; link button `open the server wrapped` |
| `wrapped.run-finished` | `{year}`, `{admin}`, `{sent}`, `{failed}`, `{skipped}`, `{announcement}` | mod-log channel when the DMs finish (`wrapped dms finished`) |
| `wrapped.run-failed` | `{processed}`, `{total}` | mod-log channel |

Keep the button ids and param names: the listener matches the ids, and stored templates use the
params. `wrapped.signup`, `wrapped.dm` and `wrapped.announce` get the haiiro title banner (`wrapped
<year>`, attached as `wrapped-banner.png`) put first in their container in code; when the banner
cannot be rendered the message goes out text-only. A failed DM sends nothing else.

The replies of the admin subcommands and the `forbidden` card are plain `card()` acks in code, like
the elections commands, and are not editable.

## /wrapped

| Subcommand | Who | Does |
|---|---|---|
| `start [year]` | admin | process the year (default the current UTC year); says that a DM follows when it is done |
| `send [announce]` | admin | the send step; `announce` defaults to true; shows `» dms: opted-in members only (n of N)` and the announcement line |
| `announce` | admin | `postAnnouncement` for the latest run's year |
| `signups action:` | admin | `post`, `post-without-buttons`, `close`, `reopen` |
| `status` | admin | `getWrappedStatus` as a card (phase, counters, announcement, dates like `20 Dec 2026`) |
| `resume` | admin | `resumeWrappedRun` |
| `preview [year] [member] [members] [all]` | admin | start a private preview (see "Private wrapped (preview)"); `member` is one user, `members` up to 10 ids or mentions, `all` processes every member for the counts |
| `preview-discard` | admin | delete the admin's preview and its links |
| `optin`, `optout` | anyone | record the choice, ephemeral confirmation (or `wrapped.signup-closed`) |
| `me` | anyone | their own link for the latest run's year (opted in or not); `me-not-ready` before any run, `me-empty` without activity. A member a run missed gets a link made on the spot. |

The admin check is `isAdmin` (Administrator or Manage Server). The slow admin subcommands (`start`,
`send`, `announce`, `signups`, `resume`, `preview`, `preview-discard`) defer first (ephemeral) and answer through `editReply`, so the
3-second interaction deadline is never missed; `status` replies directly.

`me` for a member without a link counts their own messages and reactions first (indexed, no year
aggregate) and answers `me-empty` at once when there are none. Otherwise it defers, then builds
the snapshot. The year aggregates (`WrappedShared`: clubs, terms, the message scan, titles) come from a memo,
`sharedFor(year, voiceReady)` in `data.ts`: a run stores the ones it built, the memo is dropped
when a run starts or resumes, and an entry lives at most 10 minutes. So building a member on demand
costs their own queries, not the five seconds of the aggregates.

## Routes

| Route | Access | Response |
|---|---|---|
| `GET /api/activity/wrapped/run` | admin | `WrappedRunStatus` |
| `POST /api/activity/wrapped/run` | admin | body `{ year? }` (default the current UTC year), processing only; 202 or 409 `WrappedRunStartResponse`; 400 on a bad body |
| `POST /api/activity/wrapped/send` | admin | body `{ announce? }` (default true); 202 or 409 `WrappedSendResponse` |
| `POST /api/activity/wrapped/announce` | admin | `WrappedAnnounceResponse` for the latest run's year: 200 posted, 502 failed (retry), 409 otherwise |
| `POST /api/activity/wrapped/run/resume` | admin | 202 or 409 `WrappedResumeResponse` |
| `POST /api/activity/wrapped/resend/:userId?year=` | admin | `WrappedResendResponse`: 200 `sent` or `failed`, 404 `no-link`, 409 `left`, `not-opted-in`, `already-sent` or `sending`; year defaults to the latest run's |
| `GET /api/activity/wrapped/signup` | admin | `WrappedSignupState` (`year`, `posted`, `buttons`, `closed`, `optedIn`) |
| `POST /api/activity/wrapped/signup-message` | admin | body `{ year?, buttons? }` (defaults: current UTC year, true); the new `WrappedSignupState`; 400 when no announcement channel is set or reachable |
| `POST /api/activity/wrapped/signup/close` | admin | close sign-ups; the `WrappedSignupState` |
| `POST /api/activity/wrapped/signup/reopen` | admin | reopen sign-ups; the `WrappedSignupState` |
| `GET /api/activity/wrapped/optins` | admin | `{ count }` |
| `GET /api/activity/wrapped/failed?year=` | admin | `WrappedFailedList`: `{ year, items: { userId, state: "failed" }[], truncated }`, the failed DMs of members still opted in (never skipped, pending or sent), by user id, at most 200 (`truncated` when more exist); one SQL query (`listFailedDms`), no Discord call. Year defaults to the latest run's, else the current UTC year; 400 for a bad year |
| `GET /api/activity/wrapped/link/:userId?year=` | admin | `{ url }`, making the snapshot first if needed; 404 without activity |
| `GET /api/activity/wrapped/server-link?year=` | admin | `{ url }` of the server story, building its snapshot first if needed; 404 when nothing happened |
| `GET /api/activity/wrapped/t/:token` | public | `WrappedLinkResponse` (snapshot plus `displayName`, `soulmateName`, `mostRepliedToName`, `topChannelName` and `topChannelParentName` resolved now); counts an open; 404 otherwise |
| `GET /api/activity/wrapped/t/:token/card.png` | public | the member card PNG (no open counted); 404 JSON for an unknown token; the `WrappedLinkResponse` JSON when rendering fails |
| `GET /api/activity/wrapped/s/:token` | public | `ServerWrappedResponse` (`{ data, preview, voiceReady }`; `preview` is true for an admin preview link); 404 otherwise |
| `GET /api/activity/wrapped/s/:token/card.png` | public | the server card PNG; 404 JSON for an unknown token; the JSON when rendering fails |

The public routes need no session: the token is the authorisation.

Their `cache-control` (`wrappedCacheControl` in `api/wrapped.ts`): a private preview response,
JSON or card, is `no-store`; a real story's JSON is `private, no-cache` (names are resolved on
open); a real member or server card is `private, max-age=300`. No shared cache keeps any of them.

## The cards

`renderWrappedCardPng(data, displayName, avatarUrl?)` draws the member card (640 x
`WRAPPED_CARD_HEIGHT`, notch `wrapped: ~/<year>`): gold Jacquard title, the full-colour avatar in a
hairline frame (fetched with `fetchImageDataUri`; pass a PNG URL), name, level, then the rows messages,
in voice (only while voice is ready), your hour (the busiest UTC hour), busiest day (the member's weekday)
and top emoji, a `best friend` row, the member's titles as square tags (up to eight, then `+n more`), and a rose closing
line. The top emoji is its image with the use count; a custom emoji with no cached image shows `:name:` and the
count, a unicode one its Twemoji image (the count alone when there is none). `best friend` is the display name of the
member they replied to the most (`mostRepliedToId`), cleaned like the member's own name; the owner approved naming
that one member on the shared card on 2026-12-09, and the row is left out when there is no such member or no known
name. Nothing else about another member is drawn: not the soulmate and no number about the friend.

`renderWrappedServerCardPng(data)` draws the server card (640 x `wrappedServerCardHeight`, notch
`wrapped: ~/server/<year>`, title `the house, <year>`): rows for messages, voices, in voice (only while
voice is ready), busiest hour, busiest weekday, busiest day (date and count, only when the snapshot has
`busiestDay`), top channel (`thread in #parent` for a thread) and best club, then an emoji panel (the top
emoji's image as an 86px title with its name under it, beside the top five with rank, image, name and
uses) and a rose closing line. The president is never drawn, even on an older snapshot that still carries
it, and neither is the best pair. Both renderers return null on failure. How the emoji images are drawn
is in [../cards.md](../cards.md#wrapped-cards) and [../emoji-images.md](../emoji-images.md).

## Private wrapped (preview)

An admin can generate the year's Wrapped privately, to check it before the real run. Rulings
R-P1..R-P7 in the plan's DECISIONS.md. Code: `wrapped/preview.ts`.

- **A separate run kind.** A preview is a row in `activity_wrapped_runs` with `kind = "private"` and
  `ownerUserId` = the admin. Its links are rows with `private = 1` and `ownerUserId` set (the links
  key is (`userId`, `year`, `ownerUserId`), so a member can hold a real link and a preview link), and
  its server snapshot lives in the run's `preview` JSON with its own `serverToken`. The real run
  never sees private rows: every real-run query (latest run, counts, `skipped`, the failed list,
  sending, resend, the announcement check) filters `kind = "real"` or `private = 0`. A preview never
  touches the real run, its links, the sign-up message, `announcedAt` or the public server story,
  and a real run can run before, during or after one. One active preview per admin.
- **Scope.** The admin plus the most active members of the year by messages (3 by default, at most
  10), or an explicit list of at most 10 ids (which replaces the sample; non-numeric ids or more
  than 10 are refused). With `all`, every active member's snapshot is built too, for the counts; the
  DMs still cover the sample only.
- **Opt-ins are ignored** when generating. The status reports `wouldSkip` (processed members not
  opted in) and a per-member flag for the sample; each member preview says "would not be sent: not
  opted in" when that applies. The best pair is named regardless of opt-in.
- **Delivery.** When processing is done the bot DMs the admin, and only the admin: the intro
  (`wrapped.preview-intro`), then for each sampled member with activity the exact DM they would get
  (`wrapped.dm` with their private link) under a "preview for <name>" label (`wrapped.preview-for` or
  `wrapped.preview-skip`), then the announcement (`wrapped.announce` with its buttons disabled, under
  `wrapped.preview-announce`), then the private server link (`wrapped.preview-server`). Nothing is
  DM'd to a member and nothing is posted to any channel. When the admin's DMs are closed the status
  records `dmFailed` and an `error`, and nothing is retried; the links are in the status.
- **Lifecycle.** `processing` -> `processed` -> `sending` -> `done`, plus `failed` and `interrupted`
  (no update for 120 seconds); `resumeWrappedPreview` continues processing (only the members not yet
  built) or the DMs not yet sent. Starting a preview is always a manual admin action; voice
  readiness is checked once at the start (the two-month rule applies).
- **Expiry and discard.** A preview and its links last 14 days. After that the token routes give
  the uniform 404 (a lazy check on lookup) and the rows are deleted at the next preview start, by
  any admin; starting a new preview also replaces the admin's previous one. `discardWrappedPreview`
  deletes the run, its links and its server story at once (refused while it is still running).
- **Public pages.** The token routes (`t/:token`, `s/:token` and their cards) serve preview links
  too, with `preview: true` in the response so the story page shows a preview ribbon; real links
  give `preview: false`.
- **Routes** (admin; the owner is always the session's user, never a body field, and an admin only
  ever sees their own preview):

| Route | Response |
|---|---|
| `POST /api/activity/wrapped/preview` | body `{ year?, members?: string[], all?: boolean }`; 202 started, 409 already running, 400 invalid: `PreviewStartResponse` (`{ result, error?, status }`) |
| `GET /api/activity/wrapped/preview` | the caller's `PreviewStatus` (`idle` when none): status, year, total, done, all, sampled members with display names, `wouldSkip` and `hasLink`, the `wouldSkip` count, `dmFailed`, the sample's links, the server token, `expiresAt`, `error` |
| `POST /api/activity/wrapped/preview/discard` | `PreviewDiscardResponse` (`discarded`, `nothing`, or `running` with 409) |

- **Command.** `/wrapped preview` (options `year`, `member`, `members`, `all`) and
  `/wrapped preview-discard`, admin only with the same check as `/wrapped start`; both defer first.

## Tests

```sh
nix develop -c bun test src/plugins/activity/wrapped
```

`data.test.ts` (snapshot numbers, UTC bounds, soulmate weights, emoji, threads, exclusions),
`extras.test.ts` (club and ranks, presidency over a fixed term), `voice.test.ts` (voice readiness: null voice figures, soulmate and titles without voice, one readiness check per run, cards without voice), `titles.test.ts` (sole winner,
ties, thresholds, club and president titles), `server.test.ts` (server totals, threads, best pair
naming, best club, no president, server token, announcement, public routes), `links.test.ts` (tokens,
reuse, isolation, the public member routes), `run.test.ts` (the three steps, the starter's DM and
its fallback, progress, DMs, opt-in, interruption and resume, mod-log, nothing automatic) and
`optin.test.ts` (opt-in, buttons, sign-up control, `/wrapped`, the message catalog),
`titles-groups.test.ts` (every title added in December 2026: winner, tie, below the minimum, excluded
channels, voice not ready, the most reacted ranking including a bot's message), `server-stats.test.ts`
(the server records, the most reacted message hook, and snapshots stored before the new fields still
loading through the public routes) and
`preview.test.ts` (private previews: isolation from the real run both ways, admin-only DMs and no
channel post, the sample, opt-ins ignored, the voice rule, `all`, discard, expiry, resume, closed
DMs, the routes and the command). DMs, channel
posts and message edits go to the plain fake client in `testing.ts`; a 50007-shaped error stands in
for closed DMs. Tests set `wrappedRunTiming.sendDelayMs` to 0 and wait for the background work with
`waitForWrappedRun()`.
