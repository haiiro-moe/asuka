/**
 * A read-only view of a stored Discord message: the year's most reacted message on the server
 * Wrapped, shown in full. Author line with avatar, the text through {@link DiscordMarkdown},
 * attachments (images, GIFs, video, audio, file cards), stickers, embeds and the whole Components V2
 * tree, drawn in haiiro tokens (`message-view.css`): square, a pine hairline frame, no easing, accent
 * bars mapped to the nearest haiiro accent when the message was stored.
 *
 * Self-hosted only: every `src` this view renders is a `/api/wrapped-media/<sha256>` or
 * `/api/emoji/<id>.png` path on our own origin ({@link safeSrc}); anything else is refused and drawn
 * as a placeholder. Links in the message are shown as text out-links (`http(s)` only) and never
 * loaded. Buttons and selects are drawn disabled. A component type this view does not know is a
 * small labelled placeholder, so a new Discord type never breaks the page. The stored JSON may come
 * from an older snapshot, so every field is read defensively.
 *
 * See docs/activity/wrapped-message.md.
 *
 * @module
 */
import "./message-view.css";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { MostReactedMessage, StoredMessage } from "../../../../plugins/activity/types/wrapped.ts";
import type {
  StoredComponent,
  StoredEmbed,
  StoredEmoji,
  StoredMediaItem,
  StoredTone,
} from "../../../../plugins/activity/types/stored-message.ts";
import { DiscordMarkdown } from "../../DiscordMarkdown.tsx";
import { Emoji, ImageFrame, InkButton, InkLink, cx, useReducedMotion, type InkTone } from "../../ui/index.ts";

/** The Components V2 message flag. */
const IS_COMPONENTS_V2 = 1 << 15;

/** A cached file on our origin. */
const MEDIA_SRC = /^\/api\/wrapped-media\/[0-9a-f]{64}$/;
/** A cached custom emoji on our origin. */
const EMOJI_SRC = /^\/api\/emoji\/\d{1,25}\.png$/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A `src` this view may render: our media cache or our emoji cache, nothing else.
 *
 * @param url - A stored URL.
 * @returns The URL when it is one of ours, else null.
 */
export function safeSrc(url: unknown): string | null {
  return typeof url === "string" && (MEDIA_SRC.test(url) || EMOJI_SRC.test(url)) ? url : null;
}

/**
 * A link this view may show as an out-link: absolute `http` or `https`.
 *
 * @param url - A stored link.
 * @returns The URL, or null.
 */
export function safeHref(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * A link's visible text: host and path, without `https://` or `www.`, at most 48 characters.
 *
 * @param url - An `http(s)` URL.
 */
export function linkText(url: string): string {
  let text = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  if (text.length > 48) text = `${text.slice(0, 47)}…`;
  return text;
}

/**
 * A file size in words: `12 bytes`, `340 KB`, `1.2 MB`.
 *
 * @param bytes - The size; null for unknown.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "size unknown";
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A UTC date as `4 Nov 2026`.
 *
 * @param ms - Milliseconds since the epoch.
 */
export function formatDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** The CSS class of an accent bar's tone; a neutral bar without one. */
function barClass(tone: StoredTone | null | undefined): string {
  return cx("mv-bar", tone ? `mv-tone-${tone}` : "mv-tone-none");
}

/** An emoji on a button or option: a custom one from our emoji cache (via `Emoji`), else the text. */
function EmojiMark({ emoji }: { emoji: StoredEmoji | null | undefined }) {
  if (!emoji) return null;
  if (emoji.id) return <Emoji emoji={`custom:${emoji.id}`} name={emoji.name} size={16} />;
  if (emoji.name) return <Emoji emoji={emoji.name} size={16} />;
  return null;
}

/** An `http(s)` link as visible text with the `»` arrow; nothing when the link is not safe. */
function OutLink({ url, children }: { url: string | null | undefined; children?: ReactNode }) {
  const href = safeHref(url);
  if (!href) return children ? <>{children}</> : null;
  return (
    <a className="mv-link" href={href} target="_blank" rel="noopener noreferrer nofollow" data-no-tap="">
      {children ?? `» ${linkText(href)}`}
    </a>
  );
}

/**
 * Something hidden until asked for: the system's dither over the space, `spoiler` on it. The media
 * under it is not even requested until it is revealed.
 */
function SpoilerBox({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  if (shown) return <>{children}</>;
  const reveal = () => setShown(true);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      reveal();
    }
  };
  return (
    <div role="button" tabIndex={0} className="mv-spoiler dith" aria-label="spoiler, press to reveal" onClick={reveal} onKeyDown={onKey} data-no-tap="">
      <span className="mv-spoiler-tag">spoiler</span>
    </div>
  );
}

/** A file as a card: a dither square, the name in iris, the size, and an `open` link when we kept it. */
function FileCard({ name, size, src, note }: { name: string | null; size: number | null; src: string | null; note?: string }) {
  return (
    <div className="mv-file">
      <span className="dith mv-file-mark" aria-hidden="true" />
      <span className="mv-file-text">
        <span className="mv-file-name">{name ?? "a file"}</span>
        <span className="mv-small">{note ?? formatBytes(size)}</span>
      </span>
      {src && (
        <InkLink tone="iris" className="mv-file-open" href={src} download data-no-tap="">
          open
        </InkLink>
      )}
    </div>
  );
}

/** What a media placeholder says. */
function placeholderNote(item: Pick<StoredMediaItem, "tooLarge" | "size">): string {
  return item.tooLarge ? `too large to keep, ${formatBytes(item.size)}` : "not kept";
}

/** How a media item is drawn. */
type MediaVariant = "full" | "thumb" | "tile";

/**
 * One media item: an image, a video player, an audio player, or a file card; a dither placeholder
 * with its name when it was too large or not kept, or when its `src` is not one of ours.
 */
function Media({
  item,
  alt,
  variant = "full",
  gif = false,
}: {
  item: StoredMediaItem | null | undefined;
  alt?: string | null;
  variant?: MediaVariant;
  gif?: boolean;
}) {
  const reduced = useReducedMotion();
  if (!item) return null;
  const src = safeSrc(item.url);
  const label = alt || item.name || "";
  if (!src) {
    if (item.kind === "file" && !item.tooLarge) return <FileCard name={item.name} size={item.size} src={null} />;
    return (
      <div className={cx("mv-ph", `mv-${variant}`)} role="img" aria-label={`${label || "a file"}, ${placeholderNote(item)}`}>
        <span className="dith mv-ph-fill" aria-hidden="true" />
        <span className="mv-ph-text">
          <span className="mv-file-name">{item.name ?? item.kind}</span>
          <span className="mv-small">{placeholderNote(item)}</span>
        </span>
      </div>
    );
  }
  if (item.kind === "image") {
    return (
      <img
        className={cx("mv-img", `mv-${variant}`)}
        src={src}
        alt={label}
        loading="lazy"
        decoding="async"
        width={item.width ?? undefined}
        height={item.height ?? undefined}
      />
    );
  }
  if (item.kind === "video") {
    if (gif && !reduced) {
      return <video className={cx("mv-video", `mv-${variant}`)} src={src} width={item.width ?? undefined} height={item.height ?? undefined} autoPlay loop muted playsInline aria-label={label || "gif"} data-no-tap="" />;
    }
    return (
      <video
        className={cx("mv-video", `mv-${variant}`)}
        src={src}
        width={item.width ?? undefined}
        height={item.height ?? undefined}
        controls
        preload="metadata"
        playsInline
        loop={gif || undefined}
        muted={gif || undefined}
        aria-label={label || "video"}
        data-no-tap=""
      />
    );
  }
  if (item.kind === "audio") {
    return (
      <div className="mv-audio">
        <span className="mv-file-name">{item.name ?? "audio"}</span>
        <audio src={src} controls preload="metadata" aria-label={label || "audio"} data-no-tap="" />
      </div>
    );
  }
  return <FileCard name={item.name} size={item.size} src={src} />;
}

/* ------------------------------------------------------------------------------------------------ */
/* Attachments and stickers                                                                          */

/** A stored attachment as a media item. */
function attachmentItem(a: StoredMessage["attachments"][number]): StoredMediaItem {
  return {
    url: a.url,
    contentType: a.contentType,
    kind: a.kind,
    width: a.width,
    height: a.height,
    name: a.name,
    size: a.size,
    tooLarge: a.tooLarge,
  };
}

/** The message's uploaded files, in order; a `SPOILER_` file is hidden until revealed, as on Discord. */
function Attachments({ list }: { list: StoredMessage["attachments"] }) {
  if (list.length === 0) return null;
  return (
    <div className="mv-attachments">
      {list.map((a, i) => {
        const media = <Media item={attachmentItem(a)} alt={a.description ?? a.name} />;
        return <div key={i}>{a.name?.startsWith("SPOILER_") ? <SpoilerBox>{media}</SpoilerBox> : media}</div>;
      })}
    </div>
  );
}

/** Stickers at Discord's 160px; a Lottie sticker (no image) or one not kept is its name on a dither. */
function Stickers({ list }: { list: StoredMessage["stickers"] }) {
  if (list.length === 0) return null;
  return (
    <div className="mv-stickers">
      {list.map((s, i) => {
        const src = safeSrc(s.url);
        return src ? (
          <img key={i} className="mv-sticker" src={src} alt={`sticker: ${s.name}`} width={160} height={160} loading="lazy" decoding="async" />
        ) : (
          <div key={i} className="mv-sticker mv-ph" role="img" aria-label={`sticker: ${s.name}`}>
            <span className="dith mv-ph-fill" aria-hidden="true" />
            <span className="mv-ph-text">
              <span className="mv-file-name">{s.name}</span>
              <span className="mv-small">sticker</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Embeds                                                                                             */

/** An embed's small icon (author, footer): from our cache, else nothing. */
function EmbedIcon({ item, size }: { item: StoredMediaItem | null | undefined; size: number }) {
  const src = safeSrc(item?.url);
  if (!src) return null;
  return <ImageFrame src={src} alt="" size={size} />;
}

/** True for an embed Discord shows as its media alone: a bare image or GIF link. */
function mediaOnly(e: StoredEmbed): boolean {
  return (e.type === "image" || e.type === "gifv") && !e.title && !e.description && !e.author && (e.fields ?? []).length === 0;
}

/**
 * One embed: the left bar in its mapped accent, provider, author, title (an out-link when it has
 * one), description, fields (inline ones three to a row), thumbnail, image, the video (a GIF plays
 * as a muted loop; any other video shows its cached poster with an out-link), footer and time stamp.
 */
function Embed({ e }: { e: StoredEmbed }) {
  if (mediaOnly(e)) {
    const gif = e.type === "gifv";
    return (
      <div className="mv-embed-media">
        {gif && safeSrc(e.video?.media?.url) ? <Media item={e.video!.media} variant="full" gif /> : <Media item={e.thumbnail ?? e.image} variant="full" />}
      </div>
    );
  }
  const hasVideo = !!e.video;
  const fields = Array.isArray(e.fields) ? e.fields : [];
  return (
    <div className="mv-embed">
      <span className={barClass(e.accent)} aria-hidden="true" />
      <div className="mv-embed-body">
        <div className="mv-embed-top">
          <div className="mv-embed-main">
            {e.provider?.name && (
              <div className="mv-small">
                <OutLink url={e.provider.url}>{e.provider.name}</OutLink>
              </div>
            )}
            {e.author?.name && (
              <div className="mv-embed-author">
                <EmbedIcon item={e.author.icon} size={24} />
                <OutLink url={e.author.url}>
                  <span className="mv-embed-author-name">{e.author.name}</span>
                </OutLink>
              </div>
            )}
            {e.title && (
              <div className="mv-embed-title">
                <OutLink url={e.url}>{e.title}</OutLink>
              </div>
            )}
            {e.description && <DiscordMarkdown content={e.description} />}
            {fields.length > 0 && (
              <div className="mv-fields">
                {fields.map((f, i) => (
                  <div key={i} className={cx("mv-field", !f.inline && "mv-field-wide")}>
                    <div className="mv-field-name">{f.name}</div>
                    <DiscordMarkdown content={f.value} />
                  </div>
                ))}
              </div>
            )}
          </div>
          {e.thumbnail && !hasVideo && (
            <div className="mv-embed-thumb">
              <Media item={e.thumbnail} variant="thumb" />
            </div>
          )}
        </div>
        {e.image && <Media item={e.image} variant="full" />}
        {hasVideo &&
          (e.video!.media && safeSrc(e.video!.media.url) ? (
            <Media item={e.video!.media} variant="full" gif={e.type === "gifv"} />
          ) : (
            <div className="mv-poster">
              <Media item={e.thumbnail} variant="full" />
              <OutLink url={e.video!.url ?? e.url} />
            </div>
          ))}
        {(e.footer?.text || e.timestamp) && (
          <div className="mv-embed-footer mv-small">
            <EmbedIcon item={e.footer?.icon} size={20} />
            <span>{[e.footer?.text, e.timestamp ? formatDate(Date.parse(e.timestamp)) : null].filter(Boolean).join(" · ")}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Components V2                                                                                      */

/** A button's ink by Discord style: primary pine, secondary and link muted, success foam, danger love, premium iris. */
const BUTTON_TONE: Record<number, InkTone> = { 1: "pine", 2: "muted", 3: "foam", 4: "love", 5: "muted", 6: "iris" };

/** What an empty select says, by type. */
const SELECT_PLACEHOLDER: Record<number, string> = {
  3: "make a selection",
  5: "select a member",
  6: "select a role",
  7: "select a member or role",
  8: "select a channel",
};

/** Narrow a stored component by its type number (the stored JSON is trusted only this far). */
function as<T extends StoredComponent["type"]>(c: StoredComponent, _type: T): Extract<StoredComponent, { type: T }> {
  return c as Extract<StoredComponent, { type: T }>;
}

/** A list of components, in order. */
function Components({ list }: { list: unknown }) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return (
    <>
      {list.map((c, i) => (
        <Component key={i} c={c as StoredComponent} />
      ))}
    </>
  );
}

/**
 * One Components V2 component, by its API type number: action row (1), button (2, disabled),
 * selects (3, 5-8, disabled), section (9), text display (10), thumbnail (11), media gallery (12),
 * file (13), separator (14), container (17). Anything else is a labelled placeholder.
 */
export function Component({ c }: { c: StoredComponent }) {
  if (!c || typeof c !== "object") return null;
  switch (c.type) {
    case 1:
      return (
        <div className="mv-row">
          <Components list={as(c, 1).components} />
        </div>
      );
    case 2: {
      const b = as(c, 2);
      return (
        <InkButton tone={BUTTON_TONE[b.style] ?? "muted"} disabled title={safeHref(b.url) ?? undefined} className="mv-button">
          <EmojiMark emoji={b.emoji} />
          {b.label && <span>{b.label}</span>}
        </InkButton>
      );
    }
    case 3:
    case 5:
    case 6:
    case 7:
    case 8: {
      const s = c as Extract<StoredComponent, { placeholder: string | null }>;
      const chosen = Array.isArray(s.options) ? s.options.filter((o) => o.default) : [];
      return (
        <button type="button" className="pick mv-pick" disabled aria-label={s.placeholder ?? SELECT_PLACEHOLDER[c.type] ?? "select"}>
          <b aria-hidden="true">‹</b>
          {chosen.length > 0 ? (
            <span className="mv-pick-text">
              {chosen.map((o, i) => (
                <span key={i}>
                  {i > 0 && ", "}
                  <EmojiMark emoji={o.emoji} />
                  {o.label}
                </span>
              ))}
            </span>
          ) : (
            <span className="mv-pick-text mv-subtle">{`${s.placeholder ?? SELECT_PLACEHOLDER[c.type] ?? "select"}…`}</span>
          )}
          <b aria-hidden="true">›</b>
        </button>
      );
    }
    case 9: {
      const s = as(c, 9);
      return (
        <div className="mv-section">
          <div className="mv-section-text">
            <Components list={s.components} />
          </div>
          {s.accessory && (
            <div className="mv-accessory">
              <Component c={s.accessory} />
            </div>
          )}
        </div>
      );
    }
    case 10: {
      const t = as(c, 10);
      return typeof t.content === "string" && t.content.trim() ? <DiscordMarkdown content={t.content} /> : null;
    }
    case 11: {
      const t = as(c, 11);
      const media = <Media item={t.media} alt={t.description} variant="thumb" />;
      return t.spoiler ? <SpoilerBox>{media}</SpoilerBox> : media;
    }
    case 12: {
      const g = as(c, 12);
      const items = Array.isArray(g.items) ? g.items.slice(0, 10) : [];
      return (
        <div className={cx("mv-gallery", `mv-gallery-${Math.min(items.length, 3)}`)}>
          {items.map((item, i) => {
            const media = <Media item={item.media} alt={item.description} variant={items.length > 1 ? "tile" : "full"} />;
            return <div key={i}>{item.spoiler ? <SpoilerBox>{media}</SpoilerBox> : media}</div>;
          })}
        </div>
      );
    }
    case 13: {
      const f = as(c, 13);
      const file = f.file;
      const card = file?.tooLarge ? (
        <FileCard name={file.name} size={file.size} src={null} note={placeholderNote(file)} />
      ) : (
        <FileCard name={file?.name ?? null} size={file?.size ?? null} src={safeSrc(file?.url)} />
      );
      return f.spoiler ? <SpoilerBox>{card}</SpoilerBox> : card;
    }
    case 14: {
      const s = as(c, 14);
      const big = s.spacing === 2;
      return s.divider ? <hr className={cx("mv-sep", big && "mv-sep-big")} /> : <div className={cx("mv-gap", big && "mv-gap-big")} aria-hidden="true" />;
    }
    case 17: {
      const box = as(c, 17);
      const body = (
        <div className="mv-box">
          <span className={barClass(box.accent)} aria-hidden="true" />
          <div className="mv-box-body">
            <Components list={box.components} />
          </div>
        </div>
      );
      return box.spoiler ? <SpoilerBox>{body}</SpoilerBox> : body;
    }
    default:
      return <div className="mv-unknown mv-small">{`a part this page cannot draw (component type ${String(c.type)})`}</div>;
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* The message                                                                                        */

/** Props of {@link MessageView}. */
export interface MessageViewProps {
  /** The stored message and where it came from. */
  value: MostReactedMessage;
}

/**
 * Render the year's most reacted message in full: the author line (avatar, name, `#channel`, date),
 * then the text, attachments, stickers, embeds and components in Discord's order (a Components V2
 * message is its component tree only), then the reaction count.
 *
 * @param props - See {@link MessageViewProps}.
 */
export function MessageView({ value }: MessageViewProps) {
  const m = value?.message;
  if (!m) return null;
  const v2 = ((m.flags ?? 0) & IS_COMPONENTS_V2) !== 0;
  const content = typeof m.content === "string" ? m.content : "";
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  const stickers = Array.isArray(m.stickers) ? m.stickers : [];
  const embeds = (Array.isArray(m.embeds) ? m.embeds : []) as StoredEmbed[];
  const when = value.at ? formatDate(value.at * 1000) : "";
  const reactions = value.reactions ?? 0;
  return (
    <article className="mv" aria-label={`a message by ${value.authorName ?? "someone"}`}>
      <header className="mv-head">
        <ImageFrame src={safeSrc(value.authorAvatar)} alt="" size={40} />
        <div className="mv-who">
          <span className="mv-name">{value.authorName ?? "someone"}</span>
          <span className="mv-small">{[`#${value.channelName ?? "unknown"}`, when].filter(Boolean).join(" · ")}</span>
        </div>
      </header>
      <div className="mv-body">
        {content.trim() !== "" && <DiscordMarkdown content={content} />}
        {v2 ? (
          <Components list={m.components} />
        ) : (
          <>
            <Attachments list={attachments} />
            <Stickers list={stickers} />
            {embeds.map((e, i) => (e && typeof e === "object" ? <Embed key={i} e={e} /> : null))}
            <Components list={m.components} />
          </>
        )}
      </div>
      <footer className="mv-foot mv-small">
        <span className="mv-star" aria-hidden="true">
          ★
        </span>{" "}
        {`${reactions} ${reactions === 1 ? "member reacted" : "members reacted"}`}
      </footer>
    </article>
  );
}
