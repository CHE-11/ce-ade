import { useEffect, useState } from "react";
import type { PluginServiceStatus } from "../../../../../types/git";
import { pluginService } from "../../../lib/git-client";
import { useCompression } from "../../../lib/stores/plugins";

const actionClass="rounded bg-zinc-800 px-2 py-1 text-sky-300 hover:bg-zinc-700 disabled:opacity-50";

export function PluginService({prefix,id,port}:{prefix:string;id:string;port:number}) {
  const [status,setStatus]=useState<PluginServiceStatus>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [key,setKey]=useState("");
  const [notice,setNotice]=useState("");
  const [confirm,setConfirm]=useState(false);
  const hindsight=id==="hindsightai/hindsight";
  const valid=Number.isInteger(port)&&port>=1024&&port<=65535;
  useEffect(()=>{
    if(!valid||busy)return;
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try {
        const info=await pluginService(id,port,"status");
        if(cancelled)return;
        setStatus(info);
        if(info.owned)timer=setTimeout(poll,info.reachable && info.message!=="Warming up compression"?10000:2000);
      }catch(e){if(!cancelled)setError(String(e));}
    }
    void poll();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[id,port,busy,valid]);
  async function act(action:Parameters<typeof pluginService>[2],secret?:string){
    setBusy(true);setError("");setNotice("");
    try{
      const result=await pluginService(id,port,action,secret);
      setStatus(result);
      if(action==="trash"){setConfirm(false);setNotice("Managed data cleared. External services and credentials were left in place.");}
      if(action==="credential"){
        setKey("");
        setNotice(secret?"Saved in the OS credential manager. Restart the worker to apply.":"Credential removed. Restart the worker to apply.");
      }
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const recipe=hindsight?"uvx · hindsight-api 1.3.2":id==="thedotmack/claude-mem"?"Bun · claude-mem 17.10.0":"uvx · headroom-ai 0.46.0";
  return <fieldset id={prefix+"plugin-service"} disabled={busy||!valid} className="min-w-0 space-y-2 rounded border border-zinc-800 p-2">
    <legend id={prefix+"plugin-service-title"}>Local service</legend>
    <p id={prefix+"plugin-service-deps"} className="text-zinc-400">Start downloads and runs {recipe} in ce-ade’s runtime folder. Services are shared across projects.</p>
    <p id={prefix+"plugin-service-status"} role="status">{valid?(status?status.message+" · 127.0.0.1:"+status.port:"Checking…"):"Choose a port from 1024 to 65535."}</p>
    <div id={prefix+"plugin-service-controls"} className="flex flex-wrap gap-1">
      {status?.owned ? <>
        <button id={prefix+"plugin-stop"} className={actionClass} onClick={()=>act("stop")}>Stop</button>
        <button id={prefix+"plugin-restart"} className={actionClass} onClick={()=>act("restart")}>Restart</button>
      </>:<button id={prefix+"plugin-start"} className={actionClass} disabled={!status||status.reachable} onClick={()=>act("start")}>Start</button>}
      <button id={prefix+"plugin-check"} className={actionClass} onClick={()=>act("status")}>Check port</button>
    </div>
    {hindsight&&<>
      <input id={prefix+"plugin-key"} type="password" autoComplete="off" placeholder="Hindsight LLM API key" aria-label="Hindsight LLM API key" value={key} onChange={e=>setKey(e.target.value)} className="w-full rounded bg-zinc-950 p-2"/>
      <button id={prefix+"plugin-key-save"} disabled={!key.trim()} className={actionClass} onClick={()=>act("credential",key.trim())}>Save key</button>
      <button id={prefix+"plugin-key-delete"} className={actionClass} onClick={()=>act("credential","")}>Forget key</button>
    </>}
    {notice&&<p id={prefix+"plugin-service-notice"}>{notice}</p>}
    {status&&!status.owned&&!status.reachable&&<details id={prefix+"plugin-storage"}>
      <summary id={prefix+"plugin-storage-title"}>Storage and retention</summary>
      <p id={prefix+"plugin-storage-info"}>Uninstall keeps service data. Moving this runtime to the trash removes its packages, cache and local memory for every project. Remote databases are managed separately.</p>
      <button id={prefix+"plugin-storage-trash"} className="text-red-300" onClick={()=>confirm?act("trash"):setConfirm(true)}>{confirm?"Confirm for all projects":"Move managed data to trash"}</button>
      {confirm&&<button id={prefix+"plugin-storage-cancel"} className={actionClass} onClick={()=>setConfirm(false)}>Cancel</button>}
    </details>}
    {error&&<p id={prefix+"plugin-service-error"} role="alert" className="break-all text-red-300">{error}</p>}
  </fieldset>;
}

export function HeadroomProxy({prefix,project,enabled,change}:{prefix:string;project:string;enabled:boolean;change:(enabled:boolean)=>void}) {
  const stats=useCompression(s=>s[project]);
  return <div id={prefix+"plugins-proxy"} className="space-y-2 rounded border border-zinc-800 p-2">
    <p id={prefix+"plugins-proxy-info"}>Compression sends large agent text attachments from this project to localhost port 8787. During warm-up or if compression fails, the agent receives the original text.</p>
    <label id={prefix+"plugins-proxy-label"} className="flex gap-2"><input id={prefix+"plugins-proxy-checkbox"} type="checkbox" checked={enabled} onChange={e=>change(e.target.checked)}/>Compress agent text attachments</label>
    {stats&&<p id={prefix+"plugins-proxy-stats"} className="text-zinc-400">{stats}</p>}
  </div>;
}
