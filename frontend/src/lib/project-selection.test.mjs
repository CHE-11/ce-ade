import assert from "node:assert/strict";
import test from "node:test";
import { selectProjects } from "./project-selection.ts";

const order = ["a", "c", "d", "b"];

test("Ctrl toggles a project and Ctrl+Shift adds a range", () => {
  const first = selectProjects(order, ["a"], "a", "d", false, true);
  assert.deepEqual([...first.ids], ["a", "d"]);
  const range = selectProjects(order, [...first.ids], first.anchor, "b", true, true);
  assert.deepEqual([...range.ids], ["a", "d", "b"]);
  assert.deepEqual([...selectProjects(order, [...range.ids], range.anchor, "d", false, true).ids], ["a", "b"]);
});

test("Shift follows display order in either direction and retains the anchor", () => {
  const range = selectProjects(order, ["b"], "d", "a", true, false);
  assert.deepEqual([...range.ids], ["a", "c", "d"]);
  assert.deepEqual([...selectProjects(order, [...range.ids], range.anchor, "b", true, false).ids], ["d", "b"]);
});

test("a hidden anchor starts a new range at the clicked row", () => {
  const range = selectProjects(order, ["a"], "hidden", "c", true, false);
  assert.deepEqual([...range.ids], ["c"]);
  assert.equal(range.anchor, "c");
});
