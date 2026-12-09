/**
 * An emoji on a page: a unicode emoji as text, a custom one as its image.
 *
 * Custom emoji are never loaded from Discord: the image comes from our own origin,
 * `/api/emoji/<id>.png`, which the server fills from Discord's CDN once and caches (see
 * `docs/emoji-images.md`). When the image is missing or fails, the `:name:` text is shown instead.
 *
 * @packageDocumentation
 */
import { useEffect, useState } from "react";
import "./emoji.css";

/** Props of {@link Emoji}. */
export interface EmojiProps {
  /** The emoji key: the unicode emoji itself, or `custom:<id>` (a `<:name:id>` token is accepted too). */
  emoji: string;
  /** The custom emoji's name, when known. */
  name?: string | null;
  /** Rendered height in CSS pixels. Defaults to 16, the body text size. */
  size?: 16 | 24 | 32 | 64 | 86;
}

/** A custom emoji read from a key or a Discord token. */
export interface CustomEmoji {
  /** The emoji id (digits only). */
  id: string;
  /** Its name, or null when the source carried none. */
  name: string | null;
  /** True for an animated `<a:name:id>` token (the page shows the first frame). */
  animated: boolean;
}

/** Source of the regular expression matching one Discord custom emoji token, `<:name:id>` or `<a:name:id>`. */
export const CUSTOM_EMOJI_TOKEN = "<(a?):([\\w~]{1,32}):(\\d{1,25})>";

/**
 * Read a custom emoji from an emoji key (`custom:<id>`) or a whole Discord token (`<:name:id>`,
 * `<a:name:id>`).
 *
 * @param text - The key or token, nothing else around it.
 * @returns The emoji, or null when `text` is not a custom emoji (for example a unicode emoji).
 */
export function parseCustomEmoji(text: string): CustomEmoji | null {
  const key = /^custom:(\d{1,25})$/.exec(text);
  if (key) return { id: key[1]!, name: null, animated: false };
  const token = new RegExp(`^${CUSTOM_EMOJI_TOKEN}$`).exec(text.trim());
  if (token) return { id: token[3]!, name: token[2]!, animated: token[1] === "a" };
  return null;
}

/**
 * The same-origin URL of a custom emoji image.
 *
 * @param id - The emoji id.
 */
export function emojiSrc(id: string): string {
  return `/api/emoji/${id}.png`;
}

/**
 * Render one emoji.
 *
 * A unicode emoji is text. A custom emoji is an `<img>` of its cached PNG at `size` pixels, in full
 * colour with no frame (it is a glyph, not a picture); if the image fails to load the `:name:` text
 * takes its place.
 *
 * @param props - See {@link EmojiProps}.
 */
export function Emoji({ emoji, name, size = 16 }: EmojiProps) {
  const custom = parseCustomEmoji(emoji);
  const id = custom?.id ?? null;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [id]);
  if (!custom) return <span>{emoji}</span>;
  const label = `:${name ?? custom.name ?? "custom"}:`;
  if (failed) return <span>{label}</span>;
  return (
    <img
      className="emoji"
      src={emojiSrc(custom.id)}
      alt={label}
      title={label}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
