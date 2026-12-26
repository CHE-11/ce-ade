"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {connect,type DesktopClient,type MobileClient,type Feed,type Transcript} from "../lib/hosted";

import type {Access,Bridge,SharingScope} from "../lib/catalog";
export type Source = {identity:string;chat:Transcript;send?:(text:string)=>boolean};
export type MobileProps={
  client:MobileClient;
  feed:Feed;
  error:string;
  disconnect:(desktopId:string)=>Promise<void>;
  forget?:(desktopId:string)=>void|Promise<void>;
  reconnect?:(desktopId:string)=>void|Promise<void>;
  leave?:()=>void|Promise<void>;
};
type Sources=Record<string,()=>Source|undefined>;

export type Grant={label:string;identity:string;thread:string;remote:boolean;access?:Access;scope?:SharingScope};
function projectGrant(grant?: Grant): Grant | undefined {
  if (!grant?.access) return grant?.label === "Agent Chat" ? grant : undefined;
  // Catalogs predating project selection shared all projects.
  const projects = grant.scope === undefined ? "all" : grant.scope?.projects;
  if (projects !== "all" && (!Array.isArray(projects) || !projects.length)) return;
  return { ...grant, scope: { projects } };
}

export type SharingProps = {
  grant?: Grant;
  busy: boolean;
  sources: Sources;
  device: string;
  save: (next?: Grant) => Promise<void>;
};

export function Hosted({relay,observe,sources,render,bridge,mobile:Mobile,sharing:Sharing}:{
  relay?:{client:DesktopClient;grant?:Grant;save:(grant?:Grant)=>Promise<void>};
  observe?:(refresh:()=>void)=>()=>void;
  sharing?:React.ComponentType<SharingProps>;
  bridge?:()=>Bridge;mobile?:React.ComponentType<MobileProps>;
  sources?:Sources;render?:(view:React.ReactElement)=>React.ReactNode;
}) {
  const [client,setClient]=useState<DesktopClient & Partial<MobileClient> | undefined>(relay?.client);
  const [feed,setFeed]=useState<Feed>();
  const [error,setError]=useState("");
  const [grant,share]=useState<Grant | undefined>(projectGrant(relay?.grant));
  const [busy,setBusy]=useState(false);
  const [saveError,setSaveError]=useState("");
  const [connectionVersion,restartConnection]=useState(0);
  const [dropped,setDropped]=useState<string[]>([]);
  const [forgotten,setForgotten]=useState<string[]>([]);
  const generation=useRef(0);
  const disconnect=useCallback(async (message="")=>{
    generation.current++;
    runtime.current=undefined;
    setClient(undefined);setFeed(undefined);share(undefined);
    setDropped([]);
    setForgotten([]);
    setSaveError("");setError(message);
  },[]);
  const leaveDesktop=useCallback(async (desktopId:string)=>{
    const hidden=new Set(dropped);
    if(desktopId)hidden.add(desktopId);
    else for(const peer of feed?.peers??[])if(!forgotten.includes(peer.device))hidden.add(peer.device);
    setDropped([...hidden]);
  },[dropped,feed,forgotten]);
  const forgetDesktop=useCallback((desktopId:string)=>{
    const gone=new Set(forgotten);
    if(desktopId)gone.add(desktopId);
    else for(const peer of feed?.peers??[])gone.add(peer.device);
    setForgotten([...gone]);
    setDropped(old=>old.filter(id=>!gone.has(id)));
  },[feed,forgotten]);
  const reconnectDesktop=useCallback((desktopId:string)=>{
    setDropped(old=>desktopId?old.filter(id=>id!==desktopId):[]);
  },[]);

  async function updateGrant(next?:Grant) {
    setBusy(true);
    generation.current++;
    setSaveError("");
    if(!next) share(undefined);
    try {
      if (relay) await relay.save(next);
      share(next);
    } catch {
      if(!next) await disconnect("Could not save the change. Disconnected.");
      else {
        // Restart the previous connection after invalidating its in-flight commands.
        restartConnection(generation.current);
        setSaveError("Could not save sharing permissions. Previous settings are still active.");
      }
    } finally {setBusy(false);}
  }
  const runtime=useRef<Bridge | undefined>(undefined);
  const readers=useRef(sources);
  useEffect(()=>{readers.current=sources;},[sources]);
  useEffect(()=>{
    if(!client) return;
    const sync=runtime.current ??= bridge?.();
    const ticket=generation.current;
    let closed=false, running=false, current:Feed|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const sent=new Map<string,string>();
    const active=()=>!closed && ticket===generation.current;
    const read=()=>grant && readers.current?.[grant.label]?.();
    function refresh(){
      if(!timer && current?.peers.length && grant && active())
        timer=setTimeout(()=>{timer=undefined;void publish();},150);
    }
    async function publish(){
      const data=current;
      if(!data?.peers.length || !grant || !client || !active() || running)return;
      running=true;
      try{
        let chat:Transcript|null=null;
        if(grant.access && sync){
          const catalog=await sync(grant.access,active,undefined,undefined,grant.scope);
          if(typeof catalog==="object")chat={surface:"Projects",title:"Shared projects",messages:[],catalog};
        }else if(!grant.access){
          const local=read();
          if(local?.identity===grant.identity)chat={...local.chat,remote:grant.remote};
        }
        const content=JSON.stringify(chat, (key,value)=>key==="seen"?undefined:value);
        for(const peer of data.peers){
          if(!active() || current!==data)return;
          if(sent.get(peer.session)===content)continue;
          await client.publish(peer,grant.thread,chat,!sent.has(peer.session));
          sent.set(peer.session,content);
        }
        if(active())setError(!chat && !grant.access?"Waiting for the shared chat to be active.":"");
      }catch(e){if(active())setError(String(e));}
      finally{running=false;if(current!==data)refresh();}
    }
    const stop=client.start({
      state(data,message){
        if(!active())return;
        current=data;
        setFeed(data);
        setError(message);
        for(const key of sent.keys())if(!data.peers.some(p=>p.session===key))sent.delete(key);
        if(data.kind==="desktop")refresh();
      },
      fatal(message){
        if(active()){setError(message);setClient(undefined);setFeed(undefined);share(undefined);runtime.current=undefined;}
      },
      async command(thread,value,id,connected){
        const valid=()=>active() && connected();
        if(!valid() || !grant || thread!==grant.thread)return false;
        try{
          if(grant.access && sync && value && typeof value==="object")
            return await sync(grant.access,valid,value,id,grant.scope)===true;
          const local=read();
          return !grant.access && grant.remote && typeof value==="string" && !!value.trim() &&
            value.length<=32000 && local?.identity===grant.identity && !!local.send?.(value);
        }finally{refresh();}
      }
    });
    const unsubscribe=observe?.(refresh);
    const fallback=grant?setInterval(refresh,1500):undefined;
    return ()=>{closed=true;clearTimeout(timer);clearInterval(fallback);unsubscribe?.();stop();};
  },[client,grant,bridge,observe,connectionVersion]);
  if(relay)return render?.(<section id="relay-sharing">
    {error && <p id="relay-error" role="alert">{error}</p>}
    {saveError && <p id="relay-save-error" role="alert">{saveError}</p>}
    {sources && Sharing && <Sharing key={grant?.thread ?? "off"} grant={grant} busy={busy} sources={sources} device="relay" save={updateGrant}/>}
  </section>);
  if(client?.prepare&&feed&&Mobile){
    const shown=dropped.length||forgotten.length?{
      ...feed,
      peers:feed.peers.filter(peer=>!forgotten.includes(peer.device)),
      threads:feed.threads.filter(thread=>!forgotten.includes(thread.device)&&!dropped.includes(thread.device)),
    }:feed;
    return <Mobile client={client as MobileClient} feed={shown} error={error} disconnect={leaveDesktop} forget={forgetDesktop} reconnect={reconnectDesktop} leave={()=>disconnect()}/>;
  }
  const field="w-full rounded border border-zinc-600 bg-transparent p-2";
  const button="rounded border border-zinc-600 px-2 py-1 hover:bg-zinc-500/20 disabled:opacity-50";
  return <section style={{display:"grid",gap:12,padding:12,overflowWrap:"anywhere",minWidth:0}}>
    <div className="welcome"><small>CE-ADE</small><h1>Connect to your desktop</h1><p>Enter your mobile device token and the encryption key from your desktop setup.</p></div>
    {error && <p role="alert">{error}</p>}
    {!client ? <form style={{display:"grid",gap:12}} onSubmit={async e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      setBusy(true);
      try {
        const api=await connect(location.origin,String(form.get("token")),String(form.get("key")),"mobile");
        setFeed(undefined);setClient(api);setError("");
      }catch(e){setError(String(e));}finally{setBusy(false);}
    }}>
      <label>Device token<input className={field} autoComplete="off" type="password" name="token" required/></label>
      <label>Shared encryption key<input className={field} autoComplete="off" type="password" name="key" required/></label>
      <button className={button} disabled={busy}>Connect for this session</button>
    </form> :
      <button className={button} disabled={busy} onClick={()=>void disconnect()}>Disconnect</button>
    }
  </section>;
}
