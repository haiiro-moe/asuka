// The media cache: SSRF guard, caps, type allow-list, redirects, dedupe, write-once. No network:
// `fetch` and the resolver are stubbed per test.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cacheMedia,
  checkMediaUrl,
  configureMediaCache,
  isPublicAddress,
  mediaKindOf,
  normaliseMediaType,
  readMedia,
  resetMediaCache,
  type MediaCacheConfig,
} from "./media-cache.ts";

/** Public test addresses for the stub resolver. */
const PUBLIC = "93.184.216.34";

let dir: string;
let calls: string[];

/** A stub resolver: `*.private.test` resolves to a private address, `nowhere.test` fails, the rest are public. */
async function lookup(host: string): Promise<string[]> {
  if (host === "nowhere.test") throw new Error("ENOTFOUND");
  if (host.endsWith("private.test")) return [PUBLIC, "10.0.0.7"];
  if (host === "v6local.test") return ["fd00::1"];
  return [PUBLIC];
}

/** Configure the cache with a stub fetch answering from a route table. */
function setup(routes: Record<string, () => Response | Promise<Response>>, extra: Partial<MediaCacheConfig> = {}) {
  configureMediaCache({
    dir,
    lookup,
    fetch: async (url) => {
      calls.push(url);
      const route = routes[url];
      if (!route) return new Response("missing", { status: 404 });
      return route();
    },
    ...extra,
  });
}

const png = (bytes = 64) => new Uint8Array(bytes).map((_, i) => (i * 7) % 256);
const sha = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "media-cache-test-"));
  calls = [];
});
afterEach(() => {
  resetMediaCache();
  rmSync(dir, { recursive: true, force: true });
});

describe("isPublicAddress", () => {
  test("public addresses pass", () => {
    for (const a of [PUBLIC, "8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "[2a00:1450::1]"]) {
      expect(isPublicAddress(a)).toBe(true);
    }
  });
  test("private, loopback, link-local, unique-local and reserved addresses are refused", () => {
    for (const a of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
      "::",
      "::1",
      "fe80::1",
      "fe80::1%eth0",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::127.0.0.1",
      "64:ff9b::a00:1",
      "2002:c0a8:0101::1",
      "2001:db8::1",
      "ff02::1",
      "not an ip",
      "1.2.3",
      "1:2:3",
    ]) {
      expect(isPublicAddress(a)).toBe(false);
    }
  });
  test("172.32.x is outside 172.16/12", () => {
    expect(isPublicAddress("172.32.0.1")).toBe(true);
  });
});

describe("checkMediaUrl", () => {
  test("https on the default port with a public host passes", async () => {
    expect((await checkMediaUrl("https://cdn.discordapp.com/a.png", lookup)).ok).toBe(true);
    expect((await checkMediaUrl("https://cdn.discordapp.com:443/a.png", lookup)).ok).toBe(true);
  });
  test("other schemes, ports, credentials and localhost are refused", async () => {
    for (const url of [
      "http://cdn.discordapp.com/a.png",
      "ftp://cdn.discordapp.com/a.png",
      "file:///etc/passwd",
      "https://cdn.discordapp.com:8443/a.png",
      "https://user:pass@cdn.discordapp.com/a.png",
      "https://localhost/a.png",
      "https://foo.localhost/a.png",
      "https://127.0.0.1/a.png",
      "https://[::1]/a.png",
      "https://169.254.169.254/latest/meta-data",
      "not a url",
    ]) {
      const r = await checkMediaUrl(url, lookup);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("blocked");
    }
  });
  test("a host name that resolves to a private address is refused, even with a public one beside it", async () => {
    const r = await checkMediaUrl("https://img.private.test/a.png", lookup);
    expect(r).toMatchObject({ ok: false, reason: "blocked" });
    expect(await checkMediaUrl("https://v6local.test/a.png", lookup)).toMatchObject({ ok: false, reason: "blocked" });
  });
  test("a host that does not resolve fails", async () => {
    expect(await checkMediaUrl("https://nowhere.test/a.png", lookup)).toMatchObject({ ok: false, reason: "failed" });
  });
});

describe("media types", () => {
  test("normalise and allow-list", () => {
    expect(normaliseMediaType("Image/PNG; charset=binary")).toBe("image/png");
    expect(normaliseMediaType("garbage")).toBeNull();
    expect(mediaKindOf("image/gif")).toBe("image");
    expect(mediaKindOf("video/mp4")).toBe("video");
    expect(mediaKindOf("audio/ogg")).toBe("audio");
    expect(mediaKindOf("application/pdf")).toBe("file");
    expect(mediaKindOf("image/svg+xml")).toBeNull();
    expect(mediaKindOf("text/html")).toBeNull();
    expect(mediaKindOf("application/zip")).toBeNull();
    expect(mediaKindOf(null)).toBeNull();
  });
});

describe("cacheMedia", () => {
  test("stores the bytes under their SHA-256 with a sidecar, and reads them back", async () => {
    const data = png();
    setup({ "https://cdn.discordapp.com/a.png": () => new Response(data, { headers: { "content-type": "image/png" } }) });
    const r = await cacheMedia("https://cdn.discordapp.com/a.png");
    expect(r).toMatchObject({ ok: true, id: sha(data), url: `/api/wrapped-media/${sha(data)}`, contentType: "image/png", kind: "image", size: 64 });
    expect(new Uint8Array(readFileSync(join(dir, sha(data))))).toEqual(data);
    expect(JSON.parse(readFileSync(join(dir, `${sha(data)}.json`), "utf8"))).toMatchObject({ contentType: "image/png", kind: "image" });
    expect(await readMedia(sha(data))).toMatchObject({ contentType: "image/png", kind: "image", size: 64 });
    expect(readdirSync(dir).filter((f) => f.startsWith(".tmp"))).toEqual([]);
  });

  test("a type off the allow-list is not stored", async () => {
    setup({
      "https://cdn.discordapp.com/a.html": () => new Response("<script>", { headers: { "content-type": "text/html" } }),
      "https://cdn.discordapp.com/a.svg": () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      "https://cdn.discordapp.com/none": () => new Response(png()),
    });
    for (const url of ["https://cdn.discordapp.com/a.html", "https://cdn.discordapp.com/a.svg"]) {
      expect(await cacheMedia(url)).toMatchObject({ ok: false, reason: "type" });
    }
    // Without a content type at all the file is not kept either.
    const none = await cacheMedia("https://cdn.discordapp.com/none");
    expect(none.ok).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a PDF is kept as a file", async () => {
    setup({ "https://cdn.discordapp.com/a.pdf": () => new Response("%PDF-1.4", { headers: { "content-type": "application/pdf" } }) });
    expect(await cacheMedia("https://cdn.discordapp.com/a.pdf")).toMatchObject({ ok: true, kind: "file" });
  });

  test("a declared size over the cap is refused before the body is read", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(png(1024));
      },
    });
    setup(
      { "https://cdn.discordapp.com/big.png": () => new Response(body, { headers: { "content-type": "image/png", "content-length": "5000" } }) },
      { caps: { image: 2000, video: 4000, audio: 2000, file: 2000 } },
    );
    expect(await cacheMedia("https://cdn.discordapp.com/big.png")).toMatchObject({ ok: false, reason: "too-large" });
    expect(pulled).toBeLessThanOrEqual(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a body that passes the cap while streaming is aborted and nothing is left behind", async () => {
    let sent = 0;
    const body = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          sent += 1024;
          c.enqueue(png(1024));
          if (sent > 100_000) c.close();
        },
      });
    setup({ "https://cdn.discordapp.com/v.mp4": () => new Response(body(), { headers: { "content-type": "video/mp4" } }) }, { caps: { image: 10, video: 4096, audio: 10, file: 10 } });
    expect(await cacheMedia("https://cdn.discordapp.com/v.mp4")).toMatchObject({ ok: false, reason: "too-large" });
    expect(sent).toBeLessThan(100_000);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a caller's lower cap (what is left of a message's budget) applies", async () => {
    setup({ "https://cdn.discordapp.com/a.png": () => new Response(png(500), { headers: { "content-type": "image/png" } }) });
    expect(await cacheMedia("https://cdn.discordapp.com/a.png", { maxBytes: 100 })).toMatchObject({ ok: false, reason: "too-large" });
  });

  test("redirects are followed, relative ones too, and each hop is checked", async () => {
    setup({
      "https://a.example/x": () => new Response(null, { status: 302, headers: { location: "/y" } }),
      "https://a.example/y": () => new Response(null, { status: 301, headers: { location: "https://b.example/z.png" } }),
      "https://b.example/z.png": () => new Response(png(), { headers: { "content-type": "image/png" } }),
    });
    expect(await cacheMedia("https://a.example/x")).toMatchObject({ ok: true });
    expect(calls).toEqual(["https://a.example/x", "https://a.example/y", "https://b.example/z.png"]);
  });

  test("a redirect to a host resolving to a private address is refused without fetching it", async () => {
    setup({
      "https://a.example/x": () => new Response(null, { status: 302, headers: { location: "https://img.private.test/secret" } }),
      "https://img.private.test/secret": () => new Response(png(), { headers: { "content-type": "image/png" } }),
    });
    expect(await cacheMedia("https://a.example/x")).toMatchObject({ ok: false, reason: "blocked" });
    expect(calls).toEqual(["https://a.example/x"]);
  });

  test("a redirect to http or to an IP literal in a private range is refused", async () => {
    setup({
      "https://a.example/1": () => new Response(null, { status: 307, headers: { location: "http://a.example/2" } }),
      "https://a.example/3": () => new Response(null, { status: 308, headers: { location: "https://192.168.0.1/4" } }),
    });
    expect(await cacheMedia("https://a.example/1")).toMatchObject({ ok: false, reason: "blocked" });
    expect(await cacheMedia("https://a.example/3")).toMatchObject({ ok: false, reason: "blocked" });
    expect(calls).toEqual(["https://a.example/1", "https://a.example/3"]);
  });

  test("more than three redirects fail", async () => {
    const hop = (n: number) => () => new Response(null, { status: 302, headers: { location: `https://a.example/${n + 1}` } });
    setup({ "https://a.example/0": hop(0), "https://a.example/1": hop(1), "https://a.example/2": hop(2), "https://a.example/3": hop(3), "https://a.example/4": hop(4) });
    expect(await cacheMedia("https://a.example/0")).toMatchObject({ ok: false, reason: "failed" });
    expect(calls.length).toBe(4);
  });

  test("an error status fails", async () => {
    setup({ "https://a.example/gone.png": () => new Response("no", { status: 404, headers: { "content-type": "image/png" } }) });
    expect(await cacheMedia("https://a.example/gone.png")).toMatchObject({ ok: false, reason: "failed" });
  });

  test("a download that hangs times out", async () => {
    configureMediaCache({
      dir,
      lookup,
      timeoutMs: 30,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    const r = await cacheMedia("https://a.example/slow.png");
    expect(r).toMatchObject({ ok: false, reason: "failed" });
    if (!r.ok) expect(r.detail).toContain("timed out");
  });

  test("concurrent calls for one URL share one download", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setup({
      "https://a.example/one.png": async () => {
        await gate;
        return new Response(png(), { headers: { "content-type": "image/png" } });
      },
    });
    const a = cacheMedia("https://a.example/one.png");
    const b = cacheMedia("https://a.example/one.png");
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual(rb);
    expect(calls.length).toBe(1);
    // Done downloads are not remembered: a later call fetches again (signed URLs change anyway).
    await cacheMedia("https://a.example/one.png");
    expect(calls.length).toBe(2);
  });

  test("a stored file is never overwritten", async () => {
    const data = png();
    setup({
      "https://a.example/first.png": () => new Response(data, { headers: { "content-type": "image/png" } }),
      "https://a.example/second.png": () => new Response(data, { headers: { "content-type": "image/png" } }),
    });
    const first = await cacheMedia("https://a.example/first.png");
    expect(first.ok).toBe(true);
    writeFileSync(join(dir, sha(data)), "kept");
    const second = await cacheMedia("https://a.example/second.png");
    expect(second).toMatchObject({ ok: true, id: sha(data) });
    expect(readFileSync(join(dir, sha(data)), "utf8")).toBe("kept");
    expect(readdirSync(dir).sort()).toEqual([sha(data), `${sha(data)}.json`]);
  });

  test("readMedia refuses bad ids, missing sidecars and types off the list", async () => {
    expect(await readMedia("../../etc/passwd")).toBeNull();
    expect(await readMedia("A".repeat(64))).toBeNull();
    const id = "a".repeat(64);
    configureMediaCache({ dir });
    writeFileSync(join(dir, id), "x");
    expect(await readMedia(id)).toBeNull();
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ contentType: "text/html" }));
    expect(await readMedia(id)).toBeNull();
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ contentType: "image/webp" }));
    expect(await readMedia(id)).toMatchObject({ contentType: "image/webp", kind: "image", size: 1 });
  });
});
