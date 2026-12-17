import { useEffect } from "react";
import { SwarmEstimate } from "./SwarmEstimate";
import { allowsSwarmDrafts } from "../../lib/agent-security";
import { useSettings } from "../../lib/stores/settings";
import type { SwarmOptions, AdvertisedModel } from "../../../../types/git";
import { configure, preferences, usePreferences } from "../../lib/stores/swarm";

const field = "rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-200 max-w-40";
export function SwarmControls({ id, agent, scope, active, multiProject, models }: { id:string; scope:string; agent:string; active:boolean; multiProject:boolean; models:AdvertisedModel[] | null }) {
  const config = usePreferences(s=>s[scope]) ?? preferences(scope);
  const available = models?.map(m=>m.id) ?? [];
  const change=(patch:Partial<SwarmOptions>)=>configure(scope,patch);
  const ids=JSON.stringify(available);
  useEffect(()=>{
    if(JSON.stringify(config.models)!==ids) configure(scope,{ models:JSON.parse(ids) });
  },[ids,scope,config.models]);
  const allowed = useSettings(s => allowsSwarmDrafts(s.agents)) && !multiProject;
  if(!active) return null;
  return <details id={id} className="mx-2 mb-1 rounded-md border border-violet-400/20 bg-violet-500/5 text-[11px] text-zinc-400">
    <summary id={id+"-summary"} className="cursor-pointer px-2 py-1 text-violet-200">
      {config.preset} · up to {config.limit} workers · {available.includes(config.pin)?config.pin:available.length>1?"Auto models":"Lead model"} · {config.effort||"Adaptive thinking"}{allowed && config.coding ? " · Parallel coding" : ""}
      <SwarmEstimate id={id+"-estimate"} provider={agent} budget={config.budget}
        counts={{planner:1, worker:config.limit, review:allowed && config.coding ? config.limit : 0}} />
    </summary>
    <div id={id+"-fields"} className="flex flex-wrap items-center gap-2 border-t border-violet-400/15 p-2">
      <label id={id+"-policy"}>Strategy <select id={id+"-preset"} className={field} value={config.preset} onChange={e=>{
        const preset=e.target.value as SwarmOptions["preset"];
        change({preset,limit:({Economy:2,Balanced:4,Performance:6,Custom:config.limit})[preset]});
      }}>{["Economy","Balanced","Performance","Custom"].map(p=><option id={id+p} key={p}>{p}</option>)}</select></label>
      <label id={id+"-max"}>Parallel <input id={id+"-limit"} className={field+" w-12"} type="number" min={1} max={6} value={config.limit} onChange={e=>change({preset:"Custom",limit:Math.max(1,Math.min(6,Math.floor(+e.target.value)))})}/></label>
      <label id={id+"-model-label"}>Workers <select id={id+"-model"} className={field} value={available.includes(config.pin)?config.pin:""} onChange={e=>change({pin:e.target.value})}>
        <option id={id+"-auto"} value="">Auto · {agent}</option>
        {available.map((m,i)=><option id={id+"-m"+i} key={m}>{m}</option>)}
      </select></label>
      <label id={id+"-thinking-label"}>Thinking <select id={id+"-thinking"} className={field} value={config.effort} onChange={e=>change({effort:e.target.value})}>
        {["","minimal","low","medium","high","xhigh","max"].map(m=><option id={id+"-e"+m} key={m} value={m}>{m||"Adaptive"}</option>)}
      </select></label>
      <label id={id+"-budget-label"}>Team token target <input id={id+"-budget"} className={field+" w-24"} type="number" min="0" placeholder="Unlimited" value={config.budget||""} onChange={e=>change({budget:Math.max(0,Math.floor(+e.target.value))})}/></label>
      <label id={id+"-worker-budget-label"}>Per worker attempt <input id={id+"-worker-budget"} className={field+" w-24"} type="number" min="0" placeholder="Unlimited" value={config.workerBudget||""}
        onChange={e=>change({workerBudget:Math.max(0,Math.floor(+e.target.value))})}/></label>
      <label id={id+"-review-label"}><input id={id+"-review"} type="checkbox" checked={config.review} onChange={e=>change({review:e.target.checked})}/> Review before dispatch</label>
      <label id={id+"-coding-label"} className="flex items-center gap-1 text-zinc-200">
        <input id={id+"-coding"} type="checkbox" disabled={!allowed} checked={allowed && !!config.coding}
          onChange={e=>change({coding:e.target.checked})}/>
        Parallel coding
      </label>
      <p id={id+"-hint"} className="w-full">
        {multiProject
          ? "Specialists can read across member projects. The lead handles edits. Open a single project for parallel coding."
          : allowed && config.coding
          ? "Each worker drafts up to three files in memory. Reviewed drafts apply automatically. The lead verifies changes and handles unresolved work. Eligible chats save draft edits locally for restart recovery."
          : allowed ? "Specialists research. The lead edits and verifies." : "Parallel coding requires project edit access with no additional approval rules."}
        {" "}Thinking depends on provider support. Token targets stop work on provider usage updates and can be exceeded.
      </p>
    </div>
  </details>;
}
