import assert from "node:assert/strict";
import test from "node:test";
import { editedPaths, mergeToolEdits, reviewPath } from "./agent-edits.ts";

const tool = { toolKind: "edit", content: [], locations: [] };

test("completion retains earlier diffs and locations across a multi-file edit", () => {
  const first = { ...tool, content: [{ type: "diff", path: "a" }], locations: [{ path: "b" }] };
  const last = { ...tool, content: [{ type: "diff", path: "c" }], locations: [] };
  mergeToolEdits(first, last);
  assert.deepEqual(editedPaths(last).sort(), ["a", "b", "c"]);
});

test("collects every patch target including both sides of a move", () => {
  const patch = ["*** Begin Patch", "*** Update File: a", "*** Move to: b", "*** Delete File: c",
    "*** Add File: d", "*** End Patch"].join("\r\n");
  assert.deepEqual(editedPaths({ ...tool, toolKind: "other", rawInput: { patch } }), ["a", "b", "c", "d"]);
});

test("uses write inputs without treating reads as edits", () => {
  const rawInput = { file_path: "a" };
  assert.deepEqual(editedPaths({ ...tool, rawInput }), ["a"]);
  assert.deepEqual(editedPaths({ ...tool, toolKind: "read", rawInput }), []);
});

test("normalizes project paths and rejects outside paths", () => {
  assert.equal(reviewPath("./src\\file"), "src/file");
  for (const path of ["../file", "src/../../file", "/file", "C:\\file", "\\\\server\\file"]) {
    assert.equal(reviewPath(path), null);
  }
});
