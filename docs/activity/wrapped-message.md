# Activity analytics: the most reacted message of the year

The server Wrapped (`/wrapped/s/<token>`) shows the year's most reacted message **in full**: its text,
author name and avatar, channel, reaction count, date, and everything attached to it (images, videos,
GIFs, audio, files, stickers, embeds with their images, and Components V2 layouts). The activity log
never stores message text ([foundation.md](foundation.md)), so processing the year fetches that one
message from Discord, keeps a copy in the server snapshot, and copies every file it carries into our
own media cache. The public story page then calls no other host.

The data side of Wrapped is in [wrapped.md](wrapped.md), the story pages in
[web-wrapped.md](web-wrapped.md).

## Code

```
src/core/media-cache.ts                           content-addressed download cache, SSRF guard, caps
src/plugins/activity/api/media.ts                 GET /api/wrapped-media/:sha256
src/plugins/activity/wrapped/message-of-the-year.ts   candidate walk, safeguards, Discord lookup
src/plugins/activity/wrapped/stored-message.ts    API message JSON -> StoredMessage (text, whitelist, media)
src/plugins/activity/types/stored-message.ts      the stored embed / component / media shapes (types only)
src/web/app/activity/wrapped/MessageView.tsx      the read-only viewer (+ message-view.css)
src/web/app/activity/wrapped/MessageSlide.tsx     the message slide: fit, dithered cut, full-size overlay
```

`fetchMostReactedMessage(year, ctx)` is called once while the server snapshot is built (a
`BotContext` is the second argument; without a client it returns null). Its result is the snapshot's
`mostReactedMessage` field (`MostReactedMessage` in `types/wrapped.ts`); the field is optional, so older
snapshots still render and the slide is skipped when it is absent or null.

## Which message

The candidates are the year's messages ranked by distinct members who reacted, the author's own
reaction not counted (`rankReactedMessages` in `queries/wrapped/reacted.ts`, the titles lane's SQL).
At most **15** are tried, most reacted first. The first one that passes every check wins:

1. Its channel is not excluded from activity, nor its parent (`exclusion.ts`). This is checked before
   Discord is asked anything.
2. `@everyone` can view the channel and read its history. The `@everyone` role's guild permissions are
   taken, then the `@everyone` overwrite of each level from the outermost in (a thread's channel and
   that channel's category, up to three levels). An overwrite that denies View Channel or Read Message
   History at **any** level refuses the channel, even when a level below allows it again; this is
   stricter than Discord on purpose. Private threads never pass.
3. The message can still be fetched (`GET /channels/:id/messages/:id` through the bot's REST client). A
   deleted or unreachable message falls through.
4. It is a member's or an app's own message: default, reply, slash-command or context-menu reply.
   System messages (joins, boosts, pins, thread starts) fall through.
5. Its author is still a member of the server. Bots are allowed (a Components V2 message is usually a
   bot's). A webhook message has no member behind it and is allowed; its name and avatar are the
   webhook's.
6. Every file of the message itself can be cached (below).
7. It has something to show.

Why each candidate was passed over is logged once, with its channel, its number of reactors and the reason
(`[wrapped] most reacted message <year>: passed over <id> in <channel> with <n> reactors (<reason>); ...`; a
system message also names the Discord type number), never stored. When none of the 15 passes, the field is
null and the slide is skipped.

The candidates come from `rankReactedMessages` (`queries/wrapped/reacted.ts`): the year's messages by the
number of distinct members with a live reaction, the author not counted. Equal counts break in three steps:
more reactions in total (every emoji), then more distinct emoji, then the older message, so the order never
changes between runs. A message with no known author, which is a bot's or a webhook's (the log records no
author for those), ranks like any other here; the five personal titles leave such messages out, since a title
goes to a member. Ballot-box reactions are not counted at all: on an election candidate's card they are votes, and
that card is a bot's message.

## What is stored

`StoredMessage` (`types/wrapped.ts`) holds only what the page needs; every part is whitelisted and any
field Discord adds later is dropped:

| Field | What |
|---|---|
| `id`, `flags` | The message id and its flags (`1 << 15` marks a Components V2 message). |
| `content` | The text. A poll is appended as markdown lines (`**poll: question**`, `- answer · n votes`); a forwarded message shows the forwarded text under `-# » forwarded`. |
| `attachments` | Name, size, pixel size, description, content type, broad kind (`image`, `video`, `audio`, `file`), our URL or null, and `tooLarge`. A Components V2 message keeps none here: its files sit where its components place them. |
| `stickers` | Name and our URL; null for a Lottie sticker (not an image). |
| `embeds` | `StoredEmbed` (`types/stored-message.ts`): type, accent tone, title, description, link, time stamp, author, footer, provider, fields, image, thumbnail, video. |
| `components` | `StoredComponent` tree: action rows (1), buttons (2), selects (3, 5-8), sections (9), text displays (10), thumbnails (11), media galleries (12), files (13), separators (14), containers (17). An unknown type is kept as `{ type, unknown: true }`. A classic message keeps only its action rows. Custom ids are dropped. |

Next to it, `MostReactedMessage` keeps the author's display name, our copy of their avatar (PNG,
128px), the channel's name (a thread's own name), the reaction count and the send time.

**Text.** Mentions become plain names the way `message.cleanContent` does it: `<@id>` becomes
`@display name`, `<@&id>` `@role`, `<#id>` `#channel`, `</cmd:id>` `/cmd`, and `<t:unix:style>` a UTC
date (`4 Nov 2026`, `18:04 UTC`). Unknown ids become Discord's own placeholders (`@unknown-user`,
`@deleted-role`, `#unknown`), so no raw id reaches the page. A linked channel that is not public, or is
excluded, also shows as `#unknown`. Custom emoji stay as `<:name:id>`, and the page draws them from our
emoji cache ([emoji-images.md](../emoji-images.md)). The same cleaning is applied to Components V2 text
displays, embed titles, descriptions, fields, author and footer lines, and polls.

**Colours.** An embed's or container's colour is stored as the nearest haiiro accent (`pine`, `foam`,
`gold`, `love`, `iris`, `rose`, `muted`, `subtle`, `text`, by RGB distance to the card tokens), so the
page draws a token and never a raw colour. No colour means a neutral bar.

**Links** (an embed's title link, author and provider links, a link button's target, a video's page)
are kept as `http(s)` text only. The page shows them as out-links; nothing ever fetches them.

## Where it is stored

- The copy: in the server snapshot, `activity_wrapped_server.data` (JSON), key `mostReactedMessage`.
  An admin's preview keeps its own in `activity_wrapped_runs.preview` (JSON), key
  `server.mostReactedMessage`.
- The files: `<db dir>/media/<sha256>` with the content type in `<sha256>.json`, where `<db dir>` is
  the directory of `DATABASE_PATH` (in production `/var/lib/asuka/media/`). Under `NODE_ENV=test` a
  fresh temp directory is used.

**The copy outlives the original.** Deleting or editing the message on Discord changes nothing in the
snapshot or the cache: the story keeps showing the copy until it is removed by hand (below) or a later
run rebuilds the snapshot.

## The media cache (`src/core/media-cache.ts`)

`cacheMedia(url, { maxBytes })` downloads a file once and returns its id (the SHA-256 of the bytes) and
our path `/api/wrapped-media/<sha256>`, or why it was not kept: `too-large`, `type`, `blocked` or
`failed`.

- **Content-addressed, write once.** Bytes are streamed to a temp file while hashed, then moved to
  `<sha256>`; a file already there is never overwritten. The same picture used twice is stored once.
- **One download per URL** at a time: concurrent calls share one download.
- **Types.** Kept: `image/*` (not SVG, which can carry script), `video/*`, `audio/*`,
  `application/pdf`. Anything else is not downloaded to disk; an upload of another type is shown as a
  file card with its name and size.
- **Caps.** Per file: images 25 MB, video 100 MB, audio 25 MB, PDFs 25 MB. Per message: 150 MB in all,
  avatar included. A size Discord declares over the cap is refused before downloading; a
  `content-length` over it is refused before reading; a body that passes it while streaming is aborted
  and its temp file deleted. A file over its cap, or over what is left of the message's budget, is
  stored as `tooLarge: true` with no URL and shown as a placeholder with its file name.
- **SSRF guard**, on the first URL and on every redirect hop: `https` only, no user name or password
  in the URL, the default port only; `localhost` is refused; the host is resolved and refused when any
  of its addresses is private (10/8, 172.16/12, 192.168/16), carrier-grade NAT, loopback, link-local
  (169.254/16, fe80::/10), unique-local (fc00::/7), multicast, reserved, documentation or benchmarking
  space, unspecified, or an IPv4-mapped, NAT64 or 6to4 form of one of those. Redirects are followed by
  hand, at most 3. One 20 s timeout covers every hop and the body. The request carries a generic user
  agent.
- **Discord's hosts first.** Uploads are fetched from their own CDN URL. For embed images, thumbnails,
  icons and GIF videos, Discord's media proxy URL (`proxy_url`) is used when Discord gives one, so a
  third-party host is contacted only when Discord gave no proxy URL. A video player (YouTube, say) is
  never fetched: its thumbnail is the poster.
- **Residual risk.** The address check and the connection each resolve the host, so a host that
  changes its DNS answer between the two (DNS rebinding) could slip past the check. The proxy-first
  rule keeps this to the rare embed without a proxy URL; the type allow-list, size caps and timeout
  still apply.

**Strict and lenient.** A message's own files (attachments, stickers, Components V2 media) must be
cached: if one fails or is refused by the guard, the message is skipped and the next candidate is
tried. An embed's third-party images and the avatar are lenient: a failure leaves a placeholder (or no
avatar) and the message is still shown. Too large is never a failure, only a placeholder.

## The route

`GET /api/wrapped-media/:sha256` (public; the id is the content's own hash, so it can only name a file
already in the store):

- Only 64 lowercase hex characters; anything else, or an id that is not stored, is a 404 with
  `cache-control: no-store`.
- The content type comes from the sidecar and must still be on the allow-list, else 404.
- Headers: `x-content-type-options: nosniff`, `cache-control: public, max-age=31536000, immutable`,
  `content-security-policy: default-src 'none'; sandbox`, `accept-ranges: bytes`, `etag: "<sha256>"`,
  `content-disposition: inline` for images, video and audio and `attachment` for a PDF.
- One `Range` (`bytes=a-b`, `bytes=a-`, `bytes=-n`) is answered with 206 and the slice from a
  `Bun.file` (video seeking); a range outside the file with 416. Several ranges or a malformed header
  get the whole file. A matching `If-None-Match` gets 304.

## The viewer (`MessageView`)

Read-only, haiiro only (`message-view.css`): a pine hairline frame, square, no easing, tokens only.
From the top: the author line (avatar in an `ImageFrame`, name, `#channel · date`), the text through
`DiscordMarkdown`, then attachments, stickers, embeds and the classic action rows; a Components V2
message is its component tree only. The foot line reads `★ 42 members reacted`.

- **Self-hosted only.** Every `src` it renders must be a `/api/wrapped-media/<sha256>` or
  `/api/emoji/<id>.png` path; anything else is refused and drawn as a dither placeholder
  (`safeSrc`). Out-links are `http(s)` only, open in a new tab with `noopener noreferrer nofollow`.
- Images in an ink-muted hairline at full colour; video with `controls preload="metadata"`; audio with
  `controls`; a PDF as a file card with `open`; another file as a card with its name and size; a file
  too large to keep as a dither placeholder naming it.
- A GIF (an embed of type `gifv`) plays as a muted loop, or with controls and no autoplay under
  reduced motion. Any other embed video shows its cached poster and a `» host/path` out-link.
- Spoilers (a `SPOILER_` file, a spoiler gallery item, thumbnail, file or container) are covered by the
  dither until pressed; the media under them is not requested before.
- Buttons and selects are drawn disabled (a link button's target is only its title). A component
  type it does not know is a small labelled placeholder, so a new Discord type never breaks the page.
- Elements a press should not turn into a slide change (videos, audio, links, spoilers) carry
  `data-no-tap`.
- Media are sized by the stored pixel size (images and videos carry `width`/`height`, so their shape
  is known before they load), limited to the width, and to `--mv-media-max` when the message slide
  sets it. They are always `object-fit: contain`: shown whole, never cropped (gallery tiles included).

## The message slide

Story slides never scroll: a scrolling slide would fight the story's vertical swipe. The server
story's `message` slide is therefore a `fill` slide whose body, `MessageSlide`
(`src/web/app/activity/wrapped/MessageSlide.tsx`), fits the message to the room the slide actually
has. The body is a column: the big readout (`31 reactions`), the message frame (`MessageView`) and the
narrator line.

**Measuring.** In a layout effect (before the first paint) the body measures, in CSS px: its own
height (the room), the readout, the narrator line, the compact line, the button row, and the
`MessageView` three times: with no media limit, and with `--mv-media-max` at 96 and at 192. The two
probes give a line (the frame grows by about one px per px of limit for each media item stacked in a
column), from which the limit that fills a given room is read (`mediaLimitFor`). It measures again on
the next frame when the body or the message changes size (a window resize, fonts, video metadata, a
revealed spoiler).

**Deciding** (`planMessageFit`, pure and unit tested):

| Mode (`data-fit`) | When | Layout |
|---|---|---|
| `full` | the message fits as it is, or its media can stay at least 200 px tall and at least two thirds of what they would get under the compact line | readout, frame, narrator line; the media limit set when needed |
| `compact` | it fits once the readout and the narrator line fold into one line, with media no smaller than 96 px | `» 31 reactions · mika in #general · 2 May 2026`, then the frame with the media scaled to the room |
| `clip` | it still does not fit (long text, several files, a big Components V2 layout) | the compact line, the frame cut at the bottom of the room, the `view whole message` button |

After a plan is applied the frame is measured once more; if it still overflows (media that do not
scale linearly) the slide is clipped.

**The cut edge.** A clipped frame ends in a 32 px band in the slide's surface colour, masked by an
inline SVG (`ditherEdgeMask`): four rows of a 4x4 Bayer pattern in 2 px pixels, 3, 7, 11 and 16 of
16 cells solid, so the message dissolves into the slide in hard pixels. No gradient, no fade, no blur,
no request.

**The whole message.** `view whole message` (an InkButton) opens `MessageOverlay`: the haiiro modal
markup (`.modal-root > .veil + .window.modal`, labelled `view: ~/wrapped/message`) with the message
at full size. It is rendered in place inside the slide area, not portalled like `Dialog`, so the
story can see it; it needs no extra host or font, as the story page is already under `.fx`.

- `role="dialog"`, `aria-modal="true"`, `aria-label="the whole message"`; focus starts on the
  content (so the arrow keys scroll it), Tab and Shift+Tab stay inside, and closing returns focus to
  the button.
- Escape, the `close` button in the foot and a press on the veil close it.
- The window's content is the one scroll container, with `overscroll-behavior: contain`.
- Its root carries `data-no-tap` (the swipe ignores gestures that start inside it) and
  `data-story-hold` (the story's autoplay holds while such an element is in the slide area).
  Pointer, touch and wheel events stop at the root; key events stop there too (through React, so a
  spoiler inside still opens with Enter), so the arrow keys never change the slide while it is open.

When the message fits, there is no cut and no button. The personal story and the preview page do
not use this slide.

## Deleting a stored message or purging the cache

Back up the database first (`asuka.sqlite`). With `sqlite3` (or any SQLite client) on the database:

```sql
-- Drop the message from a year's server story (the slide is then skipped).
UPDATE activity_wrapped_server SET data = json_remove(data, '$.mostReactedMessage') WHERE year = 2026;
-- The same for an admin's preview, if one exists.
UPDATE activity_wrapped_runs SET preview = json_remove(preview, '$.server.mostReactedMessage')
  WHERE kind = 'private' AND preview IS NOT NULL;
```

A later processing run fetches the message again if it still qualifies; to keep it out for good,
delete it on Discord or exclude its channel before that run.

Its files can then go. To find them: the snapshot names each one as `/api/wrapped-media/<sha256>`.
Delete `<db dir>/media/<sha256>` and `<sha256>.json` for each id that no other snapshot still names
(the store is shared and content-addressed, so the same file may be used by another year's story).

To purge the whole cache, delete `<db dir>/media/` (it is recreated on the next download). Any story
that still names a file then shows broken images, so remove those messages as above, or re-run
processing for the year to download them again. Files of candidates that were passed over during a
run can stay in the store unreferenced; purging clears them too.

## Check (NixOS)

```sh
nix develop -c bun test src/core/media-cache.test.ts src/plugins/activity/api/media.test.ts \
  src/plugins/activity/wrapped/stored-message.test.ts src/plugins/activity/wrapped/message-of-the-year.test.ts \
  src/web/app/activity/wrapped/MessageView.test.ts src/web/app/activity/wrapped/MessageSlide.test.ts
nix develop -c bun run typecheck
nix develop -c bun run build:web
```

The tests never reach Discord or the network: `fetch`, the resolver, the REST client and the ranking
are stubbed. `git add` new files first: the flake sees only tracked files.
