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
    exports, require: name => imports[name], URL, crypto: webcrypto, console, queueMicrotask, Error,
    window: { setTimeout: () => 1, clearTimeout() {}, addEventListener() {} },
  });
  return exports;
}

const editorImports = {
  zustand: { create: createStore },
  "../skills-library": { migrateSkillTab: tab => tab },
  "../sidekick-navigation": { migrateViewTab: tab => tab },
  "../interaction-metrics": { beginInteraction() {} },
  "../monaco/view-state": { dropViewState() {}, moveViewState() {} },
  "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
};

test("live and background tab closes survive immediate workspace reloads", async () => {
  const paths = { isAbsolutePath: () => false, projectKey: path => path, sameProject: (a, b) => a === b };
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
      ...editorImports,
      "../paths": paths,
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

async function agentFixture(enabled = true) {
  const address = await load("./browser-address");
  const paths = { isAbsolutePath: () => false, projectKey: path => path, sameProject: (a, b) => a === b };
  const saved = new Map();
  const editor = await load("./stores/editor", {
    ...editorImports,
    "../browser-address": address,
    "../paths": paths,
    "../workspace-state": {
      beforeWorkspaceFlush() {},
      async flushWorkspaceState() {},
      readState: (key, fallback) => saved.get(key) ?? fallback,
      writeState: (key, value) => saved.set(key, value),
    },
  });
  const state = editor.useEditor.getState;
  state().setProject("agent");
  const listeners = {};
  const released = [];
  const actions = [];
  const layouts = [];
  const dock = await load("./browser-devtools");
  const viewport = await load("./browser-viewport");
  const git = {
    async browserCapabilities() { return { supported: true, enabled, reopen: false }; },
    async browserInspector(label, open) { actions.push({ name: "inspector", label, open }); },
    async browserSurfaceLayout(label, layout) { layouts.push({ label, ...layout }); },
  };
  const client = await load("./browser-client", {
    "./performance/ipc": { async invoke(name, args) { actions.push({ name, ...args }); } },
    "./git-client": git, "./browser-devtools": dock, "./browser-viewport": viewport,
  });
  let reply;
  const bridge = await load("./browser-agent", {
    "./browser-viewport": viewport,
    "./stores/editor": editor, "./browser-address": address, "./paths": paths,
    "@tauri-apps/api/event": { async listen(name, fn) { listeners[name] = fn; return () => {}; } },
    "./browser-client": {
      ...client, browserSyncTabs() {},
      releaseBrowser(label) { released.push(label); client.releaseBrowser(label); },
      browserReply: (_, result, error) => error ? reply.reject(Error(error)) : reply.resolve(result),
    },
  });
  const stop = bridge.startBrowserAgent();
  const request = (action, fields = {}) => new Promise((resolve, reject) => {
    reply = { resolve, reject };
    listeners["browser-request"]({ payload: { project: "agent", action, ...fields } });
  });
  return { editor, state, request, stop, bridge, listeners, released, address, actions, layouts, client };
}

test("device previews follow background pages and reset without taking focus", async () => {
  const { request, stop, actions, layouts, state, editor, client, address } = await agentFixture();
  const chat = state().openAgent("codex", "writing");
  const catalog = await request("devices");
  assert.ok(catalog.devices.some(d => d.id === "iphone-16" && d.width === 393));
  const { key } = await request("open", { url: "https://agent.example" });
  const set = options => request("viewport", { key, options });
  const tools = command => request("devtools", { key, options: { command } });
  assert.equal((await tools("status")).status, "closed");
  await assert.rejects(set({ preset: "typo" }), /preset/);
  await assert.rejects(set({ width: 99, height: 500 }), /100/);
  await assert.rejects(set({ preset: "desktop", keyboard: true }), /mobile/);
  assert.equal(actions.length, 1);
  const result = await set({ preset: "iphone-16", installed: true });
  assert.equal(result.status, "ready");
  assert.equal(result.environment.top, 59);
  assert.equal(layouts.at(-1).viewport.width, 393);
  assert.equal(layouts.at(-1).page.width, 393);
  assert.equal((await set({ orientation: "landscape", keyboard: true })).preview.width, 852);
  await client.browserLayout(address.browserLabel(key), { x: 0, y: 0, width: 800, height: 600 }, false);
  await request("show", { key });
  assert.equal(layouts.at(-1).viewport.environment.keyboard, true);
  assert.equal(layouts.at(-1).viewport.environment.left, 59);
  assert.equal((await tools("status")).preview.installed, true);
  await set({ width: 350, height: 640 });
  assert.equal(layouts.at(-1).viewport.width, 350);
  await set({ preset: "full" });
  assert.equal(layouts.at(-1).viewport, null);
  assert.equal((await tools("status")).status, "ready");
  await set({ preset: "pixel-9" });
  assert.equal((await tools("close")).preview, null);
  assert.equal(layouts.at(-1).viewport, null);
  assert.deepEqual(actions.filter(a => a.name === "inspector").map(a => a.open), [true, false]);
  assert.equal(editor.activeTabOf(state()).id, chat);
  stop();
});

test("device tools respect debugging preferences and project ownership", async () => {
  const { request, stop, actions } = await agentFixture(false);
  const { key } = await request("open", { url: "https://agent.example" });
  const options = { preset: "iphone-se" };
  await assert.rejects(request("viewport", { key, project: "unrelated", options }), /not open/);
  await assert.rejects(request("viewport", { key, options }), /Enable Embedded/);
  assert.equal(actions.length, 1);
  stop();
});

test("agent browsing keeps both split selections and the focused chat while driving the page", async () => {
  const { editor, state, request, stop, bridge, address, actions, client, layouts } = await agentFixture();
  const file = state().openFile("work.ts");
  state().splitRight();
  const chat = state().openAgent("codex", "writing");
  const focus = () => [state().activeGroup, ...state().groups.map(group => group.active)];
  const before = focus();
  const tab = await request("open", { url: "https://agent.example" });
  assert.deepEqual(focus(), before);
  assert.equal(tab.active, false);
  const key = tab.key;
  const label = address.browserLabel(key);
  assert.equal(actions[0].name, "browser_open");
  assert.ok(actions[0].x + actions[0].width < 0);
  assert.equal((await request("show", { key })).active, false);
  assert.deepEqual(focus(), before);
  const next = await request("navigate", { key, url: "https://next.example" });
  assert.equal(next.url, "https://next.example/");
  assert.deepEqual(focus(), before);
  await request("navigate", { key, url: next.url });
  await request("reload", { key });
  assert.deepEqual(focus(), before);
  assert.deepEqual(actions.map(a => a.name), ["browser_open", "browser_navigate", "browser_reload", "browser_reload"]);
  assert.ok(actions.every(a => a.label === label));
  assert.equal((await request("list")).tabs[0].active, false);

  // Manually selecting the tab still works. Agent reads must leave it in place.
  const id = bridge.focusOrOpenBrowser(next.url);
  assert.equal(editor.activeTabOf(state()).id, id);
  const bounds = { x: 10, y: 20, width: 750, height: 440 };
  await client.browserLayout(label, bounds, true);
  assert.equal((await request("show", { key })).active, true);
  assert.equal(layouts.at(-1).page.x, 10);
  state().activate(chat);
  assert.equal((await request("show", { key })).active, false);
  assert.equal(layouts.at(-1).page.x, 10);
  assert.equal(editor.activeTabOf(state()).id, chat);
  state().activate(file);
  state().activate(chat);
  await client.browserLayout(label, bounds, false);
  // A wait or screenshot may already be in flight when the user leaves.
  assert.equal(layouts.at(-1).visible, true);
  assert.ok(layouts.at(-1).page.x + layouts.at(-1).page.width < 0);
  await request("show", { key });
  assert.deepEqual(focus(), before);
  await request("close", { key });
  assert.deepEqual(focus(), before);
  await assert.rejects(request("show", { key }), /not open/);
  stop();
});

test("an agent can take over rendering of a hidden webview without switching tabs", async () => {
  const { state, editor, request, actions, layouts, address, client, stop } = await agentFixture();
  const id = state().openBrowser("https://existing.example");
  const { key, url } = state().tabs[id];
  const label = address.browserLabel(key);
  const bounds = { x: 50, y: 50, width: 800, height: 600 };
  await client.browserOpen(label, url, bounds);
  const file = state().openFile("typing.ts");
  await client.browserLayout(label, bounds, false);
  assert.equal(layouts.at(-1).visible, false);
  await request("show", { key });
  assert.equal(layouts.at(-1).visible, true);
  assert.ok(layouts.at(-1).page.x + layouts.at(-1).page.width < 0);
  assert.deepEqual(actions.map(a => a.name), ["browser_open"]);
  assert.equal(editor.activeTabOf(state()).id, file);
  stop();
});

test("an agent can start with navigate and inspect a restored tab without selecting it", async () => {
  const { state, editor, request, actions, stop } = await agentFixture();
  const file = state().openFile("keep.ts");
  await assert.rejects(request("navigate", { url: "file:///private" }), /cannot be opened/);
  const tab = await request("navigate", { url: "localhost:3000" });
  assert.equal(editor.activeTabOf(state()).id, file);
  assert.equal(actions[0].url, "http://localhost:3000/");
  const restored = state().openBrowser("https://restore.example");
  const key = state().tabs[restored].key;
  state().activate(file);
  state().setProject("typing");
  await request("navigate", { key: tab.key, url: "https://next.example" });
  state().setProject("agent");
  assert.equal(editor.activeTabOf(state()).id, file);
  await request("show", { key });
  assert.equal(actions.at(-1).name, "browser_open");
  assert.equal(actions.at(-1).url, "https://restore.example/");
  assert.equal(editor.activeTabOf(state()).id, file);
  stop();
});

test("background browser requests stay in the agent project while another editor has focus", async () => {
  const { state, editor, request, bridge, address, actions, released, listeners, stop } = await agentFixture();
  state().setProject("typing");
  const visible = state().openBrowser("https://visible.example");
  state().openAgent("codex", "writing");
  const before = state();
  assert.equal((await request("list")).tabs.length, 0);
  await assert.rejects(request("navigate", { key: before.tabs[visible].key, url: "https://wrong.example" }), /not open/);
  const { key } = await request("open", { url: "https://agent.example" });
  const label = address.browserLabel(key);
  // Detachment retains the same key independently of the browser view.
  bridge.retainPage("agent", key);
  bridge.retainPage("agent", key);
  assert.equal((await request("list")).tabs.filter(tab => tab.key === key).length, 1);
  assert.ok(actions[0].x + actions[0].width < 0);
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
