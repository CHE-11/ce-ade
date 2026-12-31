import {WorkspaceMenu} from "./LinkedWorkspace";
import {workspaces} from "@/lib/stores/remote-computers";
import {AgentPlan} from "./AgentPlan";
import {activeConnectedJob} from "@/lib/agent-activity";
import {useRemoteText} from "./useRemoteText";
import {planDirective, planFileName, planMarkdown, planProgress} from "@/lib/agent-plan";
import {RemoteChangesReview} from "./RemoteChangesReview";
import {changeSelection} from "@/lib/remote/selection";
import {watchConversation} from "@/lib/remote/notifications";
import {useComposerExecution} from "./useComposerExecution";
import {AgentQuestionCard} from "./AgentQuestionCard";
import type {RemoteTurnConfiguration} from "../../../../types/git";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { ComputerMode, ComputerTask } from "../../../../types/git";
import type { SessionState, TranscriptItem } from "@/lib/stores/agents";
import { remoteAttachmentContext } from "@/lib/agent-context";
import { readState, writeState } from "@/lib/workspace-state";
import { computerFiles, computerRepository, listBranches } from "@/lib/git-client";
import type { ComposerTransfer } from "@/lib/composer-transfer";
import type { Item } from "@/lib/remote/exchange";
import { chatBlock, connectedRepositories, directText, permits, sizeOf, transferProgress } from "@/lib/remote/protocol";
import { connectionLabel, exchange, reconnect, useComputers, takeComputerSync } from "@/lib/stores/remote-computers";
import { AgentComposer, type ComposerActions } from "./AgentComposer";
import { AgentTranscript } from "./AgentTranscript";
import { useComputerAccess } from "./RemoteConversation";
import { RemoteSendReview } from "./RemoteSendReview";
import { ConnectedReview } from "./ConnectedReview";
import { TransferStatus } from "../Panels/ConnectPanel/ComputersView";

const rowCache=new WeakMap<Item,{key:string;rows:TranscriptItem[]}>();
export function transcriptItems(history: Item[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  for (const job of history.slice().reverse()) {
    const key=JSON.stringify([job.state,job.seq,job.progress,job.error,job.text.length,job.stages?.at(-1)]);
    const cached=rowCache.get(job);
    if(cached?.key===key){items.push(...cached.rows);continue;}
    const start=items.length;
    const turnId = job.id;
    const sending = !job.accepted && ["sending","waiting","receiving"].includes(job.state);
    const progress = transferProgress(job.files, job.progress, job.reused);
    const files = job.files.map((f,n) => f.path + (sending ? " · "+progress[n]+"%" : "")).join(", ");
    items.push({kind:"user",id:turnId+"-user",turnId,at:job.at ?? 0,
      text:job.prompt + (files ? "\n\n📎 " + files : ""),context:[],media:[]});
    job.stages?.forEach((title,n) => items.push({
      kind:"tool",id:turnId+"-"+n,turnId,title,toolKind:"execute",locations:[],content:[],
      rawInput:null,rawOutput:null,status:n !== job.stages!.length-1 ? "completed" : job.state==="running" ? "in_progress" : job.state==="failed" ? "failed" : "completed",
    }));
    if (job.text) items.push({kind:"message",id:turnId+"-reply",turnId,text:job.text});
    const message = job.error || (job.state === "cancelled" ? "Stopped" : job.state === "accepted" ? "Received · Replies off" : "");
    if (message) items.push({kind:"message",id:turnId+"-status",turnId,text:message});
    rowCache.set(job,{key,rows:items.slice(start)});
  }
  return items;
}

type Review = { linked?:string; config?:RemoteTurnConfiguration; paths:string[]; prompt:string; resolve:(ok:boolean)=>void; task?:ComputerTask; repo:string };
const modes = {chat:"Chat",code:"Code",check:"Code and check",commit:"Code, review and commit",publish:"Complete workflow"};
type Mode = keyof typeof modes;
export function ConnectedChat({providerPicker,peer,owner,session,scope,project,repos:available,visible,focusNonce,composer,disabled,onDirty}:{
  providerPicker:React.ReactNode;peer:string;owner:string;session:SessionState;scope:string;project:string;repos:string[];visible:boolean;
  focusNonce:number;composer:Ref<ComposerActions>;disabled:boolean;onDirty:(v:boolean)=>void;
}) {
  const execution=useComposerExecution(owner,peer);
  useEffect(()=>visible?watchConversation(owner,peer):undefined,[owner,peer,visible]);
  useComputers(()=>JSON.stringify([exchange.links.has(peer),exchange.device(peer)?.revision,exchange.capabilities.get(peer),exchange.readiness.get(peer),
    exchange.history.filter(i=>i.peer===peer && (i.owner===owner || i.returnFor)).map(i=>[i.id,i.state,i.progress,i.pending?.[0]?.id,i.decision,i.stages?.length,i.stages?.at(-1)])]));
  const id = scope+"-connected";
  const repos = connectedRepositories(project, available);
  const d = exchange.device(peer), caps = exchange.capabilities.get(peer), ready = exchange.readiness.get(peer);
  const jobs = exchange.history.filter(i=>i.peer === peer && i.owner === owner);
  const active = activeConnectedJob(jobs);
  const [selection,setRepo] = useState(()=>workspaces.rows.find(r=>r.peer===peer&&r.ready&&r.owners.includes(owner)&&
    (r.repo===project||repos.includes(r.repo)))?.repo??jobs.find(i=>i.repo && (i.repo===project || repos.includes(i.repo)))?.repo);
  const selected = selection && (selection===project || repos.includes(selection)) ? selection : undefined;
  const access = useComputerAccess(caps?.sync ? selected ?? project : null, selected ? [] : repos);
  const repo = selected ?? access?.repo ?? project;
  const feedback=useComputers(()=>workspaces.selected(peer,repo,owner)?.feedback);
  const linkedId=useComputers(()=>workspaces.selected(peer,repo,owner)?.id);
  const linked=linkedId?workspaces.selected(peer,repo,owner):undefined;
  const restriction = linked?undefined:access?.reason;
  const [includeProject,setIncludeProject] = useState(false);
  const profileKey = "computer-workflow:" + JSON.stringify([peer, project, repo]);
  type Profile = { mode:Mode; branch:string };
  const loadProfile = (): Profile => {
    const previous = jobs.find(i=>i.task && i.repo===repo && i.task.mode in modes)?.task?.mode;
    const saved = readState<Partial<Profile> | null>(profileKey, null);
    const choice = saved?.mode ?? previous;
    return {mode:choice && Object.hasOwn(modes, choice) ? choice as Mode : "chat",
      branch:typeof saved?.branch === "string" ? saved.branch : ""};
  };
  const [profile,setProfile] = useState(()=>({key:profileKey,...loadProfile()}));
  const current = profile.key === profileKey ? profile : loadProfile();
  const {mode,branch} = current;
  const choose = (patch:Partial<Profile>) => {
    const next = {mode,branch,...patch};
    setProfile({key:profileKey,...next});
    writeState(profileKey,next);
  };
  const [branches,setBranches] = useState<string[]>([]);
  const [branchError,setBranchError] = useState("");
  useEffect(()=>{
    let cancelled=false;
    setBranches([]); setBranchError("");
    if (caps?.sync && !restriction && access) {
      void listBranches(repo).then(rows=>{
        if (!cancelled) setBranches(rows.filter(row=>row.kind==="local").map(row=>row.name));
      },()=>{ if (!cancelled) setBranchError("Cannot list branches. Verify the repository and origin."); });
    }
    return ()=>{cancelled=true;};
  },[repo,restriction,caps?.sync,access]);
  const [error,setError] = useState("");
  const [pending,setPending] = useState(false);
  const [review,setReview] = useState<Review>();
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{ mounted.current=false; }; },[]);
  const offline = !exchange.links.has(peer);
  const connection=useComputers(()=>d ? connectionLabel(d) : "Agent unavailable");
  const blocked = !d || offline ? connection : execution && !exchange.catalogs.has(peer) ? "Waiting for current computer settings" : execution?.issue ?? "";
  const issue = blocked || (d && !permits(d,"sendPrompt") ? "Enable Send chats in Connect" : chatBlock(ready));
  const latest = jobs[0];
  const planJob = jobs.find(job => !job.task && job.config?.workMode === "plan" && job.state === "done");
  const planText = planJob?.text;
  const planId = planJob?.id;
  const [editing, setEditing] = useState<{id:string; text:string}>();
  const [revision, setRevision] = useState(0);
  const plan = useMemo(() => {
    if (!planId || !planText || planJob?.planDraft === null) return;
    if (planJob?.planDraft !== undefined) return planJob.planDraft;
    const items = [{kind:"message",turnId:planId,text:planText}];
    return planProgress(items,planId,"plan")?.markdown ?? planMarkdown(items,planId);
  }, [planId,planText,planJob,revision]);
  const savePlan = (value: string | null) => {
    if (!planJob) return;
    planJob.planDraft = value;
    exchange.touch();
    setRevision(n => n + 1);
    setEditing(undefined);
  };
  useEffect(()=>{
    if (review && (!d || offline)) {review.resolve(false);setReview(undefined);}
  },[review,d,offline]);
  const send = async (draft:ComposerTransfer, action:ComputerMode|"chat"=mode, retry?:Item) => {
    if (!d || submitting.current || disabled) return false;
    if (issue) {setError(issue);return false;}
    if(action!=="chat" && !linked && (!access || restriction)){setError(restriction||"Checking Git…");return false;}
    if (action!=="chat" && !caps?.sync) {setError("Enable Git synchronization on the Agent or choose Chat.");return false;}
    if (action!=="chat" && caps && ["code","check","commit","publish"].includes(action)) {
      const reason = !caps.edit ? "Allow workspace editing and check the Agent’s local access mode."
        : action!=="code" && !caps.check ? "Approve verification tasks in Connect on the Agent."
        : ["commit","publish"].includes(action) && !caps.commit ? "Allow verified task commits on the Agent."
        : action==="publish" && !caps.push ? "Allow task branch pushes on the Agent." : "";
      if (reason) { setError(reason); return false; }
    }
    const rev = d.revision;
    submitting.current = true;
    setPending(true);
    setError("");
    let token:string|undefined;
    try {
      if (jobs.some(j=>j.state==="unknown")) throw Error("Waiting for a receipt. Reconnect before sending again.");
      const {paths,inline,skipped} = remoteAttachmentContext(project,draft.context,draft.media);
      const wholeProject = !linked && includeProject && !["clone","pull","status","fresh"].includes(action);
      const shortcut = execution && action === "chat" ? /^\s*\/(ask|plan)(?=\s|$)/i.exec(draft.text) : null;
      const shortcutMode = shortcut?.[1].toLowerCase();
      const config = execution ? changeSelection(execution.config, {
        copy: wholeProject,
        ...(shortcutMode === "ask" || shortcutMode === "plan" ? {workMode:shortcutMode} : {}),
      }) : undefined;
      if(config && action!=="chat" && !["clone","pull","status","fresh"].includes(action) && config.permissionMode!=="edit-project-ask")
        throw Error("Choose workspace editing for this workflow.");
      if (wholeProject && !paths.includes(project)) paths.push(project);
      if (skipped) throw Error("Remove chat or browser attachments. Those stay on this computer.");
      if (paths.length && (!permits(d,"sendFiles") || ready?.files==="deny")) throw Error("Enable file sharing on both computers or remove the attachments.");
      const text = shortcut ? draft.text.slice(shortcut[0].length) : draft.text;
      if (shortcut && !text.trim() && !inline.length && !paths.length) throw Error("Add a request after the mode command.");
      const message = [text,...inline].join("\n\n").trim() || "Review the attached files.";
      const prompt = action === "chat" && config?.workMode === "plan" && plan ? planDirective(message,"plan",plan) : message;
      if (prompt.length > 30000) throw Error("Shorten the message to 30,000 characters or attach a file.");
      if(linked&&["status","clone","pull","fresh"].includes(action))throw Error("Use the workspace status or detach before changing its base.");
      if(retry&&retry.linked!==linked?.id)throw Error("Reopen the original workspace to retry this request.");
      const task:ComputerTask|undefined = action==="chat" ? undefined : { mode:action,base:linked?.base??await computerRepository.inspect(repo,branch || undefined) };
      if (task && retry?.task && retry.accepted && ["check","commit","publish"].includes(action)) {
        if (retry.repo!==repo || task.base.head!==retry.task.base.head) throw Error("The repository or base changed. Start a new task.");
        task.retry=retry.id;
      }
      if (!mounted.current || rev!==d.revision) throw Error("Computer settings changed. Review and send again.");
      const trusted = directText(d.rules,ready,false) && (!paths.length || (ready?.files==="allow" && d.rules.sendFiles==="allow" &&
        !draft.context.some(c=>c.folder) && !paths.some(path=>path===project)));
      if (!trusted || task && action!=="status") {
        return await new Promise<boolean>(resolve=>setReview({paths,prompt,task,repo,resolve,config,linked:linked?.id}));
      }
      const selection = paths.length ? await computerFiles.prepare(project,paths) : undefined;
      token = selection?.token;
      if (!mounted.current || rev!==d.revision || ready!==exchange.readiness.get(peer)) throw Error("Connection changed. Retry sending.");
      const accepted = exchange.submit(d,owner,prompt,selection,true,undefined,task,repo,undefined,config,linked?.id);
      token=undefined;
      return await accepted;
    } catch(e) { setError(String(e)); return false; }
    finally { if (token) void computerFiles.abort(token); submitting.current=false; setPending(false); }
  };
  useEffect(()=>{
    if (!visible || !access || restriction || !caps?.sync || issue || active || pending || disabled) return;
    const action = takeComputerSync(owner,peer);
    if (action) void send({text:"Git · "+action,context:[],media:[]},action);
  },[owner,peer,visible,caps?.sync,issue,active,pending,disabled,repo,access,restriction]);
  const running = active ? { turnId:active.id, startedAt:active.at ?? Date.now(), prompt:active.prompt, context:[],
    cancelling:active.state==="stopping",workMode:active.config?.workMode ?? ("simple" as const) } : null;
  const remote:SessionState = {...session,agent:active?.config?.provider??execution?.config.provider??session.agent,key:owner+peer,items:[],running,
    historyLoaded:true,recordId:null,older:null,queue:[],plan:undefined,rewind:undefined,readingHistory:false};
  const sending = active && !active.accepted && ["sending","waiting"].includes(active.state) ? active : undefined;
  const amounts = sending && transferProgress(sending.files, sending.progress, sending.reused);
  const chipProgress = (path: string) => {
    const normalized = path.replaceAll("\\","/").toLowerCase();
    const index = sending?.files.findIndex(file => normalized === file.path.toLowerCase() ||
      normalized.endsWith("/" + file.path.toLowerCase())) ?? -1;
    return amounts?.[index];
  };
  const percent = active && sizeOf(active.files) ? Math.floor(100*active.progress/sizeOf(active.files)) : 0;
  const published = jobs.find(i=>i.task?.mode==="publish" && i.report?.ready && i.repo===repo && (!branch || i.task.base.branch===branch));
  const comparison = jobs.find(i=>i.repo===repo && i.task && i.report && (!branch || i.task.base.branch===branch));
  const decision=active?.state==="running" ? active.pending?.[0] : undefined;
  const decide=(choice:"once"|"deny"|"answer",answers:(string|null)[]|null=null)=>{
    if(active && decision)void exchange.decide(active,decision.id,choice,answers).catch(e=>setError(String(e)));
  };
  return <>
    {(issue || !execution || active) && <div id={id+"-status"} role="status" className="flex items-center gap-2 px-3 py-1 text-xs text-zinc-400">
      <span id={id+"-state"}>{decision && !offline ? "Waiting for you" : issue || active?.stages?.at(-1) || active?.state || (ready?"Legacy · Agent defaults":"Connecting…")}</span>
      {d && offline && <button id={id+"-reconnect"} onClick={()=>{try{reconnect(d);setError("");}catch(e){setError(String(e));}}} className="text-sky-400">Reconnect</button>}
    </div>}
    {linked&&(!d?.workspaceView||linked.inbox!==d.inbox)&&<div className="px-3 py-1 text-xs text-amber-400">
      Workspace access changed. Restore the original inbox and access or <button className="underline"
        disabled={!!active||pending} onClick={()=>workspaces.select(peer,repo,owner)}>detach this chat</button>.
    </div>}
    {d?.workspaceView&&<WorkspaceMenu key={peer+repo} device={d} repo={repo} id={id+"-linked-workspace"} owner={owner} disabled={!!active||pending||disabled} visible={visible}/>}
    {linked&&!!feedback?.length&&<details className="max-h-36 overflow-auto px-3 py-1 text-xs">
      <summary className="cursor-pointer">Review feedback · {feedback.length}</summary>
      {feedback.map(n=><div key={n.path} className="break-words py-1"><strong>{n.path}</strong> · {n.text}
        <button className="ml-2 text-zinc-400" onClick={()=>workspaces.comment(linked,n.path,"")}>Remove</button>
      </div>)}
      <button id={id+"-request-changes"} disabled={!!active||disabled||pending||offline} className="py-1 text-sky-400" onClick={async()=>{
        const text="Please address this review feedback in the linked workspace. Leave the result for review.\n"+
          feedback.map(n=>n.path+"\n"+n.text).join("\n\n");
        if(await send({text,context:[],media:[]},"chat")){
          for(const note of feedback)if(linked.feedback?.includes(note))workspaces.comment(linked,note.path,"");
        }
      }}>Send feedback to Agent</button>
    </details>}
    <LiveTranscript jobs={jobs} session={remote} project={project} scope={scope} visible={visible} onOpenDiff={()=>{}}
      onRetry={(text,_,context,media)=>void send({text,context,media})}/>

    {active && decision?.questions && <AgentQuestionCard key={decision.id} scope={scope} submitting={offline||disabled}
      request={{requestId:active.id+decision.id,turnId:active.id,agent:remote.agent,session:session.name,project,questions:decision.questions}}
      onSkip={()=>decide("answer")} onSubmit={(answers,note)=>decide("answer",answers.map((a,n)=>
        [...a.selected,a.other,n===answers.length-1?note:null].filter(Boolean).join("\n")||null))}/>}
    {decision?.prompt && <section id={id+"-approval"} className="mx-3 my-2 rounded border border-amber-500/40 p-3 text-xs">
      <strong id={id+"-approval-title"}>Approval requested on {d?.name}</strong>
      <pre id={id+"-preview"} className="my-2 max-h-32 overflow-auto whitespace-pre-wrap">{decision.prompt}</pre>
      <button id={id+"-allow"} disabled={offline||disabled} className="mr-4 text-sky-400" onClick={()=>decide("once")}>Allow once</button>
      <button id={id+"-deny"} disabled={offline||disabled} onClick={()=>decide("deny")}>Deny</button>
    </section>}
    <div id={id+"-operations"} className="max-h-[42%] overflow-auto px-3 text-xs">
      {jobs.filter(i=>i.changes && !i.decision).map(i=><RemoteChangesReview key={i.id} item={i} id={id+"-changes-"+i.id} project={project} disabled={disabled||!!active}/>)}
      {branchError && <p id={id+"-branch-error"} role="alert">{branchError}</p>}
      {comparison?.report && comparison.task && <div id={id+"-summary"} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 py-1 text-zinc-400">
        <span id={id+"-local-title"}>Controller</span>
        <span id={id+"-local-base"} tabIndex={0} title={comparison.task.base.head} className="truncate">{comparison.task.base.branch} · {comparison.task.base.head.slice(0,8)}{comparison.task.base.dirty ? " · Uncommitted changes" : ""}</span>
        <span id={id+"-remote-title"}>Agent</span>
        <span id={id+"-remote-base"} tabIndex={0} title={comparison.report.head} className="truncate">{comparison.report.branch} · {comparison.report.head.slice(0,8)}
          {comparison.report.behind!=null && (comparison.report.behind ? " · "+comparison.report.behind+" behind origin" :
            comparison.report.head===comparison.task.base.head ? " · Matches Controller" : " · Different commits")}
          {comparison.report.check && " · "+comparison.report.check}
        </span>
      </div>}
      {published && <ConnectedReview key={published.id} item={published} id={id} current={!active && !jobs.slice(0,jobs.indexOf(published)).some(j=>j.task && j.repo===repo && ["code","check","commit","publish"].includes(j.task.mode))} onChanges={()=>choose({mode:"publish",branch:published.task!.base.branch})}/>}
      {review && d && <RemoteSendReview device={d} owner={owner} project={project} {...review}
        sent={accepted=>void accepted.then(review.resolve)} close={()=>{setReview(undefined); if(!submitting.current) review.resolve(false);}}
        cancel={()=>{review.resolve(false);setReview(undefined);}}/>}
      {error && <p id={id+"-error"} role="alert" className="text-amber-400">{error}</p>}
      {latest?.state==="failed" && <button id={id+"-retry"} onClick={()=>{ if (!latest.files.length || (latest.task && latest.accepted)) void send({text:latest.prompt,context:[],media:[]},latest.task?.mode??"chat",latest); else setError("Check the attachments in your draft and send again."); }}>Retry</button>}
      {exchange.history.filter(i=>i.incoming && i.peer===peer && !i.prompt && (i.path || i.state==="approval" || i.state==="receiving") && jobs.some(job=>job.id===i.returnFor)).slice(0,5).map(i=><TransferStatus key={i.id} item={i}/>)}
    </div>
    <AgentComposer providerPicker={execution?providerPicker:undefined} repos={repos} actions={composer} {...{scope,project,visible,focusNonce,onDirty}} sessionId={session.key}
      disabled={disabled || pending} remote={{execution,peer,owner,progress:chipProgress,send:async draft=>{const accepted=await send(draft);if(accepted)setIncludeProject(false);return accepted;},running:!!active,stop:()=>active && exchange.cancel(active),
      plan:execution && plan && planJob && (editing?.id === planJob.id ?
        <div id={id+"-plan-editor"} className="mb-2 grid gap-2">
          <textarea id={id+"-plan-text"} aria-label="Edit remote plan" autoFocus value={editing.text} disabled={disabled || pending || !!active}
            className="h-40 resize-y rounded border border-zinc-700 bg-zinc-900 p-2 text-xs"
            onChange={e=>setEditing({id:planJob.id,text:e.target.value})} />
          <div id={id+"-plan-actions"} className="flex justify-end gap-2 text-xs">
            <button id={id+"-plan-cancel"} type="button" className="px-2" onClick={()=>setEditing(undefined)}>Cancel</button>
            <button id={id+"-plan-done"} type="button" disabled={!editing.text.trim() || disabled || pending || !!active}
              className="rounded bg-sky-600 px-2 py-1 text-white disabled:opacity-50" onClick={()=>savePlan(editing.text)}>Save plan</button>
          </div>
        </div> :
        <AgentPlan key={planJob.id} id={id+"-plan"} project={null} isolated filename={planFileName(session.name)}
          markdown={plan} busy={pending || !!active || disabled} building={false} workMode={execution.config.workMode}
          disabled={!!issue} onEdit={()=>setEditing({id:planJob.id,text:plan})} onDiscard={()=>savePlan(null)}
          onBuild={()=>{
            if (mode !== "chat" || execution.config.workMode !== "agent" || execution.config.permissionMode !== "edit-project-ask") {
              setError("To build this plan, choose Chat, Agent mode and workspace editing on this computer.");
              return;
            }
            void send({text:planDirective("Build this plan in the selected remote workspace.","agent",plan,true),context:[],media:[]},"chat");
          }} />),
      queue:jobs.filter(i=>i.state==="queued").reverse().map(i=><div id={id+"-queued-"+i.id} key={i.id} className="flex items-center gap-2 px-1 py-1 text-xs text-zinc-400">
      <span id={id+"-queued-name-"+i.id} className="min-w-0 flex-1 truncate">Queued · {i.prompt}</span>
      <button id={id+"-cancel-"+i.id} type="button" className="shrink-0 hover:text-zinc-100" aria-label={"Cancel queued message: "+i.prompt.slice(0,60)} disabled={disabled||offline} onClick={()=>exchange.cancel(i)}>Cancel</button>
    </div>),
      controls:<details id={id+"-workspace"} className="w-full"><summary id={id+"-summary-toggle"} className="cursor-pointer py-1 hover:text-zinc-200">Workspace · {mode!=="chat"?modes[mode]:linked?"Linked chat":includeProject?"Project copy":"Chat only"}</summary><div id={id+"-choices"} className="flex flex-wrap items-center gap-2 pb-2">
        {execution && <button id={id+"-defaults"} type="button" className="hover:text-zinc-100" onClick={()=>{execution.saveDefault();setError("");}}>Save as computer defaults</button>}
        {!linked && d && permits(d,"sendFiles") && <label id={id+"-project-label"} className="flex items-center gap-1" title="Review the filtered project before sending">
          <input id={id+"-include-project"} type="checkbox" disabled={pending} checked={includeProject}
            onChange={e=>setIncludeProject(e.target.checked)}/>Project copy
        </label>}
        {sending && !!sending.files.length && <span id={id+"-progress"} role="status">{percent}% transferred</span>}
        {caps?.sync && <select id={id+"-repo"} aria-label="Repository" title={repo} className="max-w-40 bg-zinc-900" value={repo} disabled={pending || !!active} onChange={e=>{setRepo(e.target.value);setIncludeProject(false);setError("");}}>
            {[...new Set([project,...repos])].map((r,n)=><option id={id+"-repo-"+n} key={r} value={r} title={r}>{r===project ? r.split(/[\\/]/).pop() : r.slice(project.length).replace(/^[\\/]/,"")}</option>)}
          </select>}
        {caps?.sync && !restriction && (access||linked) ? <>
          {!linked&&<>
          <select id={id+"-base"} aria-label="Base branch" title="Choose a published local branch. Switch to it before approving a merge." className="max-w-36 bg-zinc-900"
            value={branch} disabled={pending || !!active} onChange={e=>choose({branch:e.target.value})}>
            <option id={id+"-base-current"} value="">Current branch</option>
            {branch && !branches.includes(branch) && <option id={id+"-base-missing"} disabled value={branch}>{branch} · Check branch</option>}
            {branches.map((name,n)=><option id={id+"-base-"+n} key={name} value={name}>{name}</option>)}
          </select>
          <select id={id+"-sync"} aria-label="Synchronize repository" value="" disabled={!!issue||pending||!!active} className="max-w-32 bg-zinc-900"
            onChange={e=>{const action=e.target.value as ComputerMode; void send({text:"Git · "+action,context:[],media:[]},action);}}>
            <option id={id+"-sync-title"} value="">Sync…</option>
            {Object.entries({status:"Check sync",clone:"Clone on Agent",pull:"Pull latest",fresh:"Fresh clone"}).map(([k,v])=><option id={id+"-"+k} key={k} value={k}>{v}</option>)}
          </select>
          </>}
          <select id={id+"-mode"} aria-label="Auto workflow" value={mode} className="max-w-40 bg-zinc-900" disabled={pending} onChange={e=>choose({mode:e.target.value as Mode})}>
            {Object.entries(modes).map(([k,v],n)=><option id={id+"-"+k} key={k} value={k} disabled={n>0&&!caps.edit||n>1&&!caps.check||n>2&&!caps.commit||n>3&&!caps.push}>{v}</option>)}
          </select>
        </> : <span id={id+"-setup"}>{restriction || "Git sync unavailable"}</span>}
        {mode!=="chat" && <button id={id+"-chat"} onClick={()=>choose({mode:"chat"})}>Chat only</button>}
      </div></details>}}/>
  </>;
}

export function LiveTranscript({jobs,session,...props}:React.ComponentProps<typeof AgentTranscript>&{jobs:Item[]}) {
  useRemoteText(jobs);
  return <AgentTranscript {...props} session={{...session,items:transcriptItems(jobs)}}/>;
}
