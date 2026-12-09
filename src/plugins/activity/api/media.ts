/**
 * `GET /api/wrapped-media/:sha256`: the files of the year's most reacted message, from our own
 * cache (`src/core/media-cache.ts`), so the public story page never calls another host.
 *
 * See docs/activity/wrapped-message.md.
 *
 * @packageDocumentation
 */
import type { ApiRoute } from "../../../core/plugin.ts";
import { isMediaId, readMedia, type StoredMedia } from "../../../core/media-cache.ts";

/** Headers every answer for a stored file carries. */
function fileHeaders(file: StoredMedia, id: string): Record<string, string> {
  return {
    "content-type": file.contentType,
    "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=31536000, immutable",
    "content-disposition": file.kind === "file" ? "attachment" : "inline",
    "content-security-policy": "default-src 'none'; sandbox",
    "accept-ranges": "bytes",
    etag: `"${id}"`,
  };
}

/** A 404 that is never cached, so a file stored later is found. */
function notFound(): Response {
  return Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "no-store" } });
}

/**
 * Parse a `Range` header against a file size. Only one `bytes` range is honoured; anything else
 * (several ranges, another unit, bad syntax) is ignored and the whole file is sent.
 *
 * @param header - The request's `Range` value.
 * @param size - The file's size in bytes.
 * @returns The inclusive byte range, `"unsatisfiable"` for a range outside the file, or null to send it all.
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    // A suffix: the last n bytes.
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/**
 * `GET /api/wrapped-media/:sha256` (public; the id is the content's own hash). Serves only files in
 * the store, with the content type from the store's sidecar, `nosniff`, an immutable year-long cache
 * and a sandboxing CSP; images, video and audio inline, a PDF as an attachment. A single `Range`
 * is answered with 206 (video seeking), one outside the file with 416. A matching `If-None-Match`
 * gets 304.
 */
export const mediaRoutes: ApiRoute[] = [
  {
    method: "GET",
    path: "/api/wrapped-media/:sha256",
    access: "public",
    async handle(req, ctx) {
      const id = ctx.params.sha256 ?? "";
      if (!isMediaId(id)) return notFound();
      const file = await readMedia(id);
      if (!file) return notFound();
      const headers = fileHeaders(file, id);
      if (req.headers.get("if-none-match") === headers.etag) return new Response(null, { status: 304, headers });
      const blob = Bun.file(file.path);
      const range = parseRange(req.headers.get("range"), file.size);
      if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${file.size}` } });
      }
      if (range) {
        return new Response(blob.slice(range.start, range.end + 1), {
          status: 206,
          headers: {
            ...headers,
            "content-range": `bytes ${range.start}-${range.end}/${file.size}`,
            "content-length": String(range.end - range.start + 1),
          },
        });
      }
      return new Response(blob, { status: 200, headers: { ...headers, "content-length": String(file.size) } });
    },
  },
];
