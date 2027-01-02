import assert from "node:assert/strict";
import test from "node:test";
import { blockMarkers, extendSelection, selectionWindow, textOffset } from "./markdown-selection.ts";

const doc = "# Title\n\nabc\n\ndef\n\nghi";

test("a multi-paragraph replacement preserves text outside either endpoint in both directions", () => {
  for (const [from, to] of [[10, 16], [16, 10]]) {
    const { start, end, caret, selectionEnd, backward } = selectionWindow(doc, from, to);
    const text = doc.slice(start, end);
    assert.equal(text.slice(caret, selectionEnd), "bc\n\nde");
    assert.equal(backward, from > to);
    assert.equal(doc.slice(0, start) + text.slice(0, caret) + text.slice(selectionEnd) + doc.slice(end),
      "# Title\n\naf\n\nghi");
  }
});

test("select all includes trailing blank lines and accepts an empty document", () => {
  for (const source of ["", "\n", doc + "\n\n"]) {
    const range = selectionWindow(source, 0, source.length);
    assert.equal(range.caret, 0);
    assert.equal(range.selectionEnd, source.length);
    assert.equal(range.end, source.length);
  }
});

test("in-place edits preserve block delimiters without hiding ordinary content", () => {
  for (const [tag, prefix, body, suffix] of [
    ["H2", " ##  ", "Title", " ##"], ["H1", "", "Title", "\n===="],
    ["LI", "12) ", "Step", ""], ["BLOCKQUOTE", "> ", "Note", ""],
    ["PRE", "~~~~js\n", "code\n~~~", "\n~~~~"], ["PRE", "", "```\n```", ""],
    ["PRE", "---\n", "agent: pi\nstatus: active", "\n---"], ["PRE", "\uFEFF--- \n", "name: Task", "\n... "],
    ["P", "", "#hashtag", ""], ["H2", "## ", "C#", ""],
  ]) {
    assert.deepEqual(blockMarkers(tag, prefix + body + suffix), { prefix, suffix });
  }
});

test("Shift navigation extends beyond either end without losing the anchor", () => {
  const block = { start: 9, end: 12 };
  assert.equal(extendSelection(doc, block, 10, "ArrowRight", false), null);
  assert.equal(extendSelection(doc, block, 12, "ArrowRight", false), 13);
  assert.equal(extendSelection(doc, block, 9, "ArrowLeft", false), 8);
  assert.equal(extendSelection(doc, block, 11, "ArrowUp", false), 8);
  const next = extendSelection(doc, block, 10, "ArrowDown", false);
  assert.equal(next, 13);
  const expanded = selectionWindow(doc, 10, next, block);
  assert.equal(extendSelection(doc, expanded, next, "ArrowDown", false), 14);
  assert.equal(expanded.caret, 1);
  assert.equal(extendSelection(doc, block, 11, "Home", true), 0);
  assert.equal(extendSelection(doc, block, 11, "End", true), doc.length);
});

test("parser offsets distinguish repeated formatted words and keep code selections in bounds", () => {
  const source = "word **word** and [word](doc.md)";
  const span = { start: 0, end: source.length };
  assert.equal(textOffset(source, span, "word", 2, 7), 9);
  assert.equal(textOffset(source, span, "word", 2, 19), 21);
  assert.equal(textOffset("~~~\ncode\n~~~", { start: 0, end: 12 }, "code\n", 3), 7);
});
