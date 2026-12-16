import assert from "node:assert/strict";
import { test } from "node:test";
import { findTagPair, tagLanguage } from "./tag-pairs.ts";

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
