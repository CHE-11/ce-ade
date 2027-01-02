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

import { DEFAULT_SIDEKICK_VIEW, groups, sidekickView, migrateSidekick, migrateViewTab } from "./sidekick-navigation.ts";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import * as commandHelpers from "./agent-commands.ts";
import * as chatCost from "./chat-cost.ts";
import * as models from "./agent-models.ts";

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
    "../../../lib/sidekick-navigation": {groups, DEFAULT_SIDEKICK_VIEW},
    "../../../lib/use-worktree-project": {useWorktreeProject: () => false},
    "../../../lib/stores/commands": {useCommands: select => select({running:{}})},
    "../../../lib/stores/editor": {useEditor: select => select({project:null}), activeTabOf: () => null},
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
  assert.equal(html.match(/Select a Chat to Use the Sidekick/g)?.length, 2);
  assert.equal(html.match(/role="toolbar"/g)?.length, 2);
  assert.match(html, /id="editor-0-views-Commands"[^>]*aria-pressed="true"/);
  assert.match(html, /id="editor-1-views-Chat-Stats"[^>]*aria-pressed="true"/);
});

test("all Sidekick views follow editor focus even when the agent store remembers another chat", () => {
  const project = "/work";
  const tab = {kind:"agent", agent:"codex", session:"alpha"};
  const editor = {project, active:tab};
  const agents = {project, active:{agent:"other",name:"previous"}};
  const command = (key, changes) => ({
    ...tab, project, key, ...changes, startedAt:1,
    tool:{title:key, toolKind:"execute", status:"in_progress", rawInput:{command:key}},
  });
  const running = {
    here:command("focused-command"),
    other:command("wrong-session",{session:"beta"}),
    provider:command("wrong-provider",{agent:"other"}),
    elsewhere:command("wrong-project",{project:"/elsewhere"}),
  };
  const owner = ({agent,name}) => agent + "/" + name;
  const modules = {
    react: React, "react/jsx-runtime": jsxRuntime, "lucide-react": icons,
    "../../../lib/cn": {cn: (...parts) => parts.join(" ")},
    "../../../lib/sidekick-navigation": {groups, DEFAULT_SIDEKICK_VIEW},
    "../../../lib/use-worktree-project": {useWorktreeProject: () => true},
    "../../../lib/paths": {sameProject: (a,b) => a === b},
    "../../../lib/stores/editor": {useEditor: select => select(editor), activeTabOf: state => state.active},
    "../../../lib/stores/agents": {useAgents: select => select(agents)},
    "../../../lib/stores/chat-stats": {useChatStats: select => select({project})},
    "../../../lib/stores/commands": {useCommands: select => select({running,history:{}})},
    "../../../lib/stores/tasks": {useTasks: select => select({runs:{}})},
    "../../../lib/agent-commands": commandHelpers,
    "../../../lib/chat-stats": {formatDuration: String},
    "../../../lib/useCommandClock": {useCommandClock: () => 10},
    "@/components/Combobox": {Combobox: () => null},
    "./DashboardPanelView": {DashboardPanelView: owner},
    "./ChatStatsPanelView": {ChatStatsPanelView: owner},
  };
  modules.zustand = {create: () => ({})};
  for (const file of ["CommandsPanelView","SidekickViewToolbar","PlanPanelView"]) {
    modules["./"+file] = loadComponent("Panels/SidekickPanel/"+file, modules);
  }
  const {SidekickPanel} = loadComponent("Panels/SidekickPanel/SidekickPanel", modules);
  const render = view => renderToStaticMarkup(React.createElement(SidekickPanel, {project,scope:"left",visible:true,view}));
  assert.match(render(), /id="left-views-Changes"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(render(), /left-views-Overview/);
  modules["../../../lib/use-worktree-project"].useWorktreeProject = () => false;
  assert.match(render("Worktrees"), /id="left-views-Changes"[^>]*aria-pressed="true"/);
  modules["../../../lib/use-worktree-project"].useWorktreeProject = () => true;
  for (const view of Object.values(groups).flat()) {
    editor.active = tab;
    const html = render(view);
    assert.doesNotMatch(html, /session-picker|left-scope|left-commands-project|wrong-/);
    assert.match(html, /Commands \(1 running\)/);
    assert.match(html, view === "Commands" ? /focused-command/ : /codex\/alpha/);
    editor.active = {...tab, session:"beta"};
    assert.match(render(view), view === "Commands" ? /wrong-session/ : /codex\/beta/);
    for (const inactive of [null, {kind:"file"}, {kind:"view",tool:"sidekick"}]) {
      editor.active = inactive;
      const empty = render(view);
      if (view === "Plan") {
        assert.match(empty, /Select a chat to see its checklist/);
        assert.match(empty, /Open folder.*Open archive.*Clear archive/);
      } else assert.match(empty, /Select a Chat to Use the Sidekick/);
      assert.doesNotMatch(empty, /running|focused-command|codex\/|previous/);
    }
  }
  editor.active = tab;
  editor.project = "/elsewhere";
  assert.match(render("Commands"), /Select a Chat to Use the Sidekick/);
  editor.project = project;
  agents.project = "/elsewhere";
  assert.match(render("Changes"), /Select a Chat to Use the Sidekick/);
});

test("Chat Stats opens Turns, keeps individual disclosures and displays the cache estimate", () => {
  const quote = {id:"model", inputPerMillion:2, outputPerMillion:10, cacheReadPerMillion:0.25};
  const turn = {
    model:quote.id, turnId:"one", prompt:"First request", status:"done", durationMs:100,
    usage:{input:1_000_000,cachedRead:800_000,output:100_000}, cost:null, sources:[], toolCalls:{},
  };
  const chat = {turns:[turn],cost:null};
  const modules = {
    react:React, "react/jsx-runtime":jsxRuntime, "lucide-react":icons,
    "zustand/react/shallow":{useShallow:selector=>selector},
    "../../../lib/cn":{cn:(...values)=>values.join(" ")},
    "../../../lib/chat-cost":chatCost, "../../../lib/agent-models":models,
    "../../../lib/stores/agent-catalog":{useAgentCatalog:select=>select({catalog:{codex:[quote]}})},
    "../../../lib/stores/agents":{sessionKey:()=>"",useAgents:select=>select({states:{}})},
    "../../../lib/stores/settings":{useSettings:select=>select({agents:{customAgents:[]}})},
    "../../../lib/stores/chat-stats":{useChatStatsFor:()=>chat},
    "../../Agent/AgentBrandIcon":{hasAgentBrand:()=>false},
    "../../../lib/chat-stats":{
      hasUsage:()=>true, formatDuration:String, formatTokens:String, formatExact:String,
      formatCost:cost=>String(cost?.amount), totalsOf:()=>({usage:turn.usage,turns:1,toolCalls:{},sources:[]}),
    },
  };
  for (const file of ["ChatStatsParts","ChatStatsActivity","ChatStatsUsage"]) {
    const component = loadComponent("Agent/ChatStats/"+file, modules);
    modules["./"+file] = modules["../../Agent/ChatStats/"+file] = component;
  }
  const {ChatStatsPanelView} = loadComponent("Panels/SidekickPanel/ChatStatsPanelView", modules);
  const html = renderToStaticMarkup(React.createElement(ChatStatsPanelView,{agent:"codex",name:"alpha",visible:true}));
  assert.match(html,/id="chat-stats-turns-toggle"[^>]*aria-expanded="true"/);
  assert.match(html,/id="chat-stats-turn-0-row"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(html,/id="chat-stats-sources/);
  assert.match(html,/id="chat-stats-cost-total-value"[^>]*>1\.6</);
  assert.match(html,/id="chat-stats-cost-read-value"[^>]*>0\.2</);
});

test("Sidekick exposes seven direct buttons with one selection and keyboard focus movement", () => {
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
  const render = (view, worktrees = true) => SidekickViewToolbar({id:"left",view,worktrees,running:Object.keys(running).length,go:name=>calls.push(name)}).children.children;
  const names = ["Plan","Agents","Commands","Changes","Worktrees","Activity","Chat Stats"];
  assert.deepEqual(render("Changes", false).map(b=>b["aria-label"]), names.filter(name=>name!=="Worktrees"));
  const buttons = render("Changes");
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
  assert.equal(render("Plan")[2].title, "Commands (1 running)");
  const focus = [];
  const targets = buttons.map((_,i)=>({offsetTop:0,focus:()=>focus.push(i)}));
  const press = key => buttons[0].onKeyDown({key,preventDefault(){},currentTarget:{parentElement:{querySelectorAll:()=>targets}}});
  for (const key of ["ArrowLeft","ArrowRight","Home","End"]) press(key);
  targets[4].offsetTop = 32;
  press("ArrowDown");
  assert.deepEqual(focus, [6,1,0,6,4]);
});

test("seven distinct views and a safe default", () => {
  const views = Object.values(groups).flat();
  assert.equal(new Set(views).size, 7);
  for (const view of views) assert.equal(sidekickView(view), view);
  assert.equal(sidekickView("retired"), "Changes");
  assert.equal(migrateSidekick({}).sidekickView, "Changes");
  assert.equal(migrateSidekick({sidekickView:"Overview"}).sidekickView, "Changes");
  assert.equal(migrateViewTab({kind:"view",tool:"sidekick",sidekickView:"Overview"}).sidekickView, "Changes");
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
