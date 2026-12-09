# Activity analytics: the Wrapped story pages

The two public pages behind the Wrapped links: a member's own story at `/wrapped/<token>` and the
server's story at `/wrapped/s/<token>`. The data, links, runs and routes are in
[wrapped.md](wrapped.md); this page covers the web side only.

## Rules

- **Public, no session.** Every request the pages make (the story JSON, the outro's card image and
  `save image`) goes through `fetch` with `credentials: "omit"`, so no cookie is sent; the card image
  is shown from a blob URL, not a plain `<img src>`. The token in the path is the authorisation. An
  unknown or truncated token gets the route's uniform 404, and the page shows one narrator line
  (`This link opens nothing. ...`), never a blank page. Any other failure shows a narrator line with a
  `retry` button.
- **Generic title.** Both pages set `document.title` to `wrapped · asuka`. The token and names never
  go into the title, and neither does the preview marker.
- **Previews are marked.** Both public responses carry `preview: boolean`. It is true for an admin's
  private preview link (R-P5 in the plan's DECISIONS.md). Then the window label gets ` (preview)`
  (`storyLabel(year, preview, kind)`: `fish: ~/wrapped/2026 (preview)`,
  `fish: ~/wrapped/server/2026 (preview)`), and the intro slide adds the narrator line
  `A preview for the admin, not sent to anyone.` (`previewLine`) in small subtle text (subtle, not
  muted, which fails contrast at 12px). Everything else is the same: the same slides and navigation,
  and `save image` and `copy link` work as usual. The copied link is the preview link itself. A
  response without the field counts as not a preview.
- **Always a phone column.** A tall Window (`fish: ~/wrapped/<year>`, `fish: ~/wrapped/server/<year>`)
  on the blob backdrop, sized by `STORY_WINDOW_SIZE`: the full viewport height below 721px; from 721px
  wide and at least 800px tall, centred with a 9:19.5 shape, at most 420px wide and at most
  `min(100dvh - 48px, 910px)` tall; from 721px wide but shorter than 800px (a landscape phone, a short
  laptop) `min(420px, 100%)` wide and `100dvh - 48px` tall with no shape, and the slide scrolls, so
  the column never collapses to a strip. The two wide cases use exclusive height queries
  (`max-height: 799.98px`, `min-height: 800px`). It is never stretched wide. Widths: 844x390 and
  932x430 give 420 by 342 and 382; a 1366x768 screen with about 650px inside gives 420 by 602;
  1920x1080 gives 420 by 910; a 320x568 phone gives 320 by 558.
- **One heading.** The page has a visually hidden `h1` (`STORY_TITLE`, `wrapped: a year on the
  server`), generic so it names nobody.
- **Nothing is ever out of reach.** The slide box scrolls vertically (`overflow-y: auto`,
  `overscroll-behavior: contain`, the thin foam scroll bar of haiiro windows). A slide is centred
  with `margin-block: auto`, so one taller than its box starts at its top and scrolls instead of being
  clipped. This holds at 320x568, on a landscape phone (568x320) and in a short desktop window.
- **haiiro only.** Bundle classes for everything that has a look (`window`, `progress_track`,
  `progress_fill`, `veil`, `stat-panel`, `kv`, `fx-cols`, `fx-axis`, `fx-rank`, `mirror`, `nar`, `cmd`,
  `kbd`, `disp`), Tailwind for layout only. Big readouts are Jacquard 24, sized
  `clamp(28px, 13dvh, 86px)` (`clamp(28px, 10dvh, 64px)` when longer than seven characters): 86px or
  64px on tall screens (64px and up from 641px of viewport height), smaller on short ones, never below
  28px. Names are IBM at 32px; narrator lines are sentence-case rose. Dates are UTC in the house
  style (`7 Mar 2026`): unix seconds through `formatUtcDate` / `formatUtcTime`, stored `YYYY-MM-DD`
  days through `formatIsoDate` / `formatIsoRange` (all in `../format.ts`). No emoji in the copy and
  no exclamation marks.
- **Emoji are `<Emoji/>`** (`src/web/app/ui/Emoji.tsx`) everywhere one is shown: rank rows, stat
  cells, and the emoji slides' big title, which is the top emoji at 86px (`EmojiReadout`; a unicode
  emoji is text at the readout size). A custom emoji is an image from our own origin
  (`/api/emoji/<id>.png`, see `docs/emoji-images.md`) and falls back to `:name:`; the page still talks
  to no other host. `emojiLabel` (text) is kept only for accessible names.
- **Short screens** (viewport height 640px or less): slide gaps go from 16px to 8px, the hour columns
  to 48px, the mirror bars to 24px a side, stat cells to 8px padding and rank rows to their text
  height.

## Code

```
src/web/app/activity/wrapped/
  story.ts               pure: StoryState, tick, go, veilFrame, segmentFill, keyAction, classifyTap,
                         storyLabel, previewLine,
                         personalSlides, serverSlides, hasDays, hasRecords,
                         titles paging (titlesPages, titlesShown, titlesSlide, titlesPage),
                         the hour chart (hourlyOf, hourColumns), label helpers (hourLabel, ordinal,
                         emojiLabel, emojiName, minutesLabel, sharePercent, namesLine, readoutSize,
                         formatNumber, capitalise)
  story.test.ts          bun test for all of the above
  slides.tsx             StoryShell, StoryFrame (the player), usePublicJson, StoryNotice,
                         PersonalSlideView, ServerSlideView
  slides.test.ts         server-side render checks: the scroll container, the prev / next buttons,
                         the preview label and intro line, every title explained over the titles
                         slides, the 24-hour chart (with and without counts), the server emoji top
                         five, no president slide, the days, records and message slides
  swipe.ts               pure: the swipe's settings (SWIPE), the radial dither and mask sheets
                         (litAt, farCorner, radialDistance, snapOrigin, firstLevels, maskFrame,
                         sheetLayout, sheetPixels, frameMask, sheetKey), the gesture (dragAxis,
                         handoff, canScroll, dragLevel, releaseSpeed, releaseDecision, stepInterval,
                         wheelStep, swipeKey); DOM: drawSheet, masksWork, showLevel, clearLevel
  swipe.test.ts          bun test for the pure part of swipe.ts
  swipe.css              the incoming and bounce layers (hidden until masked, pixelated mask)
  MessageView.tsx        the read-only Discord message view (owned by the message-of-the-year work,
                         see wrapped-message.md); the message slide only places it
  WrappedStory.tsx       /wrapped/:token
  WrappedServerStory.tsx /wrapped/s/:token
```

`src/web/server.ts` serves the SPA shell for `/wrapped/s/:token` and `/wrapped/:token`;
`src/web/app/main.tsx` matches `/^\/wrapped\/s\/([^/]+)/` first (so `s` is never read as a member
token), then `/^\/wrapped\/([^/]+)/`.

## The player (`StoryFrame`)

From the top of the window down:

1. The header line `@ <name> » wrapped` (`@ server » wrapped` on the server story) and a `play` /
   `pause` button.
2. The progress bar: one `progress_track` per slide. Seen slides are full, later ones empty, the
   current one fills in sixths (`segmentFill`); the last slide's segment is full once reached.
3. The slide area: the current slide in its scroll container (`data-slide-scroll`, focusable, a group
   named `slide n of N`) and, only during a drag or a change, the incoming slide on a second layer
   above it (see [Swiping](#swiping)). A new slide starts scrolled to the top. Two real buttons,
   `previous slide` and `next slide` (labelled `back` and `next`), sit at its bottom corners, visually
   hidden until they get keyboard focus, so assistive tech and the keyboard have real controls. On the
   first slide, until the first change, a quiet `swipe up` sits at the bottom of the area.
4. A hint row (`swipe up to go on, down to go back` with the keys), which on the last slide becomes
   `save image` (downloads the card PNG) and `copy link` (copies the page address). This row is
   outside the slide area, so nothing covers those buttons.

### Swiping

Dragging up goes to the next slide, dragging down to the previous one, as in a vertical story app.
The slides never move: the incoming slide is uncovered through a dithered circle that grows from where
the finger went down, in 16 stepped levels that follow the drag (it steps, it never glides). The
maths are fishnet's realm transition (4x4 Bayer matrix, the threshold
`(t * (1 + band) - d) / band > bayer(x, y)`, `d` the distance from the origin over the distance to
the farthest corner). The pure parts are in `swipe.ts` (tested in `swipe.test.ts`); `StoryFrame`
drives them.

| Setting (`SWIPE`) | Value |
|---|---|
| dither cell | 8 px |
| levels | 16 (a sheet has 17 frames, 0 to 16) |
| edge band | 22% of the distance to the farthest corner |
| full reveal | a drag of 55% of the slide height |
| commit by distance | at 33% of that travel |
| commit by speed | a release of at least 0.45 px/ms in the drag direction with something uncovered |
| never commit | when pulling back faster than 0.3 px/ms, or on `pointercancel` |
| remaining steps | `56 - speed * 34` ms each, kept within 14 to 56 ms |
| bounce | at the first slide going back, or the last going on, at most 14% (2 levels) of a plain base layer, then back |

**The gesture.** Pointer events with capture on the slide area (`touch-action: none`). Only the
primary pointer counts (the left mouse button). A press that starts on a button, link, field, video,
audio, `[role=button]` or `[data-no-tap]` element, or on the scroll bar, is never a swipe, so a plain
click on those still works; nothing taps the sides any more. The direction is decided once the press
moved more than 6 px up or down (`dragAxis`); one still mostly sideways after 12 px is ignored. The
release speed is measured over the last 110 ms of samples (`trimSamples`, `releaseSpeed`), and
`releaseDecision` commits or springs back; the remaining levels then step on `setTimeout`
(`stepInterval`), not `requestAnimationFrame`, so it also runs in headless checks. A new press during
a change finishes it at once.

**Tall slides.** A slide taller than its box (the message slide with media) scrolls under the drag
first: `handoff` gives each move to the slide's scroll offset, set by hand since the area has
`touch-action: none`, and only the travel left over at its top or bottom edge drives the reveal. A
drag that starts at the edge in its direction swipes at once; pulling back closes the reveal first and
then scrolls. There is no momentum scrolling after a release.

**Without a finger** (autoplay, the arrow keys, the wheel, the hidden buttons) the circle grows from
the middle of the slide area at the speed of a medium flick (0.8 px/ms, about 29 ms a level). The up
and left arrows go back, down and right go on; up and down scroll a tall slide by 48 px first
(`swipeKey`, `KEY_SCROLL_PX`). The wheel scrolls a slide that can still scroll that way; otherwise one
wheel gesture (events less than 450 ms apart) moves one slide (`wheelStep`), and a gesture that
scrolled never runs on into a change. At the ends the keys and the wheel show the bounce.

**The mask.** One sprite sheet per box size and origin: frame `k` shows the cells lit at level `k`
(opaque is the incoming slide), drawn one pixel per cell on one canvas and turned into a PNG data URL,
then applied with `mask-image`, `mask-size` and `mask-position` (and the `-webkit-` forms), scaled up
with `image-rendering: pixelated` so the cells stay square (`swipe.css`; the slide inside sets it back
for its own images). A sheet is drawn when a drag's direction is decided (one pass over the cells,
`firstLevels`, then one `putImageData` and one `toDataURL`); the middle sheet is drawn when the
browser is idle after mount and again after a resize (debounced 150 ms), and a resize during a change
redraws the sheet at once. The last four sheets are cached by size and origin snapped to the cell
grid (`snapOrigin`, `sheetKey`). A 430x900 box is a 216x565 px sheet, about 17 kB as a data URL; it
draws in about 4 to 7 ms warm on the development laptop.

**Fallbacks.** Without CSS masks or a canvas (or when drawing throws) a change runs the bundle's
`.veil` over three 100 ms frames instead (sparse, `.veil.heavy` with the slide swapping, sparse), with
the same gesture rules. Under reduced motion a change is a cut.

**Autoplay**: `tick` once a second (`STEP_MS`); after `STEPS_PER_SLIDE` (6) steps the story moves on,
with the reveal from the middle. It holds while a video or audio file with controls is playing on the
slide (`mediaIsPlaying`, checked on every step, so a slide change or a pause lets it go on); a looping
clip without controls never holds it. It also holds while a finger is down or a change runs, stops on
the last slide, does nothing while paused and holds while the tab is hidden. Moving by hand keeps the
pause as it was. Space plays or pauses (not when a button or link has focus, so it keeps its own
meaning). The key listener is on `window` and removed on unmount; it ignores keys with Ctrl, Alt or
Meta and keys typed into a field or a media player.

**Reduced motion** (`prefers-reduced-motion: reduce`): no reveal and no veil (the slide cuts), no
autoplay, and the play / pause button and the Space hint are not shown. Swiping, the buttons, the
wheel and the arrow keys still move.

`save image` and the outro's image both fetch the card route. When the card cannot be drawn the route
answers JSON, not an image: `save image` then says `The card would not draw. You try again later.`
instead of saving, and the outro shows a dither placeholder (also shown while the card loads).

## The personal story

`personalSlides(data)` in this order; intro and outro always, the rest only when they have something
true to show:

| Slide | Shown when | Shows |
|---|---|---|
| `intro` | always | the year, the member's name; on a preview, the preview line |
| `messages` | `messages > 0` | messages; level, busiest day and top channel in a stat panel (a thread as its name with `thread in #parent`) |
| `hour` | `busiestHour` not null | the UTC hour and the 24-hour chart (below), `fx-axis` |
| `emoji` | a top emoji | the top emoji's image at 86px, the top three as an `fx-rank` list of `<Emoji/>` |
| `voice` | `voiceHours` not null | hours in voice (skipped while voice is withheld; never a made-up zero) |
| `soulmate` | a soulmate or a most-replied-to member | the soulmate's name; without voice the line drops the shared calls |
| `club` | `data.club` | the club, members, messages and voice ranks |
| `president` | `data.presidency` | days in office, votes, messages in office, emoji in office (`<Emoji/>`), the mirror bars (the server per day over the year against during the terms) |
| `titles`, `titles-2`, ... | `titles.length > 0` | every title as `★ label` with its detail line, seven to a slide (`TITLES_SHOWN`, `titlesPages`, `titlesShown`); the first also has the count and `You took n titles this year.`, and with more than one slide each says which titles it holds (`titles 8 to 9 of 9`); every one is labelled `titles` |
| `outro` | always | the card image (`t/:token/card.png`), then `save image` and `copy link` |

Every earned title is explained: there is no `and n more`. The slide ids stay unique (`titlesSlide`,
`titlesPage`), so the progress bar has one segment per titles slide.

Why seven: the number is measured, not chosen by taste. The slide holds the count readout, up to `TITLES_SHOWN`
titles (`★ label`, then the detail in the 12px label size, 4px apart) and the narrator line. With every
detail line wrapping to two lines (the worst case on a phone), the slide stays within its scroll box for
seven titles at 390x664 (a phone browser with its toolbars), 390x700 and 430x900; eight fit 390x700 with
no room left and scroll at 664, so seven is the largest count that holds on a small phone. A taller
screen has room for more, but one count keeps the slides the same everywhere. Titles beyond seven page
onto the next slide, so every title stays explained.

### The 24-hour chart

`HourColumns` (personal `hour`, server `rhythm`) always draws 24 columns, 00 to 23 UTC, with the
busiest hour in gold (`.now`) and an `aria-label` naming it (`messages by hour of the day, utc;
busiest 21:00`). With the snapshot's 24 hourly counts (`hourlyMessages`, read by `hourlyOf`) every
column is to scale in foam. A snapshot without them (stored before the field existed) gets short,
even stand-in columns in the dim `highlight-med` tone and only the busiest at full height
(`hourColumns`), so the chart never invents the other hours' sizes.

## The server story

`serverSlides(data)` in this order; intro, totals, emoji, channels, rhythm and outro always, the
rest only when the snapshot has them. Every new field is optional, so a snapshot stored before
December 2026 still plays, simply without `days`, `records` and `message`. The old `president`
slide is gone; a stored `president` is ignored.

| Slide | Shown when | Shows |
|---|---|---|
| `intro` | always | the year; on a preview, the preview line |
| `totals` | always | messages, speakers, voice hours (only when not null) |
| `emoji` | always | the top emoji's image at 86px as the title (`no emoji` without one), the top five (`SERVER_EMOJI_SHOWN`) as rank bars of `<Emoji/>`, the total emoji uses (`totalEmojiUses`) and how many custom emoji went unused |
| `channels` | always | the top five as rank bars; a thread as its name with `thread in #parent` |
| `rhythm` | always | the busiest UTC hour and the 24-hour chart, the busiest weekday, the quietest hour (`quietestHour`) in the line and a stat panel |
| `days` | `hasDays`: any of `busiestDay`, `quietestDay`, `mostTalkersDay`, `longestRun` | the busiest day as the readout (`7 Mar`) and a line with its count; the quietest day, the day with the most distinct members writing, the longest run of days with a message (`214 days`, `1 Jan to 2 Aug 2026`) |
| `pair` | `bestPair` | the best pair, replies, voice hours when not null |
| `club` | `bestClub` | the best club, its founder, members and messages |
| `records` | `hasRecords`: any of `longestCall` (only while `voiceReady`), `firstMessage`, `emojiOfTheYear`, `risingChannel` | who opened the year and when (`sol opened the year on 1 Jan 2026 at 00:03 UTC.`, never what was said); the longest call (`6h 52m`, with who was in it); the emoji of the year (`<Emoji/>`, its uses in the first half then the second); the channel that grew most (its share of messages, `4% to 11%`, from fractions) |
| `message` | `mostReactedMessage` | the reaction count as the readout, the message through `MessageView`, and `mika wrote it in #general on 2 May 2026, and 31 members reacted.` The slide is fitted, never scrolled (`MessageSlide.tsx`): media scale to the room; a tall message folds the readout and that line into `» 31 reactions · mika in #general · 2 May 2026`; one that still does not fit is cut with a dithered edge and `view whole message` opens it full size over the veil ([wrapped-message.md](wrapped-message.md#the-message-slide)) |
| `outro` | always | the server card (`s/:token/card.png`), that the member's own envelope is in their DMs if they opted in, and `/wrapped me` |

## Check (NixOS)

```sh
nix develop -c bun test src/web/app/activity/wrapped
nix develop -c bun run typecheck
nix develop -c bun run build:web
```

`git add` new files first: the flake sees only tracked files.
