import type { ApiRoute } from "../../../core/plugin.ts";
import { emojiIdFromFile, getEmojiPng } from "../../../core/emoji-assets.ts";

/** Cache header for an image we hold: the bytes behind an emoji id never change. */
const HIT_CACHE = "public, max-age=31536000, immutable";

/** Cache header for a miss: short, so an emoji that failed once can appear later without a hard reload. */
const MISS_CACHE = "public, max-age=300";

/**
 * `GET /api/emoji/:file` where `file` is `<id>.png` (public): a custom emoji image from our own
 * cache, downloaded from Discord's CDN on first use (see `core/emoji-assets.ts`). 404 for a name that
 * is not `<digits>.png` and for an emoji that cannot be fetched; the page then shows `:name:`.
 */
const getEmoji: ApiRoute = {
  method: "GET",
  path: "/api/emoji/:file",
  access: "public",
  async handle(_req, ctx) {
    const id = emojiIdFromFile(ctx.params.file ?? "");
    if (!id) return new Response(null, { status: 404, headers: { "cache-control": MISS_CACHE } });
    const png = await getEmojiPng(id);
    if (!png) return new Response(null, { status: 404, headers: { "cache-control": MISS_CACHE } });
    return new Response(png, {
      headers: {
        "content-type": "image/png",
        "cache-control": HIT_CACHE,
        "x-content-type-options": "nosniff",
      },
    });
  },
};

/** Routes serving cached custom emoji images. */
export const emojiRoutes: ApiRoute[] = [getEmoji];
