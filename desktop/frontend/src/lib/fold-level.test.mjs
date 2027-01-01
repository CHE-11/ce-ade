import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFoldLevel, visibleLevels } from "./fold-level.ts";

test("empty preferences show all levels and explicit choices stay in depth order", () => {
  assert.deepEqual(visibleLevels([]), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(visibleLevels([7, 3, 3, 0, 8]), [0, 3, 7]);
});

test("fold commands reset previous folds, preserve selections and recenter the visible range", async () => {
  const model = { getFullModelRange: () => ({ getEndPosition: () => "end" }), isDisposed: () => false };
  const calls = [];
  const view = {
    getModel: () => model,
    getVisibleRanges: () => [{ startLineNumber: 4 }, { endLineNumber: 50 }],
    getSelections: () => ["first", "second"],
    setPosition: position => calls.push(position),
    getAction: id => ({ run: () => calls.push(id) }),
    setSelections: selections => calls.push(selections),
    revealLineInCenter: line => calls.push(line),
    focus: () => calls.push("focus"),
  };
  for (const [level, deeper, expected] of [[0, true, []], [2, false, [2]], [5, true, [7, 6, 5]]]) {
    calls.length = 0;
    await applyFoldLevel(view, level, deeper);
    assert.deepEqual(calls, ["end", "editor.unfoldAll", ...expected.map(n => "editor.foldLevel" + n), ["first", "second"], 27, "focus"]);
  }
});
