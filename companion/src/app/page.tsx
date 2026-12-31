"use client";
import Image from "next/image";
import {Activity,useEffect,useEffectEvent,useRef,useState} from "react";
import { useConfirm } from "../components/ConfirmDialog";
import { PairScanner } from "../components/PairScanner";
import { DaemonPanel } from "../components/DaemonPanel";
import { hostToken } from "../lib/host-invite";
import { workspaceHosts } from "../lib/workspace-hosts";
import { invitation } from "../lib/invitation";
import {Hosted} from "../components/Hosted";
import {CompanionShell} from "../components/CompanionShell";
import { useInstalledMobileApp } from "../hooks/useInstalledMobileApp";
import {identity,relayClient,type Computer} from "../lib/relay";
import {linkPush, unlinkPush, setPush, showChatNotification, takeNotificationTarget, updateAppBadge} from "../lib/push";
import {showTestNotification} from "../lib/notifications";
import { watchBuild } from "../lib/updates";
import type {Feed,MobileClient} from "../lib/hosted";

const storage="relay.computers.v3",last="relay.last.v3";
function computers():Computer[]{
  try{return JSON.parse(localStorage.getItem(storage)??"[]");}catch{return [];}
}
function session(options:{computer?:Computer;code:string;name:string},update:(feed:Feed)=>void,status:(s:string)=>void,remember:(pc:Computer)=>void){
  let feed:Feed={kind:"mobile",online:false,me:options.computer?.owner ?? "",threads:[],commands:[],peers:[]};
  let device=options.computer?.name || "Desktop";
  let stop:(()=>void)|undefined,closed=false;
  const pending=new Map<string,{thread:string;timer:ReturnType<typeof setTimeout>}>();
  function finish(id:string,result:Feed["commands"][number]["status"]){
    const item=pending.get(id);
    if(!item)return;
    clearTimeout(item.timer);pending.delete(id);
    feed.commands=[{id,status:result,device,thread:item.thread},...feed.commands.slice(0,127)];
    update({...feed});
  }
  let relay:ReturnType<typeof relayClient>|undefined;
  void identity("phone").then(self=>{
    if(closed)return;
    const transport=relay=relayClient({...options,origin:location.origin,self,
      notify:showTestNotification, notifyChat:showChatNotification, onPushKey:linkPush,
      remember(pc){
        if(closed)return;
        device=pc.name || "Desktop";
        remember(pc);
      },
      update(){
        if(closed)return;
        const s=transport.state;
        status(s.match?"Match "+s.match+" and approve this phone in Connect.":s.status);
        if(!s.ready){
          if(feed.me)unlinkPush(feed.me);
          feed={...feed,online:false,threads:[],peers:[]};
          for(const id of pending.keys())finish(id,"uncertain");
          update({...feed});
        }
      }});
    transport.listen(text=>{
      if(closed)return;
      const f=JSON.parse(text);
      if(f.type==="ready")feed={...feed,online:true,me:f.device,peers:[{device,session:f.device}]};
      if(f.type==="snapshot")feed.threads=f.chat?[{...f.chat,thread:f.thread,device}]:[];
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
      if(closed||!relay||!feed.online||!feed.threads.some(x=>x.thread===thread))throw Error("Desktop offline.");
      sent=true;
      pending.set(id,{thread,timer:setTimeout(()=>finish(id,"uncertain"),20000)});
      try{await relay.submit({id,thread,value});}
      catch{finish(id,"uncertain");}
    },{id});
  }};
  return {client,feed,stop(){closed=true;if(feed.me)unlinkPush(feed.me);stop?.();for(const item of pending.values())clearTimeout(item.timer);pending.clear();}};
}

export default function Page(){
  const { active: mobile, installed } = useInstalledMobileApp();
  const [legacy,showLegacy]=useState(false);
  const [workspace,showWorkspace]=useState(false);
  const [hostInvite, setHostInvite] = useState("");
  const [hostNotice, setHostNotice] = useState<{ owner: string; chat: string }>();
  const [saved,setSaved]=useState<Computer[]>([]);
  const confirm=useConfirm();
  function requestForget(id:string){
    const desktop=saved.find(pc=>pc.owner===id);
    void confirm({
      title:"Forget "+(desktop?.name || "Desktop")+"?",
      description:"This removes the desktop from this device. You’ll need to pair again to reconnect. Desktop history stays intact.",
      confirmLabel:"Forget desktop",
      danger:true,
    }).then(ok=>{if(ok)forget(id);});
  }
  const [code,setCode]=useState("");
  const [name,setName]=useState("My phone");
  const [current,select]=useState("");
  const [returnTo,setReturnTo]=useState("");
  const [openChat,setOpenChat]=useState<{owner:string;chat:string}>();
  const [links,setLinks]=useState<Record<string,{feed:Feed;client:MobileClient;message:string}>>({});
  const sessions=useRef(new Map<string,ReturnType<typeof session>>());
  // Drafts can live in inactive desktops and chats with no mounted input.
  const edited = useRef(false);
  const deferUpdateUntil = useRef(0);
  const approveUpdate = useEffectEvent(async () => {
    if (code || current === "pair" || Date.now() < deferUpdateUntil.current ||
        document.querySelector("dialog:modal, video") ||
        document.activeElement?.matches("input, textarea, select")) return false;
    if (!legacy && !edited.current) return true;
    const ok = await confirm({
      title: "Update Companion?",
      description: "Reloading clears unsent drafts on this device.",
      confirmLabel: "Reload",
      cancelLabel: "Later",
      danger: true,
    });
    if (!ok) deferUpdateUntil.current = Date.now() + 30 * 60_000;
    return ok;
  });
  useEffect(() => {
    const build = document.documentElement.dataset.build;
    if (build) return watchBuild(build, () => approveUpdate());
  }, []);
  function remove(id:string){
    if (id === current && id !== "pair") void updateAppBadge(0);
    sessions.current.get(id)?.stop();
    sessions.current.delete(id);
    setLinks(old=>{const next={...old};delete next[id];return next;});
  }
  function forget(id:string){
    if(!id){
      if (!current || current === "pair") void updateAppBadge(0);
      for(const pc of computers()){
        void setPush(pc.owner,false).catch(()=>{});
        remove(pc.owner);
      }
      localStorage.setItem(storage,"[]");
      localStorage.removeItem(last);
      setSaved([]);
      select("");
      setReturnTo("");
      return;
    }
    void setPush(id,false).catch(()=>{});
    const next=computers().filter(pc=>pc.owner!==id);
    localStorage.setItem(storage,JSON.stringify(next));
    if(localStorage.getItem(last)===id)localStorage.removeItem(last);
    remove(id);
    setSaved(next);
    if(current===id)select("");
    if(returnTo===id)setReturnTo("");
  }
  function connect(options:Parameters<typeof session>[0]){
    let id=options.computer?.owner ?? "pair";
    select(id);
    if(options.computer)localStorage.setItem(last,id);
    if(sessions.current.has(id))return;
    const connection=session(options,feed=>{
      const key=id;
      setLinks(old=>({...old,[key]:{...old[key],feed}}));
    },message=>{
      const key=id;
      setLinks(old=>({...old,[key]:{...old[key],message}}));
    },pc=>{
      const previous=computers();
      const list=previous.some(x=>x.owner===pc.owner)
        ? previous.map(x=>x.owner===pc.owner?pc:x) : [pc,...previous];
      localStorage.setItem(storage,JSON.stringify(list));
      setSaved(list);
      // Only a new pairing may change selection. Background reconnects never do.
      if(id!=="pair")return;
      remove(pc.owner);
      sessions.current.delete(id);
      id=pc.owner;
      sessions.current.set(id,connection);
      setLinks(old=>{
        const next={...old,[pc.owner]:old.pair};
        delete next.pair;
        return next;
      });
      localStorage.setItem(last,id);
      select(id);
      setReturnTo("");
      setCode("");
    });
    sessions.current.set(id,connection);
    const key=id;
    setLinks(old=>({...old,[key]:{client:connection.client,feed:connection.feed,message:"Connecting…"}}));
  }
  const resume=useEffectEvent((computer:Computer)=>connect({computer,name:"My phone",code:""}));
  useEffect(()=>{
    let active = true;
    let notices = 0;
    function openNotice(owner: string, chat: unknown) {
      notices++;
      deferUpdateUntil.current = Math.max(deferUpdateUntil.current, Date.now() + 60_000);
      if (typeof chat === "string" && chat.startsWith("chat-") && chat.length <= 128
        && workspaceHosts(true).load(localStorage).hosts.some(host => host.computer.owner === owner)) {
        select("");
        setHostInvite("");
        setHostNotice({ owner, chat });
        showWorkspace(true);
        return;
      }
      const pc = computers().find(x => x.owner === owner);
      if (!pc) {
        setOpenChat(undefined);
        select("");
        return;
      }
      setOpenChat({owner, chat: typeof chat === "string" && chat.length <= 128 ? chat : ""});
      resume(pc);
    }
    queueMicrotask(async () => {
      if (!active) return;
      if (location.hash.startsWith("#host=")) {
        const hash = location.hash;
        history.replaceState(null, "", "/");
        try { setHostInvite(hostToken(location.origin, hash)); }
        catch { setHostInvite("invalid"); }
        setSaved(computers());
        showWorkspace(true);
        return;
      }
      const invite = invitation(location.href, location.origin);
      if (invite) {
        history.replaceState(null, "", "/");
        setCode(invite);
      }
      const list = computers();
      setSaved(list);
      const params = new URLSearchParams(location.search);
      const target = params.get("desktop");
      if (target) history.replaceState(history.state, "", "/");
      const pending = await takeNotificationTarget();
      if (!active || notices || invite) return;
      if (target) return openNotice(target, params.get("chat"));
      if (pending) return openNotice(pending.owner, pending.chat);
      const pc = list.find(x => x.owner === localStorage.getItem(last));
      if (pc) resume(pc);
      else if (!list.length && location.hash) showLegacy(true);
    });
    const onNotice = (event: MessageEvent) => {
      const data = event.data;
      if (data?.kind !== "open-chat" || typeof data.owner !== "string") return;
      void takeNotificationTarget();
      openNotice(data.owner, data.chat);
    };
    // A suspended app can resume without reloading or receiving the worker message.
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      const before = notices;
      const pending = await takeNotificationTarget();
      if (active && pending && before === notices) openNotice(pending.owner, pending.chat);
    };
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.addEventListener("message", onNotice);
    const pool=sessions.current;
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("message", onNotice);
      for(const connection of pool.values())connection.stop();
      pool.clear();
    };
  },[]);
  async function leave(){
    remove(current);
    if(current&&current!=="pair")localStorage.removeItem(last);
    select(returnTo);setReturnTo("");setCode("");
  }
  async function disconnect(id?:string){
    if(id===""){
      for(const key of [...sessions.current.keys()])if(key!=="pair")remove(key);
      localStorage.removeItem(last);
      select("");setReturnTo("");setCode("");
      return;
    }
    const target=typeof id==="string"&&id?id:current;
    const others=[...sessions.current.keys()].filter(key=>key!==target&&key!=="pair");
    remove(target);
    if(target&&target!=="pair"&&localStorage.getItem(last)===target)localStorage.removeItem(last);
    if(current===target||current==="pair"){
      select(others[0] ?? (returnTo && returnTo !== target ? returnTo : ""));
      setReturnTo("");setCode("");
    }
  }
  const link=links[current];
  const items=saved.map(pc=>({id:pc.owner,name:pc.name || "Desktop",
    status:links[pc.owner]?.feed.online?"Connected":links[pc.owner]?.message || "Connect"}));
  return <div className="companion" data-mobile={mobile} data-installed={installed}
    onClickCapture={() => { deferUpdateUntil.current = Math.max(deferUpdateUntil.current, Date.now() + 20_000); }}
    onInputCapture={() => { edited.current = true; }}>
    {Object.entries(links).map(([owner,connection])=>owner!=="pair" &&
      <Activity key={owner} mode={owner===current?"visible":"hidden"}>
        <CompanionShell client={connection.client} feed={connection.feed}
          error={connection.feed.online?"":connection.message} disconnect={disconnect}
          forget={forget} leave={leave}
          openChat={openChat?.owner===owner?openChat.chat:undefined}
          onOpenChat={()=>setOpenChat(latest=>latest===openChat?undefined:latest)}
          onAddDesktop={()=>{setReturnTo(owner);setCode("");select("");}}
          picker={{
            owner,current,items,
            choose:id=>connect({computer:saved.find(pc=>pc.owner===id)!,name,code:""}),
          }}/>
      </Activity>)}
    {workspace && !current ? <main id="companion-workspaces">
      <button id="back-to-computers" className="secondary" onClick={()=>{setHostInvite("");setHostNotice(undefined);showWorkspace(false);}}>My computers</button>
      <DaemonPanel name={name.trim() || "My phone"} initialToken={hostInvite} notice={hostNotice}/>
    </main> : legacy?<><button onClick={()=>showLegacy(false)}>My computers</button><Hosted mobile={CompanionShell}/></> :
      link && current!=="pair"?null :
      <section className="welcome computers">
        <header className="grid justify-items-center gap-2 text-center mb-0">
          <Image src="/icons/192.png" alt="" width={64} height={64} className="rounded-xl" unoptimized />
        </header>
        {returnTo && <h1>Add desktop</h1>}
        {link?<><p role="status">{link.message}</p><button onClick={()=>void disconnect()}>{returnTo?"Cancel":"Back to computers"}</button></>:<>
          {!returnTo && saved.map(pc=><div key={pc.owner}>
            <button onClick={()=>connect({computer:pc,name,code:""})}>{pc.name} · {links[pc.owner]?.feed.online?"Resume":"Relay · Connect"}</button>{" "}
            <button aria-haspopup="dialog" onClick={()=>requestForget(pc.owner)}>Forget</button>
          </div>)}
          <label>Phone name <input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
          <button id="open-workspaces" className="secondary" onClick={()=>showWorkspace(true)}>Open host workspaces</button>
          {code.length===36 ? (
            <div><p>QR invitation received</p><button className="scan" onClick={()=>setCode("")}>Clear</button></div>
          ):(
            <PairScanner accept={setCode}>
              <label className="grid-cols-1">Pairing code <input className="min-w-0 min-h-11" inputMode="numeric" maxLength={9} value={code} onChange={e=>setCode(e.target.value.trim())}/></label>
            </PairScanner>
            )}
            <button disabled={!name.trim()||!/^([0-9]{9}|[a-f0-9-]{36})$/.test(code)} onClick={()=>connect({name,code})}>Request approval</button>
            {returnTo && <button className="scan" onClick={()=>{select(returnTo);setReturnTo("");setCode("");}}>Cancel</button>}
          </>
        }
      </section>}
  </div>;
}
