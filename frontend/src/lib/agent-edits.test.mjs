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

test("wrapped patch edits stay with their tool even when completion replaces its input", () => {
  const patch = "*** Begin Patch\n*** Update File: src/AgentChat.tsx\n@@\n-old\n+new\n*** End Patch";
  for (const argument of [JSON.stringify(patch), "`" + patch + "`"]) {
    const code = "text(await tools.apply_patch(" + argument + "))";
    const start = { ...tool, toolKind: "other", rawInput: { code } };
    const end = { ...tool, toolKind: "other", rawInput: {}, status: "completed" };
    mergeToolEdits(start, end);
    assert.deepEqual(editedPaths(end), ["src/AgentChat.tsx"]);
    assert.deepEqual(editedPaths({ ...start, toolKind: "read" }), []);
    assert.deepEqual(editedPaths({ ...start, rawInput: { code: "print(" + argument + ")" } }), []);
  }
});

test("structured change maps include both sides of moves and skip unknown entries", () => {
  const changes = { a: { type: "update", move_path: "b" }, c: { type: "delete" }, d: { type: "add" }, e: {} };
  assert.deepEqual(editedPaths({ ...tool, rawInput: { changes } }), ["a", "b", "c", "d"]);
});

test("successful dynamic patch output supplies paths without treating shell output as edits", () => {
  const rawOutput = "Success. Updated the following files:\nM src/a file.ts\nA b\nD c";
  assert.deepEqual(editedPaths({ ...tool, title: "apply_patch", rawOutput }), ["src/a file.ts", "b", "c"]);
  assert.deepEqual(editedPaths({ ...tool, title: "Read log", rawOutput }), []);
});
