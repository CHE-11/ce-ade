import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";
import * as address from "./browser-address.ts";
import test from "node:test";
import { beginOpening, finishOpening, getDock, updateDock, forgetDock, split } from "./browser-devtools.ts";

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

test("moving a browser between editor groups preserves its native identity and preview", async () => {
  const source = await readFile(new URL("./stores/editor.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const imports = {
    zustand: { create: createStore },
    "../browser-address": address,
    "../paths": { projectKey: p => p, sameProject: (a,b) => a === b },
    "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
    "../workspace-state": { beforeWorkspaceFlush() {}, readState: (_,fallback) => fallback, writeState() {} },
    "../monaco/view-state": { moveViewState() {} },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key], URL, crypto: webcrypto,
    window: { setTimeout: () => 1, clearTimeout() {} } });
  const state = exports.useEditor.getState;
  state().setProject("fixture");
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
