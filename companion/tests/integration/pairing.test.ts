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
    const host=relayClient({origin,self:desktop,name:"Work",phones,update});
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
    const client=relayClient({origin,self:phone,name:"Phone",code,update,notify,remember:pc=>{computer=pc;}});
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
    const restored=relayClient({origin,self:phone,name:"Phone",computer,update});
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
