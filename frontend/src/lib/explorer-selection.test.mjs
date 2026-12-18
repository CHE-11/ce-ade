import assert from "node:assert/strict";
import test from "node:test";
import { explorerDragPaths, explorerTargets } from "./explorer-selection.ts";

const rows = ["root", "root/a", "root/a/file", "root/ab", "root/b"].map((relativePath, i) => ({
  entry: { relativePath, kind: i < 2 ? "folder" : "file" },
}));

test("dragging a selected child moves its selected parent and siblings once", () => {
  const selection = ["root/a", "root/a/file", "root/b"];
  assert.deepEqual(explorerDragPaths(rows, selection, true, "root/a/file"), ["root/a", "root/b"]);
  assert.deepEqual(explorerDragPaths(rows, selection, true, "root/ab"), ["root/ab"]);
  assert.deepEqual(explorerDragPaths(rows, selection, true, "root"), []);
});

test("range skips roots and processes a selected folder once", () => {
  assert.deepEqual(explorerTargets(rows, rows.map(row => row.entry.relativePath), true), [
    { path: "root/a", folder: true },
    { path: "root/ab", folder: false },
    { path: "root/b", folder: false },
  ]);
});

test("disjoint selection excludes hidden and deselected entries", () => {
  assert.deepEqual(explorerTargets(rows, ["root/b", "root/a/file", "hidden"], true), [
    { path: "root/a/file", folder: false },
    { path: "root/b", folder: false },
  ]);
  assert.deepEqual(explorerTargets(rows, [], false), []);
});
