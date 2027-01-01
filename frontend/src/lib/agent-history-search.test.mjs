import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "./workspace-state") {
      return next("data:text/javascript,export const readState = () => {}, writeState = () => {}");
    }
    return next(["./paths", "./tree", "./agent-summary", "./explorer-view"].includes(name) ? name + ".ts" : name, context);
  },
});
const { historyChatScore, compareHistoryStamp, historyTimeline } = await import("./agent-history-search.ts");
hooks.deregister();

const chat = (title, extra = {}) => ({ title, name: extra.name ?? "chat-1", requestSummary: extra.requestSummary ?? null, transcript: extra.transcript });

test("fuzzy chat search matches skipped letters, compact names, and one-character typos", () => {
  assert.ok(historyChatScore(chat("Added Hello World to Untitled.txt"), "Grok Build", "hlw") > 0);
  assert.ok(historyChatScore(chat("Claude Code connection test"), "Anthropic", "conection") > 0);
  assert.ok(historyChatScore(chat("Test Workspace Project Overview"), "OpenAI", "wrksp") > 0);
  assert.equal(historyChatScore(chat("Claude Code connection test"), "Anthropic", "zzzz"), 0);
});

test("chat search still matches provider, summary, and saved device names", () => {
  assert.ok(historyChatScore(chat("New Chat"), "OpenAI", "openai") > 0);
  assert.ok(historyChatScore(chat("", { requestSummary: "Fix the login redirect" }), "Codex", "login") > 0);
  assert.ok(historyChatScore(chat("Shared notes", { transcript: { sourceDevice: "Studio PC" } }), "Claude", "studio") > 0);
});

test("date sort keeps unknown stamps last in both directions", () => {
  assert.ok(compareHistoryStamp("2026-12-26T10:00:00Z", "2026-12-25T10:00:00Z", false) < 0);
  assert.ok(compareHistoryStamp("2026-12-26T10:00:00Z", "2026-12-25T10:00:00Z", true) > 0);
  assert.ok(compareHistoryStamp(null, "2026-12-25T10:00:00Z", false) > 0);
  assert.ok(compareHistoryStamp(null, "2026-12-25T10:00:00Z", true) > 0);
});

test("API chats and agents share chronological order, including offset timestamps and unknown dates", () => {
  const groups = [{ name: "codex", sessions: [
    { name: "before", lastUsedAt: "2026-12-25T11:00:00+02:00" },
    { name: "after", lastUsedAt: "2026-12-25T11:00:00Z" },
  ] }];
  const api = [{ id: "before", updatedAt: Date.parse("2026-12-25T10:00:00Z") }, { id: "unknown", updatedAt: 0 }];
  const order = oldest => historyTimeline(groups, api, oldest).map(row =>
    row.kind === "chat" ? "chat:" + row.chat.id : row.session.name);
  assert.deepEqual(order(false), ["after", "chat:before", "before", "chat:unknown"]);
  assert.deepEqual(order(true), ["before", "chat:before", "after", "chat:unknown"]);
});
