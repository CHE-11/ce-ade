import test from "node:test";
import assert from "node:assert/strict";
import {fileToolSession} from "./paseo-file-tools.mjs";
import {fileTurnEvidence,fixtureParams} from "./paseo-file-probe.mjs";

const cwd = "C:\\probe Ω";
const start = {cwd,isolatedDynamicTools:true,thread:{id:"thread",cwd,ephemeral:true,environments:[]},
  activePermissionProfile:{id:"ce-ade-probe",extends:null},instructionSources:[],
  sandbox:{type:"readOnly",networkAccess:false},approvalPolicy:"never"};
const turn = {id:"turn",status:"inProgress"};
const started = {threadId:"thread",turn};
const file = {name:"create.txt",text:"expected"};
const message = (id,args={name:"data.txt"},tool="read_snapshot")=>({
  id,method:"item/tool/call",params:{threadId:"thread",turnId:"turn",callId:"call-"+id,namespace:null,
    tool,arguments:args},
});
function setup(commit,waiting=false) {
  const snapshots = new Map([["data.txt","inside"]]);
  const session = fileToolSession(start,cwd,snapshots,commit && {...file,commit});
  snapshots.set("data.txt","replaced");
  if (!waiting) {
    session.acknowledge(turn);
    session.started(started);
  }
  return session;
}
test("only a confirmed isolated reviewer can access snapshots",()=>{
  for (const patch of [{isolatedDynamicTools:false},{instructionSources:["private"]},
    {thread:{...start.thread,environments:[{}]}},{approvalPolicy:"on-request"},
    {activePermissionProfile:{id:"other",extends:null}}]) {
    assert.throws(()=>fileToolSession({...start,...patch},cwd,[]),/Unverified/);
  }
  assert.throws(()=>fileToolSession(start,cwd,[["../alias.txt","secret"]]));
  assert.throws(()=>fileToolSession(start,cwd,[["data.txt","é".repeat(32769)]]));
  const s = setup(null,true);
  s.started(started);
  s.acknowledge(turn);
  assert.deepEqual(s.handle(message(1)),{success:true,contentItems:[{type:"inputText",text:"inside"}]});
  s.finish({threadId:"thread",turn:{...turn,status:"completed"}});
  assert.throws(()=>s.handle(message(2)),/ownership/);
});

test("both matching startup events are required and stale calls revoke access",()=>{
  for (const init of [()=>{},s=>s.started(started),s=>s.acknowledge(turn)]) {
    const s = setup(null,true);
    init(s);
    assert.throws(()=>s.handle(message(1)),/ownership/);
    assert.throws(()=>s.acknowledge(turn),/ownership/);
  }
  for (const change of [m=>m.params.threadId="other",m=>m.params.turnId="other",
    m=>m.params.namespace="mcp",m=>m.params.callId="call-0",m=>m.id=0,m=>m.method="command/exec"]) {
    const s = setup();
    s.handle(message(0));
    const m = message(1);
    change(m);
    assert.throws(()=>s.handle(m),/ownership/);
    assert.throws(()=>s.handle(message(2)),/ownership/);
  }
});

test("logical file names reject traversal, Windows device aliases and additional arguments",()=>{
  const s = setup();
  let id = 0;
  for (const name of ["../data.txt","..\\data.txt","C:\\probe Ω\\data.txt","\\\\?\\C:\\data.txt",
    "data.txt:stream","data.txt.","data.txt ","data.txt\0","DATA.TXT","other.txt",null,{}]) {
    const r = s.handle(message(id++,{name}));
    assert.deepEqual(r,{success:false,contentItems:[{type:"inputText",text:"Denied"}]});
  }
  assert.equal(s.handle(message(id++,{name:"data.txt",path:"other"})).success,false);
  assert.equal(s.handle(message(id++,{name:"data.txt"},"shell")).success,false);
  assert.equal(s.handle(message(id++)).success,true);
});

test("creation grants are exact, one-shot, and never pass data to the host callback",()=>{
  let writes = 0;
  const s = setup((...args)=>{assert.deepEqual(args,[]); writes++; return true;});
  const create = (id,patch={})=>s.handle(message(id,{...file,...patch},"create_approved_file"));
  assert.equal(create(1,{name:"other.txt"}).success,false);
  assert.equal(create(2,{text:"changed"}).success,false);
  assert.equal(create(3,{overwrite:true}).success,false);
  assert.equal(writes,0);
  assert.equal(create(4).success,true);
  assert.equal(create(5).success,false);
  assert.equal(writes,1);
  assert.equal(setup().handle(message(6,file,"create_approved_file")).success,false);
});

test("failed creation consumes the grant and hides host errors",()=>{
  let attempts = 0;
  const s = setup(()=>{attempts++; throw Error("private path");});
  for (const id of [0,1]) {
    const r = s.handle(message(id,file,"create_approved_file"));
    assert.deepEqual(r,{success:false,contentItems:[{type:"inputText",text:"Denied"}]});
  }
  assert.equal(attempts,1);
});

test("the scripted reviewer grants no other tools or environments",()=>{
  const params = fixtureParams(cwd);
  assert.equal(params.isolatedDynamicTools,true);
  assert.equal(params.ephemeral,true);
  assert.equal(params.approvalPolicy,"never");
  assert.deepEqual(params.environments,[]);
  assert.deepEqual(params.dynamicTools.map(t=>t.name),["read_snapshot","create_approved_file"]);
  assert.ok(params.dynamicTools.every(t=>t.type === "function" && !t.inputSchema.additionalProperties));
  assert.deepEqual(params.config.permissions[params.permissions],{
    filesystem:{":root":"deny",":minimal":"read",[cwd]:"read"},network:{enabled:false}});
});

test("an early timeline item is evidence only for the matching started and completed turn",()=>{
  const event = (type,turnId="t")=>({agentId:"a",event:{type,turnId,provider:"codex"}});
  const queued = event("timeline");
  const begin = event("turn_started");
  const end = event("turn_completed");
  const report = (events,reply="Finished")=>{
    const recorder = fileTurnEvidence("a");
    events.forEach(recorder.observe);
    return recorder.report(reply);
  };
  assert.deepEqual(report([queued,begin,end]),{completed:true,failures:[]});
  for (const trace of [[queued,end],[begin,begin,end],[begin,end,end],[begin],[end,begin],
    [event("timeline","other"),begin,end],[begin,event("turn_completed","other")],
    [begin,{...queued,agentId:"other"},end],[begin,event("subscription_restored"),end],
    [begin,event("permission_requested"),end],[begin,event("turn_failed"),end]]) {
    assert.equal(report(trace).completed,false);
  }
  assert.equal(report([begin,end],"unexpected").completed,false);
});
