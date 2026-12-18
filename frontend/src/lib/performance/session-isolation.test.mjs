import assert from "node:assert/strict";
import test from "node:test";
import { ownsTurn } from "../standalone-context.ts";

test("late file reply does not update another workspace or idle chat", () => {
  assert.equal(ownsTurn("file-b", "file-a"), false);
  assert.equal(ownsTurn(null, "file-a"), false);
  assert.equal(ownsTurn("file-a", "file-a"), true);
});
import { resourceSubscriptions } from "../runtime/resource-subscriptions.ts";

test("single document edits skip unrelated tabs and bulk renames update both paths", () => {
  let publish, stopped = 0;
  const listen = resourceSubscriptions(callback => {
    publish = callback;
    return () => stopped++;
  });
  const updates = new Set();
  const dispose = Array.from({ length: 1000 }, (_, i) => listen(String(i), () => updates.add(i)));
  const split = listen("42", () => updates.add("split"));
  const original = { "42": { dirty: false } };
  const edited = { "42": { dirty: true } };
  const reads = [];
  const tracked = new Proxy(edited, { get(target, key) { reads.push(key); return target[key]; } });
  publish(tracked, original, "42");
  assert.deepEqual(reads, ["42"]);
  assert.deepEqual([...updates], [42, "split"]);
  updates.clear();
  publish({ "77": edited["42"] }, edited);
  assert.deepEqual([...updates], [42, "split", 77]);
  dispose.forEach(stop => stop());
  assert.equal(stopped, 0);
  split();
  assert.equal(stopped, 1);
});

test("background tokens skip visible subscribers and split views share a source", () => {
  let notify, subscriptions = 0;
  const subscribe = resourceSubscriptions(callback => {
    subscriptions++;
    notify = callback;
    return () => subscriptions--;
  });
  let state = Object.fromEntries(Array.from({length: 30}, (_, id) => [id, { text: "" }]));
  const calls = [0, 0, 0];
  const left = subscribe("0", () => calls[0]++);
  const right = subscribe("1", () => calls[1]++);
  const split = subscribe("0", () => calls[2]++);
  assert.equal(subscriptions, 1);
  function update(key) {
    const previous = state;
    state = { ...state, [key]: { text: state[key].text + "x" } };
    notify(state, previous);
  }
  for (let i = 0; i < 3000; i++) update(2 + i % 28);
  assert.deepEqual(calls, [0, 0, 0]);
  update(0);
  assert.deepEqual(calls, [1, 0, 1]);
  left();
  left();
  update(0);
  update(1);
  assert.deepEqual(calls, [1, 1, 2]);
  notify({}, state);
  assert.deepEqual(calls, [1, 2, 3]);
  right();
  split();
  assert.equal(subscriptions, 0);
});

import { sessionSummary, reuseStreamSummary } from "../agent/session-summary.ts";

test("stream batches share sidebar metadata until session state changes", () => {
  const session = {agent:"a",name:"main",key:"a:main",running:{turnId:"t"},recordId:"r"};
  const states = { main:session };
  const summary = sessionSummary(states);
  const stream = {main:{...session,items:["text"]}};
  reuseStreamSummary(states,stream);
  assert.equal(sessionSummary(stream),summary);
  assert.equal(summary.runningCount,1);
  assert.equal(summary.runningNames,"a\0main");
  assert.equal(summary.records,"a:main:r");
  const done = sessionSummary({main:{...session,running:null}});
  assert.equal(done.runningCount,0);
  assert.equal(done.menu.get("a"),"main:0");
});

import { currentDelivery } from "../window-state.ts";
test("cross-window updates stop after takeover or a session switch", () => {
  assert.equal(currentDelivery("a", "a", false), true);
  assert.equal(currentDelivery("a", "a", true), false);
  assert.equal(currentDelivery("a", "b", false), false);
});
