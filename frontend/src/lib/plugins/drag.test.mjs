import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Exercise the component's pointer handlers with a small DOM and no persisted layout.
test("Skills drag reaches a rail child outside the nav and a panel on the opposite side", () => {
  const source = readFileSync(new URL("../../components/ActivityRail.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  const moves = [];
  const events = new Map();
  let menu;
  let drag;
  let hit;
  const element = (left, right) => ({getBoundingClientRect:()=>({left,right,top:0,bottom:100,height:100})});
  const nodes = {
    "activity-rail": element(0,33.25),
    "activity-rail-right": element(968,1000),
    "side-panel-container-right": element(700,968),
  };
  const layout = {
    railPreferences:{hidden:[],actions:[]},
    left:{},
    right:{},
    dashboardDock:{side:"left",band:"center",index:0},
    shortcutsDock:{side:"left",band:"bottom",index:0},
    helpDock:{side:"left",band:"bottom",index:1},
    settingsDock:{side:"left",band:"bottom",index:2},
    moveTool:(...args)=>moves.push(args),
  };
  const jsx = (type,props)=>({type,props});
  const bindings = {
    jsx, jsxs:jsx,
    useRef:current=>({current}), useState:value=>[menu ?? value,next=>{menu=next}], useEffect:()=>{},
    useLayout:Object.assign(select=>select ? select(layout) : layout,{getState:()=>layout}),
    isToolId: tool => tool === "skills",
    isRailLauncher: tool => tool === "modes" || tool === "scm" || tool === "dashboard" || tool === "shortcuts" || tool === "help" || tool === "settings",
    railBandItems(state, side, band) {
      const {order, topCount, centerCount = 0} = state[side];
      const items = band === "top"
        ? order.slice(0, topCount)
        : band === "center"
          ? order.slice(topCount, topCount + centerCount)
          : order.slice(topCount + centerCount);
      const docked = [];
      if (state.dashboardDock?.side === side && state.dashboardDock.band === band) docked.push({item:"dashboard",index:state.dashboardDock.index});
      if (state.shortcutsDock?.side === side && state.shortcutsDock.band === band) docked.push({item:"shortcuts",index:state.shortcutsDock.index});
      if (state.helpDock?.side === side && state.helpDock.band === band) docked.push({item:"help",index:state.helpDock.index});
      if (state.settingsDock?.side === side && state.settingsDock.band === band) docked.push({item:"settings",index:state.settingsDock.index});
      if (state.bottomInRail && state.bottomDock.side === side && state.bottomDock.band === band) {
        docked.push({item:"bottom-panel",index:state.bottomDock.index});
      }
      docked.sort((a,b) => a.index - b.index);
      for (const entry of docked) items.splice(Math.max(0, Math.min(entry.index, items.length)), 0, entry.item);
      return items;
    },
    useRailDrag:()=>drag, getRailDrag:()=>drag, setRailDrag:value=>{drag=value},
    editorDropAt:()=>null, dropRailTool:()=>assert.fail("unexpected editor drop"),
    isEditorTool: tool => tool === "skills", TOOL_ICONS:{}, TOOL_LABELS:{}, toolIsShowing:()=>false,
    useWaitingCount: () => 2,
    shortcutBinding: id => id === "show-dashboard" ? "Ctrl+D" : undefined,
    keybindingLabel: binding => binding,
  };
  layout.right={order:["skills"],topCount:1};
  const exports = {};
  const frames = [];
  runInNewContext(outputText,{
    requestAnimationFrame:callback=>frames.push(callback), exports, require:()=>new Proxy(bindings,{get:(obj,key)=>obj[key]??(()=>undefined)}),
    document:{body:{classList:{add(){},remove(){}}},getElementById:id=>nodes[id],
      elementFromPoint:()=>({closest:selector=>selector === "#bottom-panel-tabs" ? nodes.strip :
        selector.startsWith("#bottom-panel") ? nodes.bottom : hit})},
    window:{addEventListener:(k,f)=>events.set(k,f),removeEventListener:k=>events.delete(k),setTimeout:f=>f()},
  });
  function find(node, id = "rail-skills") {
    if(Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean);
    if(node?.props) return node.props.id===id?node.props:find(node.props.children, id);
  }
  layout.left = { order: [], topCount: 0 };
  layout.moveToBottom = tool => moves.push(tool);
  find(exports.ActivityRail({side:"right", changedFiles:0})).onContextMenu({preventDefault() {}});
  const moveBottom = find(exports.ActivityRail({side:"right", changedFiles:0}), "rail-menu-bottom-skills");
  assert.equal(moveBottom.label, "Move to bottom panel");
  moveBottom.onClick();
  assert.equal(moves.pop(), "skills");
  const utilities = ["rail-bottom-panel", "rail-labels"];
  function utilityIds(side) {
    const rail = exports.ActivityRail({side, changedFiles: 0, onOpenDocs() {}, onOpenSettings() {}});
    return Array.from(rail.props.children.flat(), child => child?.props?.id).filter(id => utilities.includes(id));
  }
  assert.deepEqual(utilityIds("left"), utilities.slice(1));
  let openedDashboard = 0;
  const leftWithDashboard = exports.ActivityRail({side:"left", changedFiles:0, onOpenDashboard() { openedDashboard++; }, onOpenDocs() {}, onOpenSettings() {}});
  const dashboardButton = find(leftWithDashboard, "rail-dashboard");
  assert.ok(dashboardButton);
  assert.match(dashboardButton.title, /Dashboard.*2 requests waiting.*Ctrl\+D/);
  assert.equal(find(leftWithDashboard, "rail-dashboard-badge").count, 2);
  dashboardButton.onClick();
  assert.equal(openedDashboard, 1);
  assert.ok(find(exports.ActivityRail({side:"left", changedFiles:0, onOpenDocs() {}, onOpenSettings() {}}), "rail-shortcuts"));
  assert.ok(find(exports.ActivityRail({side:"left", changedFiles:0, onOpenDocs() {}, onOpenSettings() {}}), "rail-help"));
  assert.ok(find(exports.ActivityRail({side:"left", changedFiles:0, onOpenDocs() {}, onOpenSettings() {}}), "rail-settings"));
  layout.railPreferences = {hidden:["help","skills"],actions:[]};
  assert.deepEqual(utilityIds("left"), ["rail-labels"]);
  assert.equal(find(exports.ActivityRail({side:"left",changedFiles:0,onOpenDocs() {},onOpenSettings() {}}), "rail-help"), undefined);
  assert.ok(find(exports.ActivityRail({side:"left",changedFiles:0,onOpenDocs() {},onOpenSettings() {}}), "rail-shortcuts"));
  assert.ok(find(exports.ActivityRail({side:"left",changedFiles:0,onOpenDocs() {},onOpenSettings() {}}), "rail-settings"));
  assert.equal(find(exports.ActivityRail({side:"right",changedFiles:0})), undefined);
  layout.railPreferences = {hidden:[],actions:[]};
  layout.bottomInRail = true;
  layout.bottomDock = {side:"right", band:"bottom", index:0};
  assert.deepEqual(utilityIds("left"), utilities.slice(1));
  assert.deepEqual(utilityIds("right"), []);
  const rail = exports.ActivityRail({side:"right",changedFiles:0});
  rail.props.onContextMenu({preventDefault(){}, clientX:90, clientY:60});
  const popup = find(exports.ActivityRail({side:"right",changedFiles:0}), "rail-menu-right");
  assert.equal(popup.x, 90);
  const options = popup.children.find(child => child?.type?.name === "RailOptions").type();
  layout.toggleRailEntry = id => moves.push(id);
  find(options, "rail-option-skills").onClick();
  assert.equal(moves.pop(), "skills");
  hit = {dataset:{railGroup:"1"},querySelectorAll:()=>[]};
  find(options, "rail-grip-skills").onPointerUp({currentTarget:{hasPointerCapture:()=>true}});
  assert.deepEqual(moves.pop(), ["skills","left",0,"center"]);
  hit = {dataset:{railGroup:"3"},querySelectorAll:()=>[]};
  find(options, "rail-grip-settings").onPointerUp({currentTarget:{hasPointerCapture:()=>true}});
  assert.deepEqual(moves.pop(), ["settings","right",0,"top"]);
  let resets = 0;
  layout.resetRailOrder = () => resets++;
  let focused = false;
  nodes["activity-rail-right"].focus = () => { focused = true; };
  const reset = popup.children.at(-1).props;
  assert.equal(reset.label, "Reset to default");
  reset.onClick();
  assert.equal(resets, 1);
  assert.equal(menu, null);
  frames.pop()();
  assert.equal(focused, true);
  nodes["activity-rail-right-spacer"] = element(968,1000);
  for (const [id, tool] of [["rail-dashboard", "dashboard"], ["rail-help", "help"], ["rail-shortcuts", "shortcuts"], ["rail-settings", "settings"]]) {
    const launcher = find(exports.ActivityRail({side:"left", changedFiles:0, onOpenDashboard() {}, onOpenDocs() {}, onOpenSettings() {}}), id);
    hit = {id:"activity-rail-right"};
    launcher.onPointerDown({button:0,clientX:16,clientY:80});
    events.get("pointermove")({clientX:980,clientY:20});
    assert.equal(drag.bottomIndex, null);
    assert.equal(drag.editor, null);
    events.get("pointerup")({clientX:980,clientY:20});
    assert.deepEqual(moves.pop(), [tool,"right",0,"top"]);
    assert.equal(events.size,0);
  }
  delete nodes["activity-rail-right-spacer"];
  const panel = find(exports.ActivityRail({side:"right",changedFiles:0}), "rail-bottom-panel");
  nodes["activity-rail-spacer"] = element(0,33);
  hit = {id:"activity-rail"};
  for (const [y, band] of [[20,"top"],[50,"center"],[80,"bottom"]]) {
    panel.onPointerDown({button:0,clientX:980,clientY:80});
    events.get("pointermove")({clientX:16,clientY:y});
    events.get("pointerup")({clientX:16,clientY:y});
    assert.deepEqual(moves.pop(), ["bottom-panel","left",0,band]);
    assert.equal(events.size,0);
  }
  delete nodes["activity-rail-spacer"];
  const button=find(exports.ActivityRail({side:"right",changedFiles:0}));
  for(const [x,y,target] of [[16,120,{id:"activity-rail"}],[800,40,null]]){
    hit=target;
    button.onPointerDown({button:0,clientX:980,clientY:20});
    events.get("pointermove")({clientX:x,clientY:y});
    events.get("pointerup")({clientX:x,clientY:y});
    assert.equal(events.size,0);
  }
  assert.deepEqual(moves,[["skills","left",0,"top"],["skills","right",0,"top"]]);

  moves.length = 0;
  // Dropping over a tab inserts at the nearest tab boundary.
  layout.bottomTools = ["terminal", "errors"];
  layout.moveToBottom = (tool, index) => moves.push([tool, index]);
  nodes.bottom = {id:"bottom-panel"};
  nodes.strip = {querySelectorAll:()=>[300,400].map(left=>({getBoundingClientRect:()=>({left,width:100})}))};
  for (const [x, expected] of [[310,0],[360,1],[480,2]]) {
    button.onPointerDown({button:0,clientX:980,clientY:20});
    events.get("pointermove")({clientX:x,clientY:75});
    assert.equal(drag.bottomIndex,expected);
    assert.equal(drag.hover,null);
    events.get("pointerup")({clientX:x,clientY:75});
    assert.deepEqual(moves.pop(),["skills",expected]);
    assert.equal(drag,null);
    assert.equal(events.size,0);
  }
  delete nodes.strip;
  for (const id of ["bottom-panel", "bottom-panel-drop"]) {
    nodes.bottom = {id};
    button.onPointerDown({button:0,clientX:980,clientY:20});
    events.get("pointermove")({clientX:320,clientY:90});
    events.get("pointerup")({clientX:320,clientY:90});
    assert.deepEqual(moves.pop(),["skills",2]);
  }
  for (const end of ["pointercancel","blur","pointerup"]) {
    button.onPointerDown({button:0,clientX:980,clientY:20});
    events.get("pointermove")({clientX:320,clientY:90});
    assert.equal(drag.bottomIndex,2);
    if (end === "pointerup") delete nodes.bottom;
    events.get(end)({clientX:320,clientY:40});
    assert.equal(drag,null);
    assert.equal(events.size,0);
    assert.equal(moves.length,0);
  }

  const moved = [];
  const tab = exports.usePanelDrag("bottom", tool => moved.push(tool));
  nodes["activity-rail-spacer"] = element(0,33);
  bindings.editorDropAt = () => assert.fail("bottom tab must not open an editor copy");
  for (const tool of ["terminal", "skills"]) {
    hit = null;
    tab.onPointerDown({button:0,clientX:450,clientY:90}, tool);
    events.get("pointermove")({clientX:400,clientY:40});
    assert.equal(drag.editor,null);
    assert.equal(drag.bottomIndex,null);
    hit = {id:"activity-rail"};
    events.get("pointerup")({clientX:16,clientY:80});
    assert.deepEqual(moves.pop(),[tool,"left",0,"bottom"]);
    assert.equal(moved.pop(),tool);
    assert.equal(events.size,0);
    assert.equal(drag,null);
  }
});
