/**
 * Emoji for the PNG cards. satori has no emoji font, so an emoji is drawn as an
 * image or, when there is none, as text.
 *
 * Custom emoji (`custom:<id>`) have an image through {@link emojiPngDataUri}. A unicode
 * emoji has none: no emoji image set (Twemoji, Noto, ...) is bundled with the repo, and
 * the cards never fetch one at render time. {@link unicodeEmojiDataUri} is the one seam
 * to fill in when an owner picks and licenses a set.
 *
 * @packageDocumentation
 */
import { emojiPngDataUri } from "../emoji-assets.ts";
import { cleanText } from "./components/haiiro/index.ts";

/** An emoji as the Wrapped snapshots store it. */
export interface CardEmoji {
  /** The key: the unicode emoji itself, or `custom:<id>`. */
  emoji: string;
  /** The custom emoji's name; null for a unicode emoji. */
  name: string | null;
}

/**
 * The image of a unicode emoji from a local image set.
 *
 * No set is bundled yet (see `docs/cards.md`), so this always returns null and a unicode
 * emoji falls back to its text label. Fill this in when a licensed set is added.
 *
 * @param key - The unicode emoji.
 * @returns A PNG data URI, or null.
 */
export async function unicodeEmojiDataUri(key: string): Promise<string | null> {
  void key;
  return null;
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
