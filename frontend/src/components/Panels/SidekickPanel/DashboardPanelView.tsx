import { Combobox } from "@/components/Combobox";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { SidekickView as View } from "../../../lib/sidekick-navigation";
import { useChatStatsFor, useChatStats } from "../../../lib/stores/chat-stats";
import { formatTokens, totalsOf } from "../../../lib/chat-stats";
import { RunningCount } from "./SidekickViewToolbar";
import { activityKey } from "../../../lib/agent-activity";
import { chatLabel } from "../../../lib/agent-summary";
import { useWorkspace } from "../../../lib/stores/workspace";
import { planDetails } from "../../../lib/agent-plan";
import { projectOwner, filePath, sameProject } from "../../../lib/paths";
import { latestTurnItem, savedPlans, sessionKey, useAgents, type SessionState } from "../../../lib/stores/agents";
import { useEditor } from "../../../lib/stores/editor";
import { useTasks, taskRunKey } from "../../../lib/stores/tasks";
import { useProjectDiagnostics } from "../../../lib/agent/diagnostics-store";
import { useRuns } from "../../../lib/stores/swarm";
import { SwarmRunCard } from "../../Agent/SwarmRunCard";
import { WorktreesPanelView } from "./WorktreesPanelView";
import { PlanPanelView, action } from "./PlanPanelView";
import { delegated, ownsRequest, uniqueActivity } from "./sidekick-model";
import { cn } from "../../../lib/cn";

type Props = { worktrees?:boolean; project:string; agent:string; name:string; id:string };
export function DashboardPanelView({worktrees,project,agent,name,id,view,go,all}:Props & {view:View;go:(v:View)=>void;all:boolean}) {
  const key = sessionKey(agent,name);
  const position = all ? project : key;
  const summary = view==="Overview" || view==="Agents" || view==="Plan" || view==="Activity";
  const keys = useAgents(useShallow(s=>summary && all ? Object.keys(s.states) : [key]));
  const cached = useAgents(s=>all && summary ? s.activePlanKeys : null);
  const listing = useAgents(s=>s.sessions);
  const chats = new Map<string,{agent:string;name:string}>();
  for(const k of keys) {
    const session=useAgents.getState().states[k];
    if(session) chats.set(k,{agent:session.agent,name:session.name});
  }
  if(!all) chats.set(key,{agent,name});
  for(const item of cached??[]) {
    const [p,a,n]=item.split("\0");
    if(p===projectOwner(project) && a && n) chats.set(sessionKey(a,n),{agent:a,name:n});
  }
  return <>
    <div id={id+"-body"} className="min-h-0 flex-1 overflow-auto border-t border-zinc-800 px-3 text-xs text-zinc-300">
      {(view==="Worktrees" || view==="Changes") && <WorktreesPanelView key={position} project={project} id={id+"-git"} changes={view==="Changes"} all={all} chat={key}/>}
      {view==="Activity" && <Timeline id={id+"-events"} project={project} keys={keys}/>}

      {summary && view!=="Activity" && [...chats].map(([k,c],i)=>{
        const listed=c.agent===agent ? listing.find(x=>x.name===c.name) : null;
        return <Chat worktrees={worktrees} key={k} id={id+"-chat-"+i} project={project} agent={c.agent} name={c.name} title={chatLabel(listed??c)} last={listed?.lastUsedAt} view={view} go={go} all={all}/>;
      })}
      {view==="Overview" && <>
        <div id={id+"-links"} className="grid gap-0.5 border-b border-zinc-800 py-2">
          <button id={id+"-commands"} className={link} onClick={()=>go("Commands")}>All commands <RunningCount id={id+"-count"}/></button>
          {!all && <Usage id={id+"-usage"} project={project} agent={agent} name={name} go={go}/>}
          <button id={id+"-activity"} className={link} onClick={()=>go("Activity")}>Recent activity</button>
        </div>
        <Status id={id+"-health"} project={project}/>
      </>}
      {all && view==="Plan" && ![...chats.values()].some(c=>savedPlans(project,c.agent,c.name).active || useAgents.getState().states[sessionKey(c.agent,c.name)]?.plan) && <p id={id+"-empty"} className="py-3">No saved plans in this project.</p>}
    </div>
  </>;
}

const link = "flex h-7 items-center justify-between rounded px-1 text-left hover:bg-zinc-800";
function Usage({id,project,agent,name,go}:Props & {go:(view:View)=>void}) {
  const chat = useChatStatsFor(agent,name);
  const root = useChatStats(s=>s.project);
  if (!chat || !root || !sameProject(project,root)) return null;
  const total = totalsOf(chat.turns).usage.total;
  return total == null ? null : <button id={id} className={link} onClick={()=>go("Chat Stats")}>
    Chat tokens <span id={id+"-total"} className="text-zinc-400 tabular-nums">{formatTokens(total)}</span>
  </button>;
}

function Chat({worktrees,project,agent,name,id,title,last,view,go,all}:Props&{title:string;last?:string|null;view:View;go:(v:View)=>void;all:boolean}) {
  const key=sessionKey(agent,name);
  const {running,plan,error,model,items,count,status,latest,attention,queued}=useAgents(useShallow(s=>{
    const c=s.states[key];
    const tool=latestTurnItem(c,"tool");
    const request=[...Object.values(s.pendingPermissions),...Object.values(s.pendingQuestions)].find(r=>
      (!r.project || sameProject(r.project,project)) && ownsRequest(r,agent,name,c?.running?.turnId));
    return {running:c?.running,plan:c?.plan??savedPlans(project,agent,name).active,error:c?.error,model:c?.model,
      attention:request && ("questions" in request ? request.title || "Answer a question" : "Review permission request"),queued:c?.queue.length,
      items:view==="Agents"?c?.items:null,count:Object.keys(c?.changed??{}).length,status:s.activity[activityKey(project,agent,name)]?.activity,
      latest:tool?.kind==="tool"?tool.title:null};
  }));
  const turns=new Set(items?.flatMap(i=>i.kind==="user" ? [i.swarmId??i.turnId] : []));
  if(running) turns.add(running.turnId);
  const swarms=useRuns(useShallow(s=>view==="Agents"?[...turns].filter(t=>s[t]?.project && sameProject(s[t].project!,project) || items?.some(i=>i.kind==="user" && i.swarmId===t)):[]));
  const workers=delegated(items??[],running?.turnId);
  const verification=useWorkspace(s=>s.verifications[key]);
  const info=view==="Overview" && plan && planDetails(plan.markdown);
  if(view==="Plan" && all && !plan) return null;
  function open() { useEditor.getState().openAgent(agent,name); useAgents.getState().select(agent,name); }
  return <section id={id} className="flow-root border-b border-zinc-800 py-3 break-words">
    {all ? <button id={id+"-title"} className="block w-full truncate text-left font-medium hover:text-sky-400" title={title+" · Open chat"} onClick={open}>{title}</button> : <button id={id+"-open"} className="float-right rounded px-1 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" onClick={open}>Open chat</button>}
    {attention && <button id={id+"-attention"} className={action+" text-amber-400"} onClick={open}>{attention} →</button>}
    {!!queued && <span id={id+"-queued"}>{queued} queued</span>}
    <p id={id+"-status"} className={cn("py-1 text-zinc-400",running && "text-sky-400",error && "text-red-400")}>{agent} · {running ? running.cancelling?"Stopping":"Running" : status?.label??"Idle"} {model} {last && " · "+new Date(last).toLocaleString()}</p>
    {(error||latest||status?.detail) && <p id={id+"-operation"} className="line-clamp-3">{error||latest||status?.detail}</p>}
    {view==="Overview" && <>
      {verification?.project && sameProject(project,verification.project) && <button id={id+"-validation"} className={action} title={verification.summary} onClick={open}>Checks · {verification.status}</button>}
      {info && <button id={id+"-progress"} className="my-1 block w-full text-left" onClick={()=>go("Plan")}>
        {info.name} · {info.done}/{info.total}
        {!!info.total && <progress id={id+"-bar"} className="block h-1 w-full accent-sky-500" max={info.total} value={info.done}/>}
        {info.next && <span id={id+"-next"} className="mt-1 line-clamp-2 text-zinc-400">Next · {info.next}</span>}
      </button>}
      <button id={id+"-agents"} className={action} onClick={()=>go("Agents")}>Agents</button>
      <button id={id+"-files"} className={action} onClick={()=>go("Changes")}>{count} edits</button>
      {worktrees && <button id={id+"-trees"} className={action} onClick={()=>go("Worktrees")}>Worktrees</button>}
    </>}
    {view==="Plan" && <PlanPanelView id={id+"-plan"} project={project} agent={agent} name={name} title={title}/>}
    {view==="Agents" && <details id={id+"-lead"} open>
      <summary id={id+"-lead-title"} className="cursor-pointer py-1">Lead · {agent} · {swarms.length} Swarms · {workers.length} reported workers</summary>
      {running?.workMode==="swarm" && <button id={id+"-stop"} className={action} onClick={()=>{
        if(window.confirm("Cancel "+title+" · "+running.turnId+"?") && useAgents.getState().states[key]?.running?.turnId===running.turnId) void useAgents.getState().cancel({agent,session:name});
      }}>Cancel run</button>}
      {swarms.map((turn,i)=><SwarmRunCard key={turn} id={id+"-run-"+i} turn={turn} project={project} readOnly={running?.turnId!==turn}/>)}
      <WorkerTree id={id+"-delegated"} workers={workers}/>
      {!workers.length && !swarms.length && "No delegated work reported."}
    </details>}
  </section>;
}

function WorkerTree({id,workers}:{id:string;workers:ReturnType<typeof delegated>}) {
  const shown=new Set<string>();
  function render(worker:typeof workers[number],i:number):React.ReactNode {
    const key=worker.turn+"\0"+worker.id;
    if(shown.has(key)) return null;
    shown.add(key);
    return <details id={id+"-"+i} key={key} className="ml-2 border-l border-zinc-800 p-2">
      <summary id={id+"-name-"+i}>{worker.label} · {worker.status}</summary>
      {worker.parent} → {worker.id} · {worker.result}
      {workers.map((child,n)=>child.turn===worker.turn && child.parent===worker.id ? render(child,n):null)}
    </details>;
  }
  return <>{workers.map((worker,i)=>workers.some(parent=>parent.id===worker.parent && parent.turn===worker.turn)?null:render(worker,i))}{workers.map(render)}</>;
}

function Status({project,id}:{project:string;id:string}) {
  const diagnostics=useProjectDiagnostics(project);
  const prefix=taskRunKey(project,"");
  const runs=useTasks(s=>s.runs);
  return <section id={id} className="border-b border-zinc-800 py-2">
    <p id={id+"-checks"} className="px-1.5 py-1">Checks · {diagnostics.filter(d=>d.severity==="error").length} errors · {diagnostics.filter(d=>d.severity==="warning").length} warnings</p>
    {diagnostics.slice(0,3).map((d,i)=><button id={id+"-issue-"+i} key={i} title={d.path} className="block w-full truncate text-left text-amber-400" onClick={()=>useEditor.getState().openFile(filePath(project,d.path))}>{d.message}</button>)}
    {Object.entries(runs).filter(([k])=>k.startsWith(prefix)).map(([k,r],i)=><button id={id+"-task-"+i} key={k} className={action+" block"} onClick={()=>useTasks.getState().show(project,k.slice(prefix.length))}>{k.slice(prefix.length)} · {r.ready && r.running?"Ready":r.state}</button>)}
  </section>;
}

type EventRow={key:string;at:number;kind:string;text:string;open:()=>void};
function chatEvents(chat:SessionState,project:string):EventRow[] {
  const open=()=>useEditor.getState().openAgent(chat.agent,chat.name);
  const rows:EventRow[]=[];
  let at=0;
  for(const item of chat.items.slice(-500)) {
    if(item.kind==="user") at=item.at;
    if(item.kind==="message" || item.kind==="thought") continue;
    if(item.kind==="result") at+=item.durationMs;
    const kind=item.kind==="plan"?"Plans":item.kind==="result" && item.result.status!=="done"?"Errors":"Agents";
    const label=item.kind==="user"?"Started · "+item.text.slice(0,90):item.kind==="result"?item.result.status:item.kind==="plan"?"Plan revised":item.title;
    rows.push({key:chat.key+item.turnId+item.id,at,kind,text:chat.name+" · "+label,open});
  }
  for(const [path,time] of Object.entries(chat.changed)) rows.push({key:chat.key+path,at:time,kind:"Files",text:chat.name+" · "+path,open:()=>useEditor.getState().openFile(filePath(project,path))});
  return rows;
}
function Timeline({project,id,keys}:{project:string;id:string;keys:string[]}) {
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("All");
  const [limit,setLimit]=useState(60);
  const [paused,setPaused]=useState<EventRow[]|null>(null);
  const [rows,setRows]=useState<EventRow[]>([]);
  const list=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const prefix=taskRunKey(project,"");
    let timer:number|undefined;
    function update(){
      timer=undefined;
      const s=useAgents.getState();
      if(!s.project || !sameProject(s.project,project)) return;
      const next=keys.flatMap(k=>s.states[k]?chatEvents(s.states[k],project):[]);
      for(const k of keys) {
        const v=useWorkspace.getState().verifications[k];
        const c=s.states[k];
        if(c && v?.project && sameProject(v.project,project)) next.push({key:v.runId,at:v.startedAt,kind:v.status==="failed"?"Errors":"Tasks",text:c.name+" · Checks · "+v.status+" · "+v.summary,open:()=>useEditor.getState().openAgent(c.agent,c.name)});
      }
      for(const [k,r] of Object.entries(useTasks.getState().runs)) if(k.startsWith(prefix)){
        const name=k.slice(prefix.length);
        next.push({key:k+r.generation,at:r.startedAtMs??0,kind:r.error?"Errors":"Tasks",text:name+" · "+r.state,open:()=>useTasks.getState().show(project,name)});
      }
      for(const r of Object.values(useRuns.getState())) if(r.project && sameProject(r.project,project)){
        const c=keys.map(k=>s.states[k]).find(c=>c?.running?.turnId===r.turnId || c?.items.some(i=>i.turnId===r.turnId || i.kind==="user" && i.swarmId===r.turnId));
        if(c) for(const w of r.workers) next.push({key:r.turnId+w.id,at:r.ended??r.started,kind:w.branch?"Git":"Agents",text:c.name+" · "+w.task.role+" · "+w.state+" "+(w.branch?.name??""),open:()=>useEditor.getState().openAgent(c.agent,c.name)});
      }
      setRows(uniqueActivity(next).slice(0,1000));
    }
    const schedule=()=>{timer??=window.setTimeout(update,300);};
    const stops=[useAgents.subscribe(schedule),useTasks.subscribe(schedule),useRuns.subscribe(schedule),useWorkspace.subscribe(schedule)];
    update();
    return ()=>{stops.forEach(stop=>stop());window.clearTimeout(timer);};
  },[project,keys]);
  const visible=(paused??rows).filter(r=>(filter==="All"||r.kind===filter)&&r.text.toLowerCase().includes(search.toLowerCase()));
  return <section id={id} className="flex h-full flex-col gap-2 py-2">
    <input id={id+"-search"} type="search" aria-label="Search activity" placeholder="Search activity" value={search} onChange={e=>setSearch(e.target.value)} className="h-7 min-w-0 rounded bg-zinc-900 px-2"/>
    <Combobox id={id+"-filter"} aria-label="Activity type" value={filter} onValueChange={picked =>setFilter(picked)}>
      {["All","Agents","Files","Plans","Tasks","Git","Errors"].map(f=><option id={id+"-"+f} key={f}>{f}</option>)}
    </Combobox>
    {paused && <button id={id+"-resume"} className={action} onClick={()=>{setPaused(null);list.current?.scrollTo(0,0);}}>Follow latest · {rows.filter(r=>!paused.some(p=>p.key===r.key)).length} new</button>}
    <div id={id+"-list"} className="min-h-0 flex-1 overflow-auto" ref={list} onScroll={e=>{if(e.currentTarget.scrollTop>20 && !paused)setPaused(rows);}}>
      {!visible.length && "No matching activity."}
      {visible.slice(0,limit).map((r,i)=><button id={id+"-event-"+i} key={r.key} className={action+" block w-full break-words text-left"} onClick={r.open}>
        <span id={id+"-time-"+i} className="block text-zinc-500">{r.at?new Date(r.at).toLocaleString():"History"} · {r.kind}</span>{r.text}
      </button>)}
      {visible.length>limit && <button id={id+"-more"} className={action} onClick={()=>setLimit(limit+60)}>Earlier events</button>}
    </div>
  </section>;
}
