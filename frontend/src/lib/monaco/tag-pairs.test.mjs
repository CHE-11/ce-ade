import assert from "node:assert/strict";
import { test } from "node:test";
import { closingTag, findTagPair, pairedEdits, tagLanguage, tagRenameEnabled, toggleTagRename } from "./tag-pairs.ts";

test("typing > completes a tag and reserves an enclosing tag's closer", () => {
  assert.equal(closingTag("<span>", 6, "html"), "</span>");
  assert.equal(closingTag("<span><span></span>", 12, "html"), "</span>");
  const jsx = '<UI.Box\n title=">" show={x => x > 1}>';
  assert.equal(closingTag(jsx, jsx.length, "typescriptreact"), "</UI.Box>");
  assert.equal(closingTag("<ns:item>", 9, "xml"), "</ns:item>");
});

test("auto closing skips existing pairs, void tags, comments and non-markup", () => {
  for (const source of ["<img>", "<input disabled>", "</span>", "<span />", "<!-- <span>", '<div title=">', "<script>let x = <span>"]) {
    assert.equal(closingTag(source, source.length, "html"), undefined, source);
  }
  assert.equal(closingTag("<span>text</span>", 6, "html"), undefined);
  assert.equal(closingTag("<span><span></span></span>", 12, "html"), undefined);
  assert.equal(closingTag("foo<T>", 6, "typescriptreact"), undefined);
  assert.equal(closingTag("<span>", 6, "typescript"), undefined);
});

test("toggling preserves language filters and can enable a legacy empty list", () => {
  const settings = { autoRenameTag: true, autoRenameTagLanguages: "html, typescriptreact" };
  assert.equal(tagRenameEnabled(toggleTagRename(settings)), false);
  assert.deepEqual(toggleTagRename(toggleTagRename(settings)), settings);
  const empty = { ...settings, autoRenameTagLanguages: "" };
  assert.equal(tagRenameEnabled(empty), false);
  assert.deepEqual(toggleTagRename(empty), { ...settings, autoRenameTagLanguages: "*" });
});

test("multi-cursor replacements target post-edit offsets in either direction", () => {
  const source = "<a></a>\r\n<bb></bb>";
  const changes = [
    { rangeOffset: source.lastIndexOf("bb"), rangeLength: 2, text: "x" },
    { rangeOffset: 1, rangeLength: 1, text: "span" },
  ];
  assert.deepEqual(pairedEdits(source, changes, "html"), [
    { start: 13, end: 15, text: "x" },
    { start: 8, end: 9, text: "span" },
  ]);
  assert.deepEqual(pairedEdits(source, [
    ...changes.slice(1), { ...changes[1], rangeOffset: 5 },
  ], "html"), []);
});

test("renames either end of nested equal tags without touching attributes or comments", () => {
  const text = '<div title=">">\r\n<div>😀</div><!-- </div> --><img></div>';
  const first = { start: 1, name: "div" };
  const last = { start: text.lastIndexOf("div"), name: "div" };
  assert.deepEqual(findTagPair(text, 4, "html"), [first, last]);
  assert.deepEqual(findTagPair(text, last.start, "html"), [last, first]);
  assert.equal(findTagPair(text, text.indexOf("<!--") + 8, "html"), undefined);
});

test("skips mismatched, void and self-closing tags", () => {
  for (const text of ["<div></span>", "<div/></div>", "<img></img>", "<div><span></div>"]) {
    assert.equal(findTagPair(text, 1, "html"), undefined);
  }
});

test("handles script bodies, JSX attributes, XML namespaces and SVG", () => {
  for (const [text, language] of [
    ['<script>const a = "<thing>";</script>', "html"],
    ["<UI.Box foo={() => x > 2}><Card /></UI.Box>", tagLanguage("typescript", "/app.tsx")],
    ["<ns:row><input></input></ns:row>", "xml"],
    ["<link></link>", tagLanguage("xml", "/icon.svg")],
  ]) {
    assert.equal(findTagPair(text, 1, language)?.[1].start, text.lastIndexOf("</") + 2);
  }
});
