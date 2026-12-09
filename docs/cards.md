# Cards

The bot posts PNG cards (profile, leaderboard, elections, AniList, announcement banner). They are drawn
with **satori** (React tree to SVG) and **resvg** (SVG to PNG) in `src/core/images/`, in the haiiro look
(see [web-ui.md](web-ui.md); cards follow the same rules). Every renderer returns `null` on failure so the
call site falls back to its text-only Components V2 payload.

## Layout of the code

| Path | What |
|---|---|
| `src/core/images/render.tsx` | `renderPng` / `tryRenderPng`, font loading, resvg options. Crispness findings are in its header TSDoc. |
| `src/core/images/index.tsx` | One `render...Png` function per card, plus `fetchImageDataUri`. |
| `src/core/images/components/haiiro/` | The primitives (below). Raw colours may live only in `tokens.ts`. |
| `src/core/images/components/*.tsx` | The cards. |
| `src/core/images/fonts/` | Font files and licences. |

## Fonts and licences

satori cannot read WOFF2, so cards use the TTF/OTF files in `src/core/images/fonts/`:

| Face | File | Use | Licence |
|---|---|---|---|
| IBM VGA 8x16, 400 | `IBMVGA8x16-Regular.ttf` | all text | CC BY-SA 4.0 (VileR, int10h.org) |
| IBM VGA 8x16, 700 | `IBMVGA8x16-Bold.ttf` | the 2x face, used as bold | same |
| Jacquard 24 | `Jacquard24-Regular.ttf` | card and banner titles only | OFL 1.1 |
| GNU Unifont, Unifont Upper | `Unifont.otf`, `UnifontUpper.otf` | fallback glyphs on the same 8x16 grid (accents, arrows, CJK) | OFL 1.1 or GPL 2+ with font exception |

The licence texts sit beside the fonts. Fonts load lazily on the first render (about 2 s, mostly parsing
Unifont) and are then reused. satori tries the `fontFamily` list and then every registered font in
registration order, so Unifont is registered right after IBM VGA. The Unifont files are subset (about 1.6 MB; the full set is 11 MB): Latin, Greek, Cyrillic, symbols, kana, the kanji of JIS X 0208, the hanzi of GB 2312, the hangul of KS X 1001 and mathematical alphanumerics. Other glyphs (rare kanji) render as a missing-glyph box. Regenerate with `scripts/subset-fonts.sh <dir with the full Unifont.otf and UnifontUpper.otf>`; the full set is in `themes/haiiro-fonts/` of the haiiro workspace.

## Crispness rules

Bitmap type blurs when a glyph edge lands between pixels (measured with resvg 2.6, satori 0.26):

- IBM VGA and Unifont: **16px and 32px only**. 15, 18, 20, 24px and fractional letter spacing blur.
- Jacquard 24: **43px and 86px only** (its pixel is 1/21.5 em). 48px leaves a third of its edges grey.
- Line height 1.125, so a 16px line is 18px and a 32px line 36px.
- Render at **1x**. `renderPng` takes an integer `scale` only (fractions are rounded).
- resvg runs with `shapeRendering: crispEdges` (satori emits text as paths). It is a safety net for an
  off-grid size, not a licence to use one. Raster images use smooth `imageRendering`, since avatars and
  covers are full-colour content scaled down.
- No rotated text, no gradients, no shadows except the title's hard offset. Whole-number sizes.
- satori is flexbox only. In a row frame give the text column
  `flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0` or it overflows. `lineClamp` does not clamp: cut
  text by character count (IBM VGA is 8px per cell, wide Unifont glyphs 2 cells) plus a fixed-height
  `overflow: hidden` box. Fragments drop `gap`; use an array.

## Primitives

From `components/haiiro/index.ts`. A card is `StillBackdrop` (root) > `CardFrame` (window with notch
label) > rows of the rest, with at most one `Title`. Colours are `Tone` names (`ColorName` plus `inkMuted`,
`inkHairline`), resolved by `toneColor`.

| Primitive | Purpose | Props |
|---|---|---|
| `StillBackdrop` | Root: one still dithered metaball background, deterministic per `seed` (SVG data URI) | `width`, `height`, `padding`, `seed`, `direction`, `gap` |
| `CardFrame` | The 5px double pine window with a notch label | `label`, `labelTone`, `frame` (pine/love/gold/foam/highlightHigh), `width`, `height`, `grow`, `direction`, `gap`, `padding` |
| `Notch` | The label cutting the frame | `children`, `tone`, `left` |
| `Text` | A text run | `tone`, `size` (body 16, large 32), `bold`, `upper`, `truncate` |
| `Rule` | Hairline divider | `gap` |
| `Title` | Jacquard 24 title with the hard base shadow | `size` (title 43, display 86), `tone`, `shadow`, `truncate` |
| `KeyValue` | `label value` stat line | `label`, `value`, `tone`, `labelTone`, `grow` |
| `ProgressBar` | Track plus fill | `value`, `max`, `width`, `height`, `tone` |
| `Chip` | Hairline-boxed word | `children`, `active` |
| `RankMark`, `rankTone` | Rank in gold, foam, iris, then muted; the current row gets a rose `»` | `rank`, `current`, `width` |
| `ImageFrame` | Full-colour image in a hairline frame | `src`, `size`, `height`, `initial` |
| `svgDataUri`, `stillBackdropDataUri`, `cleanText` | Helpers | |

`tokens.ts` exports `color`, `ink`, `font`, `fontSize`, `lineHeight`, `space`, `border`, `blob`,
`titleShadow`. `pine` and `muted` are about 3.4:1 on base: labels and large text only.

## ImageFrame and full-colour images

Avatars (Discord, AniList), AniList covers and character art, event images and store icon images are
**full colour**, never dithered: square crop (a cover may set a 2:3 `height`), a 1px `inkMuted` hairline,
no radius, no shadow. `size` is the outer box including the hairline. With `src={null}` it draws the
system's `.dith` checker with an optional `initial`. Fetch with `fetchImageDataUri`; resvg cannot decode
webp, so request `extension: "png"` for Discord avatars. AniList's per-cover colour is off palette and unused.

## Card inventory

| Card | Renderer | Notch label | Size |
|---|---|---|---|
| Announcement banner | `renderTitleBannerPng` | none (prompt line `@ asuka » announce`) | 900x160 |
| Profile | `renderProfileCardPng` | `profile: ~/<name>` | 640 wide, `profileCardHeight` |
| Leaderboard | `renderLeaderboardCardPng` | `top: ~/leaderboard` | 640 wide, `leaderboardCardHeight` |
| Election profile | `renderElectionProfileCardPng` | `election: ~/candidates` | 640 x `ELECTION_PROFILE_HEIGHT` |
| Election results | `renderElectionResultsPng` | `results: ~/election` | 640 wide, `electionResultsCardHeight` |
| Winner | `renderWinnerCardPng` | `winner: ~/president` | 640 x `WINNER_CARD_HEIGHT` |
| AniList media | `renderAniListMediaPng` | `anilist: ~/media/<slug>` | 900 wide, `anilistMediaCardHeight` |
| AniList character | `renderAniListCharacterPng` | `anilist: ~/character/<slug>` | 900 x `ANILIST_CHARACTER_HEIGHT` |
| AniList profile | `renderAniListProfilePng` | `anilist: ~/user/<slug>` | 900 x `ANILIST_PROFILE_HEIGHT` |

Names in notch labels are lowercased, dashed and clipped to 24 characters. Long names end in an ellipsis.
A sabotaged election card gets a love frame and a boxed `SABOTAGED` stamp. AniList score tones (`anilist-theme.ts`):
75+ foam, 50-74 gold, below 50 love. Dates print as `4 Nov 2026`. Titles are drawn lowercase.

## Emoji on cards

satori has no emoji font, and `cleanText` strips emoji from text, so an emoji is drawn as an **image** or as
**text**. `src/core/images/emoji.ts` holds the helpers. The render functions `await` the images first
(`emojiImages(keys)`), so the card components stay synchronous and take plain data URIs.

- **Custom emoji** (`custom:<id>`): `emojiPngDataUri` from `src/core/emoji-assets.ts` gives a PNG data URI,
  or null when there is none. A throw is treated as null.
- **Unicode emoji**: no image set (Twemoji, Noto, ...) is bundled, and cards never fetch one at render time.
  `unicodeEmojiDataUri` is the seam and returns null for now, so a unicode emoji shows as its codepoints
  (`u+1f602`, `emojiLabel`; the server card no longer prints codepoints, see "Emoji names on the server card"). Adding a set needs an owner decision on which one and its licence.
- **Fallback text**: `:name:` for a custom emoji, the codepoints for a unicode one, and on the personal card
  just the use count for a unicode emoji.
- Sizes: an inline emoji is an 18px image (one text line) with no frame; the big panel title is an 86px
  `ImageFrame` (hairline, like every content image). Images scale smoothly, so the type rules above do not apply.

### Wrapped cards

| Card | Emoji | Other |
|---|---|---|
| Personal (`renderWrappedCardPng`) | `top emoji` row: the emoji image and `312 uses`; text when it has no image | the `busiest day` row is the member's weekday. A `best friend` row (the member they replied to most) and square title tags sit on it, see below. The soulmate is never drawn |
| Server (`renderWrappedServerCardPng`) | a panel under the stats: the top emoji's image as an 86px title, beside the top five (rank, 18px image, name, uses), with the top emoji's name centred under the title image. No title column without the top emoji's image; no panel without emoji | rows: messages, voices, in voice, busiest hour, busiest weekday, busiest day (date and count, only when the snapshot has `busiestDay`), top channel, best club. The president is never drawn, even on an older snapshot that still carries it |

**The personal card's best friend row.** `renderWrappedCardPng(data, name, avatarUrl, bestFriendName)` takes the
display name of `mostRepliedToId` (the link response's `mostRepliedToName`; the card route looks it up with
`memberInfo`). The `best friend` row comes last among the stat rows, in the normal value tone, IBM VGA 16px. The
name is cleaned like the member's own (emoji and joiners out, spaces collapsed) and cut to 40 cells with an
ellipsis (`bestFriendLabel`). It is display name only, never an avatar. With no most-replied-to member, an
unknown name, or a name that is empty once cleaned, the row is left out; an id is never printed. The owner
approved naming this one other member on the shared card; the soulmate (which also counts mentions and voice)
stays off it.

**The personal card's title tags.** The member's titles (`data.titles`, in the snapshot's order) are tags in
a wrapping row between the last rule and the closing line: `★ night owl`, lowercase, in gold, each in a square
box with a 1px pine hairline and 7px side padding (haiiro has no rounded corners, so these are square chips,
not pills). The first 8 are shown, then one `+n more` tag in subtle; no titles, no section (no empty gap).
A label is cleaned and cut to 28 cells. IBM VGA is monospace, so `wrappedTagRows` wraps by arithmetic: a tag is
`8 x cells + 16` px (cells include the `★ `), tags are 8px apart, a row holds 526px, a tag that does not fit
starts the next row. The card draws exactly those rows (one flex row each), and `wrappedCardHeight(data,
bestFriendName)` adds one 12px section gap, 20px per row and 8px between rows, and 26px (18 + 8) for the
friend row. The tests check the arithmetic and that the PNG height equals the computed height.

`wrappedServerCardHeight(data, titleImage)` takes whether the title image is drawn, so the PNG height is exact.
The channel post, sign-up message and DMs carry only the banner and the link, so they print neither the top
emoji nor the president.

## Add a card

1. Create `src/core/images/components/my-card.tsx` exporting the props type, `MY_CARD_WIDTH`, a height
   constant or `myCardHeight(props)`, and `MyCard`.
2. Build from the primitives: `StillBackdrop` > `CardFrame label="area: ~/thing"` > rows. Colours as `Tone`
   names, sizes from `fontSize`. Compute wrapping and truncation in code so heights are exact.
3. Add `renderMyCardPng(props)` to `index.tsx` calling `tryRenderPng(<MyCard {...props} />, { width, height })`
   and export the props type.
4. Call it from the plugin with a text-only fallback for `null`. Attach with `pngAttachment` and
   `attachmentImage` (`src/core/components.ts`). On a message edit that swaps an image, pass
   `attachments: []` or the old upload lingers.
5. TSDoc on every export. No hex, rgb, gradients, shadows or emoji in the card file.

## Smoke-render a card

Most cards have no unit tests (the Wrapped cards do: `src/core/images/wrapped-cards.test.tsx`), so render to a file and look at it. From the repo root:

```tsx
// scratch/smoke.tsx
import { renderProfileCardPng } from "../src/core/images/index.tsx";
const png = await renderProfileCardPng({ /* props */ } as never);
await Bun.write("/tmp/profile.png", png!);
```

```sh
nix develop -c bun scratch/smoke.tsx
```

Try awkward input too: a very long name, CJK and accents, no avatar, no clubs, zero rows, 25 rows. View the
PNG at 100% and look for clipped text, overflow and grey glyph edges. The native `@resvg/resvg-js` module
loads under the Nix `bun` without extra setup.

## Twemoji on cards

Unicode emoji on the Wrapped cards use the Twemoji graphics from the `@twemoji/svg` package
(`unicodeEmojiDataUri`, see `docs/emoji-images.md`), so the top emoji of the personal card and the
server card's panel show an image like a custom emoji does. This replaces the "no image set bundled" note
under "Emoji on cards": the `u+1f602` text now appears only for an emoji Twemoji does not have. The
graphics are CC BY 4.0 by Twitter, Inc and other contributors; the notice is in `THIRD_PARTY.md`.

## Emoji names on the server card

The server card's emoji panel names its emoji, in IBM VGA 16px (the card's body text, lowercase), not in
Jacquard:

- **Under the title image:** the top emoji's name, centred under the 86px image. The title column is as wide
  as its name (at most 22 cells, 176px) so it is never clipped, and `wrappedServerCardHeight` adds the
  4px gap and one 18px line when the name exists.
- **In each list row:** image, then the name, then the uses (the name shrinks and ends in an ellipsis when
  the count is long).
- **Names** (`emojiName` in `src/core/images/emoji.ts`): a custom emoji uses its stored name, lowercase,
  without colons, underscores kept, or `custom emoji` when it has none. A unicode emoji uses its English
  name from the `unicode-emoji-json` package (MIT, see `THIRD_PARTY.md`), lowercase: `face with tears of joy`,
  `flag japan`, `keycap 7`. The stored key has no U+FE0F and the package's keys usually do, so both sides
  are compared without U+FE0F and U+FE0E. A skin tone is dropped (`thumbs up` for a toned thumb), since the
  full name would not fit. A name over 22 characters is cut with an ellipsis. An emoji the data does not
  know prints no name (never `u+xxxx`).
- The data file is read from `node_modules` the first time it is needed, as the Twemoji files are, so it
  does not enter the dashboard bundle. The personal card is unchanged.
