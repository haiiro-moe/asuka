# Third-party material

## Twemoji graphics

The Wrapped cards draw unicode emoji with the Twemoji graphics, read from the `@twemoji/svg` npm
package (a regular dependency, installed by `bun install`; nothing is copied into this repository).

- Copyright 2019 Twitter, Inc and other contributors. Graphics from the maintained
  [jdecked/twemoji](https://github.com/jdecked/twemoji) project.
- Licensed under CC BY 4.0: <https://creativecommons.org/licenses/by/4.0/>
- Packaged as SVG by [boywithkeyboard/twemoji_svg](https://github.com/boywithkeyboard/twemoji_svg)
  (the package itself is MIT).
- Changes: none to the artwork. The cards scale the SVG to 18 or 86 px.

Code: `src/core/images/emoji.ts`. See `docs/emoji-images.md`.

## Unicode emoji names

The server Wrapped card prints an English name under and beside each emoji ("face with tears of joy").
Unicode emoji names come from the `unicode-emoji-json` npm package (a regular dependency, installed by
`bun install`; read from `node_modules` at render time, never bundled into the web app).

- Copyright (c) 2019 Mu-An Chiou. Licensed under the MIT License:
  <https://github.com/muan/unicode-emoji-json/blob/main/LICENSE>
- Changes: none to the data. The card lowercases a name and drops a skin tone.

Code: `src/core/images/emoji.ts` (`unicodeEmojiName`, `emojiName`).
