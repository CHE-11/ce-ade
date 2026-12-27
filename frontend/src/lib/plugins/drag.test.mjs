import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Exercise the component's pointer handlers with a small DOM and no persisted layout.
test("Plugins drag reaches a rail child outside the nav and a panel on the opposite side", () => {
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
  const layout = {railPreferences:{hidden:[],actions:['shortcuts','help','settings']},left:{},right:{},moveTool:(...args)=>moves.push(args)};
  const jsx = (type,props)=>({type,props});
  const bindings = {
    jsx, jsxs:jsx,
    useRef:current=>({current}), useState:value=>[menu ?? value,next=>{menu=next}], useEffect:()=>{},
    useLayout:Object.assign(select=>select ? select(layout) : layout,{getState:()=>layout}),
    isToolId: tool => tool === "plugins",
    railBandItems(state, side, band) {
      const {order, topCount} = state[side];
      const items = band === "top" ? order.slice(0, topCount) : order.slice(topCount);
      if (state.bottomInRail && state.bottomDock.side === side && state.bottomDock.band === band) {
        items.splice(state.bottomDock.index, 0, "bottom-panel");
      }
      return items;
    },
    useRailDrag:()=>drag, getRailDrag:()=>drag, setRailDrag:value=>{drag=value},
    editorDropAt:()=>null, dropRailTool:()=>assert.fail("unexpected editor drop"),
    isEditorTool: tool => tool === "plugins", TOOL_ICONS:{}, TOOL_LABELS:{}, toolIsShowing:()=>false,
  };
  layout.right={order:["plugins"],topCount:1};
  const exports = {};
  runInNewContext(outputText,{
    requestAnimationFrame:()=>{}, exports, require:()=>new Proxy(bindings,{get:(obj,key)=>obj[key]??(()=>undefined)}),
    document:{body:{classList:{add(){},remove(){}}},getElementById:id=>nodes[id],
      elementFromPoint:()=>({closest:selector=>selector === "#bottom-panel-tabs" ? nodes.strip :
        selector.startsWith("#bottom-panel") ? nodes.bottom : hit})},
    window:{addEventListener:(k,f)=>events.set(k,f),removeEventListener:k=>events.delete(k),setTimeout:f=>f()},
  });
  function find(node, id = "rail-plugins") {
    if(Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean);
    if(node?.props) return node.props.id===id?node.props:find(node.props.children, id);
  }
  layout.left = { order: [], topCount: 0 };
  layout.moveToBottom = tool => moves.push(tool);
  find(exports.ActivityRail({side:"right", changedFiles:0})).onContextMenu({preventDefault() {}});
  const moveBottom = find(exports.ActivityRail({side:"right", changedFiles:0}), "rail-menu-bottom-plugins");
  assert.equal(moveBottom.label, "Move to bottom panel");
  moveBottom.onClick();
  assert.equal(moves.pop(), "plugins");
  const utilities = ["rail-bottom-panel", "rail-shortcuts", "rail-help", "rail-settings", "rail-labels"];
  function utilityIds(side) {
    const rail = exports.ActivityRail({side, changedFiles: 0, onOpenDocs() {}, onOpenSettings() {}});
    return Array.from(rail.props.children.flat(), child => child?.props?.id).filter(id => utilities.includes(id));
  }
  assert.deepEqual(utilityIds("left"), utilities.slice(1));
  layout.railPreferences = {hidden:["help","plugins"],actions:["settings","help","shortcuts"]};
  assert.deepEqual(utilityIds("left"), ["rail-settings","rail-shortcuts","rail-labels"]);
  assert.equal(find(exports.ActivityRail({side:"right",changedFiles:0})), undefined);
  layout.railPreferences = {hidden:[],actions:["shortcuts","help","settings"]};
  layout.bottomInRail = true;
  layout.bottomDock = {side:"right", band:"bottom", index:0};
  assert.deepEqual(utilityIds("left"), utilities.slice(1));
  assert.deepEqual(utilityIds("right"), []);
  const rail = exports.ActivityRail({side:"right",changedFiles:0});
  rail.props.onContextMenu({preventDefault(){}, clientX:90, clientY:60});
  const popup = find(exports.ActivityRail({side:"right",changedFiles:0}), "rail-menu-right");
  assert.equal(popup.x, 90);
  const options = popup.children.at(-1).type();
  layout.toggleRailEntry = id => moves.push(id);
  find(options, "rail-option-plugins").onClick();
  assert.equal(moves.pop(), "plugins");
  layout.moveRailAction = (...args) => moves.push(args);
  find(options, "rail-option-settings").onKeyDown({altKey:true,key:"ArrowUp",preventDefault(){}});
  assert.deepEqual(moves.pop(), ["settings",1]);
  hit = {dataset:{railGroup:"1"},querySelectorAll:()=>[]};
  find(options, "rail-grip-plugins").onPointerUp({currentTarget:{hasPointerCapture:()=>true}});
  assert.deepEqual(moves.pop(), ["plugins","left",0,"bottom"]);
  find(options, "rail-grip-settings").onPointerUp({currentTarget:{hasPointerCapture:()=>true}});
  assert.equal(moves.length, 0);
  menu = null;
  const panel = find(exports.ActivityRail({side:"right",changedFiles:0}), "rail-bottom-panel");
  nodes["activity-rail-spacer"] = element(0,33);
  hit = {id:"activity-rail"};
  for (const [y, band] of [[20,"top"],[80,"bottom"]]) {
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
  assert.deepEqual(moves,[["plugins","left",0,"top"],["plugins","right",0,"top"]]);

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
    assert.deepEqual(moves.pop(),["plugins",expected]);
    assert.equal(drag,null);
    assert.equal(events.size,0);
  }
  delete nodes.strip;
  for (const id of ["bottom-panel", "bottom-panel-drop"]) {
    nodes.bottom = {id};
    button.onPointerDown({button:0,clientX:980,clientY:20});
    events.get("pointermove")({clientX:320,clientY:90});
    events.get("pointerup")({clientX:320,clientY:90});
    assert.deepEqual(moves.pop(),["plugins",2]);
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
  for (const tool of ["terminal", "plugins"]) {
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
