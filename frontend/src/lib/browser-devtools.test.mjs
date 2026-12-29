import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";
import * as address from "./browser-address.ts";
import test from "node:test";
import { beginOpening, dockingIssue, finishOpening, getDock, updateDock, forgetDock, split } from "./browser-devtools.ts";

test("a preference change requires reopening in either direction", () => {
  const issue = (enabled, reopen) => dockingIssue({ supported: true, enabled, reopen });
  assert.match(issue(false, false), /Enable Embedded developer tools/);
  for (const enabled of [true, false]) assert.match(issue(enabled, true), /^Close and reopen/);
  assert.equal(issue(true, false), undefined);
});

test("retry clears attachment errors and ignores late results from the failed attempt", () => {
  const label = "retry";
  getDock(label);
  const first = beginOpening(label);
  finishOpening(label, first, "Inspector unavailable");
  assert.equal(getDock(label).status, "error");
  assert.equal(getDock(label).error, "Inspector unavailable");
  const retry = beginOpening(label);
  assert.equal(getDock(label).error, undefined);
  finishOpening(label, first);
  assert.equal(getDock(label).status, "opening");
  finishOpening(label, retry);
  assert.equal(getDock(label).status, "ready");
  forgetDock(label);
});

test("independent preview state survives a tab switch and resets on disposal",()=>{
  getDock("a");
  updateDock("a",{status:"ready",preview:{width:390,height:844,scale:"fit",keyboard:true,installed:true}});
  updateDock("a",{ratio:0.48});
  assert.equal(getDock("a").preview.keyboard,true);
  assert.equal(getDock("a").preview.installed,true);
  assert.equal(getDock("b").preview,null);
  assert.equal(getDock("a").preview.width,390);
  const request = beginOpening("a");
  forgetDock("a");
  finishOpening("a", request);
  assert.equal(getDock("a").status,"closed");
  assert.equal(getDock("a").preview,null);
});
test("a stale inspector cannot finish or fail a later open", () => {
  getDock("retry");
  const old = beginOpening("retry");
  updateDock("retry", { status: "closed" });
  const current = beginOpening("retry");
  finishOpening("retry", old, "cancelled");
  finishOpening("retry", old);
  assert.equal(getDock("retry").status, "opening");
  finishOpening("retry", current);
  assert.equal(getDock("retry").status, "ready");
  forgetDock("retry");
});
test("split clamps each pane and shares narrow space",()=>{
  assert.equal(split(1008,.62),620);
  assert.equal(split(1008,0),220);
  assert.equal(split(1008,1),740);
  assert.equal(split(308,.8),150);
});

async function editorStore() {
  const source = await readFile(new URL("./stores/editor.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const imports = {
    zustand: { create: createStore },
    "../browser-address": address,
    "../paths": { isAbsolutePath: () => false, projectKey: p => p, sameProject: (a,b) => a === b },
    "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
    "../workspace-state": { beforeWorkspaceFlush() {}, readState: (_,fallback) => fallback, writeState() {} },
    "../monaco/view-state": { moveViewState() {} },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key], URL, crypto: webcrypto,
    window: { setTimeout: () => 1, clearTimeout() {} } });
  const state = exports.useEditor.getState;
  state().setProject("fixture");
  return state;
}

test("switching Settings window views leaves the active editor and tabs intact", async () => {
  const state = await editorStore();
  const file = state().openFile("example.md");
  const { groups, tabs } = state();
  state().openDocs("home");
  assert.equal(state().settingsRequest.kind, "docs");
  state().openSettings("appearance");
  const request = state().settingsRequest;
  assert.equal(request.kind, "settings");
  assert.equal(request.section, "appearance");
  state().openSettings("appearance");
  assert.notEqual(state().settingsRequest, request);
  state().openSettings("agent-providers");
  assert.equal(state().settingsRequest.section, "agents");
  state().openShortcuts();
  assert.equal(state().settingsRequest.kind, "shortcuts");
  assert.equal("utility" in state(), false);
  assert.equal(state().groups, groups);
  assert.equal(state().tabs, tabs);
  assert.equal(state().groups[0].active, file);
});

test("page zoom inherits the setting until explicitly changed and reset", async () => {
  const state = await editorStore();
  const id = state().openBrowser("https://fixture.invalid/");
  const zoom = () => state().tabs[id].zoom ?? address.DEFAULT_BROWSER_ZOOM;
  assert.equal(zoom(), 80);
  state().setBrowser(id, { zoom: 100 });
  state().setBrowser(id, { title: "Updated" });
  assert.equal(zoom(), 100);
  state().setBrowser(id, { zoom: undefined });
  assert.equal(zoom(), 80);
});

test("moving a browser between editor groups preserves its native identity and preview", async () => {
  const state = await editorStore();
  const first = state().openBrowser("https://fixture.invalid/");
  const second = state().openBrowser("https://fixture.invalid/");
  const key = state().tabs[second].key;
  const label = address.browserLabel(key);
  getDock(label);
  updateDock(label, { status: "ready", preview: { width: 390, height: 844, scale: "fit", presetId: null } });
  const left = state().activeGroup;
  const right = state().splitRight();
  assert.equal(state().groups.length, 2);
  const moved = state().groups.find(group => group.id === right).active;
  assert.notEqual(moved, second);
  assert.equal(state().tabs[moved].key, key);
  assert.notEqual(state().tabs[first].key, key);
  state().moveTab(moved, left);
  assert.equal(getDock(address.browserLabel(state().tabs[second].key)).preview.width, 390);
  forgetDock(label);
});

test("window transfer preserves history, preview, inspector zoom and divider without sharing requests", () => {
  const label = "transfer";
  getDock(label);
  updateDock(label, { status: "ready", ratio: .52, inspectorZoom: 130, preview: { width: 390, height: 844 },
    history: { pages: ["https://a/", "https://b/"], index: 1 } });
  const snapshot = structuredClone(getDock(label));
  forgetDock(label);
  getDock(label);
  updateDock(label, snapshot);
  assert.equal(getDock(label).history.pages[1], "https://b/");
  assert.equal(getDock(label).ratio, .52);
  assert.equal(getDock(label).inspectorZoom, 130);
  assert.equal(getDock(label).preview.width, 390);
  forgetDock(label);
});

test("inspector zoom stays with a tab across dock reopen and resets on disposal", () => {
  const label = "zoom";
  const zoom = (id, fallback = address.DEFAULT_DEVTOOLS_ZOOM) => getDock(id).inspectorZoom ?? fallback;
  assert.equal(zoom(label), 90);
  updateDock(label, { status: "ready", inspectorZoom: 80 });
  assert.equal(zoom("other"), 90);
  updateDock(label, { status: "closed" });
  finishOpening(label, beginOpening(label));
  assert.equal(zoom(label, 120), 80);
  updateDock(label, { inspectorZoom: undefined });
  assert.equal(zoom(label, 120), 120);
  updateDock(label, { inspectorZoom: 110 });
  forgetDock(label);
  assert.equal(zoom(label), 90);
  forgetDock(label);
  forgetDock("other");
});

test("only completed outside browser drags detach, internal drops still reorder and split", async () => {
  const source = await readFile(new URL("./tab-drag.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const events = {}, actions = [], exports = {};
  const editor = { tabs: { a: {kind:"browser"}, b: {kind:"file"} }, groups: [{ id:"g", tabs:["a","b"] }],
    moveTab: () => actions.push("move"), splitWith: () => actions.push("split") };
  let hit = null;
  class Element {
    closest(selector) { return selector === hit ? this : null; }
    dataset = {tabStrip:"g",editorBody:"g"};
    querySelectorAll() { return [this,this]; }
    getBoundingClientRect() { return {left:0,top:0,width:100,height:100}; }
  }
  const window = {innerWidth:100,innerHeight:100, addEventListener(k,fn){events[k]=fn;},
    removeEventListener(k){delete events[k];}, setTimeout(){}, dispatchEvent(e){actions.push(e.type);} };
  vm.runInNewContext(outputText, { exports, window, Element, HTMLElement:Element,
    CustomEvent: class { constructor(type){this.type=type;} },
    document:{body:{classList:{add(){},remove(){}}},elementFromPoint:()=>hit ? new Element():null},
    require:()=>({MAX_GROUPS:4,useEditor:{getState:()=>editor}}) });
  function drag(id,x,type="pointerup") {
    const pointer = {pointerId:1, button:0, currentTarget:new Element(),clientX:0,clientY:50,preventDefault(){}};
    exports.startTabGesture(pointer,id,id);
    pointer.clientX=x;
    events.pointermove(pointer);
    events[type]({...pointer,type});
  }
  drag("a",101,"pointercancel");
  drag("b",101);
  drag("a",-1);
  drag("a",101);
  hit="[data-tab-strip]";
  drag("a",90);
  hit="[data-editor-body]";
  drag("a",99);
  assert.deepEqual(actions,["browser-detach","move","split"]);
});

test("empty and loaded windows hand back the live page once to the original group", async () => {
  const source = await readFile(new URL("../components/Editor/BrowserWindow.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  for (const url of ["", "https://fixture.invalid/"]) {
    const events = {}, actions = [], exports = {};
    let host, snapshot, detached = false;
    const tab = { id: "tab", key: "key", kind: "browser", url };
    const editor = { project: "one", groups: [{ id: "left", tabs: ["tab"] }], tabs: {tab},
      activate: (id, group) => actions.push([id, group]) };
    const services = {
      useSettings: {
        getState: () => ({ settings: { browserZoom: 90, devtoolsZoom: 130 } }),
        subscribe: () => () => {},
      },
      listen: async () => () => {}, browserLabel: key => "browser-" + key,
      useEditor: { getState: () => editor, subscribe: () => () => {} },
      retainPage() {}, retainBrowser() {}, releaseBrowser() {}, getDock: () => ({status:"closed"}),
      isDetached: () => detached, setDetached: (_, value) => { detached = value; },
      browserOpen: async () => actions.push("open"), adoptBrowser: () => actions.push("adopt"),
      browserWindow: async ({detach, empty}) => {
        if (detach) host.onmessage({data:"ready"});
        actions.push(detach ? "detach" : "return");
        return !empty;
      },
    };
    vm.runInNewContext(outputText, { exports, require: () => services,
      BroadcastChannel: class {
        constructor() { host = this; }
        postMessage(value) { snapshot = value; }
        close() {}
      },
      window: { addEventListener(k,fn){events[k]=fn;}, removeEventListener(){}, setTimeout(){}, clearTimeout(){} },
    });
    exports.installBrowserWindows();
    events["browser-detach"]({detail:"tab"});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(snapshot.live, Boolean(url));
    assert.equal(snapshot.defaultZoom, 90);
    assert.equal(snapshot.defaultDevtoolsZoom, 130);
    assert.equal(detached, true);
    tab.url = "https://fixture.invalid/next";
    host.onmessage({data:"dock"});
    host.onmessage({data:"dock"});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(detached, false);
    assert.deepEqual(actions, [...(url ? ["open"] : []), "detach", "return", "adopt", ["tab","left"]]);
  }
});
