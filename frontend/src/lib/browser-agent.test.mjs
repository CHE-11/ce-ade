import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";

async function load(file, imports = {}) {
  const source = await readFile(new URL(file + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, require: name => imports[name], URL, crypto: webcrypto, console,
    window: { setTimeout: () => 1, clearTimeout() {}, addEventListener() {} },
  });
  return exports;
}

test("live and background tab closes survive immediate workspace reloads", async () => {
  const paths = { projectKey: path => path, sameProject: (a, b) => a === b };
  let disk = {};
  async function reload() {
    const workspace = await load("./workspace-state", {
      "./paths": { ...paths, projectOwners: new Map() },
      "./git-client": {
        workspaceState: async () => structuredClone(disk),
        saveWorkspaceState: async snapshot => { disk = structuredClone(snapshot); },
      },
    });
    await workspace.loadWorkspaceState();
    const editor = await load("./stores/editor", {
      zustand: { create: createStore },
      "../paths": paths,
      "../monaco/view-state": { dropViewState() {} },
      "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
      "../workspace-state": workspace,
    });
    return { ...editor, state: editor.useEditor.getState, flush: workspace.flushWorkspaceState };
  }
  const first = await reload();
  first.state().setProject("a");
  const id = first.state().openFile("same.ts");
  first.state().openFile("keep.ts");
  first.state().setProject("b");
  first.state().openFile("same.ts");
  await first.flush();
  first.state().closeTabs([id]);
  await Promise.resolve();
  const second = await reload();
  assert.equal(second.listedTabs("b").length, 0);
  assert.equal(second.listedTabs("a").length, 2);
  second.state().setProject("b");
  second.state().dropSavedTabs("a", [id]);
  await Promise.resolve();
  const third = await reload();
  third.state().setProject("a");
  assert.deepEqual(Array.from(third.listedTabs("a"), tab => tab.path), ["keep.ts"]);
  third.state().openFile("same.ts");
  assert.equal(third.listedTabs("a").length, 2);
});

test("background browser requests stay in the agent project while another editor has focus", async () => {
  const address = await load("./browser-address");
  const paths = { projectKey: path => path, sameProject: (a, b) => a === b };
  const saved = new Map();
  const editor = await load("./stores/editor", {
    zustand: { create: createStore },
    "../browser-address": address,
    "../paths": paths,
    "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
    "../workspace-state": {
      beforeWorkspaceFlush() {},
      async flushWorkspaceState() {},
      readState: (key, fallback) => saved.get(key) ?? fallback,
      writeState: (key, value) => saved.set(key, value),
    },
  });
  const state = editor.useEditor.getState;
  state().setProject("typing");
  const visible = state().openBrowser("https://visible.example");
  state().openAgent("codex", "writing");
  const before = state();
  const listeners = {};
  const released = [];
  const opened = [];
  let reply;
  const bridge = await load("./browser-agent", {
    "./stores/editor": editor, "./browser-address": address, "./paths": paths,
    "@tauri-apps/api/event": { async listen(name, fn) { listeners[name] = fn; return () => {}; } },
    "./browser-client": {
      browserSyncTabs() {}, retainBrowser() {}, releaseBrowser: label => released.push(label),
      browserOpen: (label, url, bounds) => opened.push({ label, url, bounds }),
      browserNavigate() {}, browserReload() {},
      browserReply: (_, result, error) => error ? reply.reject(Error(error)) : reply.resolve(result),
    },
  });
  const stop = bridge.startBrowserAgent();
  const request = (action, fields = {}) => new Promise((resolve, reject) => {
    reply = { resolve, reject };
    listeners["browser-request"]({ payload: { project: "agent", action, ...fields } });
  });
  assert.equal((await request("list")).tabs.length, 0);
  await assert.rejects(request("navigate", { key: before.tabs[visible].key, url: "https://wrong.example" }), /not open/);
  const { key } = await request("open", { url: "https://agent.example" });
  const label = address.browserLabel(key);
  // Detachment retains the same key independently of the browser view.
  bridge.retainPage("agent", key);
  bridge.retainPage("agent", key);
  assert.equal((await request("list")).tabs.filter(tab => tab.key === key).length, 1);
  assert.ok(opened[0].bounds.x + opened[0].bounds.width < 0);
  await request("show", { key });
  await request("reload", { key });
  await request("navigate", { url: "https://next.example" });
  const redirectedUrl = "https://redirect.example/callback?state=" + "a".repeat(3000);
  listeners["browser-location"]({ payload: { label, url: redirectedUrl } });
  listeners["browser-title"]({ payload: { label, title: "Redirected" } });
  const secondTab = await request("open", { url: "https://second.example" });
  const { tabs } = await request("list");
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].title, "Redirected");
  assert.equal(tabs[0].url, redirectedUrl);
  await request("close", { key: secondTab.key });
  assert.equal(released[0], address.browserLabel(secondTab.key));
  assert.equal(state().project, "typing");
  assert.equal(state().groups, before.groups);
  assert.equal(state().tabs, before.tabs);
  state().setProject("agent");
  assert.equal(editor.activeTabOf(state()).key, key);
  stop();
});
