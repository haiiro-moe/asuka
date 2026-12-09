/**
 * A hash-addressed cache of remote media, so a page never calls another host.
 *
 * Stub from the contract step: the real cache is written by the message-of-the-year lane.
 *
 * @packageDocumentation
 */

/**
 * Download a file once into our own cache.
 *
 * @param url - The remote file.
 * @returns Its public path (`/api/wrapped-media/<sha256>`), or null when it could not be cached.
 */
export async function cacheMedia(url: string): Promise<string | null> {
  void url;
  return null;
}
