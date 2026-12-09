import type { ServerWrapped } from "../../../plugins/activity/types/wrapped.ts";
import { CardFrame, ImageFrame, KeyValue, RankMark, Rule, StillBackdrop, Text, Title, cleanText } from "./haiiro/index.ts";
import { CARD_GEOMETRY, PROFILE_WIDTH, framedCardHeight } from "./profile-card.tsx";
import { emojiName } from "../emoji.ts";

/** Width in px of the server Wrapped card. */
export const WRAPPED_SERVER_CARD_WIDTH = PROFILE_WIDTH;

/** Height of the Jacquard title line, in px. */
const TITLE_HEIGHT = 48;
/** Stat rows that are always there: messages, voices, busiest hour, busiest day or weekday, top channel, best club. */
const BASE_ROWS = 6;
/** Gap between two stat rows, in px. */
const STAT_GAP = 8;
/** Most emoji the panel lists. */
export const EMOJI_PANEL_ROWS = 5;
/** Gap between two emoji rows, in px. */
const EMOJI_GAP = 4;
/** Outer side in px of the top emoji's image, the panel title (a Jacquard 86 title is as tall). */
const EMOJI_TITLE = 86;
/** Gap in px between the title image and its name below it. */
const EMOJI_NAME_GAP = 4;
/** Width in px of one IBM VGA 16px cell, the unit the name's column is measured in. */
const CELL = 8;
/** Gap in px between the title column and the list. */
const EMOJI_PANEL_GAP = 16;
/** Side in px of the small emoji image in each list row: one text line. */
const EMOJI_ROW_IMAGE = 18;

/** One emoji of the panel, as `ServerWrapped.topEmoji` stores it. */
type PanelEmoji = ServerWrapped["topEmoji"][number];

/**
 * Number of rows in the emoji list: the snapshot's emoji, at most {@link EMOJI_PANEL_ROWS}.
 *
 * @param data - The snapshot.
 */
function emojiRows(data: Pick<ServerWrapped, "topEmoji">): number {
  return Math.min(EMOJI_PANEL_ROWS, data.topEmoji.length);
}

/**
 * The name printed under the top emoji's title image, or null when the top emoji has none
 * (a unicode emoji the name data does not know) or there is no emoji.
 *
 * @param data - The snapshot.
 */
function titleName(data: Pick<ServerWrapped, "topEmoji">): string | null {
  const top = data.topEmoji[0];
  return top ? emojiName(top) : null;
}

/**
 * Height in px of the title column: the 86px image, plus the name line under it when it has a name.
 *
 * @param name - The name under the image, or null.
 */
function titleColumnHeight(name: string | null): number {
  return EMOJI_TITLE + (name ? EMOJI_NAME_GAP + CARD_GEOMETRY.line : 0);
}

/**
 * Height in px of the emoji panel: the list, or the title column (image and name line) when
 * that is taller. 0 when there is no emoji (the panel and its rule are left out).
 *
 * @param data - The snapshot.
 * @param titleImage - Whether the top emoji has an image to show as the panel title.
 */
function emojiPanelHeight(data: Pick<ServerWrapped, "topEmoji">, titleImage: boolean): number {
  const rows = emojiRows(data);
  if (rows === 0) return 0;
  const list = rows * CARD_GEOMETRY.line + (rows - 1) * EMOJI_GAP;
  return titleImage ? Math.max(list, titleColumnHeight(titleName(data))) : list;
}

/**
 * Height in px of the server Wrapped card: title, rule, the stat rows (six, plus voice
 * and the busiest-day date when the snapshot has them), the emoji panel when there is
 * an emoji (its title column is the image and, when the top emoji has a name, one text
 * line under it), rule and the closing line, inside the frame.
 *
 * @param data - The snapshot; `voiceHours` null drops the voice row, `busiestDay` adds a
 *   date row, `topEmoji` adds the panel.
 * @param titleImage - Whether the top emoji's image is drawn as the panel title (default false).
 */
export function wrappedServerCardHeight(
  data: Pick<ServerWrapped, "voiceHours" | "busiestDay" | "topEmoji">,
  titleImage = false,
): number {
  const rows = BASE_ROWS + (data.voiceHours === null ? 0 : 1) + (data.busiestDay ? 1 : 0);
  const panel = emojiPanelHeight(data, titleImage);
  const stats = rows * CARD_GEOMETRY.line + (rows - 1) * STAT_GAP;
  // Sections: title, rule, stats, [rule, panel,] rule, closing line.
  const sections = panel > 0 ? 7 : 5;
  const content = TITLE_HEIGHT + 1 + stats + (panel > 0 ? 1 + panel : 0) + 1 + CARD_GEOMETRY.line + (sections - 1) * CARD_GEOMETRY.gap;
  return framedCardHeight(content);
}

/** Props for {@link WrappedServerCard}. */
export interface WrappedServerCardProps {
  /** The server's snapshot. */
  data: ServerWrapped;
  /**
   * Emoji images as PNG data URIs by emoji key (from `emojiImages`). An emoji with no entry
   * is drawn as text. Left out means no images.
   */
  emojiImages?: Record<string, string>;
}

/** A whole number with thousands separators, e.g. `12,480`. */
function num(n: number): string {
  return n.toLocaleString("en-US");
}

/** A name cut to fit one row (IBM VGA is 8px a cell). */
function short(text: string, max = 28): string {
  const clean = cleanText(text);
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Month names for {@link dayText}. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A `YYYY-MM-DD` day and its message count as `7 Mar 2026, 1,204 messages`.
 *
 * @param day - The busiest day of the snapshot.
 */
function dayText(day: { date: string; messages: number }): string {
  const [y, m, d] = day.date.split("-").map(Number);
  const month = MONTHS[(m ?? 0) - 1];
  const when = month && y && d ? `${d} ${month} ${y}` : day.date;
  return `${when}, ${num(day.messages)} message${day.messages === 1 ? "" : "s"}`;
}

/**
 * One list row of the emoji panel: rank, small image slot, name and uses. The name is the
 * emoji's own ({@link emojiName}: a custom emoji's stored name, a unicode emoji's English name),
 * lowercase, in IBM VGA 16px. A unicode emoji with no known name shows no name.
 */
function EmojiRow(props: { rank: number; emoji: PanelEmoji; image: string | undefined }) {
  const { emoji, image } = props;
  const name = emojiName(emoji);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, height: CARD_GEOMETRY.line }}>
      <RankMark rank={props.rank} width={16} />
      <div style={{ display: "flex", width: EMOJI_ROW_IMAGE, height: EMOJI_ROW_IMAGE, flexShrink: 0 }}>
        {image ? <img src={image} width={EMOJI_ROW_IMAGE} height={EMOJI_ROW_IMAGE} style={{ width: EMOJI_ROW_IMAGE, height: EMOJI_ROW_IMAGE }} /> : null}
      </div>
      <div style={{ display: "flex", flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
        {name ? <Text truncate>{name}</Text> : null}
      </div>
      <Text tone="foam">{`${num(emoji.count)} use${emoji.count === 1 ? "" : "s"}`}</Text>
    </div>
  );
}

/**
 * The emoji panel: a title column (the top emoji's 86px image in a hairline frame, its name
 * centred under it in IBM VGA 16px) beside a list of the top five with their small images,
 * names and use counts. Without the top emoji's image there is no title column and the list
 * takes the full width. The column is as wide as its name (at most 22 cells, 176px) so the
 * name is never clipped.
 */
function EmojiPanel(props: { data: ServerWrapped; images: Record<string, string> }) {
  const list = props.data.topEmoji.slice(0, EMOJI_PANEL_ROWS);
  if (list.length === 0) return null;
  const titleImage = props.images[list[0]!.emoji];
  const name = titleName(props.data);
  return (
    <div style={{ display: "flex", gap: EMOJI_PANEL_GAP, alignItems: "center" }}>
      {titleImage ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: EMOJI_NAME_GAP,
            width: Math.max(EMOJI_TITLE, name ? name.length * CELL : 0),
            flexShrink: 0,
          }}
        >
          <ImageFrame src={titleImage} size={EMOJI_TITLE} />
          {name ? (
            <div style={{ display: "flex", justifyContent: "center", height: CARD_GEOMETRY.line }}>
              <Text>{name}</Text>
            </div>
          ) : null}
        </div>
      ) : null}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: EMOJI_GAP,
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 0,
          minWidth: 0,
        }}
      >
        {list.map((emoji, i) => (
          <EmojiRow key={emoji.emoji} rank={i + 1} emoji={emoji} image={props.images[emoji.emoji]} />
        ))}
      </div>
    </div>
  );
}

/**
 * The shareable server Wrapped card in haiiro, labelled `wrapped: ~/server/<year>`:
 * a gold Jacquard title, the stat rows (messages, speakers, voice hours, busiest UTC
 * hour, busiest weekday and, when the snapshot has it, the busiest day with its date,
 * top channel, best club), the emoji panel (top five, the top emoji's image as its
 * title, its name under it) and a rose narrator line. Only the best club is named; the best pair is never
 * drawn, and neither is the president any more.
 *
 * @param props - {@link WrappedServerCardProps}
 */
export function WrappedServerCard(props: WrappedServerCardProps) {
  const { data } = props;
  const images = props.emojiImages ?? {};
  const hour = data.busiestHour === null ? "none" : `${String(data.busiestHour).padStart(2, "0")}:00 utc`;
  const channel = data.topChannels[0];
  const channelName = channel
    ? channel.parentName
      ? short(`${channel.name ?? "a thread"} in #${channel.parentName}`)
      : short(`#${channel.name ?? "a channel"}`)
    : "none";
  const top = data.topEmoji[0];
  const titleImage = top ? top.emoji in images : false;
  return (
    <StillBackdrop
      width={WRAPPED_SERVER_CARD_WIDTH}
      height={wrappedServerCardHeight(data, titleImage)}
      padding={CARD_GEOMETRY.backdropPad}
      seed={3026 + (data.year % 7)}
    >
      <CardFrame label={`wrapped: ~/server/${data.year}`} grow>
        <Title tone="gold" truncate>
          {`the house, ${data.year}`}
        </Title>
        <Rule gap={0} />
        <div style={{ display: "flex", flexDirection: "column", gap: STAT_GAP }}>
          <KeyValue label="messages" value={num(data.messages)} tone="foam" />
          <KeyValue label="voices" value={`${num(data.speakers)} spoke`} tone="foam" />
          {data.voiceHours === null ? null : <KeyValue label="in voice" value={`${data.voiceHours} h`} tone="foam" />}
          <KeyValue label="busiest hour" value={hour} />
          <KeyValue label={data.busiestDay ? "busiest weekday" : "busiest day"} value={data.busiestWeekday ?? "none"} />
          {data.busiestDay ? <KeyValue label="busiest day" value={dayText(data.busiestDay)} tone="gold" /> : null}
          <KeyValue label="top channel" value={channelName} />
          <KeyValue label="best club" value={data.bestClub ? short(data.bestClub.name) : "none"} />
        </div>
        {data.topEmoji.length > 0 ? <Rule gap={0} /> : null}
        <EmojiPanel data={data} images={images} />
        <Rule gap={0} />
        <Text tone="rose">{`that was the year. see you in ${data.year + 1}.`}</Text>
      </CardFrame>
    </StillBackdrop>
  );
}
