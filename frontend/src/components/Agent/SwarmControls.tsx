import { useEffect, useState } from "react";
import { discoverRepos, repoStatuses, swarmWorktreeTasks } from "../../lib/git-client";
import type { TreeNode, SwarmWorktreeTasks } from "../../../../types/git";
import { SwarmEstimate } from "./SwarmEstimate";
import { allowsSwarmDrafts } from "../../lib/agent-security";
import { useSettings } from "../../lib/stores/settings";
import type { SwarmOptions, AdvertisedModel } from "../../../../types/git";
import { configure, preferences, usePreferences } from "../../lib/stores/swarm";

const field = "rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-200 max-w-40";
function repositories(node:TreeNode):string[] {
  return [...(node.kind==="repo"?[node.path]:[]), ...node.children.flatMap(repositories)];
}

function WorktreeFields({id,project,value,change}:{id:string;project:string;value:NonNullable<SwarmOptions["worktree"]>;change:(patch:Partial<SwarmOptions>)=>void}) {
  const [paths,setPaths]=useState<string[]>([]);
  const [status,setStatus]=useState("");
  const [tasks,setTasks]=useState<SwarmWorktreeTasks>();
  useEffect(()=>{
    let live=true;
    void discoverRepos(project).then(tree=>{
      if(live) setPaths(repositories(tree));
    }).catch(e=>{if(live)setStatus(String(e));});
    return ()=>{live=false;};
  },[project]);
  const relative=(path:string)=>path.slice(project.length).replaceAll("\\","/").replace(/^\/+/, "");
  const selected=paths.find(path=>relative(path)===value.repo);
  useEffect(()=>{
    let live=true;
    setTasks(undefined);
    setStatus(selected?"Checking repository…":"Choose a Git repository");
    if(selected) void Promise.all([repoStatuses([selected]),swarmWorktreeTasks(project,value.repo)]).then(([[repo],available])=>{
      if(!live)return;
      setTasks(available);
      setStatus(repo.detached?"Check out a branch":repo.branch+(repo.dirty?" · Commit or set aside local changes first":""));
    }).catch(e=>{if(live)setStatus(String(e));});
    return ()=>{live=false;};
  },[project,selected,value.repo]);
  return <>
    <label>Repository <select id={id+"-repo"} className={field} value={value.repo} onChange={e=>change({worktree:{...value,repo:e.target.value,check:"",install:undefined}})}>
      {!selected && <option disabled value={value.repo}>Choose repository</option>}
      {paths.map(path=><option key={path} value={relative(path)}>{relative(path)||"Project root"}</option>)}
    </select></label>
    <span className="break-all">{status}</span>
    <label>Dependency setup <select id={id+"-install"} className={field} disabled={!tasks}
      value={value.install??""} onChange={e=>change({worktree:{...value,install:e.target.value||undefined}})}>
      <option value="">Skip installation</option>
      {value.install && !tasks?.install.includes(value.install) && <option disabled value={value.install}>Unavailable · {value.install}</option>}
      {tasks?.install.map(name=><option key={name}>{name}</option>)}
    </select></label>
    <label>Required check <select id={id+"-check"} className={field} disabled={!tasks?.check.length}
      value={value.check} onChange={e=>change({worktree:{...value,check:e.target.value}})}>
      <option disabled value="">Choose a check</option>
      {value.check && !tasks?.check.includes(value.check) && <option disabled value={value.check}>Unavailable · {value.check}</option>}
      {tasks?.check.map(name=><option key={name}>{name}</option>)}
    </select></label>
    {tasks && !tasks.check.length && <p role="status">Save a standalone test or check that runs from this repository’s root.</p>}
  </>;
}
export function SwarmControls({ id, project, agent, scope, active, multiProject, models }: { id:string; project:string|null; scope:string; agent:string; active:boolean; multiProject:boolean; models:AdvertisedModel[] | null }) {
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
      {allowed && config.coding && <>
        <label>Workspace <select id={id+"-workspace"} className={field} value={config.worktree?"git":"draft"}
          onChange={e=>change({worktree:e.target.value==="git"?{repo:"",check:"",autoMerge:true}:undefined})}>
          <option value="draft">File drafts</option><option value="git">Git worktrees</option>
        </select></label>
        {config.worktree && <>
          {project && <WorktreeFields key={scope} id={id} project={project} value={config.worktree} change={change}/>}
          <label>Workflow <select className={field} value={config.worktree.strategy??"Feature"}
            onChange={e=>change({worktree:{...config.worktree!,strategy:e.target.value}})}>
            {["Feature","Refactor","Bug investigation","Performance","Migration","Quality","Alternatives"].map(s=><option key={s}>{s}</option>)}
          </select></label>
          <label><input type="checkbox" checked={config.worktree.autoMerge}
            onChange={e=>change({worktree:{...config.worktree!,autoMerge:e.target.checked}})}/> Automatically fast-forward after checks</label>
        </>}
      </>}
      <p id={id+"-hint"} className="w-full">
        {multiProject
          ? "Specialists can read across member projects. The lead handles edits. Open a single project for parallel coding."
          : allowed && config.coding
          ? config.worktree
          ? "Each worker can edit up to 16 assigned source files. Setup and checks run with local privileges in every worker and integration worktree. Select only trusted tasks. Worktrees are retained."
          : "Each worker drafts up to three files in memory. Reviewed drafts apply automatically. The lead verifies changes and handles unresolved work. Eligible chats save draft edits locally for restart recovery."
          : allowed ? "Specialists research. The lead edits and verifies." : "Parallel coding requires project edit access with no additional approval rules."}
        {" "}Thinking depends on provider support. Token targets stop work on provider usage updates and can be exceeded.
      </p>
    </div>
  </details>;
}
