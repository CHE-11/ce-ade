import type {Catalog,Request} from "./catalog";
export type Transcript = {surface:string; title:string; messages:{role:string;text:string}[];catalog?:Catalog;remote?:boolean};
type Address = {device:string;thread:string};
import {context,endpoint,validFrame,version,maxFrame,type Frame,type Peer,type Role} from "./protocol";
type Status="submitted"|"rejected"|"uncertain";
export type Feed={me:string;kind:Role;online:boolean;peers:Peer[];
  threads:(Address & Transcript)[];commands:(Address & {id:string;status:Status})[]};
export type Listener={
  state:(feed:Feed,error:string)=>void;
  command:(thread:string,value:Request|string,id:string,active:()=>boolean)=>Promise<boolean>;
  fatal:(message:string)=>void;
};
const utf=new TextEncoder();
export async function connect(origin:string,token:string,secret:string,role:Role) {
  const url = new URL(origin);
  if ((url.protocol !== "https:" && url.hostname !== "127.0.0.1") || url.origin !== origin ||
      !/^[a-f0-9]{64}$/.test(secret) || !/^[a-f0-9]{64}$/.test(token) || token === secret)
    throw Error("Use an HTTPS origin and two distinct 64-character hex keys.");
  const key = await crypto.subtle.importKey("raw",Uint8Array.from(secret.match(/../g)!,x=>parseInt(x,16)),
    "AES-GCM",false,["encrypt","decrypt"]);
  async function seal(f:Omit<Frame,"body">,value:unknown) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context(f)},key,utf.encode(JSON.stringify(value))));
    const all=new Uint8Array(iv.length+bytes.length);
    all.set(iv);all.set(bytes,iv.length);
    let text="";
    for(let i=0;i<all.length;i+=8192) text+=String.fromCharCode(...all.subarray(i,i+8192));
    return btoa(text);
  }
  async function open(f:Frame) {
    const bytes=Uint8Array.from(atob(f.body),x=>x.charCodeAt(0));
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:context(f)},key,bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  let feed:Feed={me:"",kind:role,online:false,peers:[],threads:[],commands:[]};
  let socket:WebSocket|undefined,session="", listener:Listener|undefined;
  const pending=new Map<string,Address & {to:string;timer:ReturnType<typeof setTimeout>}>();
  const recent=new Map<string,Status>();
  const present=(id:string)=>feed.peers.some(p=>p.session===id);
  function emit(error=""){listener?.state({...feed},error);}
  function finish(id:string,status:Status) {
    const item=pending.get(id);
    if(!item)return;
    clearTimeout(item.timer);
    pending.delete(id);
    feed.commands=[{device:item.device,thread:item.thread,id,status},...feed.commands.slice(0,255)];
    emit();
  }
  async function send(type:Frame["type"],to:string,thread:string,id:string,value:unknown) {
    const header={type,from:session,to,thread,id};
    const frame={...header,body:await seal(header,value)};
    if(!socket || socket.readyState!==1 || session!==header.from || !present(to)) throw Error("Device offline");
    if(!validFrame(frame,role)) throw Error("Message too large");
    if(socket.bufferedAmount>2*maxFrame) throw Error("Connection busy");
    socket.send(JSON.stringify(frame));
  }
  async function receive(f:Frame,ws:WebSocket) {
    if(!validFrame(f,role==="desktop"?"mobile":"desktop") || f.to!==session) return;
    const peer=feed.peers.find(p=>p.session===f.from);
    if(!peer)return;
    const active=()=>socket===ws && ws.readyState===1 && present(f.from);
    const value=await open(f);
    if(!active())return;
    if(f.type==="command"){
      let status=recent.get(f.id);
      if(!status){
        recent.set(f.id,"uncertain");
        try {status=await listener?.command(f.thread,value,f.id,active)?"submitted":"rejected";}
        catch {status="uncertain";}
        recent.set(f.id,status);
        if(recent.size>1024) recent.delete(recent.keys().next().value!);
      }
      if(active())await send("ack",f.from,f.thread,f.id,status);
    }else if(f.type==="ack"){
      const item=pending.get(f.id);
      if(item?.to===f.from && item.thread===f.thread && ["submitted","rejected","uncertain"].includes(value))
        finish(f.id,value);
    }else{
      feed.threads=feed.threads.filter(t=>t.device!==peer.device);
      if(value) feed.threads.push({...value,device:peer.device,thread:f.thread});
      emit();
    }
  }
  function start(events:Listener) {
    listener=events;
    let retry:ReturnType<typeof setTimeout>,watch:ReturnType<typeof setTimeout>,attempt=0,stopped=false;
    function reset(){
      clearTimeout(watch);
      socket?.close();
      socket=undefined;
      session="";
      feed={...feed,online:false,peers:[],threads:[]};
      for(const id of pending.keys())finish(id,"uncertain");
      emit();
    }
    function dial(){
      clearTimeout(retry);
      if(stopped || socket)return;
      const ws=socket=new WebSocket(origin.replace(/^http/,"ws")+endpoint);
      let work=Promise.resolve(),depth=0;
      function arm(ms:number){
        clearTimeout(watch);
        watch=setTimeout(()=>lost(),ms);
      }
      function lost(code=0){
        if(socket!==ws)return;
        reset();
        if([4401,4406,4409,1008].includes(code)){
          stopped=true;
          events.fatal(code===4406?"Update Companion on both devices.":code===4409?"Device connected elsewhere.":"Device authorization failed. Check token and role.");
        }else retry=setTimeout(dial,Math.min(15000,500*2**attempt++)*(0.75+Math.random()/4));
      }
      arm(10000);
      ws.onopen=()=>ws.send(JSON.stringify({type:"authenticate",version,token,role}));
      ws.onclose=e=>lost(e.code);
      ws.onmessage=e=>{
        if(socket!==ws)return;
        arm(35000);
        if(typeof e.data!=="string" || e.data.length>maxFrame)return lost(1008);
        let f;
        try{f=JSON.parse(e.data);}catch{return lost(1008);}
        if(f.type==="heartbeat")return;
        if(f.type==="authenticated"){
          if(f.version!==version || f.role!==role)return lost(4406);
          session=f.session;
          feed={...feed,me:f.device,online:true};
          attempt=0;
          emit();
        }else if(f.type==="presence"){
          const previous=feed.peers;
          feed.peers=f.peers;
          feed.threads=feed.threads.filter(t=>previous.some(p=>p.device===t.device && present(p.session)));
          for(const [id,p] of pending)if(!present(p.to))finish(id,"uncertain");
          emit();
        }else if(f.type==="error")finish(f.id,"rejected");
        else {
          if(++depth>32)return lost();
          work=work.then(()=>receive(f,ws)).catch(()=>{
            if(socket===ws)emit("Could not process encrypted message. Check the shared key.");
          }).finally(()=>{depth--;});
        }
      };
    }
    const resume=()=>{if(role==="mobile" && !document.hidden && !stopped){reset();dial();}};
    if(typeof document!=="undefined")document.addEventListener("visibilitychange",resume);
    dial();
    return ()=>{
      stopped=true;
      if(typeof document!=="undefined")document.removeEventListener("visibilitychange",resume);
      clearTimeout(retry);
      listener=undefined;
      reset();
    };
  }
  return {start,
    publish(peer:Peer,thread:string,chat:Transcript|null,initial:boolean){
      return send(initial?"snapshot":"update",peer.session,thread,crypto.randomUUID(),chat);
    },
    async prepare({device,thread}:Address,value:string|Request){
      const id=crypto.randomUUID();
      const to=feed.peers.find(p=>p.device===device)?.session;
      let sent=false;
      return Object.assign(async()=>{
        if(sent)return;
        if(!to || !present(to))throw Error("Desktop offline. Reopen the conversation.");
        if(pending.size>=64)throw Error("Too many outstanding requests");
        sent=true;
        pending.set(id,{device,thread,to,timer:setTimeout(()=>finish(id,"uncertain"),20000)});
        try{await send("command",to,thread,id,value);}
        catch(e){finish(id,"rejected");sent=false;throw e;}
      },{id});
    }
  };
}
export type Client=Awaited<ReturnType<typeof connect>>;
export type MobileClient=Pick<Client,"prepare">;
export type DesktopClient=Pick<Client,"publish"|"start">;
