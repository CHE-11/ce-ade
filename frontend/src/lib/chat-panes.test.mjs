import assert from "node:assert/strict";
import test from "node:test";
import { moveTabs, panes, positions, resize, syncLayout, reorderPane } from "./chat-panes.ts";
import { tabReference } from "./stores/chat-mode.ts";

const start = { kind: "pane", id: "chat", tabs: ["chat1", "file", "terminal", "browser"], active: "chat1" };

test("nested chat splits keep one owner per tab and resize within the parent", () => {
  const right = moveTabs(start, ["file", "terminal"], "chat", "right");
  const bottom = moveTabs(right, ["terminal"], right.second.id, "down");
  const adjusted = resize(bottom, bottom.second.id, 0.7);
  assert.deepEqual(panes(adjusted).map(p => p.active), ["chat1", "file", "terminal"]);
  assert.deepEqual([...positions(adjusted).groups.values()].at(-1), { x: 50, y: 70, width: 50, height: 30 });
  const merged = moveTabs(adjusted, ["terminal"], "chat", undefined, 1);
  assert.deepEqual(panes(merged).map(p => p.tabs), [["chat1", "terminal", "browser"], ["file"]]);
  assert.equal(merged.second.kind, "pane");
  assert.equal(resize(merged, merged.id, 2).ratio, .85);
});

test("new tabs follow focus, closing the last tab collapses its pane and reordering keeps focus", () => {
  const left = moveTabs(start, ["file"], "chat", "left");
  const next = syncLayout(left, [...start.tabs, "draft"], "draft", "file");
  assert.deepEqual(next.first.tabs, ["file", "draft"]);
  const ordered = reorderPane(next, next.first, ["draft", "file"]);
  assert.equal(ordered.first.active, "draft");
  assert.equal(syncLayout(ordered, [...start.tabs, "draft"], "draft", "draft"), ordered);
  const collapsed = syncLayout(ordered, ["chat1", "terminal", "browser"], "chat1", "draft");
  assert.deepEqual(collapsed, left.second);
});

test("inline tab references are non-empty, bounded and keep the end of terminal output", () => {
  assert.throws(() => tabReference("a", "Draft", "  "), /no text/);
  const item = tabReference("term", "Terminal · a/b", "x".repeat(90000) + "final line");
  assert.equal(item.path, "chat:tab-term/Terminal · a b");
  assert.ok(item.selection.length <= 80000);
  assert.ok(item.selection.endsWith("final line"));
  assert.equal(item.folder, false);
});
