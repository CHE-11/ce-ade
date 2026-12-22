"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {connect,type Client,type Feed,type Transcript} from "../lib/hosted";

import type {Access,Bridge} from "../lib/catalog";
export type Source = {identity:string;chat:Transcript;send?:(text:string)=>boolean};
export type MobileProps={client:Client;feed:Feed;error:string;disconnect:()=>Promise<void>};
type Sources=Record<string,()=>Source|undefined>;

type Grant={label:string;identity:string;thread:string;remote:boolean;access?:Access};
type Enrollment={origin:string;token:string;key:string;grant?:Grant};
type Vault=(action:"read"|"save"|"forget",value?:string)=>Promise<string|null>;

export function Hosted({sources,vault,render,bridge,mobile:Mobile}:{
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
  const [selected,select]=useState("");
  const [grant,share]=useState<Grant>();
  const [remote,setRemote]=useState(false);
  const [draft,setDraft]=useState("");
  const [busy,setBusy]=useState(false);
  const [access,setAccess]=useState<Access>({create:false,send:false,decide:false});
  const generation=useRef(0);
  const [retry,setRetry]=useState<()=>Promise<unknown>>();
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
    setAccess({create:false,send:false,decide:false});
    setClient(undefined);setFeed(undefined);share(undefined);setRetry(undefined);
    setDraft("");select("");setRemote(false);setRemember(false);setError(message);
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
    if(!next) {share(undefined);setAccess({create:false,send:false,decide:false});}
    try {
      if(remember && vault && credentials.current)
        await vault("save",JSON.stringify({...credentials.current,grant:next}));
      share(next);
      setRemote(false);
    } catch {
      if(!next) await disconnect("Could not save the change. Disconnected.");
      else setError("Could not save sharing permission.");
    } finally {setBusy(false);}
  }
  const readers=useRef(sources);
  useEffect(()=>{readers.current=sources;},[sources]);
  useEffect(()=>{
    if(!client) return;
    let closed=false,timer:ReturnType<typeof setTimeout>;
    const sync=bridge?.();
    const ticket=generation.current;
    const active=()=>!closed&&ticket===generation.current;
    async function poll(api:Client) {
      try {
        const data=await api.list();
        if(closed) return;
        setFeed(data);
        if(grant?.access && sync && data.kind==="desktop"){
          const address={device:data.me,thread:grant.thread};
          const saved=data.threads.find(t=>t.device===data.me&&t.thread===grant.thread);
          if(active())await api.receive(address,()=>false,async(command,id)=>
            active() && await sync(grant.access!,active,command,id)===true);
          const catalog=await sync(grant.access,active);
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
          if(!saved || saved.title!==local.chat.title || JSON.stringify(saved.messages)!==JSON.stringify(local.chat.messages))
            await api.publish(address,local.chat,saved?.revision ?? "0");
          if(active() && grant.remote && local.send && read()?.identity===grant.identity) await api.receive(address,text=>{
            const latest=read();
            return active() && latest?.identity===grant.identity && !!latest.send?.(text);
          });
        }
        if(!closed) setError("");
      } catch(e) {
        if(!closed) {
          setError(String(e));
          if(String(e).includes("authorization failed")) await disconnect("Device authorization failed. Connect again.");
        }
      } finally {if(!closed) timer=setTimeout(()=>void poll(api),4000);}
    }
    void poll(client);
    return ()=>{closed=true;clearTimeout(timer);};
  },[client,grant,disconnect,bridge]);
  if(client&&feed&&Mobile)return <Mobile client={client} feed={feed} error={error} disconnect={disconnect}/>;
  const row=feed?.threads.find(t=>JSON.stringify([t.device,t.thread])===selected);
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
        setRetry(undefined);setFeed(data);setClient(api);setError("");
      }catch(e){setError(String(e));}finally{setBusy(false);}
    }}>
      {sources && <label>Trusted server origin<input className={field} name="origin" type="url" required placeholder="https://sync.example.com"/></label>}
      <label>Device token<input className={field} autoComplete="off" type="password" name="token" required/></label>
      <label>Shared encryption key<input className={field} autoComplete="off" type="password" name="key" required/></label>
      {vault && <label><input type="checkbox" disabled={busy} checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember this desktop and its sharing permission in Windows Credential Manager</label>}
      <button className={button} disabled={busy}>{remember?"Connect and remember":"Connect for this session"}</button>
    </form> : <>
      <button className={button} disabled={busy} onClick={()=>void disconnect()}>{remember?"Disconnect and forget":"Disconnect"}</button>
      {feed?.commands.filter(c=>c.device===feed.me && c.status==="uncertain").map(c=>
        <div key={c.id}>Check local history for {feed.threads.find(t=>t.thread===c.thread && t.device===c.device)?.title} before continuing.
          <button className={button} onClick={()=>void client.resolve(c).catch(e=>setError(String(e)))}>Resume queue without replay</button>
        </div>)}
      {sources && feed && !grant && bridge && <fieldset disabled={busy} className="grid gap-2">
        <legend className="font-medium">All projects and Chat Mode</legend>
        <p>All enrolled devices can read project names, chats, questions and plans. Shared copies remain on the server after you stop sharing.</p>
        {(["create","send","decide"] as const).map(k=><label key={k} className="flex items-center gap-2">
          <input type="checkbox" checked={access[k]} onChange={e=>setAccess({...access,[k]:e.target.checked})}/>
          {{create:"Create chats (requires sending)",send:"Send prompts",decide:"Answer questions and approve actions"}[k]}
        </label>)}
        <button className={button} disabled={access.create&&!access.send} onClick={()=>void updateGrant({label:"all projects",identity:"catalog",thread:crypto.randomUUID(),remote:false,access})}>Share all projects</button>
        <strong>Single chat</strong>
      </fieldset>}
      {grant?.access && <p>Allowed actions · {Object.keys(grant.access).filter(k=>grant.access?.[k as keyof Access]).join(", ")||"Read only"}. Stop sharing to change permissions.</p>}
      {sources && feed && (grant ? <button className={button} disabled={busy} onClick={()=>void updateGrant()}>Stop sharing {grant.label}{grant.remote?" and receiving prompts":""}</button> : <>
        <p>Share the current chat’s entire text history in the background while that chat is active. Uploaded copies remain on the server.</p>
        <label><input type="checkbox" checked={remote} onChange={e=>setRemote(e.target.checked)}/> Allow queued prompts to run in this chat</label>
        {Object.entries(sources).map(([label,read])=><button className={button} key={label} disabled={busy} onClick={async()=>{
          const source=read();
          if(!source) return setError("Open a saved conversation first.");
          const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([feed.me,label,source.identity])));
          const key="hosted.thread."+Array.from(new Uint8Array(digest)).join(".");
          const thread=localStorage.getItem(key) ?? crypto.randomUUID();
          localStorage.setItem(key,thread);
          await updateGrant({label,identity:source.identity,thread,remote});
        }}>Share {label}</button>)}
      </>)}
      <label>Conversation and target desktop<select className={field} value={selected} disabled={busy || !!retry || !!draft} onChange={e=>select(e.target.value)}>
        <option value="">Select a chat</option>
        {feed?.threads.filter(t=>!t.catalog).map(t=><option key={JSON.stringify([t.device,t.thread])} value={JSON.stringify([t.device,t.thread])}>{t.device} · {t.surface} · {t.title}</option>)}
      </select></label>
      {row && <>
        {row.messages.map((m,i)=><div key={i}><strong>{m.role}</strong><p style={{whiteSpace:"pre-wrap"}}>{m.text}</p></div>)}
        {feed?.commands.filter(c=>c.thread===row.thread && c.device===row.device).slice(0,3).map(c=><small key={c.id}>Prompt · {c.status}</small>)}
        <textarea className={field} aria-label="Prompt" maxLength={32000} value={draft} disabled={busy || !!retry} onChange={e=>setDraft(e.target.value)}/>
        <button className={button} disabled={busy || !draft.trim()} onClick={async()=>{
          setBusy(true);
          try {
            const send = retry ?? await client.prepare(row,draft);
            setRetry(()=>send);
            await send();setRetry(undefined);setDraft("");
          }catch(e){setError(String(e));}finally{setBusy(false);}
        }}>{retry?"Retry":"Queue prompt on "+row.device}</button>
      </>}
    </>}
  </section>;
  return render ? render(view) : view;
}
