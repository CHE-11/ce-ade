"use client";
import {useEffect,useState} from "react";
import {Hosted} from "../components/Hosted";
import {CompanionShell} from "../components/CompanionShell";
import {identity,relayClient,type Computer} from "../lib/relay";
import type {Feed,MobileClient} from "../lib/hosted";

const storage="relay.computers.v3",last="relay.last.v3";
function computers():Computer[]{
  try{return JSON.parse(localStorage.getItem(storage)??"[]");}catch{return [];}
}
function session(options:{computer?:Computer;code:string;name:string},update:(feed:Feed)=>void,status:(s:string)=>void){
  let feed:Feed={kind:"mobile",online:false,me:"",threads:[],commands:[],peers:[]};
  let stop:(()=>void)|undefined,closed=false;
  const pending=new Map<string,{thread:string;timer:ReturnType<typeof setTimeout>}>();
  function finish(id:string,result:Feed["commands"][number]["status"]){
    const item=pending.get(id);
    if(!item)return;
    clearTimeout(item.timer);pending.delete(id);
    feed.commands=[{id,status:result,device:"Desktop",thread:item.thread},...feed.commands.slice(0,127)];
    update({...feed});
  }
  let relay:ReturnType<typeof relayClient>|undefined;
  void identity("phone").then(self=>{
    if(closed)return;
    const transport=relay=relayClient({...options,origin:location.origin,self,
      remember(pc){
        localStorage.setItem(storage,JSON.stringify([pc,...computers().filter(x=>x.owner!==pc.owner)]));
        localStorage.setItem(last,pc.owner);
      },
      update(){
        if(closed)return;
        const s=transport.state;
        status(s.match?"Match "+s.match+" and approve this phone in Connect.":s.status);
        if(!s.ready){
          feed={...feed,online:false,threads:[],peers:[]};
          for(const id of pending.keys())finish(id,"uncertain");
          update({...feed});
        }
      }});
    transport.listen(text=>{
      const f=JSON.parse(text);
      if(f.type==="ready")feed={...feed,online:true,me:f.device,peers:[{device:"Desktop",session:f.device}]};
      if(f.type==="snapshot")feed.threads=f.chat?[{...f.chat,thread:f.thread,device:"Desktop"}]:[];
      if(f.type==="ack")finish(f.id,f.status);
      update({...feed});
    });
    stop=transport.start();
  }).catch(()=>{if(!closed)status("Use HTTPS and enable browser storage for this website.");});
  const client:MobileClient={async prepare({thread},value){
    const id=crypto.randomUUID();
    let sent=false;
    return Object.assign(async()=>{
      if(sent)return;
      if(!relay||!feed.online||!feed.threads.some(x=>x.thread===thread))throw Error("Desktop offline.");
      sent=true;
      pending.set(id,{thread,timer:setTimeout(()=>finish(id,"uncertain"),20000)});
      try{await relay.submit({id,thread,value});}
      catch{finish(id,"uncertain");}
    },{id});
  }};
  return {client,stop(){closed=true;stop?.();for(const item of pending.values())clearTimeout(item.timer);}};
}
let invite:string|undefined;
export default function Page(){
  const [legacy,showLegacy]=useState(false);
  const [saved,setSaved]=useState<Computer[]>([]);
  const [code,setCode]=useState("");
  const [name,setName]=useState("My phone");
  const [target,select]=useState<Parameters<typeof session>[0]>();
  const [feed,setFeed]=useState<Feed>();
  const [client,setClient]=useState<MobileClient>();
  const [message,status]=useState("");
  useEffect(()=>{
    invite??=new URLSearchParams(location.hash.slice(1)).get("pair")??"";
    if(invite){history.replaceState(null,"","/");setCode(invite);}
    const list=computers();setSaved(list);
    const pc=list.find(x=>x.owner===localStorage.getItem(last));
    if(pc&&!invite)select({computer:pc,name:"My phone",code:""});
    else if(!invite&&!list.length&&location.hash)showLegacy(true);
  },[]);
  useEffect(()=>{
    if(!target)return;
    invite="";
    status("Connecting…");
    const connection=session(target,setFeed,status);
    setClient(connection.client);
    return connection.stop;
  },[target]);
  async function disconnect(){
    localStorage.removeItem(last);select(undefined);setFeed(undefined);setClient(undefined);
    setCode("");setSaved(computers());status("");invite="";
  }
  return <div className="companion">
    {legacy?<><button onClick={()=>showLegacy(false)}>My computers</button><Hosted mobile={CompanionShell}/></>:
      client&&feed?.me?<><CompanionShell client={client} feed={feed} error={feed.online?"":message} disconnect={disconnect}/>
</>:
      <section className="welcome computers">
        <h1>My computers</h1>
        {target?.computer && <strong>{target.computer.name} · Relay</strong>}
        {target?<><p role="status">{message}</p><button onClick={disconnect}>Back to computers</button></>:<>
          {saved.map(pc=><div key={pc.owner}>
            <button onClick={()=>select({computer:pc,name,code:""})}>{pc.name} · Relay · Connect</button>{" "}
            <button onClick={()=>{
              const next=saved.filter(x=>x.owner!==pc.owner);
              localStorage.setItem(storage,JSON.stringify(next));setSaved(next);
            }}>Forget</button>
          </div>)}
          <h2>Pair via relay</h2>
          <label>Phone name <input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
          {code.length===36?<p>QR invitation received</p>:<label>Pairing code <input inputMode="numeric" maxLength={9} value={code} onChange={e=>setCode(e.target.value.trim())}/></label>}
          <button disabled={!name.trim()||!/^([0-9]{9}|[a-f0-9-]{36})$/.test(code)} onClick={()=>select({name,code})}>Request approval</button>
          <p>Direct Wi-Fi connections open at the desktop’s own HTTPS address.</p>
          <button onClick={()=>showLegacy(true)}>Hosted Companion · existing enrollment</button>
        </>}
      </section>}
  </div>;
}
