/**
 * The shapes inside a stored message ({@link StoredMessage} in `wrapped.ts`): its embeds and its
 * Components V2 tree, as the server writes them and the web app's `MessageView` reads them.
 *
 * Types only (no imports, no runtime code), so the web app's tsconfig can import this file. The
 * server keeps a whitelist of each part's fields: anything not named here is dropped, every media
 * URL points at our own cache (`/api/wrapped-media/<sha256>`) or is null, and links are kept as text
 * that is never fetched. Snapshots are stored JSON, so readers treat every field as possibly missing.
 * See docs/activity/wrapped-message.md.
 *
 * @packageDocumentation
 */

/** A haiiro accent a Discord colour is mapped to (the nearest by RGB distance). */
export type StoredTone = "pine" | "foam" | "gold" | "love" | "iris" | "rose" | "muted" | "subtle" | "text";

/** One media file of an embed or a component, as cached. */
export type StoredMediaItem = {
  /** Our cached copy (`/api/wrapped-media/<sha256>`); null when it was not cached. */
  url: string | null;
  /** The cached file's content type, or the declared one when it was not cached. */
  contentType: string | null;
  /** How to show it. */
  kind: "image" | "video" | "audio" | "file";
  /** Pixel size, when Discord gave one. */
  width: number | null;
  height: number | null;
  /** The file name, for file cards and placeholders; null when unknown. */
  name: string | null;
  /** Size in bytes, when known. */
  size: number | null;
  /** True when it was over its size cap and was not cached. */
  tooLarge: boolean;
};

/** An emoji on a button or a select option: custom (with an id) or unicode (name only). */
export type StoredEmoji = {
  /** The custom emoji's id; null for a unicode emoji. */
  id: string | null;
  /** The custom emoji's name, or the unicode emoji itself. */
  name: string | null;
  /** Whether a custom emoji is animated. */
  animated: boolean;
};

/** An embed, whitelisted and with its media cached. */
export type StoredEmbed = {
  /** Discord's embed type: `rich`, `image`, `video`, `gifv`, `article`, `link`, ... */
  type: string;
  /** The left bar's tone; null when the embed has no colour. */
  accent: StoredTone | null;
  /** Plain text, mentions already turned into names. */
  title: string | null;
  /** Discord markdown, mentions already turned into names. */
  description: string | null;
  /** The title's link, `http(s)` only, shown as a link and never fetched. */
  url: string | null;
  /** ISO 8601 time stamp, or null. */
  timestamp: string | null;
  author: { name: string; url: string | null; icon: StoredMediaItem | null } | null;
  footer: { text: string; icon: StoredMediaItem | null } | null;
  provider: { name: string; url: string | null } | null;
  fields: { name: string; value: string; inline: boolean }[];
  image: StoredMediaItem | null;
  thumbnail: StoredMediaItem | null;
  /**
   * A video: `media` is our copy when Discord gave a playable file (a GIF as video, a direct video
   * link); `url` is the page it came from, shown as an out-link. Players such as YouTube are never
   * fetched: the thumbnail is the poster.
   */
  video: { media: StoredMediaItem | null; url: string | null } | null;
};

/** A Components V2 component, whitelisted, with media cached. `type` numbers are the API's. */
export type StoredComponent =
  /** 1: a row of buttons or one select. */
  | { type: 1; components: StoredComponent[] }
  /** 2: a button, always shown disabled. `url` is a link button's target, as text only. */
  | { type: 2; style: number; label: string | null; emoji: StoredEmoji | null; url: string | null }
  /** 3 string, 5 user, 6 role, 7 mentionable, 8 channel select, shown disabled. */
  | {
      type: 3 | 5 | 6 | 7 | 8;
      placeholder: string | null;
      options: { label: string; description: string | null; emoji: StoredEmoji | null; default: boolean }[];
    }
  /** 9: one to three text displays with a thumbnail or button beside them. */
  | { type: 9; components: StoredComponent[]; accessory: StoredComponent | null }
  /** 10: Discord markdown, mentions already turned into names. */
  | { type: 10; content: string }
  /** 11: a small image beside a section's text. */
  | { type: 11; media: StoredMediaItem; description: string | null; spoiler: boolean }
  /** 12: up to ten images or videos. */
  | { type: 12; items: { media: StoredMediaItem; description: string | null; spoiler: boolean }[] }
  /** 13: an uploaded file. */
  | { type: 13; file: StoredMediaItem; spoiler: boolean }
  /** 14: space, with or without a line. `spacing` 1 small, 2 large. */
  | { type: 14; divider: boolean; spacing: number }
  /** 17: a box of components with an optional accent bar. */
  | { type: 17; accent: StoredTone | null; spoiler: boolean; components: StoredComponent[] }
  /** A type this code does not know: shown as a labelled placeholder. */
  | { type: number; unknown: true };
