/**
 * Custom emoji images, fetched once and served from our own origin.
 *
 * Stub from the contract step: the real cache is written by the emote-images lane.
 *
 * @packageDocumentation
 */

/**
 * A custom emoji as a `data:` URI the card renderer can embed.
 *
 * @param key - The emoji key: `custom:<id>` for a custom emoji (anything else has no image here).
 * @returns The PNG as a data URI, or null when there is no image to show.
 */
export async function emojiPngDataUri(key: string): Promise<string | null> {
  void key;
  return null;
}
