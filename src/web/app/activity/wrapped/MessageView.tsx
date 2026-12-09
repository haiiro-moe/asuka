/**
 * A read-only view of a stored Discord message (text, media, embeds, Components V2). Stub from the
 * contract step; written by the message-of-the-year lane.
 *
 * @packageDocumentation
 */
import type { MostReactedMessage } from "../../../../plugins/activity/types/wrapped.ts";

/**
 * Render the year's most reacted message.
 *
 * @param props - The message and where it came from.
 */
export function MessageView(props: { value: MostReactedMessage }) {
  void props;
  return null;
}
