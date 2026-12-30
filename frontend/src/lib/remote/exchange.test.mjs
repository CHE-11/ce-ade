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
const modules={"./capabilities":await load("./capabilities.ts"),"./stream":await load("./stream.ts")};
const protocol=await load("./protocol.ts",modules);
const {Exchange}=await load("./exchange.ts",{"./protocol":protocol,...modules});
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

test("managed turns validate provider options and pin the selection across queued changes",async()=>{
  const f=fixture(),d=f.exchange.devices[0];
  f.exchange.native.access=async()=>({available:true,edit:true});
  f.exchange.native.models=async agent=>({agent,session:"private",cwd:"private",models:[{id:"model",name:"Example",efforts:["high"],fast:true}]});
  f.exchange.update(d,{managed:true,edit:true});
  await wait(240);
  const catalog=f.packets.filter(p=>p.kind==="catalog").at(-1);
  assert.ok(protocol.packet(catalog));
  assert.equal(JSON.stringify(catalog).includes("private"),false);
  const config={provider:"claude",model:"model",thinking:"high",fast:true,permissionMode:"edit-project-ask",copy:false,workMode:"agent",capabilityRevision:d.revision};
  const offer={kind:"offer",id:id(),conversation:id(),prompt:"test",files:[],config,responses:true};
  f.exchange.receive(f.link,{...offer,id:id(),config:{...config,model:"missing"}});
  f.exchange.receive(f.link,offer);
  await wait(90);
  f.exchange.receive(f.link,{kind:"finish",id:offer.id});
  await wait(130);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].config,config);
  assert.ok(f.packets.some(p=>p.kind==="denied"));
  f.exchange.setAvailable(false);
  assert.equal(f.exchange.known("peer"),false);
  assert.equal(JSON.parse(f.db.get("test")).available,false);
  assert.equal(JSON.parse(f.db.get("test")).devices[0].paused,false);
});

test("global availability survives restart independently of individual disconnects",()=>{
  const f=fixture();
  f.exchange.paired({key:"other",owner:"",name:"Other Controller"});
  f.exchange.update(f.exchange.devices[0],{paused:true});
  f.exchange.paired({key:"outgoing",owner:"local",name:"Other Agent"});
  f.exchange.setAvailable(false);
  assert.equal(f.exchange.links.size,0);
  const restored=new Exchange(f.exchange.native,f.exchange.storage,()=>{},()=>{});
  restored.load("test");
  assert.equal(restored.known("outgoing"),true);
  assert.equal(restored.known("peer"),false);
  restored.open(f.link);
  assert.equal(restored.links.size,0);
  restored.setAvailable(true);
  assert.equal(restored.known("other"),false);
  assert.equal(restored.known("peer"),true);
});

test("disable cancels active and queued work even when a late native success arrives",async()=>{
  const f=fixture();
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const conversation=id();
  const calls=[];
  f.exchange.native.run=async token=>{calls.push(token);return pending;};
  await run(f,conversation);
  await run(f,conversation);
  assert.deepEqual(f.exchange.history.map(i=>i.state),["queued","running"]);
  f.exchange.setAvailable(false);
  assert.ok(f.aborts.includes(calls[0]));
  finish({workspace:"private",changed:[],conflicts:[]});
  await wait(10);
  assert.equal(calls.length,1);
  assert.deepEqual(f.exchange.history.map(i=>i.state),["cancelled","cancelled"]);
  assert.deepEqual(JSON.parse(f.db.get("test.sessions")).history.map(i=>i.state),["cancelled","cancelled"]);
});

test("late recovery tokens are aborted even if availability was restored",async()=>{
  const f=fixture();
  const item={id:id(),peer:f.exchange.devices[0].id,revision:1,turn:id(),workspaceId:id(),files:[],
    incoming:true,accepted:true,responses:true,prompt:"recover",text:"before",state:"running",seq:2};
  f.db.set("test.sessions",JSON.stringify({history:[item]}));
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  const next=new Exchange({...f.exchange.native,resume:async(t,w,update)=>{
    await gate;
    update({token:"late",text:"after"});
  }},f.exchange.storage,()=>{},()=>{});
  next.load("test");
  next.setAvailable(false);
  next.setAvailable(true);
  resume();
  await wait(10);
  assert.deepEqual(f.aborts,["late"]);
  assert.equal(next.history[0].state,"cancelled");
  assert.equal(next.history[0].text,"before");
});

test("an idle relay admits a short handshake and checks the link again after waiting", async()=>{
  const f=fixture(), d=f.exchange.devices[0];
  await wait(130);
  f.packets.length=0;
  const packet={kind:"resume",id:id()};
  const burst=Array.from({length:6},()=>f.exchange.send(d,f.link,packet));
  assert.equal(f.packets.length,5);
  f.exchange.closed(f.link);
  const outcomes=await Promise.allSettled(burst);
  assert.deepEqual(outcomes.map(o=>o.status),[...Array(5).fill("fulfilled"),"rejected"]);
  assert.equal(f.packets.length,5);
});

test("decisions bind to the pending request and only failed answers can be retried",async()=>{
  const f=fixture(),d=f.exchange.devices[0];
  d.managed=true;
  const row={id:id(),peer:d.id,revision:d.revision,incoming:true,workspaceId:id(),turn:id(),accepted:true,
    responses:true,config:{},state:"running",pending:[{id:"p",prompt:"Edit?"},{id:"q",questions:[{}]}]};
  f.exchange.history.push(row);
  const calls=[];
  let resolve,reject;
  f.exchange.native.decide=(...args)=>{
    calls.push(args);
    return new Promise((yes,no)=>{resolve=yes;reject=no;});
  };
  const decide=(overrides={})=>f.exchange.receive(f.link,{kind:"decide",id:row.id,request:"p",choice:"once",answers:null,...overrides});
  decide({id:id()});
  decide({request:"q"});
  decide({request:"q",choice:"answer",answers:["A","B"]});
  decide({choice:"alwaysProject"});
  d.revision++;
  decide();
  d.revision--;
  assert.equal(calls.length,0);
  decide();
  decide({choice:"deny"});
  assert.deepEqual(calls,[[row.workspaceId,row.turn,"p","once",undefined]]);
  reject(Error("temporarily unavailable"));
  await wait(0);
  decide({choice:"deny"});
  resolve();
  await wait(0);
  decide();
  assert.equal(calls.length,2);
  assert.equal(calls[1][3],"deny");
  assert.deepEqual(row.pending.map(p=>p.id),["q"]);
  decide({request:"q",choice:"answer",answers:["yes"]});
  assert.equal(calls.length,3);
  const replacement={id:"q",questions:[{question:"Replacement?"}]};
  f.exchange.event(row,{decision:replacement});
  resolve();
  await wait(0);
  assert.deepEqual(row.pending,[replacement]);
  f.exchange.event(row,{withdraw:"q"});
  decide({request:"q",choice:"answer",answers:["no"]});
  assert.equal(calls.length,3);
});

test("managed replay repairs a dropped delta without retransmitting earlier text or starting a turn",async()=>{
  const agent=fixture(),client=fixture();
  const a=agent.exchange.devices[0],c=client.exchange.devices[0];
  c.owner="controller";
  c.rules={...protocol.denied,receiveResponse:"allow"};
  a.managed=true;
  const job={id:id(),peer:a.id,revision:a.revision,conversation:id(),config:{},accepted:true,responses:true,
    incoming:true,state:"running",seq:1,text:"previous text"};
  const row={...job,peer:c.id,incoming:false};
  client.exchange.history.push(row);
  const stream={item:job,previous:job.text};
  agent.exchange.streams.set(a.id+"/"+job.id,stream);
  const config={provider:"codex",model:"test",thinking:null,fast:false,workMode:"agent",
    permissionMode:"read-project-strict",copy:false,capabilityRevision:1};
  job.config=config;
  row.config={...config};
  const plain=agent.exchange.receipt(agent.link,job.id,true,job);
  assert.deepEqual(plain,{kind:"receipt",id:job.id,responses:true});
  agent.exchange.receive(agent.link,{kind:"streamOptions",version:1});
  const receipt=agent.exchange.receipt(agent.link,job.id,true,job);
  assert.equal(protocol.packet(receipt),true);
  assert.equal(protocol.packet({...receipt,responses:false}),false);
  assert.equal(protocol.packet({...receipt,config:{...config,private:"hidden"}}),false);
  client.exchange.receive(client.link,receipt);
  assert.deepEqual(row.confirmedConfig,config);
  for(const text of [" missing"," final"]){
    job.text+=text;
    agent.exchange.publish(stream);
    await wait(80);
  }
  const frames=agent.packets.filter(p=>p.kind==="delta");
  assert.equal(frames.length,2);
  client.exchange.receive(client.link,frames[1]);
  client.exchange.receive(client.link,frames[1]);
  const requests=client.packets.filter(p=>p.kind==="replay");
  assert.deepEqual(requests,[{kind:"replay",id:job.id,after:1}]);
  assert.equal(protocol.packet({...requests[0],after:-1}),false);
  assert.equal(protocol.packet({...requests[0],prompt:"ignored"}),false);
  agent.exchange.receive(agent.link,requests[0]);
  const repair=agent.packets.at(-1);
  assert.equal(repair.delta," missing final");
  client.exchange.receive(client.link,repair);
  client.exchange.receive(client.link,frames[0]);
  assert.equal(row.text,job.text);
  assert.equal(row.seq,job.seq);
  agent.exchange.receive(agent.link,{...requests[0],after:0});
  await wait(80);
  const checkpoint=agent.packets.at(-1);
  assert.equal(checkpoint.kind,"progress");
  assert.equal(checkpoint.text,job.text);
  assert.equal(stream.replay,undefined);
  assert.equal(agent.calls.length,0);
  const count=agent.packets.length;
  a.revision++;
  agent.exchange.receive(agent.link,requests[0]);
  await wait(80);
  assert.equal(agent.packets.length,count);
  client.exchange.closed(client.link);
  const legacy={...client.link};
  client.exchange.open(legacy);
  client.exchange.receive(legacy,{...frames[1],seq:row.seq+2,after:row.seq+1});
  await wait(80);
  assert.equal(client.packets.at(-1).kind,"resume");
  client.exchange.receive(legacy,{...receipt,config:{...config,model:"unexpected"}});
  assert.equal(row.state,"failed");
  assert.match(row.error,/different settings/);
  assert.deepEqual(row.config,config);
  assert.equal(client.packets.at(-1).kind,"cancel");
});

test("the replay window evicts old cursors and bounds the reply suffix",()=>{
  const window=new modules["./stream"].ReplayWindow();
  for(let n=0;n<33;n++)window.remember(n,n);
  assert.equal(window.since(0,"abc"),undefined);
  assert.equal(window.since(1,"abc"),"bc");
  assert.equal(window.since(1,"a".repeat(65538)),undefined);
  assert.equal(window.since(1,undefined),undefined);
});

test("stream gaps never corrupt the displayed answer",()=>{
  const row={seq:1,text:"abc"};
  const event={kind:"delta",seq:3,after:2,id:id(),delta:"ghi"};
  const {appendDelta}=modules["./stream"];
  assert.equal(appendDelta(row,event),"gap");
  assert.equal(appendDelta(row,{...event,after:1,seq:2,delta:"def"}),"ok");
  assert.equal(appendDelta(row,event),"ok");
  assert.equal(appendDelta(row,event),"stale");
  assert.equal(row.text,"abcdefghi");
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
test("GitHub grants negotiate names only for owner sync and reject other owners and stale clients", async () => {
  const controller = fixture(), agent = fixture();
  const c = controller.exchange, a = agent.exchange;
  c.closed(controller.link);
  a.closed(agent.link);
  const d = c.devices[0], host = a.devices[0];
  d.owner = "agent";
  d.rules = {...protocol.denied, sendPrompt:"allow", receiveResponse:"allow"};
  const owners = ["CHE-11", "MyOrganisation"];
  a.update(host, { sync:true, githubOwners:owners });
  const offers = [], announcements = [];
  const ctrl = { key:"peer", close(){}, send:async p => {
    assert.ok(protocol.packet(p));
    if (p.kind === "offer") offers.push(p);
    setTimeout(() => a.receive(executor, p), 0);
  }};
  const executor = { key:"peer", close(){}, send:async p => {
    assert.ok(protocol.packet(p));
    if (p.kind === "capabilities") announcements.push(p);
    setTimeout(() => c.receive(ctrl, p), 0);
  }};
  c.open(ctrl);
  a.open(executor);
  await wait(150);
  assert.equal(announcements[0].sync, false);
  assert.equal(c.capabilities.get(d.id).github, true);
  assert.ok(!JSON.stringify(announcements).includes("CHE-11"));
  const restored = new Exchange(a.native, a.storage, () => {}, () => {});
  restored.load("test");
  assert.deepEqual(restored.devices[0].githubOwners, owners);
  assert.equal(restored.devices[0].sync, true);
  const base = {remote:"a".repeat(64),head:"b".repeat(40),branch:"main",dirty:false};
  const submit = github => c.submit(d,"chat","sync",undefined,true,undefined,
    {mode:"clone",base:github ? {...base,github} : base});
  assert.throws(() => submit(), /GitHub origin/);
  assert.equal(await submit("myorganisation/one"),true);
  await wait(200);
  assert.equal(agent.calls[0].workflow.base.github, "myorganisation/one");
  assert.deepEqual(agent.calls[0].workflow.githubOwners, owners);
  assert.equal(agent.calls[0].workflow.remoteUrl, undefined);
  const offer = offers[0];
  for (const github of ["CHE-11/../repo", "CHE-11/%2f", "CHE-11/repo?x", "CHE-11/repo.git", "bad@github.com/repo"]) {
    assert.equal(protocol.packet({...offer,task:{mode:"clone",base:{...base,github}}}),false);
  }
  for (const path of ["CHE-110/one", undefined]) {
    const task = {mode:"clone",base:path ? {...base,github:path} : base};
    a.receive(executor, {...offer,id:id(),task});
  }
  await wait(100);
  assert.equal(a.history.length,1);
  a.update(host, {githubOwners:["CHE-11"]});
  await wait(150);
  a.receive(executor, {...offer,id:id()});
  await wait(100);
  assert.equal(a.history.length,1);
  assert.equal(await submit("che-11/ce-ade"),true);
  await wait(200);
  assert.deepEqual(agent.calls.at(-1).workflow.githubOwners,["CHE-11"]);
  assert.notEqual(agent.calls[0].id,agent.calls.at(-1).id);
  a.update(host, {githubOwners:undefined, remoteUrl:"https://github.com/CHE-11/ce-ade.git"});
  await wait(150);
  assert.equal(c.capabilities.get(d.id).github,undefined);
  assert.equal(await submit("CHE-11/ce-ade"),true);
  assert.deepEqual(offers.at(-1).task.base,base);
  await wait(200);
  assert.equal(agent.calls.at(-1).workflow.remoteUrl,host.remoteUrl);
  assert.equal(agent.calls.at(-1).workflow.githubOwners,undefined);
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
