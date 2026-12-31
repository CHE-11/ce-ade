import {base64url, pushRequest, validSubscription, type Sender, type Subscription} from "./web-push";
import type {DesktopClient} from "./hosted";
import {maxFrame} from "./protocol";

const utf=new TextEncoder();
function encode(buffer:ArrayBuffer){
  const bytes=new Uint8Array(buffer);
  let text="";
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
const decode=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const hash=async (b:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),x=>x.toString(16).padStart(2,"0")).join("");
export async function identity(scope:string){
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open("companion-relay-v3",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("keys");
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
  const fresh=async(name:string,usage:KeyUsage[])=>crypto.subtle.generateKey({name,namedCurve:"P-256"},false,usage) as Promise<CryptoKeyPair>;
  const candidate={sign:await fresh("ECDSA",["sign","verify"]),box:await fresh("ECDH",["deriveKey"])};
  const keys=await new Promise<typeof candidate>((resolve,reject)=>{
    const t=db.transaction("keys","readwrite"),store=t.objectStore("keys"),req=store.get(scope);
    req.onsuccess=()=>{if(!req.result)store.add(candidate,scope);};
    t.onabort=()=>reject(t.error);
    t.oncomplete=()=>resolve(req.result??candidate);
  });
  db.close();
  const der=await crypto.subtle.exportKey("spki",keys.sign.publicKey);
  return {pushKey:base64url(new Uint8Array(await crypto.subtle.exportKey("raw",keys.sign.publicKey))),
    id:await hash(new Uint8Array(der)),publicKey:encode(der),sign:keys.sign.privateKey,
    key:encode(await crypto.subtle.exportKey("raw",keys.box.publicKey)),box:keys.box.privateKey};
}
export type Identity=Omit<Awaited<ReturnType<typeof identity>>,"pushKey">;
export type Computer={owner:string;key:string;name:string};
export type Phone={key:string;name:string;lastSeen:number;subscription?:Subscription};
export type Offer={code:string;token:string;expires:number;link:string};
type Frame={type:string;sid:string;key:string;from:string;to:string;body:string;owner:string;code:string;token:string;id:string;thread:string};
export type ComputerLink={
  key:string;
  send:(value:unknown,valid:()=>boolean)=>Promise<void>;
  close:()=>void;
};
export type ComputerChannel={
  known:(key:string)=>boolean;
  paired:(computer:Computer)=>void;
  open:(link:ComputerLink)=>void;
  receive:(link:ComputerLink,value:unknown)=>void;
  closed:(link:ComputerLink)=>void;
};
type Peer={computer?:boolean;link?:ComputerLink;outbound:Promise<void>;sid:string;key:string;nonce:string;secret:CryptoKey;counter:number;sent:number;active:boolean;code:string;owner:string};
export type NotificationResult="accepted"|"blocked"|"unsupported"|"failed";
type TestResult=NotificationResult|"no reply";
// Supplied only by the native debug pair. A normal client always uses WSS.
export type TestTransport = {
  loopback?: () => WebSocket;
  offline: () => boolean;
  listen: (dial: () => void) => () => void;
  beforeSend: (value:unknown) => Promise<"send"|"drop"|"interrupt">;
};
type Config={development?:TestTransport;origin:string;self:Identity;name:string;computer?:Computer;code?:string;phones?:Phone[];
  computers?:ComputerChannel;
  // An invitation to a pinned daemon is exchanged only inside the encrypted hello.
  daemonToken?:string;
  acceptDaemon?:(computer:Computer,token:string)=>boolean;
  enrollment?:string;
  sender?:Promise<Sender>;
  pushError?:()=>void;
  onPushKey?:(owner:string,key:string,save:(subscription:Subscription|null)=>Promise<void>)=>void;
  notify?:(desktop:string)=>Promise<NotificationResult>;
  notifyChat?:(owner:string,event:string,id:string,chat?:string)=>Promise<NotificationResult>;
  update:()=>void;remember?:(computer:Computer)=>void;save?:(phones:Phone[])=>void};
export function relayClient(config:Config){
  const {origin,self,phones}=config;
  const dev=config.development;
  const local=origin==="http://127.0.0.1:1425" && dev?.loopback;
  if(!local&&(!/^https:\/\//.test(origin)||new URL(origin).origin!==origin))throw Error("Use a dedicated HTTPS origin.");
  const desktop=!!phones;
  let socket:WebSocket|undefined,retry:ReturnType<typeof setTimeout>,watch:ReturnType<typeof setTimeout>;
  let sid="",attempt=0,stopped=false,offer:Offer|undefined,pending:Peer|undefined;
  const peers=new Map<string,Peer>();
  let computerInvite=false;
  const notices=new Map<string,{peer:Peer;kind:string;finish:(status:TestResult)=>void}>();
  function notifyPeer(p:Peer,id:string,event?:string,chat?:string):Promise<TestResult>{
    const kind=event?"chat-alert":"notification-test";
    return new Promise(resolve=>{
      const timer=setTimeout(()=>finish("no reply"),event?2000:8000);
      function finish(status:TestResult){
        clearTimeout(timer);
        notices.delete(id);
        resolve(status);
      }
      notices.set(id,{peer:p,kind,finish});
      void seal(p,"update",chat?{kind,id,event,chat}:{kind,id,event}).catch(()=>finish("failed"));
    });
  }
  // Keep receipts across socket reconnects so a repeated prompt runs only once.
  const receipts=new Map<string,Promise<boolean>>();
  const state={hostingRejected:false,status:"Connecting…",match:"",name:"",ready:false,offer:undefined as Offer|undefined,connected:[] as string[],computerInvite:false};
  let emit=()=>{},deliver=(_data:string)=>{},command:Parameters<DesktopClient["start"]>[0]["command"]=async()=>false;
  const active=(p:Peer)=>peers.get(p.sid)===p&&p.active;
  const mobile=(p:Peer)=>active(p)&&!p.computer;
  function update(){
    state.computerInvite=computerInvite&&!!(offer||pending);
    state.connected=[...peers.values()].filter(mobile).map(p=>p.key);
    config.update();emit();
  }
  function send(value:object){
    const text=JSON.stringify(value);
    if(socket?.readyState!==1||socket.bufferedAmount>2*maxFrame||text.length>maxFrame)throw Error("Connection busy or message too large.");
    socket.send(text);
  }
  function seal(p:Peer,type:string,data:unknown,valid?:()=>boolean){
    const task=p.outbound.then(()=>encrypt(p,type,data,valid));
    p.outbound=task.catch(()=>{});
    return task;
  }
  async function encrypt(p:Peer,type:string,data:unknown,valid?:()=>boolean){
    if(valid&&!valid())throw Error("Connection or permission changed.");
    if(peers.get(p.sid)!==p)return;
    if(dev&&p.computer&&p.active){
      const action=await dev.beforeSend((data as {value?:unknown})?.value);
      if(action==="drop")return;
      if(peers.get(p.sid)!==p||valid&&!valid())throw Error("Connection or permission changed.");
      if(action==="interrupt"){
        socket?.close(4000);
        throw Error("Test transfer interrupted.");
      }
    }
    const header={type,from:sid,to:p.sid};
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:utf.encode(JSON.stringify(header))},
      p.secret,utf.encode(JSON.stringify({nonce:p.nonce,n:++p.sent,data})));
    if(peers.get(p.sid)!==p)return;
    const meta=data as {thread?:string;id?:string}|null;
    if(valid&&!valid())throw Error("Connection or permission changed.");
    send({...header,thread:meta?.thread??crypto.randomUUID(),id:meta?.id??crypto.randomUUID(),body:encode(iv.buffer)+encode(bytes)});
  }
  function deny(p:Peer){
    for(const notice of notices.values())if(notice.peer===p)notice.finish("no reply");
    peers.delete(p.sid);
    if(p.link)config.computers?.closed(p.link);
    if(p===pending){pending=undefined;state.match="";}
    if(socket?.readyState===1)send({type:"deny",to:p.sid});
    update();
  }
  function activate(p:Peer){
    p.active=true;
    if(p.computer){
      const link:ComputerLink={
        key:p.key,
        send:(value,valid)=>seal(p,desktop?"update":"command",{kind:"computer",version:1,value},()=>active(p)&&valid()),
        close:()=>{if(active(p)){if(desktop)deny(p);else stop();}},
      };
      p.link=link;
      config.computers!.open(link);
    }
    update();
  }
  async function allow(p:Peer){
    await seal(p,"allow",p.computer?{computer:1,name:config.name}:config.name);
    if(peers.get(p.sid)!==p)return;
    activate(p);
    if(p.computer)return;
    void config.sender?.then(({publicKey})=>{
      if(active(p))return seal(p,"update",{kind:"push-key",publicKey});
    }).catch(()=>{});
  }
  async function receive(f:Frame,ws:WebSocket){
    if(desktop && f.type==="push-error"){config.pushError?.();return;}
    if(f.type==="heartbeat")return;
    if(f.type==="challenge"){
      sid=f.sid;
      if(desktop){
        const signature=encode(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},self.sign,utf.encode("ce-ade-v3:"+sid+":"+self.key)));
        if(ws===socket)send({type:"register",key:self.key,publicKey:self.publicKey,signature,enrollment:config.enrollment});
      }else send({type:"join",key:self.key,code:config.code,owner:config.computer?.owner});
      return;
    }
    if(desktop&&f.type==="registered"){
      state.ready=true;state.status="Connected to relay";attempt=0;update();return;
    }
    if(desktop&&f.type==="offered"&&offer?.token===f.token){state.offer=offer;update();return;}
    if(f.type==="collision"){state.status="Code in use. Refresh QR.";update();return;}
    if(desktop&&f.type==="leave"){
      const p=peers.get(f.sid);
      if(p)deny(p);
      return;
    }
    if(f.type===(desktop?"join":"host")){
      if(config.computer&&(config.computer.key!==f.key||config.computer.owner!==f.owner))return ws.close(4403);
      const pub=await crypto.subtle.importKey("raw",decode(f.key),{name:"ECDH",namedCurve:"P-256"},false,[]);
      const secret=await crypto.subtle.deriveKey({name:"ECDH",public:pub},self.box,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
      if(ws!==socket)return;
      const p:Peer={outbound:Promise.resolve(),sid:f.sid,key:f.key,secret,nonce:crypto.randomUUID(),counter:0,sent:0,active:false,code:f.code,owner:f.owner};
      peers.set(p.sid,p);
      if(desktop){
        if(f.code){
          if(!offer||Date.now()>=offer.expires||![offer.code,offer.token].includes(f.code))return deny(p);
          state.offer=undefined;
        }else if(!config.acceptDaemon&&!phones?.some(x=>x.key===p.key)&&!config.computers?.known(p.key))return deny(p);
        await seal(p,"proof",null);
      }
      return;
    }
    const p=peers.get(f.from);
    if(!p||f.to!==sid)return;
    const aad=utf.encode(JSON.stringify({type:f.type,from:f.from,to:sid}));
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(f.body.slice(0,16)),additionalData:aad},p.secret,decode(f.body.slice(16)));
    if(ws!==socket||peers.get(p.sid)!==p)return;
    const {nonce,n,data}=JSON.parse(new TextDecoder().decode(plain));
    if(!Number.isSafeInteger(n)||n<=p.counter||typeof nonce!=="string")return;
    if(!desktop&&!p.counter&&f.type==="proof"&&nonce.length===36){
      p.counter=n;p.nonce=nonce+p.nonce;
      await seal(p,"hello",config.computers?{computer:1,name:config.name,token:config.computer?config.daemonToken:undefined}:config.name);
      if(config.code){
        const match=(await hash(utf.encode(p.nonce))).slice(0,8);
        if(socket===ws){state.match=match;update();}
      }
      return;
    }
    if(desktop&&!p.counter&&f.type==="hello"&&nonce.startsWith(p.nonce)&&nonce.length===72){
      p.counter=n;p.nonce=nonce;
      const known=phones?.find(x=>x.key===p.key);
      p.computer=data?.computer===1&&typeof data.name==="string";
      if(p.computer){
        if(!config.computers||known||p.key===self.key)return deny(p);
        if(!p.code){
          if(config.acceptDaemon&&typeof data.token==="string"){
            return config.acceptDaemon({key:p.key,owner:"",name:data.name.slice(0,40)},data.token)?allow(p):deny(p);
          }
          return config.computers.known(p.key)?allow(p):deny(p);
        }
      }else{
        if(typeof data!=="string"||config.computers?.known(p.key))return deny(p);
        if(!p.code&&known){known.lastSeen=Date.now();config.save?.(phones!);return allow(p);}
      }
      if(p.computer!==computerInvite)return deny(p);
      if(!offer||!p.code||pending||offer.expires<=Date.now()||![offer.token,offer.code].includes(p.code))return deny(p);
      const invitation=offer;
      const match=(await hash(utf.encode(nonce))).slice(0,8);
      if(ws!==socket||peers.get(p.sid)!==p)return;
      if(offer!==invitation||offer.expires<=Date.now())return deny(p);
      pending=p;state.name=String(p.computer?data.name:data).slice(0,40);state.match=match;update();return;
    }
    if(!p.counter||nonce!==p.nonce)return;
    p.counter=n;
    if(!desktop&&f.type==="allow"&&!p.active){
      p.computer=!!config.computers;
      if(p.computer&&(data?.computer!==1||typeof data.name!=="string"||p.key===self.key))return ws.close(4403);
      config.computer={owner:p.owner,key:p.key,name:String(p.computer?data.name:data).slice(0,40)};
      if(config.code&&p.computer)config.computers!.paired(config.computer);
      config.daemonToken=undefined;
      config.remember?.(config.computer);config.code="";
      state.ready=true;state.match="";state.status="Connected";attempt=0;
      activate(p);if(!p.computer)deliver(JSON.stringify({type:"ready",device:p.owner}));return;
    }
    if(!active(p))return;
    if(p.link){
      if(f.type===(desktop?"command":"update")&&data?.kind==="computer"&&data.version===1)
        config.computers!.receive(p.link,data.value);
      return;
    }
    if(!desktop && f.type==="update" && data?.kind==="push-key"){
      config.onPushKey?.(p.owner,data.publicKey,async subscription=>{
        if(!active(p))throw Error("Reconnect to the desktop.");
        await seal(p,"command",{kind:"push-subscription",subscription});
      });
      return;
    }
    if(desktop && f.type==="command" && data?.kind==="push-subscription"){
      const phone=phones?.find(x=>x.key===p.key);
      if(phone && (data.subscription===null || validSubscription(data.subscription))){
        phone.subscription=data.subscription ?? undefined;
        config.save?.(phones!);
      }
      return;
    }
    // Use the v3 update/command envelopes without publishing a chat or invoking an agent.
    if(data?.kind==="notification-test"||data?.kind==="chat-alert"){
      if(data.id!==f.id)return;
      if(!desktop&&f.type==="update"){
        void Promise.resolve().then(()=>(data.kind==="chat-alert"
          ? config.notifyChat?.(p.owner,data.event,f.id,typeof data.chat==="string"?data.chat:undefined)
          : config.notify?.(config.computer?.name || "Desktop")) ?? "unsupported")
          .catch(()=>"failed").then(status=>{
            if(active(p))return seal(p,"command",{kind:data.kind,id:f.id,status});
          }).catch(()=>{ /* The desktop times out if the connection drops. */ });
      }else if(desktop&&f.type==="command"){
        const notice=notices.get(f.id);
        if(notice?.peer===p&&notice.kind===data.kind&&["accepted","blocked","unsupported","failed"].includes(data.status))
          notice.finish(data.status);
      }
      return;
    }
    if(!desktop&&["snapshot","ack"].includes(f.type))deliver(JSON.stringify({...data,type:f.type}));
    if(desktop&&f.type==="command"&&typeof data.id==="string"&&data.id===f.id&&typeof data.thread==="string"&&data.thread===f.thread){
      const receipt=JSON.stringify([p.key,data.thread,data.id]);
      let result=receipts.get(receipt);
      if(!result){
        result=command(data.thread,data.value,data.id,()=>active(p));
        receipts.set(receipt,result);
        if(receipts.size>4096)receipts.delete(receipts.keys().next().value!);
      }
      let status="uncertain";
      try{status=await result?"submitted":"rejected";}catch{ /* Never replay. */ }
      if(active(p))await seal(p,"ack",{id:data.id,status});
    }
  }
  function reset(){
    for(const notice of notices.values())notice.finish("no reply");
    clearTimeout(watch);clearTimeout(retry);socket?.close();socket=undefined;
    for(const p of peers.values())if(p.link)config.computers?.closed(p.link);
    peers.clear();pending=offer=state.offer=undefined;state.ready=false;state.match="";state.name="";state.connected=[];
  }
  function dial(){
    reset();
    if(stopped)return;
    state.hostingRejected=false;
    if(dev?.offline()){
      state.status="Offline for testing";update();return;
    }
    const ws=socket=local?local():new WebSocket(origin.replace(/^https/,"wss")+"/api/v3/relay");
    let queue=Promise.resolve(),depth=0;
    const arm=()=>{clearTimeout(watch);watch=setTimeout(()=>ws.close(),35000);};
    arm();
    ws.onmessage=e=>{
      if(ws!==socket)return;
      arm();
      if(++depth>64||typeof e.data!=="string"||e.data.length>maxFrame)return ws.close();
      queue=queue.then(async()=>{
        if(socket!==ws)return;
        const f=JSON.parse(e.data);
        try{await receive(f,ws);}catch{
          if(socket!==ws)return;
          const peer=peers.get(f.from||f.sid);
          if(desktop&&peer)deny(peer);else ws.close(4403);
        }
      }).catch(()=>ws.close()).finally(()=>depth--);
    };
    ws.onclose=e=>{
      if(ws!==socket)return;
      reset();
      // Allow the server's heartbeat to reap the previous socket after sleep.
      const occupied=e.code===4409 && desktop && attempt<7;
      state.hostingRejected=desktop && e.code===4401;
      stopped=!occupied && [4401,4403,4408,4409,1008].includes(e.code);
      state.status=occupied?"Waiting for the previous connection to close…":e.code===4408?"Disconnected by desktop. Return to My computers.":e.code===4409?"Desktop already connected.":state.hostingRejected?"Register this desktop ID with the relay.":
        stopped?"Access denied or invitation expired. Pair again.":e.code===4004?"Desktop offline. Reconnecting…":"Relay offline. Reconnecting…";
      update();
      if(!stopped)retry=setTimeout(dial,Math.min(15000,500*2**attempt++));
    };
  }
  let timer:ReturnType<typeof setInterval>|undefined;
  // A consumed invitation cannot be replayed on visibility change. Leave
  // its existing socket alive while the desktop operator compares the code.
  const resume=()=>{if(!document.hidden&&!stopped&&!desktop&&!config.code){dial();update();}};
  let unlisten:(()=>void)|undefined;
  function stop(){
    unlisten?.();unlisten=undefined;
    stopped=true;
    reset();
    clearInterval(timer);
    if(!desktop)document.removeEventListener("visibilitychange",resume);
  }
  function start(){
    unlisten?.();
    unlisten=dev?.listen(dial);
    stopped=false;dial();
    if(!desktop)document.addEventListener("visibilitychange",resume);
    timer=desktop?setInterval(()=>{
      if(offer&&offer.expires<=Date.now()){
        offer=state.offer=undefined;
        if(pending)deny(pending);
        else update();
      }
      if(state.offer)config.update();
    },1000):undefined;
    return stop;
  }
  const client:DesktopClient={
    start(events){
      command=events.command;
      emit=()=>events.state({me:self.id,kind:"desktop",online:state.ready,threads:[],commands:[],
        peers:[...peers.values()].filter(mobile).map(p=>({device:p.key,session:p.sid}))},"");
      return start();
    },
    async publish(peer,thread,chat){
      const p=peers.get(peer.session);
      if(p&&mobile(p))await seal(p,"snapshot",{thread,chat});
    }
  };
  return {client,state,start,phones,
    stopRelay(){
      // Only a deliberate stop should suppress phone retries. Hosted also
      // runs its ordinary cleanup when sharing permissions change.
      if(desktop&&socket?.readyState===1){
        try{
          for(const p of peers.values())send({type:"pause",to:p.sid});
        }catch{ /* A busy or closing socket must not prevent local shutdown. */ }
      }
      stop();
      state.status="Relay stopped";
    },
    async workspacePush(sub:Subscription,event:string,chat:string,allowed:()=>boolean){
      if(!config.sender || !config.acceptDaemon || !state.ready || !allowed())return;
      const packet=await pushRequest(await config.sender,sub,event,origin,crypto.randomUUID(),chat);
      if(state.ready && allowed())send({type:"push",...packet});
    },
    async push(event:string,allowed:()=>boolean,chat?:string,badge?:number){
      if(!config.sender || !state.ready)return;
      const sender=await config.sender;
      await Promise.all(phones?.map(async phone=>{
        const sub=phone.subscription;
        const current=()=>state.ready && phones.includes(phone) && phone.subscription===sub && allowed();
        if(!sub || !current())return;
        const id=crypto.randomUUID();
        const peer=[...peers.values()].find(p=>p.key===phone.key&&active(p));
        if(peer && await notifyPeer(peer,id,event,chat)==="accepted")return;
        if(!current())return;
        const request=await pushRequest(sender,sub,event,origin,id,chat,badge);
        if(current())
          send({type:"push",...request});
      }) ?? []);
    },
    async testNotifications(){
      if(!desktop||[...notices.values()].some(n=>n.kind==="notification-test"))return [];
      return Promise.all([...peers.values()].filter(mobile).map(async p=>({
        key:p.key,status:await notifyPeer(p,crypto.randomUUID())
      })));
    },
    listen(fn:typeof deliver){deliver=fn;},
    async submit(data:{thread:string;id:string;value:unknown}){
      const p=[...peers.values()].find(active);
      if(!p)throw Error("Desktop offline");
      await seal(p,"command",data);
    },
    invite(computer=false){
      if(pending)deny(pending);
      computerInvite=computer;
      const token=crypto.randomUUID(),code=String(100000000+crypto.getRandomValues(new Uint32Array(1))[0]%900000000);
      offer={code,token,link:origin+"/#pair="+token,expires:Date.now()+300000};
      state.offer=undefined;send({type:"invite",token,code});update();
    },
    approve(match:string,computer=false){
      const p=pending;
      if(!p||!phones||!offer||offer.expires<=Date.now()||match!==state.match)return;
      if(!!p.computer!==computer)return;
      if(computer){
        try{config.computers!.paired({key:p.key,name:state.name,owner:""});}catch(error){deny(p);throw error;}
        pending=offer=undefined;state.match="";
        void allow(p).catch(()=>deny(p));update();return;
      }
      const prior=phones.find(x=>x.key===p.key);
      const record={key:p.key,name:prior?.name??state.name,lastSeen:Date.now()};
      const next=[...phones.filter(x=>x.key!==p.key),record];
      try{config.save?.(next);}catch(error){deny(p);throw error;}
      phones.splice(0,phones.length,...next);
      pending=offer=undefined;state.match="";
      void allow(p).catch(()=>deny(p));update();
    },
    cancelInvite(){
      offer=state.offer=undefined;
      if(pending)deny(pending);
      if(state.ready)send({type:"cancel"});
      update();
    },
    reject(){if(pending)deny(pending);},
    rename(key:string,name:string){
      const record=phones?.find(x=>x.key===key);
      if(record&&name.trim()){record.name=name.trim().slice(0,40);config.save?.(phones!);update();}
    },
    disconnect(key:string){
      for(const p of peers.values())if(p.key===key&&mobile(p)){
        peers.delete(p.sid);
        send({type:"pause",to:p.sid});
      }
      update();
    },
    revoke(key?:string){
      if(!phones)return;
      if(!key&&!computerInvite){offer=state.offer=undefined;if(state.ready)send({type:"cancel"});}
      const remaining=phones.filter(x=>key&&x.key!==key);
      config.save?.(remaining);phones.splice(0,phones.length,...remaining);
      for(const p of peers.values())if(!p.computer&&(!key||p.key===key))deny(p);
      update();
    }
  };
}
