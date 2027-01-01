// node desktop/frontend/src/lib/performance/transcript.bench.mjs
import { copyForTextBatch, groupTranscript, indexTranscript } from "../agent-transcript-rows.ts";
import assert from "node:assert/strict";

const history = Array.from({ length: 600 }, (_, turnId) =>
  ["user", "message", "result"].map(kind => ({ kind, id: kind + turnId, turnId, text: kind }))
).flat();
let items = [...history,
  { kind: "user", turnId: "live", id: "query", text: "query" },
  { kind: "message", turnId: "live", id: "msg", text: "x" },
];
let index = indexTranscript(items);
const full = () => groupTranscript(items);
const incremental = () => { index = indexTranscript(items, index); };

function run(fn, copy = items => items.slice()) {
  const start = performance.now();
  for (let i = 0; i < 3000; i++) {
    items = copy(items);
    items[items.length - 1] = { ...items.at(-1), text: "chunk" + i };
    fn();
  }
  return Math.round((performance.now() - start) * 100) / 100;
}

run(full);
run(incremental);
run(incremental, copyForTextBatch);
for (let i = 0; i < 5; i++) {
  console.log({ fullMs: run(full), incrementalMs: run(incremental), textBatchMs: run(incremental, copyForTextBatch) });
  assert.deepEqual(index.rows, full());
}

import { buildLayout, visibleRange } from "../transcript-layout.ts";
import { transcriptWindow } from "../agent-transcript-rows.ts";

const heights = Array.from({ length: 10000 }, (_, i) => 32 + i % 90);
const layout = buildLayout(heights.length, i => heights[i], 8);
function scroll(fn) {
  const start = performance.now();
  let checksum = 0;
  for (let i = 0; i < 3000; i++) {
    const range = fn(i * 250);
    checksum += range.start + range.end + range.padTop + range.padBottom;
  }
  return { ms: performance.now() - start, checksum };
}
const linear = () => scroll(y => transcriptWindow(heights, y, 720, 6, 8));
const indexed = () => scroll(y => visibleRange(layout, y, 720, 6));
linear();
indexed();
for (let i = 0; i < 5; i++) {
  const a = linear(), b = indexed();
  assert.equal(a.checksum, b.checksum);
  console.log({ linearScrollMs: a.ms, indexedScrollMs: b.ms });
}
