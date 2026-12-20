import assert from "node:assert/strict";
import test from "node:test";
import { jsxCommentEdits } from "./jsx-comments.ts";

function toggle(source, needle, length = 0, path = "view.tsx") {
  const from = source.indexOf(needle);
  assert.notEqual(from, -1);
  const edits = jsxCommentEdits(source, path, [{ from, to: from + length }]);
  return edits?.reverse().reduce((s, e) => s.slice(0, e.from) + e.text + s.slice(e.to), source);
}

test("a selection ending at column one wraps the whole conditional once and round trips", () => {
  const block = "{status ? (\r\n    <Item>{status.ahead}</Item>\r\n  ) : null}";
  const source = "const view: JSX.Element = <Group>\r\n  " + block + "\r\n  <Next />\r\n</Group>";
  const result = toggle(source, block, block.length + 2);
  assert.equal(result, source.replace(block, "{/* " + block + " */}"));
  assert.equal(toggle(result, "status.ahead"), source);
  assert.equal(toggle(source, "{status"), result);
});

test("handles fragment children, text, and single-line JSX", () => {
  const source = "const view = <>\n  hello\n  <Button />\n</>";
  for (const child of ["hello", "<Button />"]) {
    const result = toggle(source, child, 0, "view.jsx");
    assert.equal(result, source.replace(child, "{/* " + child + " */}"));
    assert.equal(toggle(result, child), source);
  }
});

test("ordinary code, attributes, strings and callbacks keep Monaco's shortcut", () => {
  const source = 'const label = "<div>";\nconst view = <Box\n  title={label}\n>\n  {items.map(item => {\n    return item;\n  })}\n</Box>';
  for (const token of ["<div>", "const view", "title", "return item"]) {
    assert.equal(toggle(source, token), undefined);
  }
});

test("multiple cursors on one line add just one wrapper", () => {
  const source = "const view = <>\n  <Button />\n</>";
  const from = source.indexOf("Button");
  assert.equal(jsxCommentEdits(source, "view.tsx", [from, from + 2].map(at => ({ from: at, to: at }))).length, 2);
});
