import { create } from "zustand";
import type { SwarmReport } from "../swarm-verification";
import { dirtyPaths, useEditor } from "./editor";
import { useSettings } from "./settings";
import { allowsSwarmDrafts } from "../agent-security";
import { joinPath, projectKey } from "../paths";
import { writableDrafts, type DraftChoices } from "../swarm-drafts";
import type { AgentEvent, PromptRequest, ChatCost, TurnStats } from "../../../../types/agents";
import { acceptRevision, childOwner, countTokens, measure, sessionSamples, type Sample, type Measurement } from "../swarm-usage";
import type { ActiveSwarm, SwarmOptions, SwarmSnapshot } from "../../../../types/git";
import { emptyUsage, overlayUsage, usageFromMessage } from "../chat-stats";
import { swarmControl, swarmPrompt } from "../git-client";
import { readState, writeState } from "../workspace-state";

type Usage = ReturnType<typeof emptyUsage>;
export type Run = SwarmSnapshot & {
  workerTimes?: Record<string, { started: number; ended?: number }>;
  project?: string;
  workerStops?: Record<string,boolean>;
  attempts?: string[];
  measurement?: Measurement;
  baseline?: Measurement;
  verification?: SwarmReport;
  verificationNote?: string;
  started: number; ended?: number; provider: string; lead: string; preset: string;
  timeline: string[]; activity: Record<string,string[]>; usage: Record<string,Usage>;
  budget: number; exhausted?: boolean;
  costs: Record<string,ChatCost>; replies: Record<string,string>;
};
export const useRuns = create<Record<string,Run>>(() => ({}));

// Compact and transcript review panels share choices for this turn only.
// Attempt IDs change on revision, so corrections always need fresh approval.
export const useDraftChoices = create<Record<string, DraftChoices>>(() => ({}));
export function chooseDraft(turn: string, worker: string, change: DraftChoices[string]) {
  useDraftChoices.setState(state => {
    const choices = state[turn] ?? {};
    return { [turn]: { ...choices, [worker]: { ...choices[worker], ...change } } };
  });
}
export const usePreferences = create<Record<string,SwarmOptions>>(() => ({}));
const defaults: SwarmOptions = { preset:"Balanced", limit:4, review:false, models:[], pin:"", effort:"", budget:0, brief:"" };
export function preferences(key: string) {
  return usePreferences.getState()[key] ?? { ...defaults, ...readState<Partial<SwarmOptions>>("swarm-options:"+key,{}) };
}
export function configure(key: string, patch: Partial<SwarmOptions>) {
  const value = {...preferences(key), ...patch};
  usePreferences.setState({[key]:value});
  writeState("swarm-options:"+key,{...value,models:[],brief:""});
}
export function history(id:string) {
  const run = readState<Run|null>("swarm:"+id,null);
  return run && !run.ended ? {...run,phase:"Interrupted",ended:run.started,workers:run.workers.map(w=>["running","queued","stopping"].includes(w.state)?{...w,state:"interrupted"}:w)} : run;
}
function save(run:Run) {
  useRuns.setState({[run.turnId]:run});
  writeState("swarm:"+run.turnId,run);
}
export function recordVerification(turnId: string, verification?: SwarmReport, verificationNote?: string) {
  const run = useRuns.getState()[turnId];
  if (!run) return;
  const line = verification?.summary ?? verificationNote ?? "";
  save({...run, verification, verificationNote, timeline:[...run.timeline,stamp(run,line)]});
}
function stamp(run:Run,line:string) {
  return Math.round((Date.now()-run.started)/1000)+"s  "+line;
}
function checkDrafts(update: SwarmSnapshot, project?: string) {
  if (update.phase === "Checking worktree") {
    const editor = useEditor.getState();
    const clean = project && editor.project && projectKey(project) === projectKey(editor.project)
      && allowsSwarmDrafts(useSettings.getState().agents) && dirtyPaths(editor.docs).length === 0;
    void swarmControl(update.turnId, {kind:"promote", revision:update.revision, text:clean ? "clean" : "blocked"})
      .catch(reason => console.warn("Swarm integration check failed", reason));
    return;
  }
  if (update.phase !== "Checking drafts") return;
  const dirty = new Set(dirtyPaths(useEditor.getState().docs).map(projectKey));
  const selected = project && allowsSwarmDrafts(useSettings.getState().agents)
    ? writableDrafts(update.workers, file => dirty.has(projectKey(joinPath(project, file))))
    : [];
  // A stale revision is rejected natively. If IPC fails the coordinator times out safely.
  void swarmControl(update.turnId, {kind:"applyDrafts", revision:update.revision, selected})
    .catch(reason => console.warn("Swarm draft checks failed", reason));
}

export function snapshot(update:SwarmSnapshot) {
  const run=useRuns.getState()[update.turnId];
  if (!run || !acceptRevision(run, update)) return;
  checkDrafts(update, run.project);
  const changes=update.workers.flatMap((w,i)=>run.workers[i]?.id===w.id && run.workers[i]?.state===w.state && run.workers[i]?.task.goal===w.task.goal ? [] : [stamp(run,w.task.role+" · attempt "+w.attempt+" · "+(w.model??"Default")+" · "+(w.effort??"Default thinking")+" · "+w.state+" · "+w.task.goal)]);
  if (run.phase!==update.phase) changes.unshift(stamp(run,update.phase));
  const attempts = new Set(run.attempts ?? []);
  for (const worker of update.workers) {
    if (worker.state==="running") attempts.add(worker.id);
  }
  const workerTimes = { ...run.workerTimes };
  for (const worker of update.workers) {
    const time = workerTimes[worker.id];
    if (!time && worker.state === "running") workerTimes[worker.id] = { started: Date.now() };
    else if (time && !time.ended && worker.state !== "running") workerTimes[worker.id] = { ...time, ended: Date.now() };
  }
  save({...run,...update,workerTimes,attempts:[...attempts],timeline:[...run.timeline,...changes].slice(-200)});
}
export { countTokens };

// Batch public response chunks separately from the parent transcript.
const buffers = new Map<string, Map<string,string>>();
function flush(parent:string) {
  const map=buffers.get(parent);
  buffers.delete(parent);
  const run=useRuns.getState()[parent];
  if(!map || !run || run.ended) return;
  const replies={...run.replies};
  for(const [key,chunk] of map) replies[key]=((replies[key]??"")+chunk).slice(-8000);
  useRuns.setState({[parent]:{...run,replies}});
}
export function observeSwarm({turnId,message}:AgentEvent) {
  const child=childOwner(turnId);
  const run=useRuns.getState()[child??turnId];
  if (!run || run.ended) return !!child;
  const update=message.params?.update;
  const signal=usageFromMessage(message);
  const usage=signal?.usage;
  const cost=signal?.turnCost ?? (child?signal?.sessionCost:null);
  let next=cost?{...run,costs:{...run.costs,[turnId]:cost}}:run;
  const content = update?.sessionUpdate==="agent_message_chunk" ? update.content : null;
  if(child && content && typeof content==="object" && "text" in content && typeof content.text==="string") {
    if(!buffers.has(child)){
      buffers.set(child,new Map());
      window.setTimeout(()=>flush(child),200);
    }
    const buffer=buffers.get(child)!;
    buffer.set(turnId,((buffer.get(turnId)??"")+content.text).slice(-8000));
  }
  if (update && (update.sessionUpdate==="tool_call" || update.sessionUpdate==="tool_call_update") && typeof update.title==="string") {
    const lines=run.activity[turnId]??[];
    const title=update.title.slice(0,180);
    if(lines.at(-1)!==title) {
      const role=run.workers.find(w=>w.id===turnId)?.task.role ?? (child?"Worker":"Lead");
      next={...next,activity:{...run.activity,[turnId]:[...lines,title].slice(-50)},
        timeline:[...run.timeline, stamp(run,role+" · "+title)].slice(-200)};
    }
  }
  if (usage) {
    next={...next,usage:{...run.usage,[turnId]:overlayUsage(run.usage[turnId]??emptyUsage(),usage)}};
    if(child && run.workerBudget && run.workerBudget>0 && !run.workerStops?.[turnId]
      && (countTokens(next.usage[turnId])??0)>=run.workerBudget) {
      next.workerStops={...run.workerStops,[turnId]:true};
      void swarmControl(run.turnId,{kind:"workerBudget",text:turnId}).catch(()=>{});
    }
    if(child && run.budget>0 && !run.exhausted && Object.entries(next.usage).reduce((s,[id,u])=>s+(id===run.turnId?0:countTokens(u)??0),0)>=run.budget) {
      next.exhausted=true;
      void swarmControl(run.turnId,{kind:"budget"}).catch(()=>{});
    }
  }
  if(next!==run) save(next);
  return !!child;
}
export function reconnectSwarm(active: ActiveSwarm, provider: string, project: string) {
  const { brief: _brief, lead, ...update } = active;
  const cached = readState<Run | null>("swarm:" + active.turnId, null);
  save({
    activity: {}, usage: {}, costs: {}, replies: {},
    ...cached, ...update, project, provider, lead: lead ?? "Provider default", ended: undefined,
    timeline: [...(cached?.timeline ?? []), "Reconnected to " + active.phase.toLowerCase()],
  });
  checkDrafts(active, project);
}

// Only numeric usage and role names are retained, separately by provider.
export const useSwarmSamples = create<Record<string, Sample[]>>(() => ({}));
export function previousSamples(provider: string) {
  return readState<Sample[]>("swarm-samples:" + provider, []);
}

export function settleSwarm(turnId: string, phase: string) {
  useDraftChoices.setState(state => {
    const remaining = { ...state };
    delete remaining[turnId];
    return remaining;
  }, true);
  flush(turnId);
  const run = useRuns.getState()[turnId];
  if (!run || run.ended) return;
  const samples = sessionSamples(run.workers, run.usage);
  if (samples.length) {
    const recent = [...previousSamples(run.provider), ...samples].slice(-60);
    writeState("swarm-samples:" + run.provider, recent);
    useSwarmSamples.setState({[run.provider]: recent});
  }
  save({...run, phase, ended: Date.now(), timeline: [...run.timeline, stamp(run, phase)]});
}

export async function dispatchSwarm(request:PromptRequest,options:SwarmOptions) {
  const {turnId}=request;
  save({turnId,project:request.project,revision:0,phase:"Starting",started:Date.now(),provider:request.agent,lead:request.model??"Provider default",preset:options.preset,
    note:"", workers:[],timeline:[],activity:{},usage:{},budget:options.budget,workerBudget:options.workerBudget,costs:{},replies:{},validationAttempt:options.validationAttempt});
  let phase="Failed";
  try {
    const result=await swarmPrompt(request,options);
    phase=result.status==="done"?(options.coding && options.worktree ? "Verified" : "Lead finished"):result.status==="cancelled"?"Cancelled":"Failed";
    return result;
  } finally {
    settleSwarm(turnId,phase);
  }
}

// Keep a small local history of completed, unassisted Agent runs. Hash the
// request so the comparison cache needs neither prompt text nor filenames.
export async function benchmark(project:string, provider:string, mode:string, prompt:string, stats:TurnStats) {
  if (stats.status !== "done" || !["agent","swarm"].includes(mode)) return;
  const bytes = new TextEncoder().encode(JSON.stringify([project,provider,stats.model,stats.thinking,prompt]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const key = Array.from(hash,n=>n.toString(16).padStart(2,"0")).join("");
  const observations = readState<{key:string; sample:Measurement}[]>("swarm-baselines",[]);
  if (mode === "agent") {
    const sample = {tokens:countTokens(stats.usage),cost:stats.cost,durationMs:stats.durationMs};
    writeState("swarm-baselines",[{key,sample},...observations.filter(o=>o.key!==key)].slice(0,100));
    return;
  }
  const run = useRuns.getState()[stats.turnId];
  if (!run || !run.ended) return;
  const usage = {...run.usage,[stats.turnId]:stats.usage};
  const costs = {...run.costs,[stats.turnId]:stats.cost};
  const ids = [stats.turnId,...(run.attempts??[]),...Object.keys(usage),...Object.keys(costs)];
  const measurement = measure(ids,usage,costs,stats.durationMs);
  save({...run,measurement,baseline:observations.find(o=>o.key===key)?.sample});
}
