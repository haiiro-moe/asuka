/**
 * Turns a Discord message, as the REST API returns it (`GET /channels/:id/messages/:id`), into the
 * {@link StoredMessage} kept in the server Wrapped snapshot.
 *
 * - Text (content, Components V2 text displays, embed titles, descriptions, fields, author and
 *   footer lines, polls) has mentions, role mentions, channel links, command mentions and time
 *   stamps turned into plain text, the way `message.cleanContent` does; custom emoji stay as
 *   `<:name:id>` so the page can draw them from our emoji cache.
 * - Every part is whitelisted: fields not named in `types/stored-message.ts` are dropped.
 * - Every media file is copied into our cache (`src/core/media-cache.ts`) and the stored URL points
 *   at the copy. The message's own files (attachments, stickers, Components V2 media) must copy or
 *   the message is refused; an embed's third-party images degrade to a placeholder instead. A file
 *   over its cap, or over what is left of the message's budget, is kept as a `tooLarge` placeholder.
 * - Links (embed titles, link buttons, video pages) are kept as text and never fetched.
 *
 * See docs/activity/wrapped-message.md.
 *
 * @packageDocumentation
 */
import { cacheMedia, MEDIA_CAPS, MESSAGE_MEDIA_BUDGET, mediaKindOf, normaliseMediaType } from "../../../core/media-cache.ts";
import type { CacheMediaOptions, MediaKind, MediaResult } from "../../../core/media-cache.ts";
import { color } from "../../../core/images/components/haiiro/tokens.ts";
import type { StoredComponent, StoredEmbed, StoredEmoji, StoredMediaItem, StoredTone } from "../types/stored-message.ts";
import type { StoredMessage } from "../types/wrapped.ts";

/** The message flag of a Components V2 message. */
export const IS_COMPONENTS_V2 = 1 << 15;

/** A message reference of this type is a forward; its content is in `message_snapshots`. */
const FORWARD = 1;

/** Message types that are a member's (or an app's) own message: default, reply, slash and context-menu command replies. */
export const SHOWN_MESSAGE_TYPES: ReadonlySet<number> = new Set([0, 19, 20, 23]);

/** A loose JSON object, as the API sends it. */
type Json = Record<string, unknown>;

/** The parts of an API message this module reads. Everything is optional: the input is untrusted JSON. */
export interface RawMessage {
  id: string;
  type?: number;
  content?: string;
  flags?: number;
  timestamp?: string;
  author?: { id: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean; discriminator?: string };
  webhook_id?: string | null;
  mentions?: { id: string; username?: string; global_name?: string | null; member?: { nick?: string | null } }[];
  attachments?: Json[];
  embeds?: Json[];
  sticker_items?: { id: string; name: string; format_type: number }[];
  components?: Json[];
  poll?: Json | null;
  message_reference?: { type?: number } | null;
  message_snapshots?: { message?: Partial<RawMessage> }[];
}

/** Names for the ids in mentions, resolved before conversion. Null means unknown. */
export interface MentionNames {
  /** A member's display name. */
  user(id: string): string | null;
  /** A role's name. */
  role(id: string): string | null;
  /** A channel's name; null for a channel that is unknown, not public, or excluded. */
  channel(id: string): string | null;
}

/** Downloads a file into the cache; {@link cacheMedia} by default. */
export type MediaFetcher = (url: string, options: CacheMediaOptions) => Promise<MediaResult>;

/** What a conversion needs besides the message. */
export interface ConvertContext {
  /** Names for mentions. */
  names: MentionNames;
  /** The downloader (default {@link cacheMedia}). */
  media?: MediaFetcher;
  /** Bytes the message may still add to the cache (default {@link MESSAGE_MEDIA_BUDGET}); shared with the caller. */
  budget?: { remaining: number };
}

/** The outcome of a conversion. */
export type ConvertResult = { ok: true; message: StoredMessage } | { ok: false; reason: string };

/* ---------------------------------------------------------------------------------------------- */
/* Small readers for untrusted JSON                                                               */
/* ---------------------------------------------------------------------------------------------- */

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Json | null => (v != null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const SNOWFLAKE = /^\d{1,25}$/;

/* ---------------------------------------------------------------------------------------------- */
/* Text                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/** Mentions, channel links, command mentions and time stamps (custom emoji are left alone). */
const TOKEN = /<(?:(@!?|@&|#)(\d{17,20})|\/([-_\p{L}\p{N}\p{sc=Deva}\p{sc=Thai} ]+):(\d{17,20})|t:(-?\d{1,13})(?::([tTdDfFR]))?)>/gu;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A Discord time stamp as plain UTC text: `4 Nov 2026` for the date styles, `18:04` for the time
 * styles, `4 Nov 2026 18:04` otherwise (relative ones included, since the copy outlives "now").
 *
 * @param unix - Seconds.
 * @param style - The `<t:…:style>` letter, if any.
 */
export function formatStamp(unix: number, style: string | undefined): string {
  const d = new Date(unix * 1000);
  if (Number.isNaN(d.getTime())) return "a date";
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (style === "d" || style === "D") return date;
  if (style === "t") return `${time} UTC`;
  if (style === "T") return `${time}:${pad(d.getUTCSeconds())} UTC`;
  return `${date} ${time} UTC`;
}

/**
 * Turn mentions into plain names, like discord.js `cleanContent`, but keep custom emoji. Unknown
 * ids fall back to Discord's own placeholders (`@unknown-user`, `@deleted-role`, `#unknown`), so no
 * raw id reaches the page.
 *
 * @param text - Raw Discord text.
 * @param names - The resolved names.
 */
export function cleanMentions(text: string, names: MentionNames): string {
  return text.replace(TOKEN, (_m, kind: string | undefined, id: string | undefined, command: string | undefined, _cid, ts: string | undefined, style: string | undefined) => {
    if (command) return `/${command}`;
    if (ts !== undefined) return formatStamp(Number(ts), style);
    if (kind === "@&") return `@${names.role(id!) ?? "deleted-role"}`;
    if (kind === "#") return `#${names.channel(id!) ?? "unknown"}`;
    return `@${names.user(id!) ?? "unknown-user"}`;
  });
}

/** The ids mentioned in some texts, by kind. */
export interface MentionIds {
  users: string[];
  roles: string[];
  channels: string[];
}

/**
 * Collect the ids mentioned anywhere in a message's text (content, Components V2 text displays,
 * embeds, a forwarded message's content), so names can be resolved once before conversion.
 *
 * @param raw - The API message.
 */
export function mentionIdsOf(raw: RawMessage): MentionIds {
  const users = new Set<string>();
  const roles = new Set<string>();
  const channels = new Set<string>();
  for (const text of textsOf(raw)) {
    for (const m of text.matchAll(/<(@!?|@&|#)(\d{17,20})>/g)) {
      (m[1] === "@&" ? roles : m[1] === "#" ? channels : users).add(m[2]!);
    }
  }
  return { users: [...users], roles: [...roles], channels: [...channels] };
}

/** Every piece of text a message shows. */
function textsOf(raw: RawMessage): string[] {
  const body = bodyOf(raw);
  const out: string[] = [];
  if (typeof body.content === "string") out.push(body.content);
  const walk = (c: unknown) => {
    const o = obj(c);
    if (!o) return;
    if (o.type === 10 && typeof o.content === "string") out.push(o.content);
    for (const child of arr(o.components)) walk(child);
    if (o.accessory) walk(o.accessory);
  };
  for (const c of arr(body.components)) walk(c);
  for (const e of arr(body.embeds)) {
    const embed = obj(e);
    if (!embed) continue;
    for (const v of [embed.title, embed.description, obj(embed.footer)?.text, obj(embed.author)?.name]) if (typeof v === "string") out.push(v);
    for (const f of arr(embed.fields)) {
      const field = obj(f);
      if (typeof field?.name === "string") out.push(field.name);
      if (typeof field?.value === "string") out.push(field.value);
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Colours and links                                                                              */
/* ---------------------------------------------------------------------------------------------- */

/** The tones a Discord colour may become, in tie-break order. */
const TONES: StoredTone[] = ["pine", "foam", "gold", "love", "iris", "rose", "muted", "subtle", "text"];

/** RGB of each tone, from the haiiro tokens the cards use. */
const TONE_RGB: [StoredTone, number, number, number][] = TONES.map((t) => {
  const hex = parseInt(color[t].slice(1), 16);
  return [t, (hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
});

/**
 * The haiiro accent nearest to a Discord colour (squared RGB distance), so the page draws a token
 * and never a raw colour. 0 and missing colours mean none.
 *
 * @param value - A Discord colour integer (`0xRRGGBB`).
 */
export function nearestTone(value: unknown): StoredTone | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  let best: StoredTone = "pine";
  let bestD = Infinity;
  for (const [tone, tr, tg, tb] of TONE_RGB) {
    const d = (r - tr) ** 2 + (g - tg) ** 2 + (b - tb) ** 2;
    if (d < bestD) {
      best = tone;
      bestD = d;
    }
  }
  return best;
}

/**
 * A link kept as text: an absolute `http`/`https` URL, at most 2048 characters. It is shown on the
 * page as an out-link and never fetched by us.
 *
 * @param value - A URL from the message.
 * @returns The normalised URL, or null.
 */
export function outLink(value: unknown): string | null {
  const s = str(value);
  if (!s || s.length > 2048) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Media                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

/** Media types guessed from a file name, for attachments Discord sent without one. */
const BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  m4a: "audio/mp4",
  pdf: "application/pdf",
};

/** The media type a file name suggests, or null. */
function typeFromName(name: string | null): string | null {
  const ext = name?.split(/[?#]/)[0]!.split(".").pop()?.toLowerCase();
  return (ext && BY_EXTENSION[ext]) || null;
}

/** The last path segment of a URL, as a fallback file name. */
function nameFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const last = new URL(url).pathname.split("/").pop();
    return last ? decodeURIComponent(last) : null;
  } catch {
    return null;
  }
}

/** What the converter knows about a file before fetching it. */
interface Declared {
  name: string | null;
  contentType: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
}

/** A media outcome: the stored item, or a reason that refuses the whole message. */
type MediaOutcome = { item: StoredMediaItem } | { fatal: string };

/**
 * The per-message media pass: one budget, one memo per URL (a file used twice is counted once).
 */
class MediaPass {
  private memo = new Map<string, MediaResult>();

  constructor(
    private fetcher: MediaFetcher,
    private budget: { remaining: number },
  ) {}

  /**
   * Cache one file.
   *
   * @param url - Where it is.
   * @param declared - What Discord said about it.
   * @param strict - True for the message's own files: a download that fails refuses the message.
   */
  async get(url: string | null, declared: Declared, strict: boolean): Promise<MediaOutcome> {
    const declaredType = declared.contentType ?? typeFromName(declared.name) ?? typeFromName(nameFromUrl(url));
    const declaredKind = mediaKindOf(declaredType);
    const base = {
      width: declared.width,
      height: declared.height,
      name: declared.name ?? nameFromUrl(url),
      size: declared.size,
    };
    const placeholder = (kind: MediaKind, tooLarge: boolean, contentType = declaredType): MediaOutcome => ({
      item: { ...base, url: null, contentType, kind, tooLarge },
    });
    if (!url || !/^https:\/\//i.test(url)) {
      return strict ? { fatal: `no fetchable url for ${base.name ?? "a file"}` } : placeholder(declaredKind ?? "image", false);
    }
    const cap = declaredKind ? MEDIA_CAPS[declaredKind] : Infinity;
    let result = this.memo.get(url);
    if (!result) {
      if (declared.size !== null && (declared.size > cap || declared.size > this.budget.remaining)) {
        return placeholder(declaredKind ?? "file", true);
      }
      result = await this.fetcher(url, { maxBytes: this.budget.remaining });
      this.memo.set(url, result);
      if (result.ok) this.budget.remaining -= result.size;
    }
    if (result.ok) {
      return { item: { ...base, size: result.size, url: result.url, contentType: result.contentType, kind: result.kind, tooLarge: false } };
    }
    if (result.reason === "too-large") return placeholder(declaredKind ?? mediaKindOf(result.contentType) ?? "file", true, result.contentType ?? declaredType);
    if (result.reason === "type") return placeholder("file", false, result.contentType ?? declaredType);
    if (strict) return { fatal: `${base.name ?? url} could not be cached (${result.reason}: ${result.detail})` };
    return placeholder(declaredKind ?? "image", false);
  }
}

/** A Discord sticker's image URL by format: PNG and APNG from the CDN, GIF from the media proxy, Lottie none. */
export function stickerUrl(id: string, format: number): string | null {
  if (!SNOWFLAKE.test(id)) return null;
  if (format === 1 || format === 2) return `https://cdn.discordapp.com/stickers/${id}.png`;
  if (format === 4) return `https://media.discordapp.net/stickers/${id}.gif`;
  return null;
}

/* ---------------------------------------------------------------------------------------------- */
/* Conversion                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

/** The part of a message that holds what it shows: the forwarded snapshot for a forward, else itself. */
function bodyOf(raw: RawMessage): Partial<RawMessage> {
  if (raw.message_reference?.type === FORWARD) {
    const snap = raw.message_snapshots?.[0]?.message;
    if (snap) return snap;
  }
  return raw;
}

/** An emoji on a button or option. */
function emojiOf(value: unknown): StoredEmoji | null {
  const e = obj(value);
  if (!e) return null;
  const id = str(e.id);
  const name = str(e.name);
  if (!id && !name) return null;
  return { id: id && SNOWFLAKE.test(id) ? id : null, name, animated: e.animated === true };
}

/** A poll as markdown lines: the question, then each answer with its votes. */
function pollLines(poll: Json, clean: (s: string) => string): string {
  const question = str(obj(poll.question)?.text) ?? "";
  const counts = new Map<number, number>();
  for (const c of arr(obj(poll.results)?.answer_counts)) {
    const row = obj(c);
    const id = num(row?.id);
    if (id !== null) counts.set(id, num(row?.count) ?? 0);
  }
  const lines = [`**poll: ${clean(question)}**`];
  for (const a of arr(poll.answers)) {
    const answer = obj(a);
    const media = obj(answer?.poll_media);
    const emoji = emojiOf(media?.emoji);
    const mark = emoji?.id ? `<${emoji.animated ? "a" : ""}:${emoji.name ?? "emoji"}:${emoji.id}> ` : emoji?.name ? `${emoji.name} ` : "";
    const votes = counts.get(num(answer?.answer_id) ?? -1) ?? 0;
    lines.push(`- ${mark}${clean(str(media?.text) ?? "")} · ${votes} ${votes === 1 ? "vote" : "votes"}`);
  }
  return lines.join("\n");
}

/**
 * Convert an API message into the stored copy, caching its media.
 *
 * Returns `ok: false` when a file of the message itself (an attachment, a sticker, Components V2
 * media) cannot be cached, so the caller moves on to the next candidate.
 *
 * @param raw - The message as the REST API returned it.
 * @param ctx - Names, the downloader and the shared budget.
 */
export async function toStoredMessage(raw: RawMessage, ctx: ConvertContext): Promise<ConvertResult> {
  const body = bodyOf(raw);
  const forwarded = body !== raw;
  const flags = (num(body.flags) ?? 0) | 0;
  const v2 = (flags & IS_COMPONENTS_V2) !== 0;
  const clean = (s: string) => cleanMentions(s, ctx.names);
  const pass = new MediaPass(ctx.media ?? cacheMedia, ctx.budget ?? { remaining: MESSAGE_MEDIA_BUDGET });
  const rawAttachments = arr(body.attachments).map(obj).filter((a): a is Json => a !== null);

  // Content, with a poll as text lines and a forward marked.
  let content = clean(str(body.content) ?? "");
  const poll = obj(raw.poll) ?? obj(body.poll);
  if (poll) content = [content, pollLines(poll, clean)].filter((s) => s.trim() !== "").join("\n\n");
  if (forwarded) content = ["-# » forwarded", content].filter((s) => s.trim() !== "").join("\n");

  // Attachments: a Components V2 message shows its files only where its components place them.
  const attachments: StoredMessage["attachments"] = [];
  if (!v2) {
    for (const a of rawAttachments) {
      const name = str(a.filename) ?? "file";
      const declared: Declared = {
        name,
        contentType: normaliseMediaType(str(a.content_type)) ?? typeFromName(name),
        size: num(a.size),
        width: num(a.width),
        height: num(a.height),
      };
      const kind = mediaKindOf(declared.contentType);
      const base = { name, size: declared.size ?? 0, width: declared.width, height: declared.height, description: str(a.description) };
      if (!kind) {
        attachments.push({ ...base, url: null, contentType: declared.contentType, kind: "file", tooLarge: false });
        continue;
      }
      const got = await pass.get(str(a.url), declared, true);
      if ("fatal" in got) return { ok: false, reason: got.fatal };
      attachments.push({ ...base, url: got.item.url, contentType: got.item.contentType, kind: got.item.kind, tooLarge: got.item.tooLarge });
    }
  }

  // Stickers.
  const stickers: StoredMessage["stickers"] = [];
  for (const s of arr(body.sticker_items)) {
    const sticker = obj(s);
    if (!sticker) continue;
    const name = str(sticker.name) ?? "sticker";
    const url = stickerUrl(str(sticker.id) ?? "", num(sticker.format_type) ?? 0);
    if (!url) {
      stickers.push({ name, url: null });
      continue;
    }
    const got = await pass.get(url, { name, contentType: null, size: null, width: 160, height: 160 }, true);
    if ("fatal" in got) return { ok: false, reason: got.fatal };
    stickers.push({ name, url: got.item.url });
  }

  // Components: the whole tree for a Components V2 message, the action rows of a classic one.
  const components: StoredComponent[] = [];
  const convert = componentConverter(pass, rawAttachments, clean);
  for (const c of arr(body.components)) {
    if (!v2 && obj(c)?.type !== 1) continue;
    const out = await convert(c);
    if ("fatal" in out) return { ok: false, reason: out.fatal };
    components.push(out.component);
  }

  // Embeds (a Components V2 message has none).
  const embeds: StoredEmbed[] = [];
  if (!v2) {
    for (const e of arr(body.embeds)) {
      const embed = obj(e);
      if (embed) embeds.push(await convertEmbed(embed, pass, clean));
    }
  }

  return {
    ok: true,
    message: { id: raw.id, content, flags, attachments, embeds, stickers, components },
  };
}

/** Whether a stored message has anything to show. */
export function hasSomethingToShow(m: StoredMessage): boolean {
  return m.content.trim() !== "" || m.attachments.length > 0 || m.stickers.length > 0 || m.embeds.length > 0 || m.components.length > 0;
}

/** Converts Components V2 JSON recursively, caching media strictly. */
function componentConverter(pass: MediaPass, attachments: Json[], clean: (s: string) => string) {
  /** The attachment a component's media points at, by id or by URL. */
  const attachmentFor = (media: Json): Json | null => {
    const id = str(media.attachment_id);
    const url = str(media.url);
    return attachments.find((a) => (id !== null && str(a.id) === id) || (url !== null && str(a.url) === url)) ?? null;
  };

  /** One media item: an uploaded file's own URL, else Discord's proxy, else the URL as given. */
  const mediaItem = async (value: unknown, extra: { name?: unknown; size?: unknown } = {}): Promise<MediaOutcome> => {
    const media = obj(value) ?? {};
    const att = attachmentFor(media);
    const url = str(att?.url) ?? str(media.proxy_url) ?? str(media.url);
    const name = str(extra.name) ?? str(att?.filename);
    const declared: Declared = {
      name,
      contentType: normaliseMediaType(str(media.content_type) ?? str(att?.content_type)),
      size: num(extra.size) ?? num(att?.size),
      width: num(media.width) ?? num(att?.width),
      height: num(media.height) ?? num(att?.height),
    };
    return pass.get(url, declared, true);
  };

  type Out = { component: StoredComponent } | { fatal: string };

  const convert = async (value: unknown): Promise<Out> => {
    const c = obj(value);
    const type = num(c?.type) ?? 0;
    if (!c) return { component: { type, unknown: true } };
    const children = async (list: unknown): Promise<StoredComponent[] | string> => {
      const out: StoredComponent[] = [];
      for (const child of arr(list)) {
        const r = await convert(child);
        if ("fatal" in r) return r.fatal;
        out.push(r.component);
      }
      return out;
    };
    switch (type) {
      case 1: {
        const kids = await children(c.components);
        return typeof kids === "string" ? { fatal: kids } : { component: { type: 1, components: kids } };
      }
      case 2:
        return {
          component: { type: 2, style: num(c.style) ?? 2, label: str(c.label), emoji: emojiOf(c.emoji), url: outLink(c.url) },
        };
      case 3:
      case 5:
      case 6:
      case 7:
      case 8:
        return {
          component: {
            type,
            placeholder: str(c.placeholder),
            options:
              type === 3
                ? arr(c.options)
                    .map(obj)
                    .filter((o): o is Json => o !== null)
                    .map((o) => ({ label: str(o.label) ?? "", description: str(o.description), emoji: emojiOf(o.emoji), default: o.default === true }))
                : [],
          },
        };
      case 9: {
        const kids = await children(c.components);
        if (typeof kids === "string") return { fatal: kids };
        let accessory: StoredComponent | null = null;
        if (c.accessory) {
          const acc = await convert(c.accessory);
          if ("fatal" in acc) return acc;
          accessory = acc.component;
        }
        return { component: { type: 9, components: kids, accessory } };
      }
      case 10:
        return { component: { type: 10, content: clean(str(c.content) ?? "") } };
      case 11: {
        const got = await mediaItem(c.media);
        if ("fatal" in got) return got;
        return { component: { type: 11, media: got.item, description: str(c.description), spoiler: c.spoiler === true } };
      }
      case 12: {
        const items: { media: StoredMediaItem; description: string | null; spoiler: boolean }[] = [];
        for (const i of arr(c.items)) {
          const item = obj(i);
          if (!item) continue;
          const got = await mediaItem(item.media);
          if ("fatal" in got) return got;
          items.push({ media: got.item, description: str(item.description), spoiler: item.spoiler === true });
        }
        return { component: { type: 12, items } };
      }
      case 13: {
        const file = obj(c.file) ?? {};
        const att = attachmentFor(file);
        const name = str(c.name) ?? str(att?.filename) ?? nameFromUrl(str(file.url));
        const contentType = normaliseMediaType(str(file.content_type) ?? str(att?.content_type)) ?? typeFromName(name);
        if (!mediaKindOf(contentType)) {
          // Not a kind we keep (an archive, say): a card with its name and size, nothing fetched.
          const size = num(c.size) ?? num(att?.size);
          return { component: { type: 13, spoiler: c.spoiler === true, file: { url: null, contentType, kind: "file", width: null, height: null, name, size, tooLarge: false } } };
        }
        const got = await mediaItem(file, { name, size: c.size });
        if ("fatal" in got) return got;
        return { component: { type: 13, file: got.item, spoiler: c.spoiler === true } };
      }
      case 14:
        return { component: { type: 14, divider: c.divider !== false, spacing: num(c.spacing) === 2 ? 2 : 1 } };
      case 17: {
        const kids = await children(c.components);
        if (typeof kids === "string") return { fatal: kids };
        return { component: { type: 17, accent: nearestTone(c.accent_color), spoiler: c.spoiler === true, components: kids } };
      }
      default:
        return { component: { type, unknown: true } };
    }
  };
  return convert;
}

/** Convert one embed. Its media are third-party, so a failed download leaves a placeholder. */
async function convertEmbed(e: Json, pass: MediaPass, clean: (s: string) => string): Promise<StoredEmbed> {
  const image = async (value: unknown, kind: "image" | "video"): Promise<StoredMediaItem | null> => {
    const m = obj(value);
    if (!m) return null;
    // Discord's media proxy first: it is Discord's host, and the original may be anywhere.
    const url = kind === "video" ? str(m.proxy_url) : (str(m.proxy_url) ?? str(m.url));
    if (!url) return null;
    const got = await pass.get(url, { name: null, contentType: null, size: null, width: num(m.width), height: num(m.height) }, false);
    return "fatal" in got ? null : got.item;
  };
  const icon = async (owner: Json | null, key: "icon_url"): Promise<StoredMediaItem | null> => {
    if (!owner) return null;
    const url = str(owner.proxy_icon_url) ?? str(owner[key]);
    if (!url) return null;
    const got = await pass.get(url, { name: null, contentType: null, size: null, width: null, height: null }, false);
    return "fatal" in got ? null : got.item;
  };

  const author = obj(e.author);
  const footer = obj(e.footer);
  const provider = obj(e.provider);
  const video = obj(e.video);
  const timestamp = str(e.timestamp);
  return {
    type: str(e.type) ?? "rich",
    accent: nearestTone(e.color),
    title: str(e.title) !== null ? clean(str(e.title)!) : null,
    description: str(e.description) !== null ? clean(str(e.description)!) : null,
    url: outLink(e.url),
    timestamp: timestamp && !Number.isNaN(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : null,
    author: str(author?.name) ? { name: clean(str(author!.name)!), url: outLink(author!.url), icon: await icon(author, "icon_url") } : null,
    footer: str(footer?.text) ? { text: clean(str(footer!.text)!), icon: await icon(footer, "icon_url") } : null,
    provider: str(provider?.name) ? { name: str(provider!.name)!, url: outLink(provider!.url) } : null,
    fields: arr(e.fields)
      .map(obj)
      .filter((f): f is Json => f !== null)
      .slice(0, 25)
      .map((f) => ({ name: clean(str(f.name) ?? ""), value: clean(str(f.value) ?? ""), inline: f.inline === true })),
    image: await image(e.image, "image"),
    thumbnail: await image(e.thumbnail, "image"),
    video: video ? { media: await image(video, "video"), url: outLink(e.url) ?? outLink(video.url) } : null,
  };
}
