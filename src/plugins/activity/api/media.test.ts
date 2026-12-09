// GET /api/wrapped-media/:sha256: id validation, headers, Range and conditional requests. The store
// is filled through the cache with a stubbed fetch; nothing reaches the network.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiContext } from "../../../core/plugin.ts";
import { cacheMedia, configureMediaCache, resetMediaCache } from "../../../core/media-cache.ts";
import { mediaRoutes, parseRange } from "./media.ts";

const route = mediaRoutes[0]!;
const bytes = new TextEncoder().encode("0123456789abcdef");
let dir: string;
let imageId: string;
let pdfId: string;

/** Call the route as the server would. */
function get(id: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request(`http://localhost/api/wrapped-media/${id}`, { headers });
  return Promise.resolve(route.handle(req, { params: { sha256: id } } as unknown as ApiContext));
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "media-route-test-"));
  configureMediaCache({
    dir,
    lookup: async () => ["93.184.216.34"],
    fetch: async (url) =>
      url.endsWith(".pdf")
        ? new Response("%PDF-1.4 tiny", { headers: { "content-type": "application/pdf" } })
        : new Response(bytes, { headers: { "content-type": "video/mp4" } }),
  });
  const v = await cacheMedia("https://cdn.discordapp.com/v.mp4");
  const p = await cacheMedia("https://cdn.discordapp.com/f.pdf");
  if (!v.ok || !p.ok) throw new Error("fixture not cached");
  imageId = v.id;
  pdfId = p.id;
});
afterAll(() => {
  resetMediaCache();
  rmSync(dir, { recursive: true, force: true });
});

describe("route", () => {
  test("is public and matches the path", () => {
    expect(route.access).toBe("public");
    expect(route.method).toBe("GET");
    expect(route.path).toBe("/api/wrapped-media/:sha256");
  });

  test("only 64 lowercase hex characters are ids", async () => {
    for (const id of ["abc", imageId.toUpperCase(), imageId.slice(1), `${imageId}0`, "..%2F..%2Fetc%2Fpasswd", "g".repeat(64)]) {
      const res = await get(id);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("a valid id that is not in the store is 404", async () => {
    expect((await get("0".repeat(64))).status).toBe(404);
  });

  test("a stored file is served with its type and the safety headers", async () => {
    const res = await get(imageId);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("etag")).toBe(`"${imageId}"`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  test("a PDF is an attachment", async () => {
    const res = await get(pdfId);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  test("a sidecar whose type is off the allow-list is not served", async () => {
    const id = "b".repeat(64);
    writeFileSync(join(dir, id), "<script>alert(1)</script>");
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ contentType: "text/html" }));
    expect((await get(id)).status).toBe(404);
  });

  test("a single range is 206 with the slice", async () => {
    const res = await get(imageId, { range: "bytes=2-5" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 2-5/${bytes.length}`);
    expect(res.headers.get("content-length")).toBe("4");
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await res.text()).toBe("2345");
  });

  test("open-ended and suffix ranges", async () => {
    const tail = await get(imageId, { range: "bytes=12-" });
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe("cdef");
    const suffix = await get(imageId, { range: "bytes=-3" });
    expect(suffix.headers.get("content-range")).toBe(`bytes 13-15/${bytes.length}`);
    expect(await suffix.text()).toBe("def");
  });

  test("a range past the end is 416", async () => {
    const res = await get(imageId, { range: "bytes=100-200" });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe(`bytes */${bytes.length}`);
  });

  test("several ranges or a bad header send the whole file", async () => {
    for (const range of ["bytes=0-1,4-5", "items=0-1", "bytes=a-b"]) {
      const res = await get(imageId, { range });
      expect(res.status).toBe(200);
      expect((await res.arrayBuffer()).byteLength).toBe(bytes.length);
    }
  });

  test("a matching If-None-Match is 304", async () => {
    const res = await get(imageId, { "if-none-match": `"${imageId}"` });
    expect(res.status).toBe(304);
  });
});

describe("parseRange", () => {
  test("cases", () => {
    expect(parseRange(null, 10)).toBeNull();
    expect(parseRange("bytes=0-0", 10)).toEqual({ start: 0, end: 0 });
    expect(parseRange("bytes=5-100", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=-20", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=6-5", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=-", 10)).toBeNull();
  });
});
