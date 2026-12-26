import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import * as zustand from "zustand";
import { transcriptPrompt } from "./transcript-prompt.ts";

const source = await readFile(new URL("./stores/ai-chat.ts", import.meta.url), "utf8");
test("existing chats export only for enabled agents in the current project and folder", async () => {
  const code = await readFile(new URL("./use-transcript-sync.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const events = new EventTarget();
  const calls = [];
  const info = { path: "config", autoTranscripts: false };
  let dispose;
  const modules = {
    react: { useEffect: effect => { dispose = effect(); } },
    "./stores/agents": { useAgents: select => select({ runtime: { builtinAgents: ["a", "b"] } }) },
    "./stores/settings": { useSettings: select => select({ agents: { enabledAgents: ["b"], customAgents: [] } }) },
    "./agent-models": { selectableAgents: (names, enabled) => names.filter(name => enabled.includes(name)) },
    "./git-client": { transcriptSettings: async () => info, agentTranscripts: async (...args) => calls.push(args) },
  };
  const api = {};
  new Function("exports", "require", "window", outputText)(api, name => modules[name], events);
  api.useTranscriptSync("one", "config");
  await Promise.resolve();
  assert.equal(calls.length, 0);
  info.autoTranscripts = true;
  events.dispatchEvent(new Event("transcript-settings-changed"));
  await Promise.resolve();
  assert.deepEqual(calls, [["one", ["b"], undefined, undefined, "config"]]);
  events.dispatchEvent(new Event("transcript-settings-changed"));
  dispose();
  api.useTranscriptSync("two", "different");
  await Promise.resolve();
  assert.equal(calls.length, 1);
  dispose();
});

const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

const chat = { id: "same", project: "project:one", revision: "a", title: "Original", messages: [] };
const next = { ...chat, revision: "b", messages: [{ text: "remote" }] };
function sidebar(overrides = {}) {
  const modules = {
    zustand,
    "./settings": { useSettings: { getState: () => ({ settings: { settingsFolder: "shared" } }) } },
    "../chat-client": {
      aiChatList: async () => [next],
      aiChatLoad: async () => next,
      ...overrides,
    },
  };
  const api = {};
  new Function("require", "exports", "window", outputText)(id => modules[id] ?? {}, api, new EventTarget());
  const store = api.useAiChat;
  store.setState({ status: { keys: [] }, conversation: chat, draft: "unsent", attachments: [{ path: "local" }], project: "D:/checkout" });
  return store;
}

test("sidebar receives a new revision with the same timestamp and keeps local input", async () => {
  const store = sidebar();
  await store.getState().refresh(true);
  const state = store.getState();
  assert.equal(state.conversation, next);
  assert.equal(state.draft, "unsent");
  assert.equal(state.attachments[0].path, "local");
});

test("late loads cannot replace an active reply, another thread or another project", async () => {
  for (const change of [{ turnId: "running" }, { phase: "waiting" }, { project: "other" }, { openingId: "other" }]) {
    const loaded = Promise.withResolvers();
    const started = Promise.withResolvers();
    const store = sidebar({ aiChatLoad: () => { started.resolve(); return loaded.promise; } });
    const work = store.getState().refresh(true);
    await started.promise;
    store.setState(change);
    loaded.resolve(next);
    await work;
    assert.equal(store.getState().conversation, chat);
  }
});

test("a delayed directory listing cannot undo a deletion or clear the draft", async () => {
  const stale = Promise.withResolvers();
  let count = 0;
  const store = sidebar({ aiChatList: () => count++ ? [] : stale.promise });
  const pending = store.getState().refresh(true);
  await store.getState().refresh(true);
  stale.resolve([next]);
  await pending;
  assert.deepEqual(store.getState().history, []);
  assert.equal(store.getState().conversation, null);
  assert.equal(store.getState().draft, "unsent");
});

async function sharing(failure = Error("Offline")) {
  const source = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("const transcriptDestinations ="), source.indexOf("import { commandKey"));
  const parent = source.slice(source.indexOf("function sharedParent("));
  const compiled = ts.transpileModule(body + parent + "\nexport { saveTranscript, retryTranscripts };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const preferences = { path: "sync", autoTranscripts: true };
  const entries = new Map();
  const calls = [];
  const store = { project: "project", states: {}, select: (agent, name) => store.active = { agent, name } };
  const api = {};
  let online = false;
  const bindings = {
    exports: api,
    transcriptPrompt,
    transcriptSettings: async () => preferences,
    agentTranscripts: async (...args) => {
      calls.push(args);
      if (!online) throw failure;
    },
    readState: (key, fallback) => entries.get(key) ?? fallback,
    writeState: (key, value) => entries.set(key, value),
    stateEntries: prefix => [...entries].filter(([key]) => key.startsWith(prefix)),
    useAgents: { getState: () => store, setState: update => Object.assign(store, update) },
    sessionKey: (agent, name) => agent + name,
    emptySession: () => ({ queue: [] }),
  };
  new Function(...Object.keys(bindings), compiled.outputText)(...Object.values(bindings));
  return { api, calls, entries, preferences, store, online: () => { online = true; } };
}

test("a new chat waits quietly for messages and syncs when they arrive", async () => {
  const { api, calls, entries, store, online } = await sharing("Session messages are not available yet.");
  await api.saveTranscript(Promise.resolve("sync"), "project", "agent", "record");
  assert.equal(store.notice, undefined);
  online();
  api.retryTranscripts();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal([...entries.values()].filter(Boolean).length, 0);
});

test("agent retry stays bound to the intended folder, project and sharing preference", async () => {
  const { api, calls, entries, preferences, store, online } = await sharing();
  await api.saveTranscript(Promise.resolve("sync"), "project", "agent", "record", "model");
  assert.equal(calls.length, 1);
  assert.match(store.notice, /pending/);
  online();
  const retry = async () => { api.retryTranscripts(); await new Promise(resolve => setImmediate(resolve)); };
  preferences.path = "elsewhere";
  await retry();
  preferences.path = "sync";
  preferences.autoTranscripts = false;
  await retry();
  preferences.autoTranscripts = true;
  store.project = "other";
  await retry();
  assert.equal(calls.length, 1);
  store.project = "project";
  await retry();
  await retry();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 5), ["project", ["agent"], "record", "model", "sync"]);
  assert.equal([...entries.values()].filter(Boolean).length, 0);
  assert.equal(store.notice, null);
});

test("a transcript conflict clears the retry queue instead of repeating on focus", async () => {
  const conflict = "Transcript conflict. Both the local session and saved copy have been preserved.";
  const { api, calls, entries, store } = await sharing(conflict);
  await api.saveTranscript(Promise.resolve("sync"), "project", "agent", "record");
  assert.equal(calls.length, 1);
  assert.equal(store.notice, conflict);
  assert.equal([...entries.values()].filter(Boolean).length, 0);
  api.retryTranscripts();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
});

test("a title update queued during transcript export publishes immediately afterward", async () => {
  const { api, calls, entries, online } = await sharing();
  online();
  const args = [Promise.resolve("sync"), "project", "agent", "record"];
  await Promise.all([api.saveTranscript(...args, "model"), api.saveTranscript(...args)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 5), ["project", ["agent"], "record", undefined, "sync"]);
  assert.equal([...entries.values()].filter(Boolean).length, 0);
});

test("opening a synced chat restores all turns, keeps mentions and sends nothing", async () => {
  const { api, calls, store } = await sharing();
  const item = { agent: "agent", id: "origin", messages: [
    { role: "user", text: "@src/app.ts @review\nWhat changed?" },
    { role: "assistant", text: "**Details**" + "x".repeat(20000) },
  ] };
  assert.equal(api.continueTranscript("other", item), null);
  assert.equal(api.continueTranscript("project", item), "synced-origin");
  assert.equal(store.composerDraft, undefined);
  const session = store.states["agentsynced-origin"];
  assert.deepEqual(session.items.map(row => row.kind), ["user", "message"]);
  assert.deepEqual(session.items.map(row => row.text), item.messages.map(row => row.text));
  assert.equal(api.syncedPrompt(undefined, "reply"), "reply");
  const prompt = api.syncedPrompt(session.synced, "reply");
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf("{"), prompt.indexOf("\n"))).messages, item.messages);
  assert.ok(prompt.endsWith("\n\nreply"));
  session.running = {};
  api.continueTranscript("project", item);
  assert.equal(store.states["agentsynced-origin"], session);
  assert.equal(calls.length, 0);
});
