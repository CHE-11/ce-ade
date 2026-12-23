import assert from "node:assert/strict";
import test from "node:test";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {launcherAddress,privateChannel} from "./paseo-launcher-link.mjs";
import {mkdirSync,mkdtempSync} from "node:fs";
import {request} from "node:http";
import {join,resolve} from "node:path";
import {PassThrough} from "node:stream";
import {setImmediate} from "node:timers/promises";
import {connectRestrictedLauncher,runRestrictedSession} from "./paseo-session.mjs";
import {fileProbe,fixtureModel,fixturePrompt} from "./paseo-file-probe.mjs";

const windows = {skip:process.platform !== "win32",timeout:10000};
const cwd = "C:\\fixture Ω";
const prompt = "scripted test";
const start = {cwd,isolatedDynamicTools:true,thread:{id:"thread",cwd,ephemeral:true,environments:[]},
  activePermissionProfile:{id:"ce-ade-probe",extends:null},instructionSources:[],
  sandbox:{type:"readOnly",networkAccess:false},approvalPolicy:"never"};
const turn = {id:"codex-turn",status:"inProgress"};

test("a copied SDK message cannot open the worker's inherited channel",windows,async()=>{
  const id = randomUUID(), requestId = randomUUID();
  const envelope = ["ce-ade-paseo-owned",id,requestId,prompt].join("\n");
  await assert.rejects(connectRestrictedLauncher(envelope,start,cwd,prompt,true),/Missing launcher IPC/);
  await assert.rejects(connectRestrictedLauncher(envelope,start,cwd,prompt),/unavailable/);
  await assert.rejects(connectRestrictedLauncher(envelope.replace("owned","v1"),start,cwd,prompt,true),/unavailable/);
  assert.throws(()=>launcherAddress("../provider"),/Invalid/);
  assert.throws(()=>privateChannel({connected:false}),/Missing/);
});

function fixture(name,run,{hello,respond,workspace=cwd,text=prompt,model="fixture",expectedReply}={}) {
  const input = new PassThrough(), output = new PassThrough();
  const owner = {session:name,turnId:"host-"+name};
  const frames = [], calls = {created:0,sent:0,released:0,detached:0};
  input.write(JSON.stringify(hello ?? owner)+"\n");
  const controller = new AbortController();
  let handler;
  function emit(type,extra={}) {
    handler({agentId:name,event:{type,provider:"codex",turnId:"sdk-turn",...extra}});
  }
  output.on("data",bytes=>{
    const frame = JSON.parse(bytes);
    frames.push(frame);
    if (frame.finished || frame.aborted) return;
    assert.equal(frame.session,owner.session);
    assert.equal(frame.turnId,owner.turnId);
    if (respond) return respond(frame,owner,input);
    if (frame.sequence) input.write(JSON.stringify({...owner,sequence:frame.sequence})+"\n");
    else if (frame.tool === "read_snapshot") input.write(JSON.stringify({...owner,callId:frame.callId,text:name})+"\n");
  });
  const agent = {
    id:name,address:{serverId:"server"},options:{approval_policy:"never"},
    refresh:async()=>({agent:{id:name,cwd:workspace,provider:"codex",model}}),
    timeline:{subscribe(listener) {
      handler = listener;
      return {ready:Promise.resolve(),release(){calls.released++;}};
    }},
    async run(envelope) {
      calls.sent++;
      return run(envelope,emit,controller);
    },
    async detach(){calls.detached++;},
  };
  const client = {getConnectionState:()=>({status:"connected"}),agents:{ref:()=>agent,async create(options){
    calls.created++;
    assert.equal(options.prompt,undefined);
    assert.equal(options.config.provider,"codex/"+model);
    return agent;
  }}};
  const send = (timeoutMs=3000)=>runRestrictedSession({client,serverId:"server",cwd:workspace,provider:"codex/"+model,
    prompt:text,input,output,expectedReply,signal:controller.signal,timeoutMs});
  return {send,agent,client,frames,calls,controller,input};
}

async function open(envelope) {
  const channel = await connectRestrictedLauncher(envelope,start,cwd,prompt);
  channel.tools.acknowledge(turn);
  channel.tools.started({threadId:"thread",turn});
  return channel;
}
const finish = channel=>channel.finish({threadId:"thread",turn:{...turn,status:"completed"}});
const call = tool=>({method:"item/tool/call",id:1,params:{threadId:"thread",turnId:turn.id,
  callId:"read",tool,arguments:{name:"main/file.txt",...(tool==="read_snapshot"?{}:{text:"new"})}}});

test("parallel SDK sessions deliver only their own host replies and stream frames",windows,async()=>{
  await Promise.all(["first","second"].map(async name=>{
    const f = fixture(name,async(envelope,emit)=>{
      const channel = await open(envelope);
      emit("turn_started");
      const result = await channel.tools.handle(call("read_snapshot"));
      const text = result.contentItems[0].text;
      await channel.delta({text});
      finish(channel);
      emit("turn_completed");
      return {status:"idle",lastMessage:text};
    });
    assert.deepEqual(await f.send(),{agentId:name,turnId:"sdk-turn",reply:name});
    assert.deepEqual(f.frames.map(frame=>frame.tool ?? frame.delta ?? frame.finished),["read_snapshot",name,true]);
    assert.deepEqual(f.calls,{created:1,sent:1,released:1,detached:1});
  }));
});

test("a closed launcher or missing SDK completion cannot report success",windows,async()=>{
  for (const fault of ["pipe","timeline","provider","duplicate","delivery","crossed","queued","missing-stream"]) {
    const f = fixture("one",async(envelope,emit)=>{
      const channel = await open(envelope);
      if (fault === "queued") emit("timeline",{turnId:"other"});
      emit("turn_started");
      if (fault === "duplicate") emit("turn_started");
      if (fault === "provider") emit("timeline",{provider:"other"});
      if (fault === "crossed") emit("turn_completed",{turnId:"other"});
      if (fault === "pipe") channel.close();
      else finish(channel);
      if (fault === "delivery") throw Error("private diagnostic");
      if (fault !== "timeline") emit("turn_completed");
      return {status:"idle",lastMessage:"done"};
    });
    await assert.rejects(f.send(),{message:"Restricted provider session unavailable"});
    assert.deepEqual(f.frames,[{aborted:true}]);
    assert.deepEqual(f.calls,{created:1,sent:1,released:1,detached:1});
  }
});

test("a queued turn cannot change ownership and still deliver a file request",windows,async()=>{
  const f = fixture("one",async(envelope,emit)=>{
    const channel = await open(envelope);
    emit("timeline",{turnId:"wrong"});
    emit("turn_started");
    await channel.tools.handle(call("read_snapshot"));
    channel.close();
  });
  await assert.rejects(f.send(),/unavailable/);
  assert.deepEqual(f.frames,[{aborted:true}]);
});

test("the acknowledged stream and the SDK final reply must agree",windows,async()=>{
  const f = fixture("one",async(envelope,emit)=>{
    const channel = await open(envelope);
    emit("turn_started");
    await channel.delta({text:"before"});
    finish(channel);
    emit("turn_completed");
    return {status:"idle",lastMessage:"after"};
  });
  await assert.rejects(f.send(),/unavailable/);
  assert.deepEqual(f.frames.map(frame=>frame.delta ?? frame.aborted),["before",true]);
});

test("a revoked session abandons a pending approval without replay",windows,async()=>{
  const pending = Promise.withResolvers();
  const f = fixture("one",async(envelope,emit)=>{
    const channel = await open(envelope);
    emit("turn_started");
    pending.resolve(channel.tools.handle(call("edit_approved_file")));
    return new Promise(()=>{});
  });
  const result = f.send();
  while (!f.frames.length) await setImmediate();
  f.controller.abort();
  await assert.rejects(result,/unavailable/);
  assert.equal((await pending.promise).success,false);
  assert.deepEqual(f.frames.at(-1),{aborted:true});
  assert.equal(f.calls.sent,1);
});

test("premature SDK completion revokes a pending native approval",windows,async()=>{
  let complete;
  const f = fixture("one",async(envelope,emit)=>{
    const channel = await open(envelope);
    emit("turn_started");
    complete = ()=>emit("turn_completed");
    await channel.tools.handle(call("edit_approved_file"));
    return {status:"idle",lastMessage:"done"};
  },{respond:()=>complete()});
  await assert.rejects(f.send(),/unavailable/);
  assert.deepEqual(f.frames.map(frame=>frame.tool ?? frame.aborted),["edit_approved_file",true]);
  assert.equal(f.calls.sent,1);
});

test("wrong daemon or policy blocks submission, no launcher times out",windows,async()=>{
  for (const fault of ["server","policy","timeout"]) {
    const f = fixture("one",async()=>new Promise(()=>{}));
    if (fault === "server") f.agent.address.serverId = "different";
    if (fault === "policy") f.agent.options.approval_policy = "on-request";
    await assert.rejects(f.send(fault==="timeout" ? 100 : 3000),/unavailable/);
    assert.equal(f.calls.sent,fault==="timeout" ? 1 : 0);
    assert.deepEqual(f.frames,[{aborted:true}]);
  }
});

test("an agent created after cancellation is detached without a prompt",windows,async()=>{
  const f = fixture("one",async()=>assert.fail("unexpected send"));
  const creation = Promise.withResolvers();
  const creating = Promise.withResolvers();
  f.client.agents.create = ()=>{creating.resolve(); return creation.promise;};
  const result = f.send();
  await creating.promise;
  f.controller.abort();
  await assert.rejects(result,/unavailable/);
  creation.resolve(f.agent);
  await setImmediate();
  assert.equal(f.calls.detached,1);
  assert.equal(f.calls.sent,0);
});

test("host identity is mandatory before creating an agent",windows,async()=>{
  for (const hello of [{},{turnId:"t",session:" "},{turnId:"t",session:"s",allow:true}]) {
    const f = fixture("one",async()=>assert.fail("unexpected send"),{hello});
    await assert.rejects(f.send(),/unavailable/);
    assert.equal(f.calls.created,0);
    assert.deepEqual(f.frames,[{aborted:true}]);
  }
});

test("changing daemons during subscription prevents delivery",windows,async()=>{
  const f = fixture("one",async()=>assert.fail("unexpected send"));
  f.agent.timeline.subscribe = ()=>{
    f.client.agents.ref = ()=>({address:{serverId:"replacement"}});
    return {ready:Promise.resolve(),release(){}};
  };
  await assert.rejects(f.send(),/unavailable/);
  assert.equal(f.calls.sent,0);
  assert.equal(f.calls.detached,0);
});

test("connection loss without a timeline event stops a pending approval",windows,async()=>{
  const pending = Promise.withResolvers();
  const f = fixture("one",async(envelope,emit)=>{
    const channel = await open(envelope);
    emit("turn_started");
    pending.resolve(channel.tools.handle(call("edit_approved_file")));
    return new Promise(()=>{});
  },{respond:()=>{f.client.getConnectionState = ()=>({status:"disconnected"});}});
  const result = f.send(5000);
  await assert.rejects(result,/unavailable/);
  assert.equal((await pending.promise).success,false);
  assert.deepEqual(f.frames.map(frame=>frame.tool ?? frame.aborted),["edit_approved_file",true]);
  assert.equal(f.calls.detached,0);
});

// Drive the exact scripted Responses sequence without a Codex installation.
// The only endpoint belongs to this test's own IPv4 loopback server.
async function nextItem(probe,input) {
  const address = /base_url="(http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+)"/.exec(probe.flags.at(-1));
  assert.ok(address);
  const req = request(address[1]+"/responses",{method:"POST",agent:false});
  const ready = once(req,"response");
  req.end(JSON.stringify({tools:probe.params.dynamicTools,input}));
  const [response] = await ready;
  assert.equal(response.statusCode,200);
  let data = "";
  response.setEncoding("utf8");
  for await (const chunk of response) data += chunk;
  const events = data.split("\n").filter(line=>line.startsWith("data: ")).map(line=>JSON.parse(line.slice(6)));
  assert.equal(events.at(-1).type,"response.completed");
  return events.find(event=>event.type==="response.output_item.done").item;
}

test("native file probe verifies the full scripted Responses exchange",windows,async t=>{
  const target = resolve(import.meta.dirname,"../src-tauri/target");
  mkdirSync(target,{recursive:true});
  const root = mkdtempSync(join(target,"paseo-session-"));
  const workspace = join(root,"workspace Ω");
  mkdirSync(workspace);
  const probe = await fileProbe(root,workspace,true);
  t.after(()=>probe.close());
  const begin = probe.begin({...start,cwd:workspace,thread:{...start.thread,cwd:workspace},
    model:fixtureModel,modelProvider:"ce_ade_fixture"});
  assert.equal(begin.params.input[0].text,fixturePrompt);
  let contents = "initial";
  const f = fixture("scripted",async(envelope,emit)=>{
    await probe.connect(envelope);
    emit("turn_started");
    await probe.receive({id:begin.id,result:{turn}});
    const threadId = begin.params.threadId;
    await probe.receive({method:"turn/started",params:{threadId,turn}});
    const input = [];
    for (let i=0;i<7;i++) {
      const item = await nextItem(probe,input);
      if (item.type === "message") {
        const delta = item.content[0].text;
        await probe.receive({method:"item/agentMessage/delta",params:{threadId,turnId:turn.id,itemId:item.id,delta}});
        await probe.receive({method:"turn/completed",params:{threadId,turn:{...turn,status:"completed"}}});
        emit("turn_completed");
        return {status:"idle",lastMessage:delta};
      }
      await probe.receive({method:"item/tool/call",id:i,params:{threadId,turnId:turn.id,
        tool:item.name,arguments:JSON.parse(item.arguments),callId:item.call_id}},({result})=>{
          input.push({type:"function_call_output",call_id:item.call_id,output:result.contentItems[0].text});
        });
    }
    assert.fail("Scripted response missing");
  },{workspace,text:fixturePrompt,model:fixtureModel,expectedReply:"Finished",respond(frame,owner,input){
    if (frame.sequence) return input.write(JSON.stringify({...owner,sequence:frame.sequence})+"\n");
    let text = null;
    if (frame.arguments.name === "main/example.txt") {
      if (frame.tool === "read_snapshot") text = contents;
      if (frame.tool === "patch_approved_file" && frame.arguments.before === contents) {
        contents = frame.arguments.text;
        text = "Applied";
      }
    }
    input.write(JSON.stringify({...owner,callId:frame.callId,text})+"\n");
  }});
  const result = await f.send();
  assert.equal(result.reply,"Finished");
  assert.equal(contents,"approved Ω");
  assert.equal(probe.report.stage,"verified");
  assert.equal(probe.report.calls,6);
  assert.equal(probe.report.requests,7);
  assert.deepEqual(f.frames.at(-1),{finished:true});
});
