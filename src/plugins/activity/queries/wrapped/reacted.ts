/**
 * The year's messages ranked by reactions. Stub from the contract step; written by the titles lane.
 *
 * @packageDocumentation
 */

/** A message and how many distinct members reacted to it (the author excluded). */
export interface ReactedCandidate {
  /** The message id. */
  messageId: string;
  /** The channel the message is in. */
  channelId: string;
  /** The message's author. */
  authorId: string;
  /** Distinct reactors other than the author. */
  reactions: number;
}

/**
 * The most reacted messages of a year, most first, ties by message id.
 *
 * @param year - The UTC calendar year.
 * @param limit - How many to return.
 */
export function rankReactedMessages(year: number, limit: number): ReactedCandidate[] {
  void year;
  void limit;
  return [];
}
