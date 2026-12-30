import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import ts from "typescript";

async function load(name, deps={}) {
  const src = await readFile(new URL(name,import.meta.url),"utf8");
  const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const api={};
  new Function("require","exports",js)(name=>deps[name],api);
  return api;
}
const protocol=await load("./protocol.ts");
const {Exchange}=await load("./exchange.ts",{"./protocol":protocol});
const id=()=>crypto.randomUUID();
function fixture() {
  const db=new Map(), calls=[], packets=[], aborts=[];
  const storage={getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v)};
  const device={ id:id(), owner:"",name:"Controller",key:"peer",revision:1,provider:"codex",inbox:"inbox",
    rules:{...protocol.denied,receivePrompt:"allow",sendResponse:"allow"},count:3,limit:1,paused:false,edit:false };
  db.set("test",JSON.stringify({devices:[device]}));
  const native={
    receive:async()=>id(),finish:async()=>"done",abort:async token=>aborts.push(token),
    run:async(token,project,provider,edit,prompt,update,session)=>{
      calls.push(session);
      update({stage:"Read file"}); update({text:"done"});
      return {workspace:"private",changed:[],conflicts:[]};
    }
  };
  const exchange=new Exchange(native,storage,()=>{},()=>{});
  exchange.load("test");
  const link={key:"peer",send:async p=>packets.push(p),close(){}};
  exchange.open(link);
  return {exchange,link,calls,packets,db,aborts};
}
const wait=ms=>new Promise(done=>setTimeout(done,ms));
async function run(f,conversation) {
  const offer={kind:"offer",id:id(),prompt:"prompt",conversation,files:[],responses:true};
  f.exchange.receive(f.link,offer);
  await wait(100);
  f.exchange.receive(f.link,{kind:"finish",id:offer.id});
  await wait(250);
  return offer;
}
test("Agent availability and read-only policy constrain every advertised workflow grant", async()=>{
  const f=fixture(), d=f.exchange.devices[0];
  Object.assign(d,{edit:true,sync:true,project:"approved",check:"pinned",commit:true,push:true});
  f.exchange.native.access=async()=>({available:true,edit:false});
  await f.exchange.announce(d,f.link);
  await wait(100);
  const caps=f.packets.filter(p=>p.kind==="capabilities").at(-1);
  assert.equal(caps.sync,true);
  for(const key of ["edit","check","commit","push"]) assert.equal(caps[key],false);
  f.exchange.native.access=async()=>{throw Error("private path");};
  await f.exchange.announce(d,f.link);
  await wait(100);
  assert.equal(f.packets.filter(p=>p.kind==="readiness").at(-1).chats,"provider");
  assert.equal(JSON.stringify(f.packets).includes("private path"),false);
  const before=f.packets.length;
  const pending=f.exchange.announce(d,f.link);
  d.revision++;
  await pending;
  await wait(100);
  assert.equal(f.packets.length,before);
});
test("storage pressure retains active jobs and undecided reviews ahead of completed history",()=>{
  const f=fixture();
  const row=()=>({id:id(),peer:f.exchange.devices[0].id,prompt:"test",text:"",state:"done"});
  const live={...row(),state:"running"},review={...row(),report:{ready:true}};
  const old={...row(),text:"a".repeat(10000)};
  f.exchange.history=[row(),old,live,review];
  const save=f.exchange.storage.setItem;
  f.exchange.storage.setItem=(k,v)=>{if(v.length>2000)throw Error("quota");save(k,v);};
  f.exchange.flush();
  const saved=JSON.parse(f.db.get("test.sessions")).history;
  assert.deepEqual(saved.map(i=>i.id),[f.exchange.history[0].id,live.id,review.id]);
});
test("a failed durable transcript write cannot acknowledge or launch a job",async()=>{
  const f=fixture(),write=f.exchange.storage.setItem;
  f.exchange.storage.setItem=(k,v)=>{if(k.endsWith(".sessions"))throw Error("quota");write(k,v);};
  const offer=await run(f,id());
  assert.equal(f.calls.length,0);
  assert.equal(f.packets.some(p=>p.kind==="receipt"&&p.id===offer.id),false);
  assert.equal(JSON.parse(f.db.get("test")).receipts.length,0);
});
test("a permission save failure preserves other devices without restoring the old grant",()=>{
  const f=fixture(),d=f.exchange.devices[0],other={...d,id:id(),key:"other"};
  f.exchange.devices.push(other);
  f.exchange.save();
  const write=f.exchange.storage.setItem;
  f.exchange.storage.setItem=(k,v)=>{if(v.includes("too large"))throw Error("quota");write(k,v);};
  assert.throws(()=>f.exchange.update(d,{project:"too large"}));
  assert.deepEqual(JSON.parse(f.db.get("test")).devices.map(i=>i.id),[other.id]);
  assert.equal(d.rules.receivePrompt,"deny");
});

test("legacy grants preserve chat but never authorize repository operations",async()=>{
  const f=fixture();
  assert.equal(f.exchange.devices.length,1);
  f.exchange.receive(f.link,{kind:"offer",id:id(),conversation:id(),prompt:"run",responses:true,files:[],
    task:{mode:"publish",base:{remote:"a".repeat(64),head:"b".repeat(40),branch:"main",dirty:false}}});
  await wait(100);
  assert.ok(f.packets.some(p=>p.kind==="denied"));
  assert.equal(f.calls.length,0);
});
test("separate sessions, ordered replies, durable receipts and explicit activity sharing",async()=>{
  const f=fixture(), conversation=id();
  const first=await run(f,conversation);
  const second=await run(f,conversation);
  await run(f,id());
  assert.equal(f.calls.length,3);
  assert.equal(f.calls[0].id,f.calls[1].id);
  assert.notEqual(f.calls[0].id,f.calls[2].id);
  assert.notEqual(f.calls[0].id,conversation);
  assert.deepEqual(f.packets.find(p=>p.kind==="progress" && p.id===first.id).stages,[]);
  assert.equal(JSON.parse(f.db.get("test")).receipts.length,3);
  assert.ok(!f.db.get("test").includes('"prompt":"prompt"'));
  f.exchange.closed(f.link);f.exchange.open(f.link);
  f.exchange.receive(f.link,first);
  f.exchange.receive(f.link,{kind:"resume",id:second.id});
  await wait(320);
  assert.equal(f.calls.length,3);
  const updates=f.packets.filter(p=>p.kind==="progress" && p.id===first.id);
  assert.ok(updates.length>1 && updates.at(-1).seq>updates[0].seq);
  assert.ok(updates.every(p=>p.text==="done" && protocol.packet(p)));
  const d=f.exchange.devices[0];
  f.exchange.update(d,{activity:true});
  const third=await run(f,conversation);
  assert.notEqual(f.calls.at(-1).id,f.calls[0].id);
  assert.deepEqual(f.packets.find(p=>p.kind==="progress" && p.id===third.id).stages,["Read file"]);
});

test("a running job stops on revocation and can no longer share its result",async()=>{
  const f=fixture();
  let finish;
  f.exchange.native.run=()=>new Promise(resolve=>{finish=resolve;});
  const offer=await run(f,id());
  const device=f.exchange.devices[0];
  f.exchange.update(device,{},true);
  finish({changed:[],workspace:"private",conflicts:[]});
  await wait(230);
  assert.equal(f.aborts.length,1);
  assert.ok(!f.packets.some(p=>p.id===offer.id && p.status==="done"));
  assert.equal(f.exchange.history.length,0);
});
test("Controller accepts only increasing snapshots and waits for cancellation acknowledgement",async()=>{
  const f=fixture(), d=f.exchange.devices[0];
  d.owner="agent";d.rules={...protocol.denied,sendPrompt:"allow",receiveResponse:"allow"};
  const receive=p=>f.exchange.receive(f.link,p);
  receive({kind:"capabilities",version:2,provider:"codex",edit:false,activity:false,sync:false,check:false,commit:false,push:false});
  const promise=f.exchange.submit(d,"owner","message",undefined,true);
  const job=f.exchange.history[0];
  await wait(90);
  receive({kind:"ready",id:job.id,step:0});
  await wait(90);
  receive({kind:"receipt",id:job.id,responses:true});
  assert.ok(await promise);
  const snapshot={kind:"progress",status:"running",seq:2,id:job.id,text:"new",stages:[]};
  receive(snapshot);receive({...snapshot,seq:1,text:"stale"});
  assert.equal(job.text,"new");
  f.exchange.cancel(job);
  receive({kind:"receipt",id:job.id,responses:true});
  receive({...snapshot,seq:3});
  assert.equal(job.state,"stopping");
  await wait(50);
  assert.ok(f.packets.some(p=>p.kind==="cancel" && p.id===job.id));
  receive({...snapshot,status:"cancelled",seq:4});
  assert.equal(job.state,"cancelled");
});

test("a restart rejoins only the original peer workspace and does not replay a prompt",async()=>{
  const f=fixture(), original=id(), conversation=id(), turn=id();
  const d=f.exchange.devices[0];
  const item={id:original,peer:d.id,at:10,revision:d.revision,incoming:true,prompt:"continue",text:"",state:"running",accepted:true,responses:true,turn,workspaceId:id(),seq:3,conversation,files:[]};
  f.db.set("test.sessions",JSON.stringify({history:[item]}));
  let resumed=0;
  const next=new Exchange({...f.exchange.native,resume:async(t,w,update)=>{
    assert.equal(t,turn);
    assert.equal(w,item.workspaceId);
    resumed++;
    update({text:"restored"});
  }},f.exchange.storage,()=>{},()=>{});
  next.load("test");await wait(20);
  assert.equal(resumed,1);
  assert.equal(next.history[0].text,"restored");
  assert.equal(next.history[0].state,"done");
  assert.equal(f.calls.length,0);
});
test("changed grants and forged retries cannot publish a task",async()=>{
  const f=fixture(),d=f.exchange.devices[0];
  f.exchange.update(d,{sync:true,project:"approved",check:"pinned",edit:true,commit:true,push:true});
  const task={mode:"publish",retry:id(),base:{remote:"a".repeat(64),head:"b".repeat(40),branch:"main",dirty:false}};
  f.exchange.receive(f.link,{kind:"offer",id:id(),conversation:id(),prompt:"run",responses:true,files:[],task});
  await wait(150);
  assert.ok(f.packets.some(p=>p.kind==="denied"));
  assert.equal(f.calls.length,0);
});
test("two peers transfer attachments, queue follow-ups and recover a missing final snapshot",async()=>{
  const controller=fixture(),agent=fixture();
  const c=controller.exchange,a=agent.exchange;
  c.closed(controller.link);a.closed(agent.link);
  const d=c.devices[0], host=a.devices[0];
  d.owner="agent";
  d.rules={...protocol.denied,sendPrompt:"allow",sendFiles:"allow",receiveResponse:"allow"};
  host.rules.receiveFiles="allow";
  host.activity=true;
  const data=[];
  const ctrl={key:"peer",close(){},send:async p=>{assert.ok(protocol.packet(p));setTimeout(()=>a.receive(executor,p),0);}};
  let drop=true;
  const executor={key:"peer",close(){},send:async p=>{
    assert.ok(protocol.packet(p));
    if (!drop || p.kind!=="progress" || p.status!=="done") setTimeout(()=>c.receive(ctrl,p),0);
  }};
  c.native.read=async(token,index)=>["YQ==","Yg==","Yw=="][index];
  a.native.write=async(token,index,offset,chunk)=>data.push([index,chunk]);
  c.open(ctrl);a.open(executor);
  await wait(120);
  assert.ok(c.capabilities.has(d.id));
  const files=[0,1,2].map(n=>({path:n+".txt",size:1,hash:"a".repeat(64)}));
  assert.equal(await c.submit(d,"chat","first",{token:id(),files},true),true);
  assert.deepEqual(data,[[0,"YQ=="],[1,"Yg=="],[2,"Yw=="]]);
  await wait(250);
  assert.equal(c.history[0].state,"running");
  c.closed(ctrl);a.closed(executor);
  drop=false;c.open(ctrl);a.open(executor);
  await wait(420);
  assert.equal(c.history[0].state,"done");
  assert.equal(c.history[0].text,"done");
  assert.deepEqual(c.history[0].stages,["Read file"]);
  a.native.reuse=async()=>[0,2];
  assert.equal(await c.submit(d,"chat","second",{token:id(),files},true),true);
  assert.deepEqual(data.slice(3),[[1,"Yg=="]]);
  assert.deepEqual(c.history[0].reused,[0,2]);
  await wait(250);
  assert.equal(agent.calls.length,2);
  assert.equal(agent.calls[0].id,agent.calls[1].id);
});

test("transfer progress accounts for existing, partial and empty files",()=>{
  const files=[100,50,30,0].map(size=>({size}));
  assert.deepEqual(protocol.transferProgress(files,125),[100,50,0,100]);
  assert.deepEqual(protocol.transferProgress(files,155,[0,2]),[100,50,100,100]);
  assert.ok(!protocol.packet({kind:"ready",id:id(),step:0,reused:[1,1]}));
  assert.ok(!protocol.packet({kind:"ready",id:id(),step:1,reused:[1]}));
});
test("strict packets reject invalid stages, nested commands and unexpected fields",()=>{
  const event={kind:"progress",id:id(),seq:1,text:"",stages:["Working"],status:"running"};
  assert.ok(protocol.packet(event));
  assert.ok(!protocol.packet({...event,stages:[{}]}));
  assert.ok(!protocol.packet({...event,seq:-1}));
  const offer={kind:"offer",id:id(),prompt:"ok",files:[],responses:true};
  assert.ok(protocol.packet(offer));
  assert.ok(!protocol.packet({...offer,conversation:"../bad"}));
  assert.ok(!protocol.packet({...offer,conversation:id(),task:{mode:"run",command:"x"}}));
});
