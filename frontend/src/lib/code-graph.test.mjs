import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {layout} from "../components/Panels/CodeGraphPanel/code-graph-layout.ts";
import {pageCache,windowRange} from "../components/Panels/CodeGraphPanel/graph-window.ts";

test("variable height lists cover the viewport with bounded overscan",()=>{
 const offsets=[0];
 for(let i=0;i<600;i++) offsets.push(offsets.at(-1)+(i%3===0?52:116));
 for(let y=0;y<offsets.at(-1);y+=37){
  const [first,end]=windowRange(offsets,y,300);
  assert.ok(first>=0 && end<=600 && end-first<20);
  assert.ok(offsets[first]<=y && offsets[end]>=Math.min(y+300,offsets.at(-1)));
 }
 assert.deepEqual(windowRange([0,24],0,600),[0,1]);
});

test("expansion reuses bounded pages and drops failures and stale results", async()=>{
 let calls=0;
 const cache=pageCache(2);
 const get=(id,value=true)=>cache(id,async()=>{calls++;return value},Boolean);
 await Promise.all([get("in"),get("in"),get("out")]);
 await get("out");
 assert.equal(calls,2);
 await get("next");
 await get("in");
 assert.equal(calls,4);
 await get("stale",false);
 assert.equal(await get("stale"),true);
 await assert.rejects(cache("retry",async()=>{throw Error("unavailable")},Boolean));
 assert.equal(await get("retry"),true);
 const other=pageCache(2);
 assert.equal(await other("retry",async()=>42,Boolean),42);
});
import {savings, why, neighbor, visit} from "../components/Panels/CodeGraphPanel/code-graph-utils.ts";

test("navigation retraces cycles, preserves forward on repeat and forks on a new choice",()=>{
 const a={path:"a.ts",id:"run"}, b={path:"b.ts",id:"run"};
 const cycle=visit([a,b],1,a);
 assert.deepEqual(cycle,{history:[a,b,a],cursor:2});
 assert.deepEqual(visit(cycle.history,1,b),{history:cycle.history,cursor:1});
 assert.deepEqual(visit(cycle.history,0,{...b,id:"x"}).history,[a,{...b,id:"x"}]);
 assert.equal(visit(Array(32).fill(a),31,b).history.length,32);
});

const a={name:"run",path:"a.ts",id:"run"};
const b={...a,path:"b.ts"};
const row=(from,target,incoming=false)=>({from,edge:{source:incoming?target:from,target:incoming?from:target},incoming});
test("duplicate names retain distinct identities and cycles stop",()=>{
 const rows=[row(a,b),row(b,a),row(a,a)];
 const graph=layout(a,rows);
 assert.deepEqual(graph,layout(a,rows));
 assert.equal(graph.nodes.length,2);
 assert.equal(graph.edges.length,3);
 assert.equal(graph.nodes[0].x,0);
 assert.ok(graph.nodes[1].x>0);
 assert.ok(layout(a,[row(a,b,true)]).nodes[1].x<0);
 assert.equal(neighbor(row(a,b,true)),b);
});
test("bounded layout handles high fanout",()=>{
 const rows=Array.from({length:400},(_,i)=>row(a,{...b,id:String(i)}));
 const start=performance.now();
 for(let i=0;i<100;i++)assert.equal(layout(a,rows).nodes.length,45);
 console.log("100 bounded layouts in ms",performance.now()-start);
 assert.deepEqual(Object.keys(why),["exact","inferred","ambiguous","unresolved"]);
});
test("exclude unmatched and failed operations and deduplicate overlap",()=>{
 const r={baseline:100,bytes:60,count:2,outcome:"success"};
 assert.equal(savings([r]).reduction,"40.0%");
 assert.equal(savings([{...r,reads:25}]).reduction,"15.0%");
 assert.equal(savings([r,{...r,unique:0}]).reduction,"-20.0%");
 for(const patch of [{baseline:null},{count:0},{outcome:"failed"}])
 assert.equal(savings([{...r,...patch}]).reduction,"Unavailable");
});
test("rail, palette, sidebar, editor and index expose the shared tool",()=>{
 for(const path of ["stores/layout.ts","../components/ActivityRail.tsx","../components/Panels/SidePanel/SidePanel.tsx","../components/Editor/ViewTab.tsx","../components/StatusBar/WorkbenchStatusBar.tsx","../pages/Workbench.page.tsx"]){
 const source=readFileSync(new URL(path,import.meta.url),"utf8");
 assert.match(source,/codeGraph/,path);
 }
});

test("graph navigation uses the active project's relative document key",()=>{
 const source=readFileSync(new URL("../components/Panels/CodeGraphPanel/CodeGraphPanelView.tsx",import.meta.url),"utf8");
 assert.match(source,/sameProject\(project,editor.project\)/);
 assert.match(source,/const path=target\.path;/);
 assert.match(source,/editor\.docs\[path\].*dirty/);
 assert.match(source,/editor\.openFile\(path,/);
 assert.doesNotMatch(source,/joinPath\(project/);
});
