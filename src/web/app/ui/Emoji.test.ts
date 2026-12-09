import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Emoji, emojiSrc, parseCustomEmoji } from "./Emoji.tsx";

test("a unicode emoji is plain text", () => {
  expect(renderToStaticMarkup(createElement(Emoji, { emoji: "😀" }))).toBe("<span>😀</span>");
});

test("a custom emoji is an image from our own origin", () => {
  const html = renderToStaticMarkup(createElement(Emoji, { emoji: "custom:123", name: "pog", size: 32 }));
  expect(html).toContain('src="/api/emoji/123.png"');
  expect(html).toContain('alt=":pog:"');
  expect(html).toContain('width="32"');
  expect(html).toContain('height="32"');
  expect(html).not.toContain("http");
});

test("a custom emoji without a name still has alt text", () => {
  expect(renderToStaticMarkup(createElement(Emoji, { emoji: "custom:5" }))).toContain('alt=":custom:"');
});

test("keys and Discord tokens are parsed, other text is not", () => {
  expect(parseCustomEmoji("custom:42")).toEqual({ id: "42", name: null, animated: false });
  expect(parseCustomEmoji("<:pog:42>")).toEqual({ id: "42", name: "pog", animated: false });
  expect(parseCustomEmoji("<a:spin_it:7>")).toEqual({ id: "7", name: "spin_it", animated: true });
  expect(parseCustomEmoji("😀")).toBeNull();
  expect(parseCustomEmoji("custom:../1")).toBeNull();
  expect(parseCustomEmoji("x <:pog:42>")).toBeNull();
  expect(emojiSrc("42")).toBe("/api/emoji/42.png");
});
