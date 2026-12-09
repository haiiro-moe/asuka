# Emoji images

Custom Discord emoji (keys `custom:<id>`, tokens `<:name:id>` and `<a:name:id>`) are shown as images on
the dashboard and on the Wrapped cards. The page never calls another host, so the server downloads each
emoji once and serves it from our own origin.

## How it works

```
page  -> GET /api/emoji/<id>.png   (our origin, public)
server-> disk cache <dir>/<id>.png ; on a miss: GET https://cdn.discordapp.com/emojis/<id>.png?size=64
cards -> emojiPngDataUri("custom:<id>")  (same cached bytes, as a data: URI)
```

- Code: `src/core/emoji-assets.ts` (cache and download), `src/plugins/activity/api/emoji.ts` (route),
  `src/web/app/ui/Emoji.tsx` and `emoji.css` (the component).
- **Where the files live:** `emoji/` next to the database file, that is `<dir of DATABASE_PATH>/emoji/<id>.png`
  (`./emoji/` for the default `./asuka.sqlite`). Under `NODE_ENV=test` a fresh temp directory is used.
  Deleting the directory is safe: files are fetched again on demand.
- **Animated emoji** use the same PNG route, so the page shows the first frame.

## Guards

| Concern | Rule |
|---|---|
| Path traversal | Only ids made of 1 to 25 digits are accepted, in the route (`<digits>.png`) and in `getEmojiPng`. Nothing else reaches the file system or the CDN URL. |
| Download | One request per id at a time (concurrent callers share it), 5 s timeout, at most 256 KB, must start with the PNG signature, and the response must come from `cdn.discordapp.com` or `media.discordapp.net`. |
| Failures | A miss, a bad body, an error or a timeout is remembered for **one hour** (in memory, at most 5000 ids): no request is made for that id until then. A restart clears it. |
| Disk | At most 32 MB. When a write passes the bound, the oldest files (by modification time) are deleted down to 90 % of it. |
| Privacy | The request carries the generic user agent `emoji-cache/1.0` and no cookies or identifiers. |
| Route | `GET /api/emoji/<id>.png`, public. A hit is `cache-control: public, max-age=31536000, immutable` (an emoji id's image does not change). A miss or a bad name is a bodiless 404 with `public, max-age=300`. |

## The `<Emoji/>` component

```tsx
<Emoji emoji="custom:123" name="pog" size={24} />   // image, alt ":pog:"
<Emoji emoji="😀" />                                // plain text
```

Props: `emoji` (unicode emoji or `custom:<id>`), `name` (for the alt text and the fallback), `size`
(`16 | 24 | 32 | 64 | 86`, default 16). A custom emoji is an `<img>` with `width` and `height` set to the
size; if it fails to load (the route answered 404) the element is replaced by the text `:name:`.
It is a glyph inside running text, so it has no hairline frame (the frame is for pictures: avatars, art,
store icons). Still the haiiro rules: full colour, no radius, no shadow, no transition.

Helpers in the same file: `parseCustomEmoji(text)` reads a key or a whole token, `emojiSrc(id)` gives the
URL, `CUSTOM_EMOJI_TOKEN` is the token pattern (source) shared with the markdown renderer.

## Where emoji are drawn

- `DiscordMarkdown.tsx` (bot message editor and previews, events, club announcements): `<:name:id>` and
  `<a:name:id>` tokens become `<Emoji/>`. Tokens are kept whole while parsing, so an underscore in a name
  does not open italics.
- Store pages (`StorePage.tsx`, `StoreItemsPage.tsx`): an item whose icon is a custom emoji token shows
  the image in the usual hairline icon frame, with `:name:` as the fallback.
- Config page (`pages.tsx`): the starboard emoji field shows the emoji next to the input when its value is
  a custom emoji token or a bare emoji id.
- Wrapped and the activity emoji pages (`src/web/app/activity/`) and the cards (`src/core/images/`) use
  `<Emoji/>` and `emojiPngDataUri(key)` from their own lanes.

## Tests

`src/core/emoji-assets.test.ts` (hit, miss, failure, negative cache and its expiry, concurrency, timeout,
bad ids, size bound, redirect off the CDN), `src/plugins/activity/api/emoji.test.ts` (the route),
`src/web/app/ui/Emoji.test.ts` and `src/web/app/DiscordMarkdown.test.ts` (rendering). The tests stub
`fetch`; none reaches the network.

## Unicode emoji on the cards (Twemoji)

The PNG cards cannot draw a unicode emoji from a font, so `unicodeEmojiDataUri(key)` in
`src/core/images/emoji.ts` returns its Twemoji graphic as a `data:image/svg+xml;base64,...` URI. The page
does not use it: the web UI shows unicode emoji as native text.

- **Source:** the `@twemoji/svg` npm package (a normal dependency, `bun install` fetches it; nothing is
  vendored in git and no request is made at render time). The SVGs are read from `node_modules` and the
  data URIs cached in memory.
- **File names:** `twemojiFileName(key)` turns the stored key (the emoji with U+FE0F removed) into
  Twemoji's name, lowercase hex codepoints joined by `-` (`😂` is `1f602`, `👍🏽` is `1f44d-1f3fd`, `🇯🇵` is
  `1f1ef-1f1f5`, `#⃣` is `23-20e3`). Twemoji keeps `fe0f` in a few names (`1f3f3-fe0f-200d-1f308`), so
  names are compared with every `fe0f` removed on both sides. A missing emoji, or a missing package, gives
  null and the card uses its text fallback (`u+1f602`, or the count only on the personal card).
- SVG is drawn directly by satori and resvg and stays sharp at 18 and 86 px.
- **Licence:** the graphics are CC BY 4.0, credited in `THIRD_PARTY.md`. The card image itself carries no
  credit line; the attribution lives in the repository and docs. Whether that is enough is for the
  owner to confirm.
