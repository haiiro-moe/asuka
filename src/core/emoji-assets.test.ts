import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureEmojiAssets,
  emojiIdFromFile,
  emojiPngDataUri,
  getEmojiPng,
  isEmojiId,
  resetEmojiAssets,
} from "./emoji-assets.ts";

/** A minimal PNG-looking body: the signature plus filler. */
function png(extra = 8): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(extra).fill(1)]);
}

const realFetch = globalThis.fetch;
let dir: string;
let calls: { url: string; init?: RequestInit }[];
let now: number;

/** Replace `fetch` with a stub answering with `handler`. */
function stub(handler: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url);
  }) as typeof fetch;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "asuka-emoji-test-"));
  calls = [];
  now = 1_000_000;
  configureEmojiAssets({ dir, now: () => now });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmojiAssets();
  rmSync(dir, { recursive: true, force: true });
});

test("a hit is fetched once from the CDN, then served from disk", async () => {
  stub(() => new Response(png(), { headers: { "content-type": "image/png" } }));
  const first = await getEmojiPng("12345");
  expect(first?.length).toBe(16);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://cdn.discordapp.com/emojis/12345.png?size=64");
  expect(readdirSync(dir)).toEqual(["12345.png"]);
  const second = await getEmojiPng("12345");
  expect(second).toEqual(first!);
  expect(calls).toHaveLength(1);
});

test("the request carries a generic user agent", async () => {
  stub(() => new Response(png()));
  await getEmojiPng("1");
  const ua = new Headers(calls[0]!.init?.headers).get("user-agent") ?? "";
  expect(ua).toBe("emoji-cache/1.0");
});

test("an emoji already on disk needs no request", async () => {
  writeFileSync(join(dir, "77.png"), png());
  stub(() => {
    throw new Error("no request expected");
  });
  expect((await getEmojiPng("77"))?.length).toBe(16);
  expect(calls).toHaveLength(0);
});

test("a miss (404) returns null and is remembered", async () => {
  stub(() => new Response("nope", { status: 404 }));
  expect(await getEmojiPng("404")).toBeNull();
  expect(readdirSync(dir)).toEqual([]);
});

test("a network failure returns null", async () => {
  stub(() => {
    throw new Error("offline");
  });
  expect(await getEmojiPng("9")).toBeNull();
});

test("a body that is not a PNG is refused", async () => {
  stub(() => new Response("<html>not an image</html>", { headers: { "content-type": "image/png" } }));
  expect(await getEmojiPng("5")).toBeNull();
  expect(readdirSync(dir)).toEqual([]);
});

test("a body over the file cap is refused", async () => {
  configureEmojiAssets({ dir, maxFileBytes: 100, now: () => now });
  stub(() => new Response(png(500)));
  expect(await getEmojiPng("6")).toBeNull();
});

test("a response that was redirected off Discord's CDN is refused", async () => {
  stub(() => {
    const res = new Response(png());
    Object.defineProperty(res, "url", { value: "https://evil.example/x.png" });
    return res;
  });
  expect(await getEmojiPng("8")).toBeNull();
});

test("the negative cache skips the request for an hour, then retries", async () => {
  let fail = true;
  stub(() => (fail ? new Response("x", { status: 500 }) : new Response(png())));
  expect(await getEmojiPng("31")).toBeNull();
  expect(calls).toHaveLength(1);
  fail = false;
  now += 59 * 60 * 1000;
  expect(await getEmojiPng("31")).toBeNull();
  expect(calls).toHaveLength(1);
  now += 2 * 60 * 1000;
  expect((await getEmojiPng("31"))?.length).toBe(16);
  expect(calls).toHaveLength(2);
});

test("concurrent calls for one id share a single download", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  stub(async () => {
    await gate;
    return new Response(png());
  });
  const all = [getEmojiPng("42"), getEmojiPng("42"), getEmojiPng("42")];
  release();
  const results = await Promise.all(all);
  expect(calls).toHaveLength(1);
  expect(results.every((r) => r?.length === 16)).toBe(true);
});

test("a timeout is a failure", async () => {
  configureEmojiAssets({ dir, timeoutMs: 20, now: () => now });
  stub(
    (_url) =>
      new Promise<Response>((_res, rej) => {
        const signal = (calls[0]!.init?.signal ?? null) as AbortSignal | null;
        signal?.addEventListener("abort", () => rej(new Error("aborted")));
      }),
  );
  expect(await getEmojiPng("43")).toBeNull();
});

test("only digit ids are accepted and nothing is requested for others", async () => {
  stub(() => new Response(png()));
  for (const bad of ["", "../etc/passwd", "12/34", "12.png", "abc", "1 2", "9".repeat(26)]) {
    expect(isEmojiId(bad)).toBe(false);
    expect(await getEmojiPng(bad)).toBeNull();
  }
  expect(calls).toHaveLength(0);
  expect(isEmojiId("123456789012345678")).toBe(true);
});

test("route file names parse as <digits>.png only", () => {
  expect(emojiIdFromFile("123.png")).toBe("123");
  for (const bad of ["123", "123.PNG", "../1.png", "a.png", "1.png.png", ".png"]) {
    expect(emojiIdFromFile(bad)).toBeNull();
  }
});

test("the cache is bounded: the oldest files go first", async () => {
  configureEmojiAssets({ dir, maxTotalBytes: 100, now: () => now });
  stub(() => new Response(png(32)));
  for (const id of ["1", "2", "3", "4"]) {
    await getEmojiPng(id);
    // Separate the mtimes so "oldest" is well defined.
    await Bun.sleep(15);
  }
  const left = readdirSync(dir).sort();
  expect(left).not.toContain("1.png");
  expect(left).toContain("4.png");
  const bytes = left.reduce((n, f) => n + Bun.file(join(dir, f)).size, 0);
  expect(bytes).toBeLessThanOrEqual(100);
});

test("emojiPngDataUri returns a PNG data URI for custom keys and null otherwise", async () => {
  stub(() => new Response(png()));
  const uri = await emojiPngDataUri("custom:55");
  expect(uri?.startsWith("data:image/png;base64,iVBORw0KGgo")).toBe(true);
  expect(await emojiPngDataUri("😀")).toBeNull();
  expect(await emojiPngDataUri("custom:abc")).toBeNull();
  expect(calls).toHaveLength(1);
});

test("emojiPngDataUri is null when the emoji cannot be fetched", async () => {
  stub(() => new Response("", { status: 404 }));
  expect(await emojiPngDataUri("custom:56")).toBeNull();
});
