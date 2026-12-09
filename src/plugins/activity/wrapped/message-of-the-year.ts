/**
 * Fetches and stores the year's most reacted message. Stub from the contract step; written by the
 * message-of-the-year lane.
 *
 * @packageDocumentation
 */
import type { MostReactedMessage } from "../types/wrapped.ts";

/**
 * The first of the year's most reacted messages that can be shown, fetched from Discord with its media cached.
 *
 * @param year - The UTC calendar year.
 * @returns The message for the server snapshot, or null when none can be shown.
 */
export async function fetchMostReactedMessage(year: number): Promise<MostReactedMessage | null> {
  void year;
  return null;
}
