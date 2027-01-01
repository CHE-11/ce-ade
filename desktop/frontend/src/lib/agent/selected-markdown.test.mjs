import assert from "node:assert/strict";
import test from "node:test";
import { selectedMarkdown } from "./selected-markdown.ts";

function element(tagName, ...childNodes) {
  const node = { nodeType: 1, tagName, childNodes, className: "" };
  for (const child of childNodes) child.parentElement = node;
  return node;
}

const text = nodeValue => ({ nodeType: 3, nodeValue });

function copy(message, startContainer, startOffset, endContainer, endOffset, excluded = []) {
  message.closest = () => message;
  const range = {
    commonAncestorContainer: message, startContainer, startOffset, endContainer, endOffset,
    intersectsNode: node => !excluded.includes(node),
  };
  return selectedMarkdown({ rangeCount: 1, getRangeAt: () => range }, { contains: node => node === message });
}

test("keeps formatting around a substring and omits adjacent paragraphs", () => {
  const word = text("abcdef");
  const next = element("P", text("excluded"));
  const message = element("DIV", element("P", element("STRONG", element("EM", word))), next);
  assert.equal(copy(message, word, 1, word, 4, [next]), "***bcd***");
});

test("clips both ends across blocks and keeps link destinations and list markers", () => {
  const first = text("Title");
  const last = text("example");
  const link = element("A", last);
  link.hasAttribute = () => true;
  link.getAttribute = () => "https://example.com";
  const message = element("DIV", element("H2", first), text("\n"), element("UL", element("LI", link)));
  assert.equal(copy(message, first, 2, last, 4), "## tle\n\n- [exam](https://example.com)");
});

test("uses a longer fence when the copied code contains backticks", () => {
  const body = text("a```b");
  const code = element("CODE", body);
  code.className = "language-js";
  const message = element("DIV", element("PRE", code));
  assert.equal(copy(message, body, 1, body, 5), "````js\n```b\n````");
});
