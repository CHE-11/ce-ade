import { useEffect, useRef, useState } from "react";
import { Monitor, Square } from "lucide-react";
import { connectedActivity } from "@/lib/agent-activity";
import { exchange, useComputers } from "@/lib/stores/remote-computers";
import type { Item } from "@/lib/remote/exchange";
import { LiveTranscript } from "../../Agent/ConnectedChat";
import { TransferStatus } from "../ConnectPanel/ComputersView";

export function jobTarget(i:Item):[string,string,string,string|null] {
  return i.owner ? JSON.parse(i.owner) : [i.repo??"", "", "", null];
}

export function useConnectedJobs() {
  useComputers(() => exchange.history.filter(i=>i.prompt).map(i=>[i.peer,i.id,i.state,i.pending?.[0]?.id,i.decision,i.stages?.at(-1),exchange.links.has(i.peer)].join("/")).join("|"));
  const seen=new Set<string>();
  return exchange.history.filter(i=>{
    if (!i.prompt) return false;
    const key=i.peer+(i.conversation??i.id);
    if (seen.has(key) && !["queued","running","approval","stopping"].includes(i.state)) return false;
    seen.add(key);
    return true;
  });
}

export function ConnectedJobs({jobs,open}:{jobs:Item[];open:(job:Item)=>void}) {
  const [now,time]=useState(Date.now);
  const live=jobs.some(j=>j.state==="running");
  useEffect(()=>{if (!live) return;const timer=setInterval(()=>time(Date.now()),1000);return ()=>clearInterval(timer);},[live]);
  return jobs.map(job=>{
    const id="project-job-"+job.peer+job.id;
    const status=connectedActivity(job,exchange.links.has(job.peer));
    const elapsed=Math.max(0, Math.floor((now-(job.at??now))/1000));
    return <div id={id} key={id} className="flex min-w-0 items-center gap-1 rounded pl-5 text-xs hover:bg-zinc-800">
      <button id={id+"-open"} className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left" onClick={()=>open(job)} title={job.prompt.slice(0,200)}>
        <Monitor size={13} className="shrink-0 text-zinc-400"/>
        <span id={id+"-label"} className="min-w-0 truncate">
          {job.prompt.split("\n")[0]}
          <span id={id+"-progress"} className="block truncate text-zinc-400">{status.detail} · {status.label}{job.state==="running" ? " · "+Math.floor(elapsed/60)+"m "+elapsed%60+"s" : ""}</span>
        </span>
      </button>
      {status.kind==="running" && job.state!=="stopping" && (job.incoming || exchange.links.has(job.peer)) &&
        <button id={id+"-stop"} className="p-2 hover:text-red-400" title="Stop connected job" aria-label="Stop connected job" onClick={()=>exchange.cancel(job)}><Square size={11}/></button>}
    </div>;
  });
}

export function JobMirror({job,close}:{job:Item;close:()=>void}) {
  const related=(i:Item)=>i.peer===job.peer && (i===job || job.conversation && i.conversation===job.conversation);
  useComputers(()=>exchange.history.filter(related).map(i=>[i.id,i.state,i.progress,i.pending?.length,i.stages?.length,i.stages?.at(-1),i.error].join("/")).join("|"));
  const jobs=exchange.history.filter(related);
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const dialog=ref.current!;dialog.showModal();return ()=>dialog.close();},[]);
  const id="connected-job-"+job.id;
  const session={key:id,agent:job.config?.provider||exchange.device(job.peer)?.provider||"codex",name:id,recordId:null,historyLoaded:true,error:null,
    mode:null,thinking:null,fast:null,computerUse:false,allowAllApprovals:false,model:job.model??"",changed:{},workMode:"simple" as const,
    running:null,queue:[],items:[]};
  return <dialog id={id} ref={ref} aria-label="Connected conversation" onCancel={close}
    className="m-auto h-[80vh] w-[min(90vw,52rem)] flex-col rounded-lg bg-zinc-900 p-3 text-zinc-200 backdrop:bg-black/50 open:flex">
    <button id={id+"-close"} className="self-end text-xs" onClick={close}>Close</button>
    <LiveTranscript jobs={jobs} scope={id} visible project={job.repo??""} session={session} onRetry={()=>{}} onOpenDiff={()=>{}}/>
    <div id={id+"-actions"} className="max-h-[35%] overflow-auto"><TransferStatus item={job}/></div>
  </dialog>;
}
