import assert from "node:assert/strict";
import test from "node:test";
import { inactiveHistories, retainTail, reuseItems, trimSnapshots } from "./history-retention.ts";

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

test("a second read keeps the rows on screen unless their content changed", () => {
  const item = (id, text) => ({ ...row(text), id });
  const shown = [item("a", "one"), item("b", "two")];
  assert.equal(reuseItems(shown, [item("a", "one"), item("b", "two")]), shown);
  const next = reuseItems(shown, [item("b", "two"), item("a", "edited"), item("c", "three")]);
  assert.equal(next[0], shown[1]);
  assert.deepEqual(next.map(value => value.text), ["two", "edited", "three"]);
  assert.deepEqual(reuseItems(shown, [item("a", "one")]), [shown[0]]);
});

test("snapshots drop the projects left longest ago and always keep the last one", () => {
  const snapshot = text => ({ at: 0, sessions: [], agent: "codex", states: { chat: chat({ items: [row(text)] }) } });
  const many = new Map(["a", "b", "c"].map(key => [key, snapshot(key)]));
  trimSnapshots(many, 2);
  assert.deepEqual([...many.keys()], ["b", "c"]);
  const two = (...texts) => ({ ...snapshot(""), states: Object.fromEntries(texts.map((text, i) => ["chat" + i, chat({ items: [row(text)] })])) });
  const large = new Map([["old", two("x", "x")], ["new", two("x".repeat(1000), "x")]]);
  trimSnapshots(large, 8, 1024);
  assert.deepEqual([...large.values()].map(({ states }) => Object.keys(states)), [[], ["chat0"]]);
  const shared = new Map([["old", two("x", "x")], ["new", two("x", "x")]]);
  trimSnapshots(shared, 8, 900);
  assert.deepEqual([...shared.values()].map(({ states }) => Object.keys(states)), [["chat0"], ["chat0"]]);
});
