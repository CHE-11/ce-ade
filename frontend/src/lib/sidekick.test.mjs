import test from "node:test";
import assert from "node:assert/strict";
import { delegated, uniqueActivity, planConflict, ownsRequest } from "../components/Panels/SidekickPanel/sidekick-model.ts";

test("an incoming plan revision, replacement or removal conflicts with a draft",()=>{
  const draft={base:"a",turn:"1"};
  assert.equal(planConflict(draft,{markdown:"a",turnId:"1"}),false);
  assert.ok(planConflict(draft,{markdown:"b",turnId:"1"}));
  assert.ok(planConflict(draft,{markdown:"a",turnId:"2"}));
  assert.ok(planConflict(draft));
});
test("turn-bound questions never fall through to another turn",()=>{
  const r={turnId:"old",agent:"x",session:"main"};
  assert.equal(ownsRequest(r,"x","main","new"),false);
  assert.equal(ownsRequest({...r,turnId:null},"x","main"),true);
});
test("wait results retain their worker and summary",()=>{
  const tool={kind:"tool",turnId:"t"};
  const rows=delegated([{...tool,rawOutput:{agent_id:"a"}},{...tool,rawOutput:{status:{a:{completed:"done"}}}}]);
  assert.equal(rows[0].result,"done");
});

test("delegation is structured, turn-local and resistant to replay",()=>{
  const event={kind:"tool",turnId:"one",metadata:{agentId:"a",parentAgentId:"lead",status:"completed"}};
  const rows=delegated([event,event,{...event,metadata:{agentId:"a",status:"running"}},
    {...event,turnId:"two",metadata:{agentId:"a"}},{kind:"message",text:"spawn_agent"}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].parent,"lead");
  assert.equal(rows[0].status,"completed");
  assert.equal(rows[1].status,"Unknown");
});
test("timeline replaces replayed events and sorts recent first",()=>{
  assert.deepEqual(uniqueActivity([{key:"a",at:0},{key:"b",at:1},{key:"a",at:2}]),[{key:"a",at:2},{key:"b",at:1}]);
});

import { groups, sidekickView, migrateSidekick, migrateViewTab } from "./sidekick-navigation.ts";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";

function loadComponent(file, modules) {
  const source = readFileSync(new URL("../components/" + file + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }});
  const exports = {};
  new Function("require", "exports", outputText)(name => modules[name], exports);
  return exports;
}

test("restored Sidekick editor tabs have distinct host, panel and toolbar IDs", () => {
  const modules = {
    react: React, "react/jsx-runtime": jsxRuntime, "lucide-react": icons,
    "../../../lib/cn": {cn: (...parts) => parts.join(" ")},
    "../../../lib/sidekick-navigation": {groups},
    "../../../lib/use-worktree-project": {useWorktreeProject: () => false},
    "../../../lib/stores/commands": {useCommands: select => select({running:{}})},
    "../../../lib/stores/agents": {useAgents: select => select({active:{agent:"codex",name:"main"}})},
    "../../../lib/stores/chat-stats": {useChatStats: select => select({project:null})},
    "./CommandsPanelView": {CommandsPanelView: () => null},
    "../../lib/stores/layout": {useLayout: select => select({left:{},right:{}})},
    "../../lib/stores/projects": {useProjects: select => select({projects:[],groups:[]}), useAllProjectsActive: () => false},
    "../Panels/ProjectsFilesPanel/ProjectsFilesPanel": {resolveProjectsExplorerTarget: () => null},
  };
  modules["./SidekickViewToolbar"] = loadComponent("Panels/SidekickPanel/SidekickViewToolbar", modules);
  modules["../Panels/SidekickPanel/SidekickPanel"] = loadComponent("Panels/SidekickPanel/SidekickPanel", modules);
  const {ViewTab} = loadComponent("Editor/ViewTab", modules);
  const html = ["commands", "chatstats"].map((tool, i) => {
    const tab = migrateViewTab({kind:"view", tool, key:"v" + String(i).padStart(16,"0")});
    return renderToStaticMarkup(React.createElement(ViewTab, {...tab, id:"editor-"+i, tabId:tab.key, active:true}));
  }).join("");
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(html.match(/role="toolbar"/g)?.length, 2);
  assert.match(html, /id="editor-0-views-Commands"[^>]*aria-pressed="true"/);
  assert.match(html, /id="editor-1-views-Chat-Stats"[^>]*aria-pressed="true"/);
});

test("Sidekick exposes eight direct buttons with one selection and keyboard focus movement", () => {
  const jsx = (type, props) => ({type, ...props});
  const running = {};
  const modules = {
    react: {useState: () => [null, () => {}]},
    "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {},
    "../../../lib/cn": { cn: (...parts) => parts.join(" ") },
    "../../../lib/sidekick-navigation": { groups },
    "../../../lib/stores/commands": { useCommands: select => select({running}) },
  };
  const {SidekickViewToolbar} = loadComponent("Panels/SidekickPanel/SidekickViewToolbar", modules);
  const calls = [];
  const render = (view, worktrees = true) => SidekickViewToolbar({id:"left",view,worktrees,go:name=>calls.push(name)}).children.children;
  const names = ["Overview","Plan","Agents","Commands","Changes","Worktrees","Activity","Chat Stats"];
  assert.deepEqual(render("Overview", false).map(b=>b["aria-label"]), names.filter(name=>name!=="Worktrees"));
  const buttons = render("Overview");
  assert.deepEqual(buttons.map(b=>b["aria-label"]), names);
  for (const button of buttons) {
    assert.equal(button.type, "button");
    assert.equal(button.title, button["aria-label"]);
    assert.equal(button["aria-haspopup"], undefined);
    button.onClick();
    const selected = render(calls.at(-1)).filter(b=>b["aria-pressed"]);
    assert.deepEqual(selected.map(b=>b.id), [button.id]);
    assert.equal(selected[0].tabIndex, 0);
  }
  assert.deepEqual(calls, names);
  running.first = {};
  assert.equal(render("Plan")[3].title, "Commands (1 running)");
  const focus = [];
  const targets = buttons.map((_,i)=>({offsetTop:0,focus:()=>focus.push(i)}));
  const press = key => buttons[0].onKeyDown({key,preventDefault(){},currentTarget:{parentElement:{querySelectorAll:()=>targets}}});
  for (const key of ["ArrowLeft","ArrowRight","Home","End"]) press(key);
  targets[4].offsetTop = 32;
  press("ArrowDown");
  assert.deepEqual(focus, [7,1,0,7,4]);
});

test("eight distinct views and a safe default", () => {
  const views = Object.values(groups).flat();
  assert.equal(new Set(views).size, 8);
  for (const view of views) assert.equal(sidekickView(view), view);
  assert.equal(sidekickView("retired"), "Overview");
});

test("saved views preserve independent editor identities and destinations", () => {
  const tabs = ["commands","chatstats"].map((tool,key) => migrateViewTab({kind:"view",tool,key}));
  assert.deepEqual(tabs.map(t=>[t.tool,t.key,t.sidekickView]), [["sidekick",0,"Commands"],["sidekick",1,"Chat Stats"]]);
  assert.deepEqual(tabs.map(migrateViewTab), tabs);
  assert.deepEqual(migrateViewTab({kind:"file",tool:"commands"}), {kind:"file",tool:"commands"});
});

test("active legacy tool follows Sidekick without changing unrelated groups", () => {
  const raw = {left:{order:["tasks","commands","history"],topCount:2,active:"commands",open:true},
    right:{order:["skills","chatstats","sidekick","usage"],topCount:2,open:false,width:320}};
  const next = migrateSidekick(raw);
  assert.deepEqual(next.left.order, ["tasks","history"]);
  assert.deepEqual(next.right.order, ["skills","sidekick","usage"]);
  assert.equal(next.left.topCount,1);
  assert.equal(next.right.topCount,1);
  assert.equal(next.right.width,320);
  assert.equal(next.right.active,"sidekick");
  assert.equal(next.right.open,true);
  assert.equal(next.sidekickView,"Commands");
  assert.deepEqual(migrateSidekick(next),next);
});

test("inherit legacy position including bottom dock when Sidekick is missing", () => {
  const next = migrateSidekick({bottomTools:["terminal","chatstats","commands"],bottomTab:"chatstats",bottomOpen:true});
  assert.deepEqual(next.bottomTools,["terminal","sidekick"]);
  assert.equal(next.bottomTab,"sidekick");
  assert.equal(next.sidekickView,"Chat Stats");
});
