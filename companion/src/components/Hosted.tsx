"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {connect,type DesktopClient,type MobileClient,type Feed,type Transcript} from "../lib/hosted";

import type {Access,Bridge,SharingScope} from "../lib/catalog";
export type Source = {identity:string;chat:Transcript;send?:(text:string)=>boolean};
export type MobileProps={direct?:boolean;client:MobileClient;feed:Feed;error:string;disconnect:()=>Promise<void>};
type Sources=Record<string,()=>Source|undefined>;

export type Grant={label:string;identity:string;thread:string;remote:boolean;access?:Access;scope?:SharingScope};
export type SharingProps = {
  grant?: Grant;
  busy: boolean;
  sources: Sources;
  device: string;
  save: (next?: Grant) => Promise<void>;
};
type Enrollment={origin:string;token:string;key:string;grant?:Grant};
type Vault=(action:"read"|"save"|"forget",value?:string)=>Promise<string|null>;

export function Hosted({direct,observe,sources,vault,render,bridge,mobile:Mobile,sharing:Sharing,setupHelp}:{
  direct?:{client:DesktopClient;grant?:Grant;save:(grant?:Grant)=>Promise<void>};
  observe?:(refresh:()=>void)=>()=>void;
  setupHelp?:React.ReactNode;
  sharing?:React.ComponentType<SharingProps>;
  bridge?:()=>Bridge;mobile?:React.ComponentType<MobileProps>;
  sources?:Sources;vault?:Vault;render?:(view:React.ReactElement)=>React.ReactNode;
}) {
  const credentials=useRef<Enrollment|undefined>(undefined);
  const unsaved=useRef<Enrollment|undefined>(undefined);
  const [loading,setLoading]=useState(!!vault);
  const [remember,setRemember]=useState(false);
  const [needsForget,setNeedsForget]=useState(false);
  const [client,setClient]=useState<DesktopClient & Partial<MobileClient>>();
  const [feed,setFeed]=useState<Feed>();
  const [error,setError]=useState("");
  const [grant,share]=useState<Grant | undefined>(direct?.grant);
  const [busy,setBusy]=useState(false);
  const [saveError,setSaveError]=useState("");
  const [connectionVersion,restartConnection]=useState(0);
  const generation=useRef(0);
  useEffect(()=>{if(direct)setClient(direct.client);},[direct]);
  useEffect(()=>{
    if(!vault) return;
    let active=true;
    void (async()=>{
      try {
        const raw=await vault("read");
        if(!raw) return;
        const saved:Enrollment=JSON.parse(raw);
        const api=await connect(saved.origin,saved.token,saved.key,"desktop");
        if(active) {
          credentials.current=saved;
          setRemember(true);
          share(saved.grant);
          setClient(api);
        }
      } catch {
        if(active) {setError("Could not restore secure enrollment.");setNeedsForget(true);}
      } finally {if(active) setLoading(false);}
    })();
    return ()=>{active=false;};
  },[vault]);

  const disconnect=useCallback(async (message="")=>{
    generation.current++;
    credentials.current=undefined;
    unsaved.current=undefined;
    runtime.current=undefined;
    setClient(undefined);setFeed(undefined);share(undefined);
    setSaveError("");setRemember(false);setError(message);
    if(vault && (remember || needsForget)) {
      setBusy(true);
      try {await vault("forget");setNeedsForget(false);}
      catch {setError("Could not forget credentials. Retry before restarting.");setNeedsForget(true);}
      finally {setBusy(false);}
    }
  },[vault,remember,needsForget]);

  async function updateGrant(next?:Grant) {
    setBusy(true);
    generation.current++;
    setSaveError("");
    if(!next) share(undefined);
    try {
      if (direct) await direct.save(next);
      if(remember && vault && credentials.current)
        await vault("save",JSON.stringify({...credentials.current,grant:next}));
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
        if(data.online && vault && unsaved.current){
          const enrollment=unsaved.current;
          unsaved.current=undefined;
          setBusy(true);
          void vault("save",JSON.stringify(enrollment)).then(()=>{
            if(active())credentials.current=enrollment;
          }).catch(()=>{
            if(active()){
              setSaveError("Could not remember this desktop. Connected for this session.");
              setRemember(false);
            }
          }).finally(()=>setBusy(false));
        }
        current=data;
        setFeed(data);
        setError(message);
        for(const key of sent.keys())if(!data.peers.some(p=>p.session===key))sent.delete(key);
        if(data.kind==="desktop")refresh();
      },
      fatal(message){
        if(active()){setError(message);setClient(undefined);setFeed(undefined);setNeedsForget(!!credentials.current);unsaved.current=undefined;share(undefined);runtime.current=undefined;}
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
  },[client,grant,vault,bridge,observe,connectionVersion]);
  if(direct)return render?.(<section id="direct-sharing">
    {error && <p id="direct-error" role="alert">{error}</p>}
    {saveError && <p id="direct-save-error" role="alert">{saveError}</p>}
    {sources && Sharing && <Sharing key={grant?.thread ?? "off"} grant={grant} busy={busy} sources={sources} device="direct" save={updateGrant}/>}
  </section>);
  if(client?.prepare&&feed&&Mobile)return <Mobile client={client as MobileClient} feed={feed} error={error} disconnect={disconnect}/>;
  const field="w-full rounded border border-zinc-600 bg-transparent p-2";
  const button="rounded border border-zinc-600 px-2 py-1 hover:bg-zinc-500/20 disabled:opacity-50";
  const view=<section style={{display:"grid",gap:12,padding:12,overflowWrap:"anywhere",minWidth:0}}>
    {Mobile?<div className="welcome"><small>CE-ADE</small><h1>Connect to your desktop</h1><p>Enter your mobile device token and the encryption key from your desktop setup.</p></div>:<strong>Hosted sync{feed && " · "+feed.me}</strong>}
    {error && <p role="alert">{error}</p>}
    {loading ? <p>Restoring enrollment…</p> : needsForget ? <button disabled={busy} onClick={()=>void disconnect()}>Forget saved credentials</button> : !client ? <form style={{display:"grid",gap:12}} onSubmit={async e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      setBusy(true);
      try {
        const enrollment={origin:sources?String(form.get("origin")).trim():location.origin,
          token:String(form.get("token")),key:String(form.get("key"))};
        const api=await connect(enrollment.origin,enrollment.token,enrollment.key,Mobile?"mobile":"desktop");
        if(vault && remember)unsaved.current=enrollment;
        setFeed(undefined);setClient(api);setError("");
      }catch(e){setError(String(e));}finally{setBusy(false);}
    }}>
      {sources && <label>Trusted server origin<input className={field} name="origin" type="url" required placeholder="https://sync.example.com"/></label>}
      <label>Device token<input className={field} autoComplete="off" type="password" name="token" required/></label>
      <label>Shared encryption key<input className={field} autoComplete="off" type="password" name="key" required/></label>
      {vault && <label><input type="checkbox" disabled={busy} checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember this desktop and its sharing permission in Windows Credential Manager</label>}
      <button className={button} disabled={busy}>{remember?"Connect and remember":"Connect for this session"}</button>
    </form> : <>
      {!Mobile && <p role="status">{feed?.online ? "Relay connected · "+feed.peers.length+" mobile connected" : "Connecting to relay…"}</p>}
      {saveError && <p role="alert">{saveError}</p>}
      {sources && feed?.me && Sharing && <Sharing key={grant?.thread ?? "off"} grant={grant} busy={busy} sources={sources} device={feed.me} save={updateGrant} />}
      <button className={button} disabled={busy} onClick={()=>void disconnect()}>{remember?"Disconnect and forget":"Disconnect"}</button>
    </>}
    {!loading && !client && setupHelp}
  </section>;
  return render ? render(view) : view;
}
