import { useEffect, useRef } from "react";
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

function connectedProvider(job: Item) {
  return job.confirmedConfig?.provider || job.config?.provider || exchange.device(job.peer)?.provider || jobTarget(job)[1];
}

export function connectedChatProps(job: Item) {
  return {
    agent: connectedProvider(job),
    label: job.prompt.trim().split(/\r?\n/, 1)[0],
    title: job.prompt.slice(0, 200),
    computer: job.incoming ? undefined : `On ${job.name}`,
  };
}

export function JobMirror({job,close}:{job:Item;close:()=>void}) {
  const related=(i:Item)=>i.peer===job.peer && (i===job || job.conversation && i.conversation===job.conversation);
  useComputers(()=>exchange.history.filter(related).map(i=>[i.id,i.state,i.progress,i.pending?.length,i.stages?.length,i.stages?.at(-1),i.error].join("/")).join("|"));
  const jobs=exchange.history.filter(related);
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const dialog=ref.current!;dialog.showModal();return ()=>dialog.close();},[]);
  const id="connected-job-"+job.id;
  const session={key:id,agent:connectedProvider(job) || "codex",name:id,recordId:null,historyLoaded:true,error:null,
    mode:null,thinking:null,fast:null,computerUse:false,allowAllApprovals:false,model:job.model??"",changed:{},workMode:"simple" as const,
    running:null,queue:[],items:[]};
  return <dialog id={id} ref={ref} aria-label="Connected conversation" onCancel={close}
    className="m-auto h-[80vh] w-[min(90vw,52rem)] flex-col rounded-lg bg-zinc-900 p-3 text-zinc-200 backdrop:bg-black/50 open:flex">
    <button id={id+"-close"} className="self-end text-xs" onClick={close}>Close</button>
    <LiveTranscript jobs={jobs} scope={id} visible project={job.repo??""} session={session} onRetry={()=>{}} onOpenDiff={()=>{}}/>
    <div id={id+"-actions"} className="max-h-[35%] overflow-auto"><TransferStatus item={job}/></div>
  </dialog>;
}
