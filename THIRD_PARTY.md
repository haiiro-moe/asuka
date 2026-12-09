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
