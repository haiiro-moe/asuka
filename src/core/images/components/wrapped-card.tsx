import type { WrappedData } from "../../../plugins/activity/types/wrapped.ts";
import { CardFrame, ImageFrame, KeyValue, Rule, StillBackdrop, Text, Title, border, cleanText, color, font, fontSize, lineHeight } from "./haiiro/index.ts";
import { cellWidth } from "./anilist-media-card.tsx";
import { CARD_GEOMETRY, PROFILE_WIDTH, framedCardHeight } from "./profile-card.tsx";
import { emojiLabel } from "../emoji.ts";

/** Width in px of the Wrapped card. */
export const WRAPPED_CARD_WIDTH = PROFILE_WIDTH;

/** Height of the Jacquard title line, in px. */
const TITLE_HEIGHT = 48;
/** Side of the avatar, in px. */
const AVATAR = 128;
/** Stat rows on the card when voice is shown; one fewer without it. */
const STAT_ROWS = 5;
/** Gap between two stat rows, in px. */
const STAT_GAP = 8;

/** Most titles drawn as tags; the rest are folded into one `+n more` tag. */
export const TAGS_MAX = 8;
/** Longest tag label in 8px cells (the star and its space come on top); longer labels end in an ellipsis. */
export const TAG_LABEL_MAX = 28;
/** Space in px between two tags, across and down. */
const TAG_GAP = 8;
/** Horizontal padding in px inside a tag, each side (as the haiiro `Tag`). */
const TAG_PAD = 7;
/** Height in px of one tag: a 16px text line (18) plus the 1px hairline top and bottom. */
const TAG_HEIGHT = CARD_GEOMETRY.line + 2 * border.hairline;
/** Longest best-friend name in 8px cells before the ellipsis; the row's label and gap leave room for far more. */
export const FRIEND_NAME_MAX = 40;

/**
 * Cuts `text` to `max` 8px cells, ending in a one-cell ellipsis when it was longer. A wide
 * glyph counts as two cells, so the result never outgrows its column.
 *
 * @param text - Already cleaned text.
 * @param max - Most cells to keep, ellipsis included.
 */
function clipCells(text: string, max: number): string {
  if (cellWidth(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = cellWidth(ch);
    if (used + w > max - 1) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

/**
 * The best friend's name as the card prints it: cleaned like the member's own name
 * (emoji and joiners removed, whitespace collapsed) and cut to {@link FRIEND_NAME_MAX} cells
 * with an ellipsis. Null when there is no name, or nothing is left after cleaning, in which
 * case the row is left out: an id is never printed.
 *
 * @param name - The most-replied-to member's display name, or null when none or unknown.
 */
export function bestFriendLabel(name: string | null | undefined): string | null {
  const clean = name ? cleanText(name) : "";
  return clean ? clipCells(clean, FRIEND_NAME_MAX) : null;
}

/**
 * The text of every title tag, in the snapshot's order: `★ label` (lowercase, cleaned, cut to
 * {@link TAG_LABEL_MAX} cells) for the first {@link TAGS_MAX} titles, then one `+n more` tag
 * when there are more. A title whose label is empty after cleaning is skipped. Empty when
 * the member has no titles, so the card draws no tag section.
 *
 * @param titles - The member's titles.
 */
export function wrappedTagLabels(titles: ReadonlyArray<{ label: string }> | undefined): string[] {
  const labels = (titles ?? []).map((t) => cleanText(t.label).toLowerCase()).filter((l) => l !== "");
  const shown = labels.slice(0, TAGS_MAX).map((l) => `★ ${clipCells(l, TAG_LABEL_MAX)}`);
  if (labels.length > TAGS_MAX) shown.push(`+${labels.length - TAGS_MAX} more`);
  return shown;
}

/**
 * Width in px of one tag: its text in 8px IBM VGA cells, the padding both sides and the
 * hairline both sides.
 *
 * @param text - The tag text from {@link wrappedTagLabels}.
 */
export function wrappedTagWidth(text: string): number {
  return cellWidth(text) * 8 + 2 * TAG_PAD + 2 * border.hairline;
}

/**
 * Wraps tags into rows of the card's content width with an 8px gap, first come first placed:
 * a tag goes on the current row while it fits, else it starts the next. IBM VGA is
 * monospace, so this arithmetic is exact, and the card draws exactly these rows.
 *
 * @param titles - The member's titles.
 * @returns The rows of tag texts; no rows for no titles.
 */
export function wrappedTagRows(titles: ReadonlyArray<{ label: string }> | undefined): string[][] {
  const rows: string[][] = [];
  let used = 0;
  for (const text of wrappedTagLabels(titles)) {
    const w = wrappedTagWidth(text);
    if (rows.length > 0 && used + TAG_GAP + w <= CARD_GEOMETRY.contentWidth) {
      rows[rows.length - 1]!.push(text);
      used += TAG_GAP + w;
    } else {
      rows.push([text]);
      used = w;
    }
  }
  return rows;
}

/**
 * Height in px of the tag block for `rows` rows: a {@link TAG_HEIGHT} per row and 8px between
 * rows; 0 for none (the block is then not drawn, so it adds no section gap either).
 */
function tagBlockHeight(rows: number): number {
  return rows === 0 ? 0 : rows * TAG_HEIGHT + (rows - 1) * TAG_GAP;
}

/**
 * Height in px of the Wrapped card: title, rule, avatar row, the stat rows (five, or
 * four without a voice figure, one more with the `best friend` row), rule, the title tags
 * (their rows from {@link wrappedTagRows}, plus one section gap; nothing for no titles) and
 * the closing line, inside the frame.
 *
 * @param data - The snapshot; `voiceHours` null drops the voice row, `titles` sizes the tags.
 * @param bestFriendName - The name passed to the card; the row exists when {@link bestFriendLabel} gives one.
 */
export function wrappedCardHeight(
  data: Pick<WrappedData, "voiceHours"> & Partial<Pick<WrappedData, "titles">>,
  bestFriendName?: string | null,
): number {
  const rows = (data.voiceHours === null ? STAT_ROWS - 1 : STAT_ROWS) + (bestFriendLabel(bestFriendName) === null ? 0 : 1);
  const tags = tagBlockHeight(wrappedTagRows(data.titles).length);
  const sections = 6 + (tags > 0 ? 1 : 0);
  return framedCardHeight(
    TITLE_HEIGHT +
      1 +
      AVATAR +
      (rows * CARD_GEOMETRY.line + (rows - 1) * STAT_GAP) +
      1 +
      tags +
      CARD_GEOMETRY.line +
      (sections - 1) * CARD_GEOMETRY.gap,
  );
}

/** Props for {@link WrappedCard}. */
export interface WrappedCardProps {
  /** The member's snapshot. */
  data: WrappedData;
  /** The member's display name. */
  displayName: string;
  /** Avatar as a PNG/JPEG data URI, or null for the placeholder. */
  avatarDataUri: string | null;
  /**
   * The top emoji's image as a PNG data URI (a custom emoji, from `emojiImages`), or
   * null/left out when it has none: the row then falls back to text.
   */
  topEmojiDataUri?: string | null;
  /**
   * Display name of the member they replied to most (`WrappedData.mostRepliedToId`; not the
   * soulmate): shown as the `best friend` row after cleaning. Null, left out, or empty after
   * cleaning leaves the row out.
   */
  bestFriendName?: string | null;
}

/** Side in px of the emoji image in the stat row: one text line. */
const EMOJI_SIZE = 18;

/** A whole number with thousands separators, e.g. `12,480`. */
function num(n: number): string {
  return n.toLocaleString("en-US");
}

/** The use count of the top emoji, e.g. `312 uses`. */
function usesText(count: number): string {
  return `${num(count)} use${count === 1 ? "" : "s"}`;
}

/**
 * The top emoji as text, for when it has no image (satori has no emoji font): a custom
 * emoji by its `:name:` and count, a unicode emoji by its count only.
 */
function topEmojiText(data: WrappedData): string {
  const top = data.topEmoji[0];
  if (!top) return "none";
  const uses = usesText(top.count);
  return top.emoji.startsWith("custom:") ? `${emojiLabel(top)} ${uses}` : uses;
}

/**
 * The value of the `top emoji` row: the emoji image next to its use count when there is
 * an image, else {@link topEmojiText}.
 */
function topEmojiValue(data: WrappedData, dataUri: string | null | undefined) {
  const top = data.topEmoji[0];
  if (!top || !dataUri) return topEmojiText(data);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <img src={dataUri} width={EMOJI_SIZE} height={EMOJI_SIZE} style={{ width: EMOJI_SIZE, height: EMOJI_SIZE }} />
      <Text>{usesText(top.count)}</Text>
    </div>
  );
}

/**
 * One title tag: a square box with a 1px pine hairline, 7px padding and the text in IBM VGA 16px
 * (gold, or subtle for the `+n more` tag). Square on purpose: haiiro has no rounded corners.
 */
function TitleTag({ children, more }: { children: string; more: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        paddingLeft: TAG_PAD,
        paddingRight: TAG_PAD,
        border: `${border.hairline}px solid ${color.pine}`,
        fontFamily: font.mono,
        fontSize: fontSize.body,
        lineHeight,
        color: more ? color.subtle : color.gold,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </div>
  );
}

/**
 * The shareable Wrapped card in haiiro, labelled `wrapped: ~/<year>`: a gold Jacquard
 * title, the member's full-colour avatar and name, their level, the stat rows
 * (messages, voice hours when voice is ready (`voiceHours` not null), busiest hour and weekday in UTC, top emoji as its image and count, or as text when it has no image) and a rose
 * narrator line. Two things are drawn on top of the numbers. A `best friend` row names the member they
 * replied to most (display name only, no avatar; the owner approved this one name on the shared card).
 * Their titles sit as square tags above the closing line, in a wrapping row (see {@link wrappedTagRows});
 * nothing is drawn for no titles. The soulmate is never drawn.
 *
 * @param props - {@link WrappedCardProps}
 */
export function WrappedCard(props: WrappedCardProps) {
  const { data } = props;
  const name = cleanText(props.displayName) || "?";
  const friend = bestFriendLabel(props.bestFriendName);
  const tagRows = wrappedTagRows(data.titles);
  const hour = data.busiestHour === null ? "none" : `${String(data.busiestHour).padStart(2, "0")}:00 utc`;
  return (
    <StillBackdrop
      width={WRAPPED_CARD_WIDTH}
      height={wrappedCardHeight(data, props.bestFriendName)}
      padding={CARD_GEOMETRY.backdropPad}
      seed={2026 + (data.year % 7)}
    >
      <CardFrame label={`wrapped: ~/${data.year}`} grow>
        <Title tone="gold" truncate>
          {`wrapped ${data.year}`}
        </Title>
        <Rule gap={0} />
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <ImageFrame src={props.avatarDataUri} size={AVATAR} initial={name} />
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              minWidth: 0,
            }}
          >
            <Text size="large" tone="pine" truncate>
              {name}
            </Text>
            <Text tone="rose">{`your ${data.year}, in numbers`}</Text>
            <KeyValue label="level" value={String(data.xpLevel)} tone="gold" />
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: STAT_GAP }}>
          <KeyValue label="messages" value={num(data.messages)} tone="foam" />
          {data.voiceHours === null ? null : <KeyValue label="in voice" value={`${data.voiceHours} h`} tone="foam" />}
          <KeyValue label="your hour" value={hour} />
          <KeyValue label="busiest day" value={data.busiestDay ?? "none"} />
          <KeyValue label="top emoji" value={topEmojiValue(data, props.topEmojiDataUri)} />
          {friend === null ? null : <KeyValue label="best friend" value={friend} />}
        </div>
        <Rule gap={0} />
        {tagRows.length === 0 ? null : (
          <div style={{ display: "flex", flexDirection: "column", gap: TAG_GAP }}>
            {tagRows.map((row, i) => (
              <div key={i} style={{ display: "flex", gap: TAG_GAP }}>
                {row.map((text, j) => (
                  <TitleTag key={j} more={text.startsWith("+")}>
                    {text}
                  </TitleTag>
                ))}
              </div>
            ))}
          </div>
        )}
        <Text tone="rose">{`that is all of it. see you in ${data.year + 1}.`}</Text>
      </CardFrame>
    </StillBackdrop>
  );
}
