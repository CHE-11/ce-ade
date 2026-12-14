import assert from "node:assert/strict";
import { copyForTextBatch, createTranscriptSearch, findTranscriptMatches, indexTranscript } from "../agent-transcript-rows.ts";

const history = Array.from({ length: 1800 }, (_, i) => ({
  kind: "message", turnId: "history", id: String(i), text: "context ".repeat(50) + (i % 20 ? "" : "needle"),
}));
const initial = indexTranscript([...history, { kind: "message", turnId: "live", id: "tail", text: "" }]);
function run(incremental) {
  let index = initial;
  const search = createTranscriptSearch();
  search.commit(index);
  let hits = 0;
  const start = performance.now();
  for (let i = 0; i < 500; i++) {
    const items = copyForTextBatch(index.items);
    items[1800] = { ...items[1800], text: i % 2 ? "Needle" : "other" };
    const next = indexTranscript(items, index);
    if (incremental) search.commit(next, index);
    index = next;
    hits += (incremental ? search.match(index, "needle", false)
      : findTranscriptMatches(items, index.rows, "needle", false)).length;
  }
  assert.equal(hits, 45250);
  return performance.now() - start;
}
run(false);
run(true);
const full = [], incremental = [];
for (let i = 0; i < 9; i++) {
  for (const mode of [Boolean(i % 2), !Boolean(i % 2)]) (mode ? incremental : full).push(run(mode));
}
const median = values => values.sort((a, b) => a - b)[4];
console.log({ fullMs: median(full), incrementalMs: median(incremental), full, incremental });
