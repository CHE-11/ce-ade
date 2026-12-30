import {Exchange} from "../../../frontend/src/lib/remote/exchange";
import {denied,ownerKey,packet,chunkBytes} from "../../../frontend/src/lib/remote/protocol";
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {pairing} from "../../server/pairing.mjs";
import {relayClient,type Computer,type Identity,type Phone} from "../../src/lib/relay";

async function fixture():Promise<Identity>{
  const sign=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const box=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},false,["deriveKey"]);
  const der=Buffer.from(await crypto.subtle.exportKey("spki",sign.publicKey));
  return {id:createHash("sha256").update(der).digest("hex"),publicKey:der.toString("base64"),
    sign:sign.privateKey,box:box.privateKey,key:Buffer.from(await crypto.subtle.exportKey("raw",box.publicKey)).toString("base64")};
}
it("authenticates desktops, matches before approval, routes encrypted commands and restores approved phones",async()=>{
  const [desktop,phone,other,laptop]=await Promise.all([fixture(),fixture(),fixture(),fixture()]);
  const origin="https://relay.test",phones:Phone[]=[],update=()=>{};
  let hub=pairing([desktop.id,laptop.id]);
  const server=createServer();
  server.on("upgrade",(req,socket,head)=>hub.handleUpgrade(req,socket,head,(ws:WebSocket)=>hub.emit("connection",ws,req)));
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  const url="ws://127.0.0.1:"+(server.address() as {port:number}).port;
  const frames:string[]=[];
  class Local extends WebSocket {
    constructor(){super(url);}
    send(data:string){frames.push(data);super.send(data);}
  }
  vi.stubGlobal("WebSocket",Local);
  vi.stubGlobal("document",new EventTarget());
  const stops:(()=>void)[]=[];
  const wait=(test:()=>boolean)=>vi.waitFor(()=>expect(test()).toBe(true),{timeout:3000,interval:15});
  try{
    const bad=relayClient({origin,self:other,name:"Other",phones:[],update});
    stops.push(bad.start());
    await wait(()=>bad.state.status.includes("Register"));
    const sender=Promise.resolve({sign:other.sign,publicKey:Buffer.from(other.publicKey,"base64").subarray(-65).toString("base64url")});
    const host=relayClient({origin,self:desktop,name:"Work",phones,update,sender});
    const calls:unknown[]=[];
    stops.push(host.client.start({state:update,fatal:update,command:async(_,value)=>{calls.push(value);return true;}}));
    await wait(()=>host.state.ready);
    host.invite();
    await wait(()=>!!host.state.offer);
    const expired=host.state.offer!.code;
    const future=Date.now()+301000;
    const clock=vi.spyOn(Date,"now").mockReturnValue(future);
    const stale=relayClient({origin,self:other,name:"Stale",code:expired,update});
    stops.push(stale.start());
    try{await wait(()=>stale.state.status.includes("denied"));}finally{clock.mockRestore();}
    host.invite();
    await wait(()=>!!host.state.offer);
    const replaced=host.state.offer!.token;
    host.invite();
    await wait(()=>!!host.state.offer);
    const replacedPhone=relayClient({origin,self:other,name:"Old QR",code:replaced,update});
    stops.push(replacedPhone.start());
    await wait(()=>replacedPhone.state.status.includes("denied"));
    const code=host.state.offer!.code;
    let computer:Computer|undefined;
    const notify=vi.fn(async()=>"accepted" as const);
    const subscription={endpoint:"https://fcm.googleapis.com/test",keys:{
      auth:Buffer.alloc(16).toString("base64url"),p256dh:Buffer.from(phone.key,"base64").toString("base64url"),
    }};
    const post=vi.fn(async()=>new Response(null,{status:201}));
    vi.stubGlobal("fetch",post);
    const notifyChat=vi.fn(async():Promise<"accepted"|"unsupported">=>"unsupported");
    const client=relayClient({origin,self:phone,name:"Phone",code,update,notify,notifyChat,remember:pc=>{computer=pc;},
      onPushKey:(_, _key,save)=>{void save(subscription);}});
    stops.push(client.start());
    await wait(()=>!!client.state.match&&client.state.match===host.state.match);
    expect(await host.testNotifications()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(host.state.connected).toHaveLength(0);
    const count=frames.length;
    document.dispatchEvent(new Event("visibilitychange"));
    host.approve("stale-confirmation");
    expect(host.state.connected).toHaveLength(0);
    expect(frames.length).toBe(count);
    host.approve(client.state.match);
    expect(phones[0].key).toBe(phone.key);
    await wait(()=>client.state.ready);
    expect(await host.testNotifications()).toEqual([{key:phone.key,status:"accepted"}]);
    expect(notify).toHaveBeenCalledWith("Work");
    notify.mockRejectedValueOnce(new Error("Notification failed"));
    expect(await host.testNotifications()).toEqual([{key:phone.key,status:"failed"}]);
    expect(calls).toEqual([]);
    expect(frames.join("")).not.toContain("notification-test");
    await wait(()=>!!phones[0].subscription);
    expect(frames.join("")).not.toContain(subscription.endpoint);
    await host.push("done",()=>false);
    expect(notifyChat).not.toHaveBeenCalled();
    notifyChat.mockResolvedValueOnce("accepted");
    await host.push("question",()=>true,"chat-1");
    expect(notifyChat).toHaveBeenCalledWith(computer!.owner,"question",expect.any(String),"chat-1");
    expect(post).not.toHaveBeenCalled();
    await host.push("approval",()=>true);
    await wait(()=>post.mock.calls.length===1);
    expect(post).toHaveBeenCalledWith(new URL(subscription.endpoint),expect.objectContaining({
      method:"POST",redirect:"error",headers:expect.objectContaining({"Content-Encoding":"aes128gcm"}),
    }));
    expect(frames.join("")).not.toContain('"approval"');
    const replay=relayClient({origin,self:other,name:"Other",code,update});
    stops.push(replay.start());
    await wait(()=>replay.state.status.includes("denied"));
    const second=relayClient({origin,self:laptop,name:"Laptop",phones:[],update});
    stops.push(second.start());
    await wait(()=>second.state.ready);
    const wrong=relayClient({origin,self:phone,name:"Wrong",computer:{...computer!,owner:laptop.id},update});
    stops.push(wrong.start());
    await wait(()=>wrong.state.status.includes("denied"));
    expect(second.state.connected).toHaveLength(0);
    const prompt={thread:crypto.randomUUID(),id:crypto.randomUUID(),value:"private prompt"};
    await client.submit(prompt);
    await wait(()=>calls.length===1);
    expect(frames.join("")).not.toContain("private prompt");
    expect(calls).toEqual(["private prompt"]);
    // Replace the hub (including its routing map) but keep the same public origin.
    const previous=hub;
    hub=pairing([desktop.id,laptop.id]);
    for(const s of previous.clients)s.terminate();
    previous.close();
    await wait(()=>!client.state.ready);
    await wait(()=>client.state.ready);
    expect(computer?.key).toBe(desktop.key);
    expect(host.state.match).toBe("");
    expect(calls).toEqual(["private prompt"]);
    const resumed:unknown[]=[];
    client.listen(data=>resumed.push(JSON.parse(data)));
    await client.submit(prompt);
    await client.submit({thread:crypto.randomUUID(),id:crypto.randomUUID(),value:"after restart"});
    await wait(()=>resumed.length===2);
    expect(resumed[0]).toMatchObject({type:"ack",id:prompt.id,status:"submitted"});
    expect(resumed[1]).toMatchObject({type:"ack",status:"submitted"});
    expect(calls).toEqual(["private prompt","after restart"]);
    host.disconnect(phone.key);
    await wait(()=>client.state.status.includes("Disconnected by desktop"));
    await host.push("error",()=>true);
    await wait(()=>post.mock.calls.length===2);
    const restored=relayClient({origin,self:phone,name:"Phone",computer,update,
      onPushKey:(_, _key,save)=>{void save(null);}});
    stops.push(restored.start());
    await wait(()=>restored.state.ready);
    await wait(()=>!phones[0].subscription);
    await host.push("done",()=>true);
    expect(post).toHaveBeenCalledTimes(2);
    host.invite();
    await wait(()=>!!host.state.offer);
    host.stopRelay();
    expect(host.state).toMatchObject({ready:false,connected:[],offer:undefined,match:"",status:"Relay stopped"});
    await wait(()=>restored.state.status.includes("Disconnected by desktop"));
    expect(phones[0].key).toBe(phone.key);
    stops.push(host.start());
    await wait(()=>host.state.ready);
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(resolve=>setTimeout(resolve,650));
    expect(host.state.connected).toEqual([]);
    expect(restored.state.ready).toBe(false);
    stops.push(restored.start());
    await wait(()=>restored.state.ready);
    host.revoke(phone.key);
    await wait(()=>restored.state.status.includes("denied"));
    expect(phones).toHaveLength(0);
    const revoked=relayClient({origin,self:phone,name:"Phone",computer,update});
    stops.push(revoked.start());
    await wait(()=>revoked.state.status.includes("denied"));
    expect(host.state.connected).toHaveLength(0);
    host.invite();
    await wait(()=>!!host.state.offer);
    const qr=new URL(host.state.offer!.link);
    expect(qr.origin).toBe(origin);
    expect(qr.search).toBe("");
    const token=new URLSearchParams(qr.hash.slice(1)).get("pair")!;
    const denied=relayClient({origin,self:other,name:"Unknown",code:token,update});
    stops.push(denied.start());
    await wait(()=>!!denied.state.match&&denied.state.match===host.state.match);
    host.reject();
    await wait(()=>denied.state.status.includes("denied"));
    expect(phones).toHaveLength(0);
  }finally{
    stops.forEach(stop=>stop());
    for(const s of hub.clients)s.terminate();
    hub.close();server.close();vi.unstubAllGlobals();
  }
},15000);

function computer() {
  const values = new Map<string,string>();
  const native = {
    abort:vi.fn(async()=>{}),
    receive:vi.fn(async()=>crypto.randomUUID()),
    read:vi.fn(async(_token:string,_index:number,offset:number)=>Buffer.alloc(offset?3:chunkBytes,29).toString("base64")),
    write:vi.fn(async(_token:string,_index:number,_offset:number,_data:string)=>{}),
    finish:vi.fn(async()=>"inbox"),
    run:vi.fn(async(_token:string,_project:string|null,_provider:string,_edit:boolean,_prompt:string,reply:(s:import("../../../types/git").ComputerEvent)=>void)=>{
      reply({text:"assistant text"});
      return {workspace:"scratch",changed:[],conflicts:[]};
    }),
    prepare:vi.fn(), save:vi.fn()
  };
  const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,s:string)=>values.set(k,s),removeItem:(k:string)=>values.delete(k)};
  const exchange=new Exchange(native,storage,()=>{},()=>{});
  exchange.load("test");
  return {native,exchange,storage};
}

it("rejects reverse chats per pairing even with permissive grants after restart",async()=>{
  const {exchange,storage,native}=computer();
  exchange.paired({key:"agent",name:"Agent",owner:"remote-desktop"});
  exchange.paired({key:"controller",name:"Controller",owner:""});
  for(const d of exchange.devices) {
    exchange.update(d,{provider:"codex",inbox:"jobs",rules:{
      ...denied,sendPrompt:"allow",receivePrompt:"allow",sendResponse:"allow",receiveResponse:"allow",
    }});
  }
  const restarted=new Exchange(native,storage,()=>{},()=>{});
  restarted.load("test");
  const link=(key:string)=>({key,send:vi.fn(async(_data:unknown)=>{}),close:vi.fn()});
  const agent=link("agent"),controller=link("controller");
  restarted.open(agent);
  restarted.open(controller);
  const offer={kind:"offer",id:crypto.randomUUID(),prompt:"reverse",files:[],responses:true};
  restarted.receive(agent,offer);
  await vi.waitFor(()=>expect(agent.send).toHaveBeenCalledWith({kind:"denied",id:offer.id},expect.any(Function)));
  expect(native.receive).not.toHaveBeenCalled();
  expect(()=>restarted.submit(restarted.devices.find(d=>d.key==="controller")!,"chat","reverse",undefined,true)).toThrow();
  await vi.waitFor(()=>expect(controller.send).toHaveBeenCalledTimes(2));
  expect(controller.send.mock.calls.map(([v])=>v)).toEqual([
    {kind:"capabilities",version:2,provider:"codex",edit:false,activity:false,sync:false,check:false,commit:false,push:false},
    {kind:"readiness",chats:"allow",replies:"allow",files:"deny"},
  ]);
  expect(restarted.history).toHaveLength(0);
  restarted.receive(controller,{...offer,id:crypto.randomUUID()});
  await vi.waitFor(()=>expect(native.receive).toHaveBeenCalledTimes(1));
  restarted.closed(controller);
});

it("keeps computers out of Companion and enforces per-direction grants on encrypted v3 links",async()=>{
  const [hostId,clientId,phoneId]=await Promise.all([fixture(),fixture(),fixture()]);
  const a=computer(),b=computer(),origin="https://relay.test",update=()=>{};
  const hub=pairing([hostId.id]);
  const server=createServer();
  server.on("upgrade",(req,socket,head)=>hub.handleUpgrade(req,socket,head,(ws:WebSocket)=>hub.emit("connection",ws,req)));
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  const url="ws://127.0.0.1:"+(server.address() as {port:number}).port;
  const frames:string[]=[];
  class Local extends WebSocket {
    constructor(){super(url);}
    send(data:string){frames.push(data);super.send(data);}
  }
  vi.stubGlobal("WebSocket",Local);
  vi.stubGlobal("document",new EventTarget());
  const stops:(()=>void)[]=[];
  const wait=(test:()=>boolean)=>vi.waitFor(()=>expect(test()).toBe(true),{timeout:3500,interval:15});
  try {
    const mobile=vi.fn(async()=>false);
    const host=relayClient({origin,self:hostId,name:"Host",phones:[],computers:b.exchange,update});
    stops.push(host.client.start({state:update,fatal:update,command:mobile}));
    await wait(()=>host.state.ready);
    host.invite();
    await wait(()=>!!host.state.offer);
    const phone=relayClient({origin,self:phoneId,name:"Phone",code:host.state.offer!.code,update});
    stops.push(phone.start());
    await wait(()=>!!host.state.match);
    host.approve(host.state.match);
    await wait(()=>phone.state.ready);
    host.invite(true);
    await wait(()=>!!host.state.offer);
    const client=relayClient({origin,self:clientId,name:"Laptop",code:host.state.offer!.code,computers:a.exchange,update});
    stops.push(client.start());
    await wait(()=>!!client.state.match&&client.state.match===host.state.match);
    host.approve(host.state.match);
    expect(b.exchange.devices).toHaveLength(0);
    host.approve(host.state.match,true);
    await wait(()=>client.state.ready);
    expect(host.state.connected).toEqual([phoneId.key]);
    const left=a.exchange.devices[0],right=b.exchange.devices[0];
    expect(left.rules).toEqual(denied);
    await wait(()=>a.exchange.readiness.get(left.id)?.chats==="deny");
    expect(()=>a.exchange.submit(left,"chat","hello",undefined,true)).toThrow();
    a.exchange.update(left,{rules:{...denied,sendPrompt:"allow",receiveResponse:"allow",sendFiles:"allow"}});
    expect(await a.exchange.submit(left,"chat","hello",undefined,true)).toBe(false);
    b.exchange.update(right,{inbox:"b",provider:"codex",rules:{...denied,receivePrompt:"allow"}});
    expect(await a.exchange.submit(left,"chat","private prompt",undefined,true)).toBe(true);
    const receipt=a.exchange.history[0];
    expect(receipt.state).toBe("accepted");
    expect(receipt.text).toBe("");
    expect(b.native.run).toHaveBeenCalledTimes(1);
    await a.exchange.links.get(left.id)!.send({kind:"offer",id:receipt.id,prompt:"replayed",files:[],responses:true},()=>true);
    b.exchange.update(right,{rules:{...right.rules,sendResponse:"allow",receiveFiles:"ask"}});
    await wait(()=>a.exchange.readiness.get(left.id)?.files==="ask");
    expect(a.exchange.readiness.get(left.id)).toEqual({kind:"readiness",chats:"allow",replies:"allow",files:"ask"});
    const files=[{path:"nested/π.bin",size:chunkBytes+3,hash:"b".repeat(64)}];
    const unchecked={...files[0],path:"unchecked.bin"};
    const pending=a.exchange.submit(left,"one","attached",{token:"a",files:[unchecked,...files]},true,new Set([1]));
    await wait(()=>b.exchange.history[0].state==="approval");
    expect(a.native.read).not.toHaveBeenCalled();
    await b.exchange.approve(b.exchange.history[0],true);
    expect(await pending).toBe(true);
    await wait(()=>a.exchange.history[0].state==="done");
    expect(a.exchange.history[0].text).toBe("assistant text");
    expect(a.exchange.history[0].owner).toBe("one");
    expect(b.native.run).toHaveBeenCalledTimes(2);
    expect(b.native.write.mock.calls.map(call=>call[2])).toEqual([0,chunkBytes]);
    expect(a.native.read.mock.calls.map(call=>call[1])).toEqual([1,1]);
    expect(b.exchange.history[0].files).toEqual(files);
    expect(()=>b.exchange.submit(right,"","",{token:"return",files},false)).toThrow();
    b.exchange.update(right,{rules:{...right.rules,sendFiles:"allow"}});
    a.exchange.update(left,{inbox:"a",rules:{...left.rules,receiveFiles:"allow"}});
    expect(await b.exchange.submit(right,"","",{token:"return",files},false)).toBe(true);
    expect(a.native.finish).toHaveBeenCalledTimes(1);
    expect(mobile).not.toHaveBeenCalled();
    expect(frames.join("")).not.toMatch(/assistant text|private prompt|nested/);
    const blocked=a.exchange.submit(left,"two","do not start",{token:"a",files},true);
    await wait(()=>b.exchange.history[0].state==="approval");
    b.exchange.update(right,{},true);
    expect(await blocked).toBe(false);
    await wait(()=>!a.exchange.readiness.has(left.id));
    expect(b.native.run).toHaveBeenCalledTimes(2);
    expect(phone.state.ready).toBe(true);
    const restarted=new Exchange(b.native,b.storage,update,update);
    restarted.load("test");
    expect(restarted.known(clientId.key)).toBe(false);
  } finally {
    stops.forEach(stop=>stop());
    for(const s of hub.clients)s.terminate();
    hub.close();server.close();vi.unstubAllGlobals();
  }
},15000);

it("pairs a Controller without hosting privileges and rejoins a supervised turn without another launch",async()=>{
  const [agent,controller]=await Promise.all([fixture(),fixture()]);
  const a=computer(), b=computer(), origin="https://relay.test", update=()=>{};
  const hub=pairing([agent.id]);
  const server=createServer();
  server.on("upgrade",(req,socket,head)=>hub.handleUpgrade(req,socket,head,(ws:WebSocket)=>hub.emit("connection",ws,req)));
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  const url="ws://127.0.0.1:"+(server.address() as {port:number}).port;
  vi.stubGlobal("WebSocket",class extends WebSocket { constructor(){super(url);} });
  vi.stubGlobal("document",new EventTarget());
  const stops:(()=>void)[]=[];
  const wait=(test:()=>boolean)=>vi.waitFor(()=>expect(test()).toBe(true),{timeout:3500,interval:15});
  const turn=crypto.randomUUID();
  const answer=vi.fn(async()=>{});
  let emit!:(event:import("../../../types/git").ComputerEvent)=>void;
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const alerts:string[]=[];
  a.exchange.onAlert=(_,decision)=>alerts.push(decision?.id??"done");
  Object.assign(b.native,{
    access:async(provider:string)=>({available:provider==="claude",edit:true}),
    models:async()=>({models:[{id:"demo",name:"Demo",efforts:["high"]}]}),
    decide:answer,
  });
  b.native.run.mockImplementationOnce(async(_token,_project,provider,_edit,_prompt,reply)=>{
    expect(provider).toBe("claude");
    emit=reply;
    reply({turn,text:"First"});
    await pending;
    return {workspace:"private",changed:[],conflicts:[]};
  });
  try {
    const local=relayClient({origin,self:controller,name:"Laptop",phones:[],computers:a.exchange,update});
    const host=relayClient({origin,self:agent,name:"Studio",phones:[],computers:b.exchange,update});
    const listener={state:update,fatal:update,command:async()=>false};
    stops.push(local.client.start(listener),host.client.start(listener));
    await wait(()=>local.state.hostingRejected && host.state.ready);
    expect(local.state.ready).toBe(false);
    host.invite(true);
    await wait(()=>!!host.state.offer);
    const join=relayClient({origin,self:controller,name:"Laptop",code:host.state.offer!.code,computers:a.exchange,update});
    const disconnect=join.start();
    stops.push(disconnect);
    await wait(()=>!!join.state.match && join.state.match===host.state.match);
    host.approve(host.state.match,true);
    await wait(()=>join.state.ready);
    const left=a.exchange.devices[0],right=b.exchange.devices[0];
    a.exchange.update(left,{rules:{...denied,sendPrompt:"allow",receiveResponse:"allow"}});
    b.exchange.update(right,{managed:true,edit:true,inbox:"work",rules:{...denied,receivePrompt:"allow",sendResponse:"allow"}});
    await wait(()=>a.exchange.catalogs.get(left.id)?.providers[0]?.models[0]?.id==="demo");
    const config={provider:"claude",model:"demo",thinking:"high",workMode:"agent",permissionMode:"edit-project-ask",
      fast:false,copy:false,capabilityRevision:right.revision} as const;
    expect(await a.exchange.submit(left,"chat","hello",undefined,true,undefined,undefined,undefined,undefined,config)).toBe(true);
    const job=a.exchange.history[0];
    await wait(()=>job.text==="First");
    emit({delta:" part",decision:{id:"check",prompt:"Proceed?"}});
    await wait(()=>job.text==="First part" && job.pending?.[0]?.id==="check");
    disconnect();
    await wait(()=>!b.exchange.links.has(right.id));
    emit({delta:" while offline"});
    const restored=relayClient({origin,self:controller,name:"Laptop",computer:left,computers:a.exchange,update});
    stops.push(restored.start());
    await wait(()=>restored.state.ready && job.text==="First part while offline");
    await a.exchange.decide(job,"check","once");
    await wait(()=>answer.mock.calls.length===1);
    expect(answer).toHaveBeenCalledWith(b.exchange.history[0].workspaceId,turn,"check","once",undefined);
    emit({withdraw:"check"});
    emit({decision:{id:"question",questions:[{id:"q",question:"Which?",multiSelect:false,options:[]}]}});
    await wait(()=>job.pending?.[0]?.id==="question");
    await a.exchange.decide(job,"question","answer",["A"]);
    await wait(()=>answer.mock.calls.length===2);
    expect(answer).toHaveBeenLastCalledWith(b.exchange.history[0].workspaceId,turn,"question","answer",["A"]);
    emit({withdraw:"question",delta:" and done"});
    finish();
    await wait(()=>job.state==="done");
    expect(job.text).toBe("First part while offline and done");
    expect(alerts).toEqual(["check","question","done"]);
    expect(b.native.run).toHaveBeenCalledTimes(1);
    expect(b.exchange.history[0].config).toEqual(config);
    expect(job.confirmedConfig).toEqual(config);
    expect(local.state.ready).toBe(false);
  } finally {
    finish();
    stops.forEach(stop=>stop());
    for(const socket of hub.clients)socket.terminate();
    hub.close();server.close();vi.unstubAllGlobals();
  }
},20000);

it("recovers only the originating job and cuts off pending output and the exact turn on revocation",async()=>{
  const {exchange,storage,native}=computer();
  exchange.paired({key:"one",name:"Work",owner:""});
  exchange.paired({key:"two",name:"Work",owner:""});
  const [two,one]=exchange.devices;
  exchange.update(one,{provider:"codex",inbox:"a",rules:{...denied,receivePrompt:"allow",sendResponse:"allow"}});
  const received:unknown[]=[];
  const link={key:"one",send:async(data:unknown)=>{received.push(data);},close:vi.fn()};
  const second={...link,key:"two",send:vi.fn(async()=>{}),close:vi.fn()};
  exchange.open(link);
  exchange.open(second);
  let end!:()=>void;
  const running=new Promise<void>(resolve=>{end=resolve;});
  native.run.mockImplementationOnce(async(_token,_project,_provider,_edit,_prompt,reply)=>{
    reply({text:"before"});
    await running;
    reply({text:"after"});
    return {workspace:"temp",changed:[],conflicts:[]};
  });
  const id=crypto.randomUUID();
  const offer={kind:"offer",id,files:[],prompt:"private",responses:true};
  exchange.receive(link,offer);
  await vi.waitFor(()=>expect(received).toContainEqual({kind:"ready",id,step:0}));
  exchange.receive(link,{kind:"finish",id});
  await vi.waitFor(()=>expect(native.run).toHaveBeenCalledTimes(1));
  exchange.closed(link);
  const next={...link};
  exchange.open(next);
  exchange.receive(next,{kind:"resume",id});
  await vi.waitFor(()=>expect(received).toContainEqual(expect.objectContaining({kind:"response",id,text:"before"})));
  expect(second.send).toHaveBeenCalledTimes(2);
  expect(second.send).toHaveBeenCalledWith({kind:"capabilities",version:2,provider:"",edit:false,activity:false,sync:false,check:false,commit:false,push:false},expect.any(Function));
  expect(second.send).toHaveBeenCalledWith({kind:"readiness",chats:"deny",replies:"deny",files:"deny"},expect.any(Function));
  const restarted=new Exchange(native,storage,()=>{},()=>{});
  restarted.load("test");
  restarted.open(link);
  restarted.receive(link,offer);
  await vi.waitFor(()=>expect(received).toContainEqual({kind:"receipt",id,responses:false}));
  expect(native.run).toHaveBeenCalledTimes(1);
  expect(storage.getItem("test")).not.toMatch(/before|private/);
  const queued=crypto.randomUUID();
  exchange.receive(next,{...offer,id:queued});
  await vi.waitFor(()=>expect(received).toContainEqual({kind:"ready",id:queued,step:0}));
  exchange.receive(next,{kind:"finish",id:queued});
  await vi.waitFor(()=>expect(exchange.history[0].state).toBe("queued"));
  // Forget removes the peer's history. Retain both jobs to verify their final states.
  const revoked = exchange.history.filter(job => job.peer === one.id);
  expect(revoked.map(job => job.id)).toEqual([queued, id]);
  exchange.update(one,{},true);
  expect(native.abort).toHaveBeenCalledWith(native.run.mock.calls[0][0]);
  expect(exchange.links.get(two.id)).toBe(second);
  end();
  await new Promise(done=>setTimeout(done,250));
  expect(native.run).toHaveBeenCalledTimes(1);
  expect(revoked.map(job => job.state)).toEqual(["cancelled", "cancelled"]);
  expect(exchange.history.some(job => job.peer === one.id)).toBe(false);
  expect(JSON.stringify(received)).not.toContain("after");
});

it("rejects policy overrides and separates same-name sessions",()=>{
  const offer={kind:"offer",id:crypto.randomUUID(),files:[],prompt:"question",responses:false};
  expect(packet(offer)).toBe(true);
  expect(packet({...offer,permissionMode:"full-access"})).toBe(false);
  expect(packet({...offer,prompt:" "})).toBe(false);
  expect(ownerKey("A","codex","main")).not.toBe(ownerKey("B","codex","main"));
  expect(ownerKey("A","codex","main","old")).not.toBe(ownerKey("A","codex","main","new"));
});
