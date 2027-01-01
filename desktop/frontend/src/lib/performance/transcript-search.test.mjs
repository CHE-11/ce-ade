import assert from "node:assert/strict";
import test from "node:test";
import { copyForTextBatch, createTranscriptSearch, findTranscriptMatches, indexTranscript } from "../agent-transcript-rows.ts";

test("virtual find reuses completed rows through skipped searches, collapse and replacement", () => {
  const search = createTranscriptSearch();
  const item = (kind, text, id = kind) => ({ kind, text, id, turnId: "live" });
  const history = Array.from({length: 1200}, (_, i) => ({ kind: "message", text: "needle", id: String(i), turnId: "history" }));
  let current;
  function commit(items) {
    const next = indexTranscript(items, current);
    search.commit(next, current);
    current = next;
  }
  function compare(query = "needle", sensitive = false) {
    const matches = search.match(current, query, sensitive);
    assert.deepEqual(matches, findTranscriptMatches(current.items, current.rows, query, sensitive));
    return matches;
  }
  commit([...history, item("user", "prompt"), item("message", "NEE")]);
  const first = compare();
  assert.equal(compare(), first);
  const changed = copyForTextBatch(current.items);
  changed[changed.length - 1] = item("message", "NEEDLE");
  commit(changed);
  const appended = copyForTextBatch(current.items);
  appended.push(item("thought", "next"));
  commit(appended);
  assert.equal(compare().length, 1201);
  assert.equal(first.length, 1200);
  compare("needle", true);
  compare("NEEDLE", true);
  commit([...appended, { ...item("result", ""), result: { message: "done" } }]);
  compare("NEEDLE", true);
  compare("done");
  commit(history.slice(10));
  compare("done");
  compare();
  commit([]);
  compare();
});

test("a streaming search skips large uncached history and finds grouped tools", () => {
  let reads = 0;
  const old = {kind:"message", id:"old", turnId:"history", get text() { reads++; return "x".repeat(20000); }};
  const tools = ["build", "deploy"].map(title => ({kind:"tool", title, id:title, turnId:"t", content:[], locations:[]}));
  const search = createTranscriptSearch();
  const before = indexTranscript([old, ...tools, {kind:"message", turnId:"t", id:"tail", text:"start"}]);
  search.commit(before);
  assert.deepEqual(search.match(before, "deploy", false), [1]);
  const count = reads;
  const items = copyForTextBatch(before.items);
  items[3] = {...items[3], text:"deploy"};
  const after = indexTranscript(items, before);
  search.commit(after, before);
  assert.deepEqual(search.match(after, "deploy", false), [1, 2]);
  assert.equal(reads, count);
});
