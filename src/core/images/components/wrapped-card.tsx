import type { WrappedData } from "../../../plugins/activity/types/wrapped.ts";
import { CardFrame, ImageFrame, KeyValue, Rule, StillBackdrop, Text, Title, cleanText } from "./haiiro/index.ts";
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

/**
 * Height in px of the Wrapped card: title, rule, avatar row, the stat rows (five, or
 * four without a voice figure), rule and the closing line, inside the frame.
 *
 * @param data - The snapshot; `voiceHours` null drops the voice row.
 */
export function wrappedCardHeight(data: Pick<WrappedData, "voiceHours">): number {
  const rows = data.voiceHours === null ? STAT_ROWS - 1 : STAT_ROWS;
  return framedCardHeight(
    TITLE_HEIGHT + 1 + AVATAR + (rows * CARD_GEOMETRY.line + (rows - 1) * STAT_GAP) + 1 + CARD_GEOMETRY.line + 5 * CARD_GEOMETRY.gap,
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
 * The shareable Wrapped card in haiiro, labelled `wrapped: ~/<year>`: a gold Jacquard
 * title, the member's full-colour avatar and name, their level, the stat rows
 * (messages, voice hours when voice is ready (`voiceHours` not null), busiest hour and weekday in UTC, top emoji as its image and count, or as text when it has no image) and a rose
 * narrator line. It shows only the member's own numbers: the soulmate and most-replied-to fields of the
 * snapshot are never drawn, since the card is meant to be shared.
 *
 * @param props - {@link WrappedCardProps}
 */
export function WrappedCard(props: WrappedCardProps) {
  const { data } = props;
  const name = cleanText(props.displayName) || "?";
  const hour = data.busiestHour === null ? "none" : `${String(data.busiestHour).padStart(2, "0")}:00 utc`;
  return (
    <StillBackdrop
      width={WRAPPED_CARD_WIDTH}
      height={wrappedCardHeight(data)}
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
        </div>
        <Rule gap={0} />
        <Text tone="rose">{`that is all of it. see you in ${data.year + 1}.`}</Text>
      </CardFrame>
    </StillBackdrop>
  );
}
