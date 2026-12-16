import assert from "node:assert/strict";
import test from "node:test";
import { explorerTargets } from "./explorer-selection.ts";

const rows = ["root", "root/a", "root/a/file", "root/ab", "root/b"].map((relativePath, i) => ({
  entry: { relativePath, kind: i < 2 ? "folder" : "file" },
}));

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
