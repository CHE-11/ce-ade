import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
async function component(name, overrides = {}, globals = {}) {
  const source = await readFile(new URL("../components/Agent/" + name + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const mocks = {
    ...overrides,
    "@/lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "./AgentMarkdown": {},
    "./AgentBrandIcon": { hasAgentBrand: () => false },
  };
  vm.runInNewContext(outputText, { ...globals, exports, require: id => mocks[id] ?? (id.startsWith("@/") ? {} : require(id)) });
  return exports;
}

const item = { id: "remote", agent: "codex", title: "Repair keyboard focus", sourceDevice: "Laptop",
  messages: [{ role: "user", text: "Where is focus?" }, { role: "assistant", text: "In the editor." }] };

test("portable rows join the same provider without changing local session lists", async () => {
  const { withSavedChats } = await component("SavedTranscripts");
  const local = [{ name: "codex", sessions: [{ name: "local" }] }];
  const merged = withSavedChats(local, [item, { ...item, id: "second", agent: "another" }]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].sessions[0].name, "local");
  assert.equal(merged[0].sessions[1].transcript, item);
  assert.equal(merged[1].sessions[0].transcript.id, "second");
  assert.equal(local[0].sessions.length, 1);
});

test("both panels open directly and keep sharing details on right-click", async () => {
  const { SavedChatRow } = await component("SavedChatRow");
  for (const style of [undefined, { height: "22px" }]) {
    const row = renderToStaticMarkup(createElement(SavedChatRow, { id: "row", item, style, grouped: false }));
    assert.match(row, /Repair keyboard focus/);
    assert.match(row, /Open synced chat/);
    assert.doesNotMatch(row, /aria-haspopup|Summarize|Where is focus|>Continue</);
  }
});

test("synced chats show the small provider icon beside the computer", async () => {
  const { SavedChatRow } = await component("SavedChatRow");
  const row = renderToStaticMarkup(createElement(SavedChatRow, { id: "row", item, grouped: false, computerName: "Laptop" }));
  const provider = row.slice(row.indexOf('id="row-computer"'), row.indexOf('id="row-computer-icon"'));
  assert.match(provider, /id="row-icon"/);
  assert.match(provider, /mr-0\.5 size-\[0\.8em\]/);
});

test("a closed continuation stays out of Projects along with its local ancestor", async () => {
  const { loadSavedChats, withSavedChats } = await component("SavedTranscripts", {
    "@/lib/git-client": { savedChats: (_, records, __, tree) => {
      assert.equal(tree, true);
      assert.deepEqual(Array.from(records, pair => pair.join("/")), ["codex/old", "codex/other", "codex/closed"]);
      return [{ ...item, archived: true, replacedRecords: ["old"] }];
    } },
  });
  const local = [{ name: "codex", sessions: [{ recordId: "old" }, { recordId: "other" }], closedRecords: ["closed"] }];
  const saved = await loadSavedChats("project", local, true);
  assert.deepEqual(Array.from(withSavedChats(local, saved, true)[0].sessions, s => s.recordId), ["other"]);
  assert.equal(withSavedChats(local, saved)[0].sessions[1].transcript, saved[0]);
});

test("synced archives hide matching open records only in Projects", async () => {
  const { withSavedChats } = await component("SavedTranscripts");
  const local = [{ name: "codex", sessions: [{ recordId: "match" }, { recordId: "keep" }] }];
  const saved = [{ ...item, archived: true, localRecord: "match" }];
  assert.deepEqual(Array.from(withSavedChats(local, saved, true)[0].sessions, s => s.recordId), ["keep"]);
  assert.equal(withSavedChats(local, saved)[0].sessions.length, 2);
});

test("archiving unloaded chats publishes the correct records for History and bulk closes", async () => {
  const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  const actions = store.slice(store.indexOf("    closeSession: async"), store.indexOf("    deleteDraftChats: async"));
  const code = ts.transpileModule("({" + actions + "})", { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const saved = [];
  const closed = [];
  const state = { project: "A", active: { agent: "other" }, sessions: [] };
  const noop = () => {};
  Object.assign(state, vm.runInNewContext(code.outputText, {
    get: () => state, pendingSession: new Map(), activityKey: noop, sessionsFor: noop, sessionKey: noop,
    agentSessions: async project => [{ name: "chat", recordId: project + "-record" }],
    closeAgentSession: noop, saveChatProjects: noop, scopeKey: noop,
    noteClosed: (project, agent, names, reason) => closed.push([project, agent, ...names, reason]),
    transcriptDestination: noop, saveTranscript: (_, project, agent, record) => saved.push([project, agent, record]),
  }));
  await state.closeSession("codex", "chat");
  await state.closeChats("B", "codex", ["chat"]);
  assert.deepEqual(saved, [["A", "codex", "A-record"], ["B", "codex", "B-record"]]);
  assert.deepEqual(closed, [["A", "codex", "chat", "archive"], ["B", "codex", "chat", "archive"]]);
});

test("an archive received while a project is expanded leaves only the History row", async () => {
  const events = new EventTarget();
  const { watchSavedChats, withSavedChats } = await component("SavedTranscripts", {
    "@tauri-apps/api/event": { listen: async (event, fn) => {
      events.addEventListener(event, fn);
      return () => events.removeEventListener(event, fn);
    } },
  }, { window: events, setInterval, clearInterval });
  let saved = [item];
  let archived = false;
  const stop = watchSavedChats(() => { saved = [{ ...item, archived }]; });
  try {
    assert.equal(withSavedChats([], saved, true).length, 1);
    archived = true;
    events.dispatchEvent(new Event("agent-transcripts-changed"));
    assert.equal(withSavedChats([], saved, true).length, 0);
    assert.equal(withSavedChats([], saved)[0].sessions[0].transcript.id, item.id);
  } finally {
    stop();
  }
});

test("a continued chat replaces only its local ancestor", async () => {
  const { withSavedChats } = await component("SavedTranscripts");
  const local = [{ name: "codex", sessions: [{ recordId: "old" }, { recordId: "other" }] }];
  const merged = withSavedChats(local, [{ ...item, replacedRecords: ["old"] }]);
  assert.deepEqual(Array.from(merged[0].sessions, s => s.recordId), ["other", ""]);
  assert.equal(local[0].sessions.length, 2);
});
