/**
 * An emoji on a page: a unicode emoji as text, a custom one as its image.
 *
 * Stub from the contract step: it prints `:name:` for a custom emoji until the emote-images lane
 * serves the images.
 *
 * @packageDocumentation
 */

/** Props of {@link Emoji}. */
export interface EmojiProps {
  /** The emoji key: the unicode emoji itself, or `custom:<id>`. */
  emoji: string;
  /** The custom emoji's name, when known. */
  name?: string | null;
  /** Rendered height in CSS pixels. */
  size?: 16 | 24 | 32 | 64 | 86;
}

/**
 * Render one emoji.
 *
 * @param props - See {@link EmojiProps}.
 */
export function Emoji({ emoji, name }: EmojiProps) {
  if (emoji.startsWith("custom:")) return <span>{`:${name ?? "custom"}:`}</span>;
  return <span>{emoji}</span>;
}
