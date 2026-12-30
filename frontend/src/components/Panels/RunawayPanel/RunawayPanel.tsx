import { Orbit } from "lucide-react";
import { useEffect, useState } from "react";
import { connectRunaway, useRunaway } from "../../../lib/stores/runaway";
import { useSettings } from "../../../lib/stores/settings";
import { invalidSetup } from "../../../lib/runaway-config";
import { RunawayProviders, useProviderError } from "./RunawayProviders";
import { RunawayGoals } from "./RunawayGoals";
import { RunawayActivity } from "./RunawayActivity";
import { RunawayPlan } from "./RunawayPlan";

export function RunawayPanel({visible,instance}:{visible:boolean;instance:string}) {
  const {config,run,command,busy,ready,error,edit,additions}=useRunaway();
  const [tab,select]=useState("Setup");
  useEffect(()=>{if(visible)connectRunaway();},[visible]);
  useEffect(()=>{if(run?.id)select("Activity");},[run?.id]);
  const locked=!!run&&!["Stopped","Exhausted"].includes(run.phase);
  const id="runaway-"+instance;
  const unavailable = useProviderError(config.providers);
  const why=invalidSetup(config) || unavailable;
  const readOnly=useSettings(s=>s.agents.permissionMode==="read-project-strict");
  return <section id={id} className="flex min-h-0 min-w-0 flex-1 flex-col text-xs text-zinc-200 [&_button]:rounded [&_button]:px-1.5 [&_button]:py-1 [&_button:enabled:hover]:bg-zinc-800 [&_button:disabled]:opacity-50 [&_button[aria-pressed=true]]:bg-zinc-800 [&_select]:max-w-full [&_select]:rounded [&_select]:bg-zinc-800 [&_select]:p-1 [&_textarea]:w-full [&_textarea]:rounded [&_textarea]:bg-zinc-800 [&_textarea]:p-2 [&_input:not([type])]:w-full [&_input]:bg-zinc-800 [&_input]:p-1 [&_:focus-visible]:outline-1 [&_:focus-visible]:outline-sky-500">
    <header className="flex flex-wrap items-center gap-1 border-b border-zinc-800 px-3 py-2">
      <Orbit size={15}/><h2 className="mr-auto font-medium">Runaway Mode</h2>
      {locked && run ? <>
        {run.since ? <button disabled={busy} onClick={()=>command("pause")}>Pause</button>:<button disabled={busy} onClick={()=>command("resume")}>Resume</button>}
        <button disabled={busy} onClick={()=>command("stop")}>Stop</button>
      </>:<button title={why || "Start autonomous work in selected folders"} id={id+"-start"} className="bg-sky-700 text-white" disabled={!ready||busy||!!why} onClick={()=>command("start")}>{busy?"Checking…":"Start"}</button>}
    </header>
    {run && <div className="px-3 pt-2 break-words" role="status">{run.phase} · {run.note}</div>}
    {error && <div role="alert" className="px-3 py-1 break-words text-amber-400">{error} <button onClick={()=>command("snapshot")}>Refresh</button></div>}
    <nav className="flex flex-wrap gap-1 px-2 py-1">{["Setup","Activity","Plan"].map(name=><button key={name} aria-pressed={tab===name} disabled={!run&&name!=="Setup"} onClick={()=>select(name)}>{name}{name==="Activity"&&!!run?.requests.length?" ("+run.requests.length+")":""}</button>)}</nav>
    <div hidden={tab!=="Setup"} className="min-h-0 flex-1 space-y-4 overflow-auto px-3 pb-4">
      {locked && run ? <>
        {run.config.goals.map(g=><p key={g.id} className="break-words">{g.text} · {g.targets.map(t=>t.path).join(", ")}</p>)}
        <RunawayGoals goals={additions} change={goals=>useRunaway.setState({additions:goals})}/>
        <button disabled={busy||!!invalidSetup({...run.config,goals:additions})} onClick={()=>command("add")}>Submit goals</button>
      </>:<>
        {visible&&tab==="Setup"&&<RunawayProviders id={id} rows={config.providers} change={providers=>edit({...config,providers})}/>}
        {readOnly && <p className="text-amber-400">Read only · Agents can inspect folders and report findings. To allow edits, change permissions in AI Agent settings.</p>}
        <RunawayGoals goals={config.goals} change={goals=>edit({...config,goals})}/>
        <p className="text-zinc-400">{why || "After these goals, agents will find and perform further work anywhere in the selected folders until quota runs out. Existing permissions apply."}</p>
      </>}
    </div>
    {run && <><div hidden={tab!=="Activity"} className="min-h-0 flex-1 overflow-auto px-3 pb-4"><RunawayActivity run={run}/></div>
      <div hidden={tab!=="Plan"} className="min-h-0 flex-1 overflow-auto px-3 pb-4"><RunawayPlan run={run}/></div></>}
  </section>;
}

