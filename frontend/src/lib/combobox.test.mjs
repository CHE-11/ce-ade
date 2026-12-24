import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { filterChoices, menuPosition, navigate, readOptions, selectedChoice, typeAhead } from "./combobox.ts";

const options = readOptions([
  h("option", { value: "", disabled: true }, "Choose"),
  h("option", { value: "fit" }, "Fit ", 80, "%"),
  h("optgroup", { id: "devices", label: "Devices" },
    h("option", { value: 0, id: "mobile" }, "Phone"),
    h("option", { value: 1, disabled: true }, "Phone mini"),
    h("option", { value: 2 }, "Phone XL")),
  false,
  h("option", null, "Tablet"),
], "test");

test("option markup retains IDs, implicit values, empty strings, numeric zero and composite labels", () => {
  assert.equal(selectedChoice(options, "").label, "Choose");
  assert.equal(selectedChoice(options, 0).id, "mobile");
  assert.equal(selectedChoice(options, "0").label, "Phone");
  assert.equal(selectedChoice(options, "fit").label, "Fit 80%");
  assert.equal(selectedChoice(options, "Tablet").value, "Tablet");
  assert.equal(selectedChoice(options, undefined).value, "fit");
  assert.equal(selectedChoice(options, "missing"), undefined);
  assert.equal(selectedChoice([], undefined), undefined);
});

test("filtering keeps source order and group identity without changing the selected row", () => {
  const saved = selectedChoice(options, 0);
  const matches = filterChoices(options, " PHONE ");
  assert.deepEqual(matches.map(option => option.value), ["0", "1", "2"]);
  assert.equal(matches[0].group.id, "devices");
  assert.equal(matches[1].group, matches[0].group);
  assert.deepEqual(filterChoices(options, "nothing"), []);
  assert.equal(filterChoices(options, ""), options);
  assert.equal(selectedChoice(options, 0), saved);
});

test("navigation skips disabled rows and stops at both boundaries", () => {
  assert.equal(navigate(options, "2", "Home").value, "fit");
  assert.equal(navigate(options, "0", "End").value, "Tablet");
  assert.equal(navigate(options, "0", "ArrowDown").value, "2");
  assert.equal(navigate(options, "2", "ArrowUp").value, "0");
  assert.equal(navigate(options, "fit", "ArrowUp").value, "fit");
  assert.equal(navigate(options, "Tablet", "ArrowDown").value, "Tablet");
  assert.equal(navigate([], undefined, "ArrowUp"), undefined);
  assert.equal(navigate(options.slice(0, 1), "", "ArrowDown"), undefined);
});

test("type-ahead wraps, skips unavailable matches and respects prefixes", () => {
  assert.equal(typeAhead(options, "0", "p").value, "2");
  assert.equal(typeAhead(options, "2", "PH").value, "0");
  assert.equal(typeAhead(options, "fit", "phone m"), undefined);
  assert.equal(typeAhead(options, "fit", "xl"), undefined);
});

test("positioning flips near the bottom and caps width and height on small screens", () => {
  const rect = { top: 350, bottom: 378, width: 300, left: -20 };
  const above = menuPosition(rect, 260, 400, 12, true);
  assert.equal(above.bottom, 54);
  assert.equal(above.top, undefined);
  assert.equal(above.maxHeight, 320);
  assert.equal(above.left, 8);
  assert.equal(above.minWidth, 244);
  assert.equal(above.maxWidth, 244);
  const below = menuPosition({ ...rect, top: 4, bottom: 32 }, 600, 140, 12, true);
  assert.equal(below.top, 36);
  assert.equal(below.maxHeight, 96);
});
