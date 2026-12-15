import assert from "node:assert/strict";
import test from "node:test";
import { ComposerHistory } from "./composer-history.ts";

const empty = { text: "", caret: 0, chips: [], context: [], media: [] };
const draft = (text) => ({ ...empty, text, caret: text.length });

test("typing groups stop at pauses, caret moves and new branches", () => {
  const history = new ComposerHistory();
  history.record(draft(""));
  history.record(draft("a"), "insertText", 0);
  history.record(draft("ab"), "insertText", 100);
  history.record(draft("abc"), "insertText", 1100);
  assert.equal(history.step(false).text, "ab");
  assert.equal(history.step(false).text, "");
  assert.equal(history.step(true).caret, 2);
  history.moveCaret(0);
  history.record({ ...draft("xab"), caret: 1 }, "insertText");
  assert.equal(history.step(true), undefined);
  assert.equal(history.step(false).caret, 0);
});

test("late context follows its chip through typing, removal, undo and redo", () => {
  const history = new ComposerHistory();
  const chips = [{ token: "file", start: 0, end: 5 }];
  const context = [{ id: "file" }];
  history.record(draft("@fi"));
  history.record({ ...draft("@file "), chips });
  history.record({ ...draft("@file x"), chips }, "insertText");
  history.attachToChip("file", (entry) => { entry.context = context; });
  history.record({ ...draft("@file x"), chips, context });
  history.record(draft("x"));
  assert.deepEqual(history.step(false).chips, chips);
  assert.equal(history.step(false).context, context);
  assert.deepEqual(history.step(false), draft("@fi"));
  assert.equal(history.step(true).context, context);
});

test("media can be added and removed without changing text", () => {
  const history = new ComposerHistory();
  const media = [{ id: "image" }];
  history.record(draft("abc"));
  history.record({ ...draft("abc"), media });
  history.record(draft("abc"));
  assert.equal(history.step(false).media, media);
  assert.deepEqual(history.step(false).media, []);
  assert.equal(history.step(true).media, media);
  assert.deepEqual(history.step(true).media, []);
});
