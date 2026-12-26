import assert from "node:assert/strict";
import test from "node:test";
import { chatTabInsertIndex } from "./chat-tab-order.ts";

const chat = (session, agent = "claude") => ({ agent, session });
const agentTab = (session, agent = "claude", extra = {}) => ({ kind: "agent", agent, session, ...extra });
const fileTab = (extra = {}) => ({ kind: "file", ...extra });

test("inserts a closed chat between its open neighbors in tree order", () => {
  const tree = [chat("c0"), chat("c1"), chat("c2"), chat("c3")];
  const tabs = [agentTab("c0"), agentTab("c3")];
  assert.equal(chatTabInsertIndex(tree, chat("c1"), tabs), 1);
  assert.equal(chatTabInsertIndex(tree, chat("c2"), tabs), 1);
});

test("inserts before the first open successor when no earlier tree chat is open", () => {
  const tree = [chat("c0"), chat("c1"), chat("c2"), chat("c3")];
  assert.equal(chatTabInsertIndex(tree, chat("c0"), [agentTab("c2"), agentTab("c3")]), 0);
  assert.equal(chatTabInsertIndex(tree, chat("c0"), [fileTab(), agentTab("c2"), agentTab("c3")]), 1);
});

test("inserts right after the nearest open predecessor when no later tree chat is open", () => {
  const tree = [chat("c0"), chat("c1"), chat("c2")];
  assert.equal(chatTabInsertIndex(tree, chat("c2"), [agentTab("c0"), agentTab("c1")]), 2);
  assert.equal(chatTabInsertIndex(tree, chat("c1"), [agentTab("c0"), fileTab()]), 1);
});

test("respects pinned tabs so an unpinned chat is never inserted into the pinned prefix", () => {
  const tree = [chat("c0"), chat("c1"), chat("c2")];
  assert.equal(
    chatTabInsertIndex(tree, chat("c0"), [agentTab("c2", "claude", { pinned: true }), agentTab("c1")]),
    1,
  );
  assert.equal(
    chatTabInsertIndex(tree, chat("c1"), [
      agentTab("c0", "claude", { pinned: true }),
      agentTab("c2", "claude", { pinned: true }),
      fileTab(),
    ]),
    2,
  );
});

test("uses the nearest tree predecessor even if open tabs were manually reordered", () => {
  const tree = [chat("c0"), chat("c1"), chat("c2"), chat("c3")];
  const tabs = [agentTab("c3"), agentTab("c0"), agentTab("c2")];
  assert.equal(chatTabInsertIndex(tree, chat("c1"), tabs), 2);
});

test("distinguishes identical session names across different agents", () => {
  const tree = [chat("main", "claude"), chat("main", "codex"), chat("second", "codex")];
  const tabs = [agentTab("main", "claude"), agentTab("second", "codex")];
  assert.equal(chatTabInsertIndex(tree, chat("main", "codex"), tabs), 1);
});

test("returns undefined when no open agent tabs match or target is not in the tree", () => {
  const tree = [chat("c0"), chat("c1")];
  assert.equal(chatTabInsertIndex(tree, chat("c0"), []), undefined);
  assert.equal(chatTabInsertIndex(tree, chat("c0"), [fileTab()]), undefined);
  assert.equal(chatTabInsertIndex(tree, chat("missing"), [agentTab("c0")]), undefined);
});
