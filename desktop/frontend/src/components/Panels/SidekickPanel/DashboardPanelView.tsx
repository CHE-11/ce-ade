import { Combobox } from "@/components/Combobox";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { SidekickView as View } from "../../../lib/sidekick-navigation";
import { activityKey } from "../../../lib/agent-activity";
import { chatLabel } from "../../../lib/agent-summary";
import { useWorkspace } from "../../../lib/stores/workspace";
import { filePath, sameProject } from "../../../lib/paths";
import { latestTurnItem, sessionKey, useAgents, type SessionState } from "../../../lib/stores/agents";
import { useEditor } from "../../../lib/stores/editor";
import { useRuns } from "../../../lib/stores/swarm";
import { SwarmRunCard } from "../../Agent/SwarmRunCard";
import { WorktreesPanelView } from "./WorktreesPanelView";
import { PlanPanelView, action } from "./PlanPanelView";
import { delegated, ownsRequest, uniqueActivity } from "./sidekick-model";
import { toolLabel } from "../../../lib/agent-transcript-rows";
import { cn } from "../../../lib/cn";

type Props = { project:string; agent:string; name:string; id:string };
export function DashboardPanelView({project,agent,name,id,view}:Props & {view:View}) {
  const key = sessionKey(agent,name);
  const listed = useAgents(s => s.active.agent === agent ? s.sessions.find(row => row.name === name) : undefined);
  const title = useAgents(s => s.states[key]?.synced?.title) || chatLabel(listed ?? { name });
  return (
    <div id={id+"-body"} className="min-h-0 flex-1 overflow-auto border-t border-zinc-800 px-3 text-xs text-zinc-300">
      {(view==="Worktrees" || view==="Changes") && <WorktreesPanelView project={project} id={id+"-git"} changes={view==="Changes"} chat={key} cwd={listed?.cwd}/>}
      {view==="Activity" && <Timeline id={id+"-events"} project={project} chat={key}/>}
      {(view==="Plan" || view==="Agents") &&
        <Chat id={id+"-chat-0"} project={project} agent={agent} name={name} title={title} last={listed?.lastUsedAt} view={view}/>}
    </div>
  );
}

function Chat({project,agent,name,id,title,last,view}:Props&{title:string;last?:string|null;view:View}) {
  const key=sessionKey(agent,name);
  const {running,error,model,items,status,latest,attention,queued}=useAgents(useShallow(s=>{
    const c=s.states[key];
    const tool=latestTurnItem(c,"tool");
    const request=[...Object.values(s.pendingPermissions),...Object.values(s.pendingQuestions)].find(r=>
      (!r.project || sameProject(r.project,project)) && ownsRequest(r,agent,name,c?.running?.turnId));
    return {running:c?.running,error:c?.error,model:c?.model,
      attention:request && ("questions" in request ? request.title || "Answer a question" : "Review permission request"),queued:c?.queue.length,
      items:view==="Agents"?c?.items:null,status:s.activity[activityKey(project,agent,name)]?.activity,
      latest:tool?.kind==="tool"?toolLabel(tool):null};
  }));
  const turns=new Set(items?.flatMap(i=>i.kind==="user" ? [i.swarmId??i.turnId] : []));
  if(running) turns.add(running.turnId);
  const swarms=useRuns(useShallow(s=>view==="Agents"?[...turns].filter(t=>s[t]?.project && sameProject(s[t].project!,project) || items?.some(i=>i.kind==="user" && i.swarmId===t)):[]));
  const workers=delegated(items??[],running?.turnId);
  function open() { useEditor.getState().openAgent(agent,name); useAgents.getState().select(agent,name); }
  return <section id={id} className="flow-root border-b border-zinc-800 py-3 break-words">
    <h3 id={id+"-title"} className="truncate font-medium text-zinc-200" title={title}>{title}</h3>
    {attention && <button id={id+"-attention"} className={action+" text-amber-400"} onClick={open}>{attention} →</button>}
    {!!queued && <span id={id+"-queued"}>{queued} queued</span>}
    <p id={id+"-status"} className={cn("py-1 text-zinc-400",running && "text-sky-400",error && "text-red-400")}>{agent} · {running ? running.cancelling?"Stopping":"Running" : status?.label??"Idle"} {model} {last && " · "+new Date(last).toLocaleString()}</p>
    {(error||latest||status?.detail) && <p id={id+"-operation"} className="line-clamp-3">{error||latest||status?.detail}</p>}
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
    const label=item.kind==="user"?"Started · "+item.text.slice(0,90):item.kind==="result"?item.result.status:item.kind==="plan"?"Plan revised":item.kind==="tool"?toolLabel(item):item.title;
    rows.push({key:chat.key+item.turnId+item.id,at,kind,text:chat.name+" · "+label,open});
  }
  for(const [path,time] of Object.entries(chat.changed)) rows.push({key:chat.key+path,at:time,kind:"Files",text:chat.name+" · "+path,open:()=>useEditor.getState().openFile(filePath(project,path))});
  return rows;
}
function Timeline({project,id,chat}:{project:string;id:string;chat:string}) {
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("All");
  const [limit,setLimit]=useState(60);
  const [paused,setPaused]=useState<EventRow[]|null>(null);
  const [rows,setRows]=useState<EventRow[]>([]);
  const list=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let timer:number|undefined;
    function update(){
      timer=undefined;
      const s=useAgents.getState();
      if(!s.project || !sameProject(s.project,project)) return;
      const c=s.states[chat];
      const next=c ? chatEvents(c,project) : [];
      const v=useWorkspace.getState().verifications[chat];
      if(c && v?.project && sameProject(v.project,project)) next.push({key:v.runId,at:v.startedAt,kind:v.status==="failed"?"Errors":"Tasks",text:c.name+" · Checks · "+v.status+" · "+v.summary,open:()=>useEditor.getState().openAgent(c.agent,c.name)});
      if(c) for(const r of Object.values(useRuns.getState())) {
        if(!r.project || !sameProject(r.project,project)) continue;
        if(c.running?.turnId!==r.turnId && !c.items.some(i=>i.turnId===r.turnId || i.kind==="user" && i.swarmId===r.turnId)) continue;
        for(const w of r.workers) next.push({key:r.turnId+w.id,at:r.ended??r.started,kind:w.branch?"Git":"Agents",text:c.name+" · "+w.task.role+" · "+w.state+" "+(w.branch?.name??""),open:()=>useEditor.getState().openAgent(c.agent,c.name)});
      }
      setRows(uniqueActivity(next).slice(0,1000));
    }
    const schedule=()=>{timer??=window.setTimeout(update,300);};
    const stops=[useAgents.subscribe(schedule),useRuns.subscribe(schedule),useWorkspace.subscribe(schedule)];
    update();
    return ()=>{stops.forEach(stop=>stop());window.clearTimeout(timer);};
  },[project,chat]);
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
