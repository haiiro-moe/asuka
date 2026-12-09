/**
 * Emoji for the PNG cards. satori has no emoji font, so an emoji is drawn as an
 * image or, when there is none, as text.
 *
 * Custom emoji (`custom:<id>`) have an image through {@link emojiPngDataUri}. A unicode
 * emoji uses its Twemoji graphic through {@link unicodeEmojiDataUri} (CC BY 4.0, see
 * `THIRD_PARTY.md`); the cards never fetch an image at render time.
 *
 * @packageDocumentation
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { emojiPngDataUri } from "../emoji-assets.ts";
import { cleanText } from "./components/haiiro/index.ts";

/** An emoji as the Wrapped snapshots store it. */
export interface CardEmoji {
  /** The key: the unicode emoji itself, or `custom:<id>`. */
  emoji: string;
  /** The custom emoji's name; null for a unicode emoji. */
  name: string | null;
}

/** U+FE0F and U+FE0E, the emoji and text presentation selectors, which Twemoji's file names mostly omit. */
const SELECTORS = new Set([0xfe0f, 0xfe0e]);

/**
 * The Twemoji files by their name with every `fe0f` removed, `null` until first used.
 * Twemoji keeps `fe0f` in a few names (`1f3f3-fe0f-200d-1f308`, `2764-fe0f-200d-1f525`) and the
 * stored emoji key never has it, so the lookup compares both sides without it.
 */
let fileIndex: { dir: string; files: Map<string, string> } | null | undefined;

/**
 * Find the installed `@twemoji/svg` directory and index its files.
 *
 * @returns The directory and a map from the name without `fe0f` to the real file stem, or
 *   null when the package is not installed.
 */
function loadFileIndex(): { dir: string; files: Map<string, string> } | null {
  if (fileIndex !== undefined) return fileIndex;
  try {
    const dir = dirname(fileURLToPath(import.meta.resolve("@twemoji/svg/package.json")));
    const files = new Map<string, string>();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".svg")) continue;
      const stem = name.slice(0, -4);
      const plain = stem.replace(/-fe0f(?=-|$)/g, "");
      // Two names that collapse to one: keep the shorter, the one without a selector.
      const had = files.get(plain);
      if (had === undefined || stem.length < had.length) files.set(plain, stem);
    }
    fileIndex = { dir, files };
  } catch {
    fileIndex = null;
  }
  return fileIndex;
}

/**
 * Twemoji's file name (without `.svg`) for an emoji key: its codepoints in lowercase hex
 * joined by `-`, as the installed `@twemoji/svg` package spells it.
 *
 * The key is the unicode emoji with U+FE0F removed (`src/plugins/activity/emoji.ts`), but
 * a key with it works too. Names that Twemoji spells with `fe0f` (a rainbow flag, a heart on
 * fire, a transgender flag) are found without the caller knowing: `🏳‍🌈` gives
 * `1f3f3-fe0f-200d-1f308`. A skin tone, a flag (two regional indicators), a ZWJ family and a
 * keycap (`#⃣` gives `23-20e3`) are plain codepoint lists.
 *
 * @param key - The unicode emoji (not `custom:<id>`).
 * @returns The file stem, or null when Twemoji has no such emoji or the package is missing.
 */
export function twemojiFileName(key: string): string | null {
  const points = [...key].map((ch) => ch.codePointAt(0)!).filter((cp) => !SELECTORS.has(cp));
  if (points.length === 0) return null;
  const plain = points.map((cp) => cp.toString(16)).join("-");
  return loadFileIndex()?.files.get(plain) ?? null;
}

/** The data URIs by unicode emoji key, filled on first use; null remembers a miss. */
const twemojiCache = new Map<string, string | null>();

/**
 * The image of a unicode emoji: its Twemoji SVG as a `data:image/svg+xml;base64,...` URI.
 *
 * The SVG is read from the installed `@twemoji/svg` package (a normal dependency, nothing is
 * vendored and nothing is fetched at render time) and cached in memory, misses included.
 * The graphics are CC BY 4.0, see `THIRD_PARTY.md`.
 *
 * @param key - The unicode emoji, as stored (U+FE0F removed).
 * @returns The data URI, or null when Twemoji has no file for it (the text label is used).
 */
export async function unicodeEmojiDataUri(key: string): Promise<string | null> {
  const cached = twemojiCache.get(key);
  if (cached !== undefined) return cached;
  let uri: string | null = null;
  const stem = twemojiFileName(key);
  const index = loadFileIndex();
  if (stem && index) {
    try {
      const file = Bun.file(join(index.dir, `${stem}.svg`));
      if (await file.exists()) uri = `data:image/svg+xml;base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
    } catch {
      uri = null;
    }
  }
  twemojiCache.set(key, uri);
  return uri;
}

/**
 * Fetch the images of some emoji, in parallel, before a card is rendered. A failure of
 * one emoji (a thrown error, a missing file) leaves it out; it never fails the card.
 *
 * @param emoji - The emoji keys to look up (duplicates are fine).
 * @returns The data URI by key, with an entry only for the emoji that have an image.
 */
export async function emojiImages(emoji: readonly string[]): Promise<Record<string, string>> {
  const keys = [...new Set(emoji)];
  const found = await Promise.all(
    keys.map(async (key) => {
      try {
        const uri = key.startsWith("custom:") ? await emojiPngDataUri(key) : await unicodeEmojiDataUri(key);
        return [key, uri] as const;
      } catch {
        return [key, null] as const;
      }
    }),
  );
  const out: Record<string, string> = {};
  for (const [key, uri] of found) if (uri) out[key] = uri;
  return out;
}

/**
 * The text stand-in for an emoji with no image: `:name:` for a custom emoji and the
 * codepoints (`u+1f602`) for a unicode one, both lowercase and safe for the card fonts.
 *
 * @param emoji - The emoji.
 * @returns The label, never empty.
 */
export function emojiLabel(emoji: CardEmoji): string {
  if (emoji.emoji.startsWith("custom:")) {
    const name = emoji.name ? cleanText(emoji.name) : "";
    return name ? `:${name}:` : "custom emoji";
  }
  const points = [...emoji.emoji]
    .map((ch) => ch.codePointAt(0)!)
    .filter((cp) => cp !== 0xfe0f && cp !== 0xfe0e && cp !== 0x200d)
    .map((cp) => `u+${cp.toString(16)}`);
  return points.length > 0 ? points.join(" ") : "emoji";
}

/** The longest name, in characters, printed under or beside an emoji (22 cells of IBM VGA 16px, 176 px). */
export const EMOJI_NAME_MAX = 22;

/** Skin tone modifiers, U+1F3FB to U+1F3FF. */
const SKIN_TONES = /[\u{1F3FB}-\u{1F3FF}]/gu;

/** The English names by emoji with U+FE0F and U+FE0E removed, `null` until first used (and when the package is missing). */
let nameIndex: Map<string, string> | null | undefined;

/**
 * Strip the presentation selectors U+FE0F and U+FE0E, so a stored key (which never has them)
 * and the name data's keys (which usually do) compare equal.
 *
 * @param key - A unicode emoji.
 */
function stripSelectors(key: string): string {
  return [...key].filter((ch) => !SELECTORS.has(ch.codePointAt(0)!)).join("");
}

/**
 * Load the `unicode-emoji-json` names (MIT, see `THIRD_PARTY.md`) from the installed package, once.
 * It is read from disk like the Twemoji files, so it never enters the web bundle.
 *
 * @returns The map from the emoji without selectors to its name, or null when the package is missing.
 */
function loadNameIndex(): Map<string, string> | null {
  if (nameIndex !== undefined) return nameIndex;
  try {
    const file = fileURLToPath(import.meta.resolve("unicode-emoji-json/data-by-emoji.json"));
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, { name?: string }>;
    const names = new Map<string, string>();
    for (const [emoji, info] of Object.entries(data)) if (info.name) names.set(stripSelectors(emoji), info.name);
    nameIndex = names;
  } catch {
    nameIndex = null;
  }
  return nameIndex;
}

/**
 * The English name of a unicode emoji, lowercase: `face with tears of joy`, `flag Japan` becomes
 * `flag japan`, `keycap 7`. Variation selectors are ignored on both sides. A skin tone is
 * dropped (`thumbs up` for a medium-toned thumb), since a name with it would not fit the card.
 *
 * @param key - The unicode emoji, as stored (U+FE0F removed) or with it.
 * @returns The name, or null when the data has none or the package is missing.
 */
export function unicodeEmojiName(key: string): string | null {
  const names = loadNameIndex();
  if (!names) return null;
  const plain = stripSelectors(key);
  const name = names.get(plain) ?? names.get(plain.replace(SKIN_TONES, ""));
  return name ? name.toLowerCase() : null;
}

/**
 * The name a card prints for an emoji, cut to {@link EMOJI_NAME_MAX} characters with an ellipsis.
 * A custom emoji uses its stored name without colons (`pog`, underscores kept) and `custom emoji`
 * when it has none; a unicode emoji uses {@link unicodeEmojiName}.
 *
 * @param emoji - The emoji.
 * @param max - Most characters (default {@link EMOJI_NAME_MAX}).
 * @returns The name, or null for a unicode emoji with no known name (the card prints nothing).
 */
export function emojiName(emoji: CardEmoji, max = EMOJI_NAME_MAX): string | null {
  let name: string | null;
  if (emoji.emoji.startsWith("custom:")) {
    const custom = emoji.name ? cleanText(emoji.name).toLowerCase() : "";
    name = custom || "custom emoji";
  } else {
    const unicode = unicodeEmojiName(emoji.emoji);
    name = unicode ? cleanText(unicode) : null;
  }
  if (!name) return null;
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}
