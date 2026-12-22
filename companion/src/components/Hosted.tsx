"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {connect,type Client,type Feed,type Transcript} from "../lib/hosted";

import type {Access,Bridge,SharingScope} from "../lib/catalog";
export type Source = {identity:string;chat:Transcript;send?:(text:string)=>boolean};
export type MobileProps={client:Client;feed:Feed;error:string;disconnect:()=>Promise<void>};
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

export function Hosted({sources,vault,render,bridge,mobile:Mobile,sharing:Sharing,setupHelp}:{
  setupHelp?:React.ReactNode;
  sharing?:React.ComponentType<SharingProps>;
  bridge?:()=>Bridge;mobile?:React.ComponentType<MobileProps>;
  sources?:Sources;vault?:Vault;render?:(view:React.ReactElement)=>React.ReactNode;
}) {
  const credentials=useRef<Enrollment|undefined>(undefined);
  const [loading,setLoading]=useState(!!vault);
  const [remember,setRemember]=useState(false);
  const [needsForget,setNeedsForget]=useState(false);
  const [client,setClient]=useState<Client>();
  const [feed,setFeed]=useState<Feed>();
  const [error,setError]=useState("");
  const [grant,share]=useState<Grant>();
  const [busy,setBusy]=useState(false);
  const [saveError,setSaveError]=useState("");
  const [pollVersion,restartPoll]=useState(0);
  const generation=useRef(0);
  useEffect(()=>{
    if(!vault) return;
    let active=true;
    void (async()=>{
      try {
        const raw=await vault("read");
        if(!raw) return;
        const saved:Enrollment=JSON.parse(raw);
        const api=await connect(saved.origin,saved.token,saved.key);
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
      if(remember && vault && credentials.current)
        await vault("save",JSON.stringify({...credentials.current,grant:next}));
      share(next);
    } catch {
      if(!next) await disconnect("Could not save the change. Disconnected.");
      else {
        // Restart the previous poll after invalidating its in-flight commands.
        restartPoll(generation.current);
        setSaveError("Could not save sharing permissions. Previous settings are still active.");
      }
    } finally {setBusy(false);}
  }
  const runtime=useRef<Bridge | undefined>(undefined);
  const readers=useRef(sources);
  useEffect(()=>{readers.current=sources;},[sources]);
  useEffect(()=>{
    if(!client) return;
    let closed=false,timer:ReturnType<typeof setTimeout>;
    const sync=runtime.current ??= bridge?.();
    const ticket=generation.current;
    const active=()=>!closed&&ticket===generation.current;
    async function poll(api:Client) {
      try {
        const data=await api.list();
        if(!active()) return;
        setFeed(data);
        if(grant?.access && sync && data.kind==="desktop"){
          const address={device:data.me,thread:grant.thread};
          const saved=data.threads.find(t=>t.device===data.me&&t.thread===grant.thread);
          if(active())await api.receive(address,()=>false,async(command,id)=>
            active() && await sync(grant.access!,active,command,id,grant.scope)===true);
          const catalog=await sync(grant.access,active,undefined,undefined,grant.scope);
          if(active() && typeof catalog==="object" && JSON.stringify(catalog)!==JSON.stringify(saved?.catalog))
            await api.publish(address,{surface:"Projects",title:"Shared projects",messages:[],catalog},saved?.revision??"0");
        } else if(grant && !grant.access) {
          const read=()=>readers.current?.[grant.label]?.();
          const local=read();
          if(!local || local.identity!==grant.identity) {
            setError("Waiting for the shared chat to be active.");
            return;
          }
          const address={device:data.me,thread:grant.thread};
          const saved=data.threads.find(t=>t.device===data.me && t.thread===grant.thread);
          if(!saved || saved.remote!==grant.remote || saved.title!==local.chat.title || JSON.stringify(saved.messages)!==JSON.stringify(local.chat.messages))
            await api.publish(address,{...local.chat,remote:grant.remote},saved?.revision ?? "0");
          if(active() && grant.remote && local.send && read()?.identity===grant.identity) await api.receive(address,text=>{
            const latest=read();
            return active() && latest?.identity===grant.identity && !!latest.send?.(text);
          });
        }
        if(active()) setError("");
      } catch(e) {
        if(active()) {
          setError(String(e));
          if(String(e).includes("authorization failed")) await disconnect("Device authorization failed. Connect again.");
        }
      } finally {if(!closed) timer=setTimeout(()=>void poll(api),4000);}
    }
    void poll(client);
    return ()=>{closed=true;clearTimeout(timer);};
  },[client,grant,disconnect,bridge,pollVersion]);
  if(client&&feed&&Mobile)return <Mobile client={client} feed={feed} error={error} disconnect={disconnect}/>;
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
        const api=await connect(enrollment.origin,enrollment.token,enrollment.key);
        const data=await api.list();
        if(sources && data.kind!=="desktop") throw Error("Use a desktop token.");
        if(Mobile && data.kind!=="mobile") throw Error("Use a mobile token.");
        if(vault && remember) {
          await vault("save",JSON.stringify(enrollment));
          credentials.current=enrollment;
        }
        setFeed(data);setClient(api);setError("");
      }catch(e){setError(String(e));}finally{setBusy(false);}
    }}>
      {sources && <label>Trusted server origin<input className={field} name="origin" type="url" required placeholder="https://sync.example.com"/></label>}
      <label>Device token<input className={field} autoComplete="off" type="password" name="token" required/></label>
      <label>Shared encryption key<input className={field} autoComplete="off" type="password" name="key" required/></label>
      {vault && <label><input type="checkbox" disabled={busy} checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember this desktop and its sharing permission in Windows Credential Manager</label>}
      <button className={button} disabled={busy}>{remember?"Connect and remember":"Connect for this session"}</button>
    </form> : <>
      {feed?.commands.filter(c=>c.device===feed.me && c.status==="uncertain").map(c=>
        <div key={c.id}>Check local history for {feed.threads.find(t=>t.thread===c.thread && t.device===c.device)?.title} before continuing.
          <button className={button} onClick={()=>void client.resolve(c).catch(e=>setError(String(e)))}>Resume queue without replay</button>
        </div>)}
      {saveError && <p role="alert">{saveError}</p>}
      {sources && feed && Sharing && <Sharing key={grant?.thread ?? "off"} grant={grant} busy={busy} sources={sources} device={feed.me} save={updateGrant} />}
      <button className={button} disabled={busy} onClick={()=>void disconnect()}>{remember?"Disconnect and forget":"Disconnect"}</button>
    </>}
    {!loading && !client && setupHelp}
  </section>;
  return render ? render(view) : view;
}
