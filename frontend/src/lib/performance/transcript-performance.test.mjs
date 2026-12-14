import assert from "node:assert/strict";
import test from "node:test";
import { buildLayout, layoutBlock, rowOffset, visibleRange } from "../transcript-layout.ts";
import { copyForTextBatch, groupTranscript, indexTranscript, transcriptWindow, transcriptOffset } from "../agent-transcript-rows.ts";

test("text batches reuse history and live rows, then regroup on completion or skipped snapshots", () => {
  const history = Array.from({ length: 600 }, (_, turnId) =>
    ["user", "message", "result"].map(kind => ({ kind, id: kind + turnId, turnId, text: kind }))
  ).flat();
  const live = kind => ({ kind, turnId: "live", id: kind, text: kind });
  const initial = indexTranscript([...history, live("user"), live("thought"), live("message")]);
  const items = copyForTextBatch(initial.items);
  items[items.length - 1] = { ...items.at(-1), text: "updated" };
  const next = indexTranscript(items, initial);
  assert.equal(next.reused, initial.rows.length - 1);
  assert.equal(next.rows.at(-2), initial.rows.at(-2));
  assert.equal(initial.items.at(-1).text, "message");
  assert.deepEqual(next.rows, groupTranscript(items));

  const appended = copyForTextBatch(items);
  appended.push({ ...live("thought"), id: "more" });
  const extended = indexTranscript(appended, next);
  assert.equal(extended.reused, next.rows.length);
  assert.deepEqual(extended.rows, groupTranscript(appended));
  assert.deepEqual(indexTranscript(appended, initial).rows, extended.rows);
  const done = [...appended, live("result")];
  assert.deepEqual(indexTranscript(done, extended).rows, groupTranscript(done));
  const edited = items.slice();
  edited[1] = { ...edited[1], text: "changed" };
  const resumed = copyForTextBatch(edited);
  assert.deepEqual(indexTranscript(resumed, next).rows, groupTranscript(resumed));
});

test("indexed scrolling matches linear padding and search offsets at boundaries", () => {
  for (const length of [0, 1, 63, 64, 65, 2001]) {
    const heights = Array.from({ length }, (_, i) => 24 + i % 83 + 0.25);
    for (const gap of [0, 7.5]) {
      const layout = buildLayout(length, i => heights[i], gap);
      for (const i of [0, 1, 62, 64, 65, length - 1, length].filter(i => i >= 0 && i <= length)) {
        const y = rowOffset(layout, i);
        assert.equal(y, transcriptOffset(heights, i, gap) - (length && i === length ? gap : 0));
        for (const top of [y - 1, y, y + 1]) {
          for (const overscan of [0, 2, 6]) {
            assert.deepEqual(visibleRange(layout, top, 480, overscan), transcriptWindow(heights, top, 480, overscan, gap));
          }
        }
      }
    }
  }
});

test("a streamed tail and measured change reuse untouched blocks without mutating old offsets", () => {
  const old = buildLayout(10000, () => 50, 8);
  let reads = 0;
  const next = buildLayout(10001, i => {
    reads++;
    return i === 170 ? 100 : 50;
  }, 8, old, 9999, new Set([layoutBlock(170)]));
  assert.ok(reads <= 128);
  assert.equal(next.blocks[1], old.blocks[1]);
  assert.equal(rowOffset(next, 200), 11650);
  assert.equal(rowOffset(old, 200), 11600);
  assert.equal(rowOffset(next, 10001), 10001 * 58 + 50 - 8);
});
