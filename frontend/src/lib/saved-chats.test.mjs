import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
async function component(name) {
  const source = await readFile(new URL("../components/Agent/" + name + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const mocks = {
    "@/lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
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

test("both lists keep the transcript and continuation choices inside the dialog", async () => {
  const { SavedChatRow, SavedChatDialog } = await component("SavedChatRow");
  for (const style of [undefined, { height: "22px" }]) {
    const row = renderToStaticMarkup(createElement(SavedChatRow, { id: "row", item, style, grouped: false }));
    assert.match(row, /Repair keyboard focus/);
    assert.match(row, /aria-haspopup="dialog"/);
    assert.match(row, /id="row-offline"/);
    assert.doesNotMatch(row, /Summarize|Where is focus|>Continue</);
  }
  const render = (item, enabled) => renderToStaticMarkup(createElement(SavedChatDialog, { id: "chat", item, enabled }));
  const dialog = render(item, true);
  assert.match(dialog, /Where is focus\?[\s\S]*In the editor\./);
  assert.match(dialog, />Cancel<.*>Continue<.*>Summarize and Continue</);
  assert.doesNotMatch(dialog, /disabled=/);
  for (const html of [render(item, false), render({ ...item, messages: [] }, true)]) {
    assert.equal(html.match(/disabled=/g)?.length, 2);
  }
});
