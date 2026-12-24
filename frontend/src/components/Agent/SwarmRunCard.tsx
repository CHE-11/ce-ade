import { Combobox } from "@/components/Combobox";
import { useCallback, useEffect, useMemo, useState } from "react";
import { sameProject } from "../../lib/paths";
import { SwarmReport } from "./SwarmReport";
import { SwarmEstimate } from "./SwarmEstimate";
import { queuedSessions } from "../../lib/swarm-usage";
import { SwarmTaskGraph } from "./SwarmTaskGraph";
import { SwarmDraftReview } from "./SwarmDraftReview";
import { SwarmVerification, useSwarmCheck } from "./SwarmVerification";
import { Users, Loader2, CheckCircle2, Circle, AlertCircle } from "lucide-react";
import type { SwarmAction } from "../../../../types/git";
import { cleanupSwarmWorktree, revealInExplorer, swarmControl } from "../../lib/git-client";
import { countTokens, history, useRuns } from "../../lib/stores/swarm";
import { cn } from "../../lib/cn";

const button="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-white focus-visible:ring-1";
function Elapsed({id,start,end}:{id:string;start:number;end?:number}) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{
    if(end) return;
    const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>window.clearInterval(timer);
  },[end]);
  const seconds=Math.max(0,Math.floor(((end??now)-start)/1000));
  return <span id={id} className="tabular-nums">{Math.floor(seconds/60)}m {seconds%60}s</span>;
}

export function SwarmRunCard({id,turn,project,compact=false,readOnly=false}:{id:string;turn:string;project:string|null;compact?:boolean;readOnly?:boolean}) {
  const [pending,setPending]=useState(false);
  const [stateFilter,setStateFilter]=useState("all");
  const current=useRuns(s=>s[turn]);
  const check=useSwarmCheck(turn);
  const saved=useMemo(()=>current?null:history(turn),[turn,!!current]);
  const run=current??saved;
  const [filter,setFilter]=useState("");
  const [tab,setTab]=useState("Agents");
  const [error,setError]=useState("");
  const [removed,setRemoved]=useState<string[]>([]);
  const inspect = useCallback((index: number) => {
    setTab("Agents");
    setStateFilter("all");
    requestAnimationFrame(() => {
      const details = document.getElementById(id+"-worker-"+index);
      if (!(details instanceof HTMLDetailsElement)) return;
      details.open = true;
      details.querySelector("summary")?.focus({ preventScroll: true });
      details.scrollIntoView({ block: "nearest" });
    });
  }, [id]);
  if(!run || (run.project && project && !sameProject(run.project,project))) return null;
  const {workers,phase,ended,usage,activity}=run;
  const paused=phase==="Paused";
  const active=!!current && !readOnly && !ended && ["Paused","Planning","Researching","Reviewing code","Coding in worktrees"].includes(phase);
  const act=(action:SwarmAction)=>{
    if(pending || !active || useRuns.getState()[turn]?.revision !== run.revision) return;
    const worker = action.index == null ? null : workers[action.index];
    if(["cancel","finish","redirect","retry"].includes(action.kind) && !window.confirm(action.kind+" · "+turn+(worker ? " · "+worker.task.role+" · attempt "+worker.attempt : "")+"?")) return;
    setError("");
    setPending(true);
    void swarmControl(turn,{...action,revision:run.revision}).catch(e=>setError(String(e))).finally(()=>setPending(false));
  };
  const complete=workers.filter(w=>w.state==="done").length;
  const heading=<span id={id+"-heading"} className="flex min-w-0 items-center gap-2 text-violet-200">
    <Users size={14}/> Swarm · {phase}
    {paused && <SwarmEstimate id={id+"-estimate"} provider={run.provider} counts={queuedSessions(workers)}
      budget={run.budget} spent={Object.entries(usage).reduce((sum,[key,u]) => key===turn ? sum : sum+(countTokens(u)??0),0)} />}
    {!!run.validationAttempt && <span id={id+"-repair"}>Repair {run.validationAttempt}</span>}
    {(check || run.verification) && <span id={id+"-verification-state"} className="text-zinc-300">
      Checks · {check?.status ?? run.verification?.status}
    </span>}
    {!!workers.length && <span id={id+"-progress"} className="text-zinc-400">{complete}/{workers.length} done</span>}
  </span>;
  const controls=active && <div id={id+"-actions"} className="ml-auto flex shrink-0 items-center">
    <button id={id+"-pause"} className={button} onClick={()=>act({kind:paused?"resume":"pause"})}>{paused?"Start queued work":"Pause dispatch"}</button>
    <button id={id+"-finish"} title="Cancel remaining specialists and continue with the lead" className={button} onClick={()=>act({kind:"finish"})}>Hand off now</button>
  </div>;
  const review = !!current && !readOnly && !ended && phase === "Review drafts";
  if (compact && review) return <details id={id} className="mx-3 max-h-[45%] shrink-0 overflow-auto rounded border border-violet-400/30 bg-zinc-900 p-2 text-xs">
    <summary id={id+"-open"} className="cursor-pointer text-violet-200">Review pending drafts</summary>
    <SwarmDraftReview id={id+"-review"} project={project} run={run} review />
  </details>;
  if(compact) return <div id={id} className="mx-3 mt-1 flex flex-wrap items-center justify-between rounded-md bg-violet-400/10 px-2 py-1 text-xs">{heading}{controls}{error}</div>;
  const total=Object.values(usage).reduce((s,u)=>s+(countTokens(u)??0),0);
  return <details id={id} open={!ended} className="my-2 w-full min-w-0 rounded-lg border border-violet-400/25 bg-zinc-900/75 text-xs text-zinc-300">
    <summary id={id+"-summary"} className="flex cursor-pointer flex-wrap items-center justify-between gap-1 px-3 py-2">
      {heading}
      <span id={id+"-meta"} className="text-xs text-zinc-400">{run.provider} · {run.preset} {ended?" · "+Math.round((ended-run.started)/1000)+"s":""}</span>
    </summary>
    <div id={id+"-tabs"} className="flex flex-wrap gap-1 border-y border-zinc-800 p-1">
      {["Agents","Tasks","Timeline","Usage","Report"].map(t=><button id={id+t} key={t} aria-pressed={t===tab} className={cn(button,t===tab&&"bg-violet-400/15 text-violet-200")} onClick={()=>setTab(t)}>{t}</button>)}
      {!pending && controls}
      {pending && "Updating…"}
      {tab==="Agents" && <Combobox id={id+"-state"} aria-label="Worker status" value={stateFilter} onValueChange={picked =>setStateFilter(picked)}>
        {["all","running","waiting","failed","done"].map(v=><option id={id+"-"+v} key={v}>{v}</option>)}
      </Combobox>}
    </div>
    <div id={id+"-body"} className="space-y-2 p-2">
      <div id={id+"-lead"} className="break-words text-zinc-400">Lead · {run.lead} · Integration and verification</div>
      {(error||run.note) && <p id={id+"-note"} className="text-amber-300">{error||run.note}</p>}
      <SwarmVerification id={id+"-verification"} run={run}/>
      {(review || tab==="Agents") && <SwarmDraftReview id={id+"-review"} project={project} run={run} review={review} />}
      {tab==="Agents" && workers.map((w,i)=>{
        if(stateFilter!=="all" && (stateFilter==="waiting" ? !["queued","blocked","waiting"].includes(w.state) : w.state!==stateFilter)) return null;
        const key=id+"-worker-"+i;
        const lines=activity[w.id]??[];
        const busy=w.state==="running";
        const Icon=busy?Loader2:w.state==="done"?CheckCircle2:["failed","blocked"].includes(w.state)?AlertCircle:Circle;
        return <details id={key} key={w.id} className="rounded border border-zinc-800 bg-black/10 p-2">
          <summary id={key+"-title"} className="cursor-pointer list-none">
            <span id={key+"-status"} className="flex flex-wrap items-center gap-1.5">
              <Icon size={13} className={cn(busy?"text-sky-400 motion-safe:animate-spin":w.state==="done"?"text-emerald-400":w.state==="failed"?"text-red-400":"text-zinc-400")}/>
              <strong id={key+"-role"}>{w.task.role}</strong> · {w.state}
              {run.workerTimes?.[w.id] && <Elapsed id={key+"-time"} start={run.workerTimes[w.id].started} end={run.workerTimes[w.id].ended??ended}/>}
              <span id={key+"-model"} className="ml-auto break-all text-xs text-zinc-400" title="Provider session settings are shown when reported.">
                {w.reportedModel ?? w.model ?? "Default"} {w.reportedModel?"reported":"requested"} · {w.reportedEffort ?? w.effort ?? "default"} {w.reportedEffort?"reported":"requested"}
              </span>
            </span>
            <span id={key+"-goal"} className="mt-1 block break-words text-zinc-300">{w.task.goal}</span>
            {w.task.file && <span id={key+"-owner"} className="block break-all font-mono text-xs text-violet-300">Draft · {[w.task.file,...(w.task.files??[])].join(", ")}</span>}
            {busy && lines.length>0 && <span id={key+"-latest"} className="block truncate text-sky-300">{lines.at(-1)}</span>}
          </summary>
          <p id={key+"-reason"} className="mt-2 text-zinc-400">{["","Focused lookup","Analysis","Complex reasoning"][w.task.difficulty]} · {w.routingReason} · Attempt {w.attempt} · {countTokens(usage[w.id])??"Unknown"} tokens{run.workerBudget ? " / "+run.workerBudget+" target" : ""}</p>
          {lines.map((line,n)=><p id={key+"-event"+n} key={n} className="break-words font-mono text-xs text-zinc-400">{line}</p>)}
          {Object.keys(run.replies??{}).filter(k=>k.startsWith(w.id.slice(0,w.id.lastIndexOf("-")+1)) && k!==w.id).map(k=><details id={key+"-old-"+k} key={k}>
            <summary id={key+"-old-title-"+k} className="cursor-pointer text-zinc-400">Earlier response · attempt {k.split("-").at(-1)}</summary>
            <p id={key+"-old-body-"+k} className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{run.replies[k]}</p>
          </details>)}
          {(w.reportedModel || w.reportedEffort) && <p id={key+"-requested"} className="text-zinc-400">Requested · {w.model ?? "default model"} · {w.effort ?? "default thinking"}</p>}
          {w.previous?.map((msg,n)=><p id={key+"-previous"+n} key={n} className="text-amber-300">{msg}</p>)}
          {i>0 && run.replies?.[w.id] && <details id={key+"-stream"} open={busy}>
            <summary id={key+"-stream-title"} className="cursor-pointer text-violet-300">Worker response</summary>
            <p id={key+"-stream-content"} className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{run.replies[w.id]}</p>
          </details>}
          {w.branch && <details className="mt-1 break-all">
            <summary className="cursor-pointer">{w.branch.name} · {w.branch.commit.slice(0,8) || "Preparing"}</summary>
            <p className="select-text">{w.branch.path}</p>
            {removed.includes(w.branch.name) ? <span id={key+"-removed"}>Removed</span> : <>
              <button type="button" className={button} onClick={()=>void revealInExplorer(w.branch!.path).catch(e=>setError(String(e)))}>Show worktree</button>
              {!readOnly && ended && project && w.branch.commit && <button id={key+"-remove"} type="button" className={button} onClick={()=>{
                const {name,commit}=w.branch!;
                void cleanupSwarmWorktree(project,name,commit).then(()=>{setRemoved(old=>[...old,name]);setError("");}).catch(e=>setError(String(e)));
              }}>Remove merged worktree and branch</button>}
            </>}
            {w.branch.checks.map((line,i)=><p key={i}>{line}</p>)}
            <pre className="max-h-64 overflow-auto select-text">{w.branch.diff}</pre>
          </details>}
          {w.result && <p id={key+"-result"} className="mt-2 whitespace-pre-wrap break-words">{w.result}</p>}
          {!!w.task.after.length && <p id={key+"-dependencies"}>Depends on {w.task.after.map(n=>workers[n]?.task.role ?? n).join(", ")}</p>}
          {active && !pending && (busy||w.state==="queued") && <button id={key+"-stop"} className={button} onClick={()=>act({kind:"cancel",index:i})}>Stop worker</button>}
          {active && i>0 && w.reviewFor==null && w.state==="failed" && w.attempt<3 && <button id={key+"-retry"} disabled={pending} className={button} onClick={()=>act({kind:"retry",index:i})}>Retry assignment</button>}
          {active && i>0 && w.reviewFor==null && ((paused && w.state==="queued") || (busy && w.attempt<3)) && <form id={key+"-edit"} onSubmit={e=>{e.preventDefault();const text=String(new FormData(e.currentTarget).get("goal")).trim();if(!text || new TextEncoder().encode(text).length>1600){setError("Enter an assignment of 1–1600 bytes.");return;}act({kind:"redirect",index:i,text})}}>
            <textarea id={key+"-input"} className="w-full rounded bg-zinc-800 p-1" name="goal" required defaultValue={w.task.goal}/>
            <button id={key+"-save"} disabled={pending} className={button}>{busy?"Stop and restart with new assignment":"Update assignment"}</button>
          </form>}
        </details>;
      })}
      {tab==="Tasks" && <SwarmTaskGraph id={id+"-graph"} workers={workers} paused={paused} inspect={inspect} />}
      {tab==="Report" && <SwarmReport id={id+"-report"} run={run} inspect={inspect}/>}
      {tab==="Timeline" && <section id={id+"-timeline"} className="space-y-1">
        <input id={id+"-filter"} type="search" placeholder="Filter by agent, action or file" aria-label="Filter timeline" value={filter}
          onChange={e=>setFilter(e.target.value)} className="w-full rounded bg-zinc-800 px-2 py-1"/>
        <ol id={id+"-events"} className="max-h-80 overflow-auto border-l border-violet-400/25 pl-2">
          {run.timeline.map((line,i)=>line.toLowerCase().includes(filter.trim().toLowerCase()) &&
            <li id={id+"-line"+i} key={i} className="break-words border-b border-zinc-800 py-1">{line}</li>)}
        </ol>
      </section>}
      {tab==="Usage" && <div id={id+"-usage"}>
        Reported tokens · {total||"Unknown"}
        {Array.from(new Set([turn,...workers.map(w=>w.id),...Object.keys(usage),...Object.keys(run.costs??{})])).map((k,i)=>{
          const cost=run.costs?.[k];
          return <p id={id+"-usage"+i} key={k}>{k===turn?"Lead":workers.find(w=>w.id===k)?.task.role??"Earlier attempt"} · {countTokens(usage[k])??"Unknown"} tokens {cost&&" · "+cost.amount.toFixed(4)+" "+cost.currency}</p>;
        })}
      </div>}
    </div>
  </details>;
}
