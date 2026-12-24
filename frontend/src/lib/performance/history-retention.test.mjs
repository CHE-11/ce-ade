import assert from "node:assert/strict";
import test from "node:test";
import { inactiveHistories, retainTail } from "./history-retention.ts";

const row = (text, turnId = "history") => ({ text, turnId, kind: "message" });
const chat = (options = {}) => ({
  items: [row("saved")], queue: [], recordId: "id", historyLoaded: true, ...options,
});

test("only inactive persisted history is evicted in least recent order", () => {
  const states = { old: chat(), recent: chat(), open: chat(), live: chat({ running: {} }),
    draft: chat({items: [row("unsaved", "turn")]}), queued: chat({queue: [{}]}),
    read: chat({readingHistory: true}), pending: chat({readingOlder: true}),
    remote: chat({synced: {}}), error: chat({error: "broken"}), editing: chat({rewind: {}}) };
  const expired = inactiveHistories(states, new Set(["open"]), new Map([["recent",5],["old",1]]), 1);
  assert.deepEqual(expired, ["old"]);
});

test("large inactive rows cannot crowd out smaller recent histories", () => {
  const states = { small: chat(), large: chat({items: [row("x".repeat(1000))]}) };
  assert.deepEqual(inactiveHistories(states, new Set(), new Map([["large",3]]), 8, 1024), ["large"]);
});

test("streaming after pagination gives back whole older pages and their exact cursor", () => {
  const items = [row("old"),row("older page"),row("new page"),row("live","turn")];
  const cursor = {message: 12, part: 1, id: "row"};
  const state = {pageBoundary: {first: items[2],cursor}};
  assert.equal(retainTail(state,items,4).items,items);
  const next = retainTail(state,items,3);
  assert.deepEqual(next.items,items.slice(2));
  assert.equal(next.older,cursor);
  assert.equal(next.pageBoundary, undefined);
  assert.equal(retainTail(state,items.slice(0,2),1).older,null);
});
