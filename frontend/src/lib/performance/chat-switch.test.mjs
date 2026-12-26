import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { create } from "zustand";
import * as retention from "./history-retention.ts";

const source = await readFile(new URL("../stores/agents.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

/** The real agent store. Everything that it imports and this file does not name does nothing. */
function setup({ runningTurns = async () => [], text = name => "saved " + name, rows = 1, paged = false } = {}) {
  const reads = [], copies = [];
  const saved = new Map();
  const idle = { getState: () => new Proxy({}, { get: () => () => undefined }), subscribe() {} };
  const read = async (project, name, recordId, known) => {
    reads.push([project, name, recordId]);
    const revision = text(name);
    if (known === revision) return { unchanged: true };
    copies.push(name);
    return { revision, older: paged ? { message: 3, part: 0, id: "older" } : undefined,
      entries: Array.from({ length: rows }, (_, i) => ({ kind: "message", id: "history-0-" + i, text: text(name) })) };
  };
  const modules = {
    zustand: { create },
    "../performance/history-retention": retention,
    "../performance/profiler": { profiling: false },
    "../paths": { projectKey: path => path, sameProject: (a, b) => a === b, newId: kind => kind + "-new" },
    "../workspace-state": {
      readState: (key, fallback) => saved.get(key) ?? fallback, writeState: (key, value) => saved.set(key, value), stateEntries: () => [],
    },
    "./settings": { useSettings: { getState: () => ({ agents: { cacheChatPages: paged, defaultAgent: "codex", models: {}, thinking: {} } }), subscribe() {} } },
    "./editor": { useEditor: { getState: () => ({ tabs: {} }), subscribe() {} } },
    "../agent-models": { agentEnabled: () => true },
    "../agent-work-modes": { workModeOf: id => ({ id: id ?? "agent" }) },
    "../transcript-prompt": { transcriptPrompt: text => ({ text, labels: [] }) },
    "../agent-activity": { activityKey: (...parts) => parts.join("|") },
    "../agent-client": {
      runningAgentTurns: runningTurns,
      agentSessions: async () => [],
      listAgentPlans: async () => [],
      agentSessionHistory: (project, agent, name, limit, recordId, known) => read(project, name, recordId, known),
      agentHistoryPage: (project, agent, name, recordId, cursor, known) => read(project, name, recordId, known),
    },
    "../git-client": { activeSwarm: async () => null, activeCheap: async () => null },
  };
  const api = {};
  const stub = new Proxy({}, { get: (_, key) => String(key).startsWith("use") ? idle : () => undefined });
  new Function("require", "exports", "window", outputText)(id => modules[id] ?? stub, api, { setTimeout, clearTimeout, addEventListener() {} });
  const state = api.useAgents.getState;
  const texts = name => state().states[api.sessionKey("codex", name)]?.items.map(item => item.text);
  return { api, state, reads, copies, saved, texts };
}

test("a project switch reads only the chat that was clicked, by its record", async () => {
  const { state, reads, copies, saved, texts } = setup();
  saved.set("agent:one", { agent: "codex", name: "last" });
  state().setProject("one", { agent: "codex", name: "clicked", recordId: "record" });
  state().select("codex", "clicked", "record");
  await settle();
  assert.deepEqual(copies, ["clicked"]);
  assert.ok(reads.every(read => read.join() === "one,clicked,record"));
  assert.deepEqual(texts("clicked"), ["saved clicked"]);
  assert.deepEqual(saved.get("agent:one"), { agent: "codex", name: "clicked" });
  state().setProject("two");
  state().setProject("one");
  assert.equal(state().active.name, "clicked");
});

test("switching back shows the transcript at once and keeps unchanged rows", async () => {
  let reply = "before";
  const { api, state, copies, texts } = setup({ text: () => reply });
  const chat = { agent: "codex", name: "chat", recordId: "record" };
  const items = () => state().states[api.sessionKey("codex", "chat")].items;
  state().setProject("one", chat);
  await settle();
  const first = items();
  for (const project of ["two", "three", "four"]) state().setProject(project);
  state().setProject("one", chat);
  assert.equal(items(), first);
  await settle();
  assert.equal(items(), first);
  state().setProject("two");
  reply = "after";
  state().setProject("one", chat);
  assert.deepEqual(texts("chat"), ["before"]);
  await settle();
  assert.deepEqual(texts("chat"), ["after"]);
  assert.equal(copies.filter(name => name === "chat").length, 2);
});

for (const paged of [false, true]) test("a long chat is kept too, and an unchanged one is not copied again" + (paged ? " with cached pages" : ""), async () => {
  const { api, state, copies, texts } = setup({ rows: 1500, paged });
  const chat = { agent: "codex", name: "long", recordId: "record" };
  state().setProject("one", chat);
  await settle();
  state().setProject("two");
  state().setProject("one", chat);
  assert.equal(texts("long").length, 1500);
  await settle();
  assert.equal(texts("long").length, 1500);
  assert.equal(state().states[api.sessionKey("codex", "long")].older?.message, paged ? 3 : undefined);
  // Opening other chats in between must not push this one out.
  for (const name of ["b", "c"]) {
    state().setProject("two");
    state().setProject("one", { agent: "codex", name, recordId: name });
    await settle();
  }
  state().setProject("two");
  state().setProject("one", chat);
  assert.equal(texts("long").length, 1500);
  await settle();
  assert.deepEqual(copies.filter(name => name !== "main"), ["long", "b", "c"]);
});

test("a slow agent service does not hold the saved messages back or hide a reply that lands meanwhile", async () => {
  let answer, reply = "partial";
  const { state, texts } = setup({ runningTurns: () => new Promise(resolve => { answer = resolve; }), text: () => reply });
  state().setProject("one", { agent: "codex", name: "chat", recordId: "record" });
  await settle();
  assert.deepEqual(texts("chat"), ["partial"]);
  reply = "finished";
  answer([]);
  await settle(20);
  assert.deepEqual(texts("chat"), ["finished"]);
});

test("an early read never lands in a project opened after it", async () => {
  const { state, texts } = setup({ runningTurns: () => new Promise(() => {}), text: () => "from " + state().project });
  state().setProject("one", { agent: "codex", name: "chat", recordId: "a" });
  state().setProject("two", { agent: "codex", name: "chat", recordId: "b" });
  const before = texts("chat");
  await settle();
  assert.deepEqual(before, []);
  assert.deepEqual(texts("chat"), ["from two"]);
});
