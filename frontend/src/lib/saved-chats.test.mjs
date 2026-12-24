import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
async function component(name, overrides = {}) {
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
  vm.runInNewContext(outputText, { exports, require: id => mocks[id] ?? (id.startsWith("@/") ? {} : require(id)) });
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

test("a continued chat replaces only its local ancestor", async () => {
  const { withSavedChats } = await component("SavedTranscripts");
  const local = [{ name: "codex", sessions: [{ recordId: "old" }, { recordId: "other" }] }];
  const merged = withSavedChats(local, [{ ...item, replacedRecords: ["old"] }]);
  assert.deepEqual(Array.from(merged[0].sessions, s => s.recordId), ["other", ""]);
  assert.equal(local[0].sessions.length, 2);
});
