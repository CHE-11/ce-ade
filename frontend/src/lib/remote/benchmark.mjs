// Run from repo root with node frontend/src/lib/remote/benchmark.mjs.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
function load(name) {
  const source = readFileSync(new URL(name + ".ts", import.meta.url), "utf8");
  const result = {};
  new Function("exports","require",ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText)(result,load);
  return result;
}
const {Exchange} = load("./exchange");
const {denied} = load("./protocol");
const sleep = ms => new Promise(done=>setTimeout(done,ms));
for (const [chunks, tools, bytes] of [[1,0,16],[100,0,4096],[100,10,0],[24,0,65536]]) {
  const packets = [];
  const peer = crypto.randomUUID();
  const device = {id:peer,key:"fixture",owner:"",managed:true,revision:1,name:"Controller",provider:"codex",inbox:"fixture",
    rules:{...denied,receivePrompt:"allow",sendResponse:"allow",receiveFiles:"allow"},count:100,limit:10,activity:true};
  const db = new Map([["bench",JSON.stringify({devices:[device]})]]);
  let writes=0, started=0, first=0, end=0, ready=0, finish=0, catalog=0;
  const heap=process.memoryUsage().heapUsed;
  const exchange=new Exchange({access:async()=>({available:true,edit:false}),receive:async()=>"transfer",finish:async()=>"ready",abort:async()=>{},write:async()=>{},
    run:async(_t,_p,_a,_e,_q,update)=>{
      started=performance.now();
      for(let n=1;n<=chunks;n++){
        update({text:"x".repeat(n*512),stage:tools && n%tools===0?"Read file":undefined});
        await sleep(20);
      }
      return {workspace:"fixture",changed:[],conflicts:[]};
    }}, {getItem:k=>db.get(k),setItem:(k,v)=>{writes++;db.set(k,v)}},()=>{},()=>{});
  const id=crypto.randomUUID();
  const link={key:"fixture",close(){},send:async p=>{
    packets.push(p);
    if (p.kind==="catalog" && !catalog) catalog=performance.now();
    if (p.kind==="ready") {
      ready ||= performance.now();
      setTimeout(()=>{
        if (p.step===0 && bytes) {
          exchange.receive(link,{kind:"chunk",id,index:0,offset:0,data:Buffer.alloc(bytes).toString("base64")});
        } else {
          finish=performance.now();
          exchange.receive(link,{kind:"finish",id});
        }
      },0);
    }
    if((p.text||p.delta)&&!first)first=performance.now();
    if(p.status==="done")end=performance.now();
  }};
  const t=performance.now();
  exchange.load("bench");
  const loaded=performance.now();
  exchange.open(link);
  while(!catalog && performance.now()-t<3000)await sleep(1);
  assert.ok(catalog);
  const offered=performance.now();
  exchange.receive(link,{config:{provider:"codex",model:"",thinking:null,fast:false,workMode:"agent",permissionMode:"read-project-strict",copy:false,capabilityRevision:1},kind:"offer",id,conversation:crypto.randomUUID(),prompt:"test",responses:true,
    files:bytes?[{path:"f",size:bytes,hash:"a".repeat(64)}]:[]});
  while(!end && performance.now()-t<7000)await sleep(10);
  assert.ok(end && first);
  assert.equal(exchange.history[0].text.length,chunks*512);
  assert.ok(ready>=offered && finish>=ready && started>=finish);
  console.log({chunks,tools,bytes,setupMs:Math.round(loaded-t),discoveryMs:Math.round(catalog-loaded),
    negotiationMs:Math.round(ready-offered),transferMs:Math.round(finish-ready),dispatchMs:Math.round(started-finish),
    submitMs:Math.round(started-t),firstMs:Math.round(first-started),
    packets:packets.length,wireBytes:Buffer.byteLength(JSON.stringify(packets)),writes,heapDelta:process.memoryUsage().heapUsed-heap});
}
