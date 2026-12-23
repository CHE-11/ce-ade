import test from "node:test";
import assert from "node:assert/strict";
import {fileToolSession,projectFileSession,nativeFileSession} from "./paseo-file-tools.mjs";
import {openFileChannel} from "./paseo-file-channel.mjs";
import {nativeRestrictedTurn} from "./paseo-restricted-turn.mjs";
import {PassThrough} from "node:stream";
import {snapshotSession} from "./paseo-snapshot-host.mjs";
import {realpathSync} from "node:fs";
import {fileTurnEvidence,fixtureParams} from "./paseo-file-probe.mjs";

const cwd = "C:\\probe Ω";
const start = {cwd,isolatedDynamicTools:true,thread:{id:"thread",cwd,ephemeral:true,environments:[]},
  activePermissionProfile:{id:"ce-ade-probe",extends:null},instructionSources:[],
  sandbox:{type:"readOnly",networkAccess:false},approvalPolicy:"never"};
const turn = {id:"turn",status:"inProgress"};

test("real host snapshots expose only listed files and policy changes invalidate pending edits",()=>{
  const controller = new AbortController();
  let commits = 0;
  const name = "main/paseo-file-tools.mjs";
  const approval = {tool:"edit_approved_file",text:"new",expires:Date.now()+60000,commit:()=>++commits === 1};
  const root = {base:realpathSync.native("scripts"),label:"main",access:"edit",
    entries:[{path:"paseo-file-tools.mjs",approval}]};
  const included = {base:realpathSync.native("docs"),label:"docs",access:"read",
    entries:[{path:"paseo-isolation.md"}]};
  const open = (...roots)=>snapshotSession(start,cwd,{roots,signal:controller.signal,active:()=>true});
  assert.throws(()=>open({...root,access:"read"}),/unavailable/);
  assert.throws(()=>open(root,{...included,base:root.base}),/unavailable/);
  assert.throws(()=>open({...root,entries:[{path:"../package.json"}]}),/unavailable/);
  const session = open(root,included);
  session.started(started);
  session.acknowledge(turn);
  assert.match(session.handle(message(1,{name})).contentItems[0].text,/projectFileSession/);
  assert.equal(session.handle(message(2,{name:"docs/paseo-isolation.md"})).success,true);
  assert.equal(session.handle(message(3,{name:"main/paseo-bridge.mjs"})).success,false);
  controller.abort();
  assert.equal(session.handle(message(4,{name,text:"new"},approval.tool)).success,false);
  assert.equal(commits,0);
  assert.throws(()=>open(root),/unavailable/);
});

function project(entries,active = ()=>true,access = "edit") {
  const session = projectFileSession(start,cwd,{active,roots:[
    {label:"main",access,entries},
    {label:"included",access:"read",entries:[{path:"src/a.ts",text:"readable"}]},
  ]});
  session.started(started);
  session.acknowledge(turn);
  let id = 0;
  return (tool,args)=>session.handle(message(++id,args,tool));
}

test("only supplied snapshots can be listed, searched and read until revocation",()=>{
  let active = true;
  const call = project([],()=>active);
  const name = "included/src/a.ts";
  assert.equal(call("list_files",{name:"included/src"}).contentItems[0].text,JSON.stringify([name]));
  assert.equal(call("search_files",{text:"read"}).contentItems[0].text,JSON.stringify([name]));
  assert.equal(call("read_snapshot",{name}).contentItems[0].text,"readable");
  for (const path of ["../a","C:/etc","src\\a","con.txt",".git/config","a:stream","a."]) {
    assert.throws(()=>project([{path,text:"x"}]));
    assert.equal(call("read_snapshot",{name:path}).success,false);
  }
  assert.equal(call("read_snapshot",{name:"sibling/src/a.ts"}).success,false);
  active = false;
  assert.equal(call("read_snapshot",{name}).success,false);
  active = true;
  assert.equal(call("read_snapshot",{name}).success,false);
});

test("approvals bind exact creation, replacement or patch and consume once",()=>{
  for (const tool of ["create_approved_file","edit_approved_file","patch_approved_file"]) {
    let commits = 0;
    const patch = tool.startsWith("patch") ? {before:"old"} : {};
    const args = {name:"main/a.ts",text:"new",...patch};
    const approval = {tool,...patch,text:"new",expires:Date.now()+60000,commit:()=>++commits === 1};
    const entry = {path:"a.ts",text:tool.startsWith("create") ? undefined : "old!",approval};
    assert.throws(()=>project([entry],undefined,"read"));
    assert.equal(project([{...entry,approval:{...approval,expires:0}}])(tool,args).success,false);
    const call = project([entry]);
    assert.equal(call(tool,{...args,name:"included/src/a.ts"}).success,false);
    assert.equal(call(tool,{...args,text:"other"}).success,false);
    assert.equal(call(tool,args).success,true);
    assert.equal(call(tool,args).success,false);
    assert.equal(commits,1);
    assert.equal(call("read_snapshot",{name:args.name}).contentItems[0].text,patch.before ? "new!" : "new");
  }
});

test("host conflict invalidates the turn and ambiguous patches fail closed",()=>{
  const approval = {tool:"patch_approved_file",before:"x",text:"y",expires:Date.now()+60000,commit:()=>false};
  assert.throws(()=>project([{path:"a",text:"xx",approval}]));
  const call = project([{path:"a",text:"x",approval}]);
  assert.equal(call(approval.tool,{name:"main/a",before:"x",text:"y"}).success,false);
  assert.equal(call("read_snapshot",{name:"main/a"}).success,false);
});
const started = {threadId:"thread",turn};
const file = {name:"create.txt",text:"expected"};
const message = (id,args={name:"data.txt"},tool="read_snapshot")=>({
  id,method:"item/tool/call",params:{threadId:"thread",turnId:"turn",callId:"call-"+id,namespace:null,
    tool,arguments:args},
});
async function streamFixture(ack) {
  const input = new PassThrough(), output = new PassThrough();
  const identity = {session:"chat",turnId:"host"};
  input.write(JSON.stringify(identity)+"\n");
  const frames = [], delivered = [];
  output.on("data",data=>{
    const frame = JSON.parse(data);
    frames.push(frame);
    if (frame.sequence && ack) setImmediate(()=>input.write(JSON.stringify({
      ...identity,sequence:ack(frame.sequence),
    })+"\n"));
  });
  const router = await nativeRestrictedTurn(input,output,start,cwd,6,e=>delivered.push(e.text));
  await router.receive({id:6,result:{turn}});
  await router.receive({method:"turn/started",params:started});
  const delta = (text,threadId="thread")=>router.receive({method:"item/agentMessage/delta",
    params:{threadId,turnId:turn.id,itemId:"answer",delta:text}});
  return {router,frames,delivered,delta};
}

test("restricted launcher orders burst deltas before completion",async()=>{
  const {router,frames,delivered,delta} = await streamFixture(n=>n);
  const completed = {method:"turn/completed",params:{threadId:"thread",turn:{...turn,status:"completed"}}};
  assert.deepEqual(await Promise.all([delta("a"),delta("Ω"),router.receive(completed)]),[false,false,true]);
  assert.deepEqual(delivered,["a","Ω"]);
  assert.deepEqual(frames.map(frame=>frame.sequence ?? frame.finished),[1,2,true]);
  await assert.rejects(delta("late"));
});

test("foreign streams and mismatched acknowledgements prevent further delivery",async()=>{
  for (const id of ["foreign","thread"]) {
    const {delta,frames,delivered} = await streamFixture(n=>n+1);
    await assert.rejects(delta("first",id));
    await assert.rejects(delta("late"));
    assert.equal(frames.length,id === "thread" ? 1 : 0);
    assert.deepEqual(delivered,[]);
  }
});

test("interruption revokes a turn while a stream acknowledgement is pending",async()=>{
  const {router,delivered,delta} = await streamFixture();
  const pending = assert.rejects(delta("late"));
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(router.receive({method:"turn/completed",params:{turn:{status:"interrupted"}}}));
  await pending;
  assert.deepEqual(delivered,[]);
});

test("private file channel rejects crossed replies and unexpected EOF",async()=>{
  for (const fault of ["session","turnId","callId","disconnect","malformed"]) {
    const input = new PassThrough(), output = new PassThrough();
    input.write(JSON.stringify({session:"chat",turnId:"host-turn"})+"\n");
    const channel = await openFileChannel(input,output,start,cwd);
    channel.tools.started(started);
    channel.tools.acknowledge(turn);
    let count = 0;
    output.on("data",data=>{
      count++;
      if (fault === "disconnect") return input.end();
      if (fault === "malformed") return input.end("invalid\n");
      const {session,turnId,callId} = JSON.parse(data);
      input.write(JSON.stringify({session,turnId,callId,text:"private",[fault]:"other"})+"\n");
    });
    for (const id of [1,2]) {
      const reply = await channel.tools.handle(message(id));
      assert.equal(reply.success,false);
      assert.equal(reply.contentItems[0].text,"Denied");
    }
    assert.equal(count,1);
    channel.close();
  }
});

test("native requests retain host identity and reject extra fields before exchange", async()=>{
  const calls = [];
  const session = nativeFileSession(start,cwd,{session:"chat",turnId:"host-turn",
    exchange:async frame=>{ calls.push(frame); return "initial"; }});
  session.started(started);
  session.acknowledge(turn);
  const args = {name:"main/example.txt"};
  assert.equal((await session.handle(message(1,args))).contentItems[0].text,"initial");
  assert.equal((await session.handle(message(2,{...args,tool:"shell"}))).success,false);
  assert.equal((await session.handle(message(3,{name:"../file"}))).success,false);
  assert.equal((await session.handle(message(4,args,"shell"))).success,false);
  assert.deepEqual(calls,[{session:"chat",turnId:"host-turn",callId:"call-1",
    tool:"read_snapshot",arguments:args}]);
  assert.throws(()=>session.handle(message(1,args)),/ownership/);
});

test("revocation cancels pending native approvals and suppresses late results", async()=>{
  let signal;
  const pending = Promise.withResolvers();
  const session = nativeFileSession(start,cwd,{session:"chat",turnId:"host-turn",
    exchange:(_,abort)=>{ signal = abort; return pending.promise; }});
  session.started(started);
  session.acknowledge(turn);
  const reply = session.handle(message(1,file,"create_approved_file"));
  session.revoke();
  assert.equal(signal.aborted,true);
  pending.resolve("Applied");
  assert.equal((await reply).success,false);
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
  assert.deepEqual(params.dynamicTools.map(t=>t.name),["read_snapshot","create_approved_file",
    "list_files","search_files","edit_approved_file","patch_approved_file"]);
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
