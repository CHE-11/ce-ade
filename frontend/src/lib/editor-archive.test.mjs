import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { archiveMenuTabIds, archiveTabIds, canArchiveTabs, chatsToArchive } from "./editor-archive.ts";

const tabs = {
  chat: { kind: "agent", agent: "pi", session: "chat-1" },
  other: { kind: "agent", agent: "claude", session: "chat-2" },
  file: { kind: "file" },
  pinned: { kind: "agent", agent: "pi", session: "chat-3", pinned: true },
};

test("Ctrl+Shift+W archives the current selection, or the active tab when nothing is selected", () => {
  assert.deepEqual(archiveTabIds(["chat", "file", "other"], ["file", "other"], "chat", tabs), ["file", "other"]);
  assert.deepEqual(archiveTabIds(["chat", "file"], [], "chat", tabs), ["chat"]);
  assert.deepEqual(archiveTabIds(["pinned", "chat"], ["pinned"], "pinned", tabs), []);
  assert.deepEqual(archiveTabIds(["pinned", "chat"], ["pinned"], "chat", tabs), ["chat"]);
});

test("the tab menu archives the opened tab, or every unpinned selected tab", () => {
  assert.deepEqual(archiveMenuTabIds("chat", [], tabs), ["chat"]);
  assert.deepEqual(archiveMenuTabIds("other", ["chat", "file", "other"], tabs), ["chat", "file", "other"]);
  assert.deepEqual(archiveMenuTabIds("pinned", ["pinned"], tabs), []);
});

test("archive is available when the targets include an agent chat", () => {
  assert.equal(canArchiveTabs(["file"], tabs), false);
  assert.equal(canArchiveTabs(["file", "chat"], tabs), true);
  assert.equal(canArchiveTabs(["pinned"], tabs), false);
});

test("chats to archive are grouped by agent and skip files and pinned tabs", () => {
  const grouped = chatsToArchive([tabs.chat, tabs.file, tabs.other, tabs.pinned, tabs.chat]);
  assert.deepEqual([...grouped.entries()], [
    ["pi", ["chat-1"]],
    ["claude", ["chat-2"]],
  ]);
});

test("Close and archive tab is bound to Ctrl+Shift+W", async () => {
  const source = await readFile(new URL("./shortcuts.ts", import.meta.url), "utf8");
  assert.match(source, /\{ id: "close-archive-tab", label: "Close and archive tab", group: "File", binding: "Mod\+Shift\+W" \}/);
});
