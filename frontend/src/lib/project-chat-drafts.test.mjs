import test from "node:test";
import assert from "node:assert/strict";
import { hasNewChatDraft, isDraftChat, isUnusedChat, withDraftChats } from "./project-chat-drafts.ts";

const tab = { agent: "codex", session: "chat-1" };
const empty = { items: [], running: null, queue: [] };

test("the first nonblank character shows a draft and clearing it removes the provisional row", () => {
  const rows = text => withDraftChats([], hasNewChatDraft(text, empty) ? [tab] : [], "project");
  assert.deepEqual(rows(" \n"), []);
  const [group] = rows("a");
  assert.equal(group.name, "codex");
  assert.equal(group.sessions[0].draft, true);
  assert.equal(group.sessions[0].name, tab.session);
  assert.deepEqual(rows(""), []);
});

test("a saved row replaces the placeholder without duplicating or changing the cached record", () => {
  const saved = { name: tab.session, recordId: "local", title: "Named chat" };
  const groups = [{ name: tab.agent, sessions: [saved], error: null }];
  const [group] = withDraftChats(groups, [tab], "project");
  assert.deepEqual(group.sessions, [{ ...saved, draft: true }]);
  assert.equal(saved.draft, undefined);
  assert.deepEqual(withDraftChats(groups, [], "project")[0].sessions, [saved]);
  saved.requestSummary = "Sent prompt";
  assert.equal(withDraftChats(groups, [tab], "project")[0].sessions[0].draft, undefined);
});

test("replies, queued sends, running turns and rewinds are not new drafts", () => {
  for (const change of [{ items: [{}] }, { queue: [{}] }, { running: {} }, { rewind: {} }]) {
    assert.equal(hasNewChatDraft("reply", { ...empty, ...change }), false);
  }
});

test("same-name drafts stay with their agent and disappear when their tab closes", () => {
  const other = { name: "claude", sessions: [{ name: tab.session }], error: null };
  const groups = withDraftChats([other], [tab, tab], "project");
  assert.deepEqual(groups[0], other);
  assert.equal(groups[1].sessions.length, 1);
  assert.deepEqual(withDraftChats([other], [], "project"), [other]);
});

test("only a listed draft is deleted instead of archived", () => {
  assert.equal(isDraftChat({ draft: true }), true);
  assert.equal(isDraftChat({}), false);
  assert.equal(isDraftChat({ draft: false }), false);
});

test("only a saved chat with nothing sent and no name is unused", () => {
  const row = { name: tab.session, recordId: "local", title: null, requestSummary: null, empty: true };
  assert.equal(isUnusedChat(row), true);
  assert.equal(isUnusedChat(row, empty), true);
  for (const change of [{ empty: false }, { empty: undefined }, { title: "Named" }, { requestSummary: "Sent" }, { transcript: {} }]) {
    assert.equal(isUnusedChat({ ...row, ...change }), false);
  }
  // A first message can be on its way before the list is read again.
  for (const change of [{ items: [{}] }, { queue: [{}] }, { running: {} }]) {
    assert.equal(isUnusedChat(row, { ...empty, ...change }), false);
  }
});
