import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const libraries = {};
for (const name of ["knowledge-vault", "knowledge-layout", "knowledge-recent", "knowledge-nav", "paths", "tree", "cn"]) {
  libraries["@/lib/" + name] = await import("./" + name + ".ts");
}
hooks.deregister();

async function component(name, mocks = {}) {
  const source = await readFile(new URL("../components/KnowledgeMode/" + name + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: id => mocks[id] ?? libraries[id] ?? (id.startsWith(".") || id.startsWith("@") ? {} : require(id)),
  });
  return exports[name];
}

const KnowledgeVaultDialog = await component("KnowledgeVaultDialog");
let picker, dialog, picked;
const roots = [];
const created = [];
const KnowledgeMode = await component("KnowledgeMode", {
  "./useVault": { useVault: () => ({ notes: [] }) },
  "./KnowledgeModeEditor": { knowledgeDirty: () => false },
  "@/lib/knowledge-completion": { wikiFiles: () => [] },
  "@tauri-apps/plugin-dialog": { open: async () => picked },
  "@/lib/workbench-client": {
    createFolder: async (parent, name) => {
      if (name === "Taken") throw new Error("Already exists");
      created.push([parent, name]);
    },
  },
  "./KnowledgeVaultDialog": {
    KnowledgeVaultDialog(props) {
      picker = props;
      dialog = KnowledgeVaultDialog(props);
      return dialog;
    },
  },
});

function render(props) {
  return renderToStaticMarkup(createElement(KnowledgeMode, { visible: true, onRootChange: root => roots.push(root), ...props }));
}

test("only the required vault dialog renders until the workspace opens", () => {
  assert.equal(render({ visible: false }), "");
  const html = render();
  assert.match(html, /^<dialog .*aria-modal="true"/);
  assert.match(html, /Select a vault/);
  assert.match(html, /Open vault/);
  assert.match(html, /Create vault/);
  assert.doesNotMatch(html, /knowledge-mode|knowledge-left-rail|Close|Cancel/);
  const cancel = new Event("cancel", { cancelable: true });
  dialog.props.onCancel(cancel);
  assert.equal(cancel.defaultPrevented, true);
  const opening = render({ root: "/notes" });
  assert.match(opening, /Opening vault/);
  assert.doesNotMatch(opening, /<button|knowledge-mode/);
});

test("canceling the picker and failed creation keep the root unset, then creation opens the new folder", async () => {
  render();
  picked = null;
  await picker.onOpen();
  await picker.onOpen("Drafts");
  picked = "/notes";
  await picker.onOpen("Taken");
  assert.deepEqual(roots, []);
  await picker.onOpen("Drafts");
  await picker.onOpen();
  assert.deepEqual(created, [["/notes", "Drafts"]]);
  assert.deepEqual(roots, ["/notes/Drafts", "/notes"]);
});
