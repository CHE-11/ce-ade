import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import * as drafts from "./project-chat-drafts.ts";

const js = ts.transpileModule(await readFile(new URL("./unused-chats.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const hoursAgo = hours => new Date(Date.now() - hours * 3_600_000).toISOString();
const chat = (name, extra) => ({ name, recordId: "id-" + name, empty: true, closed: false, title: null, requestSummary: null, lastUsedAt: hoursAgo(2), ...extra });

function load({ tabs = [], saved = {}, secondary = false, store = {}, refuse = [] } = {}) {
  const asked = [];
  const state = {
    project: "open", active: { agent: "codex", name: "main" }, attachments: {}, projectSessions: () => ({}),
    discardChats: async (project, agent, rows, unused) => {
      const names = rows.filter(unused).map(row => row.name);
      asked.push(...names);
      return names.filter(name => !refuse.includes(name));
    },
    ...store,
  };
  const modules = {
    "./paths": { projectKey: path => path, sameProject: (a, b) => a === b },
    "./project-chat-drafts": drafts,
    "./stores/agents": {
      composerDraftKey: (...parts) => parts.join("/"), sessionKey: (agent, name) => agent + "/" + name,
      savedPlans: (...parts) => saved["plans/" + parts.join("/")] ?? {},
      useAgents: { getState: () => state },
    },
    "./stores/editor": { listedAgentTabs: () => tabs },
    "./workspace-state": { readState: (key, fallback) => saved[key] ?? fallback, secondaryWindow: () => secondary },
  };
  const exports = {};
  new Function("require", "exports", js)(name => modules[name], exports);
  const run = (rows, project = "open") => exports.discardAbandonedChats(project, [{ name: "codex", sessions: rows }]);
  return { ...exports, run, asked, state };
}

test("only old chats that nobody used are deleted", async () => {
  const { run, asked } = load({
    tabs: [{ agent: "codex", session: "tab" }, { agent: "claude", session: "unused" }],
    saved: { "open/codex/draft": "Fix it", "open/codex/unused": " \n" },
    store: { attachments: { "codex/context": { context: [{}], media: [] }, "codex/image": { context: [], media: [{}] } } },
  });
  assert.equal(await run([
    chat("unused"), chat("tab"), chat("draft"), chat("context"), chat("image"), chat("main"),
    chat("sent", { empty: false }), chat("unknown", { empty: undefined }), chat("named", { title: "Mine" }), chat("asked", { requestSummary: "Fix" }),
    chat("new", { lastUsedAt: hoursAgo(0.5) }), chat("undated", { lastUsedAt: null }), chat("closed", { closed: true }), chat("unsaved", { recordId: "" }),
  ]), true);
  assert.deepEqual(asked, ["unused"]);
});

test("a plan alone keeps an unsent chat visible and out of the deletion queue", async () => {
  const { run, asked, isAbandoned } = load({ saved: {
    "plans/other/codex/linked": { active: { linkedPath: "missing.md", markdown: "" } },
    "plans/other/codex/managed": { active: { markdown: "# Notes" } },
  } });
  const rows = [chat("linked"), chat("managed")];
  for (const row of rows) assert.equal(isAbandoned("other", "codex", row, []), false);
  assert.equal(await run(rows, "other"), false);
  assert.deepEqual(asked, []);
});

test("a window without the saved tabs deletes nothing", async () => {
  const { run, asked } = load({ secondary: true });
  assert.equal(await run([chat("unused")]), false);
  assert.deepEqual(asked, []);
});

test("a chat opened while the cleanup runs is kept", async () => {
  const tabs = [];
  const { run, state } = load({ tabs });
  let still;
  state.discardChats = async (_project, _agent, rows, unused) => {
    tabs.push({ agent: "codex", session: "unused" });
    still = unused(rows[0]);
    return [];
  };
  assert.equal(await run([chat("unused")]), false);
  assert.equal(still, false);
});

test("a chat in use elsewhere is not asked about on every refresh, and calls share one run", async () => {
  const { run, asked } = load({ refuse: ["kept"] });
  assert.equal(await run([chat("kept")]), false);
  assert.equal(await run([chat("kept")]), false);
  assert.deepEqual(asked, ["kept"]);
  assert.deepEqual(await Promise.all([run([chat("a")]), run([chat("a")])]), [true, true]);
  assert.deepEqual(asked, ["kept", "a"]);
});
