import { useEffect, useRef, useState, type Ref } from "react";
import type { ComputerMode, ComputerTask } from "../../../../types/git";
import type { SessionState, TranscriptItem } from "@/lib/stores/agents";
import { remoteAttachmentContext } from "@/lib/agent-context";
import { readState, writeState } from "@/lib/workspace-state";
import { computerFiles, computerRepository, listBranches } from "@/lib/git-client";
import type { ComposerTransfer } from "@/lib/composer-transfer";
import type { Item } from "@/lib/remote/exchange";
import { chatBlock, connectedRepositories, directText, permits, sizeOf, transferProgress } from "@/lib/remote/protocol";
import { exchange, reconnect, useComputers, takeComputerSync } from "@/lib/stores/remote-computers";
import { AgentComposer, type ComposerActions } from "./AgentComposer";
import { AgentTranscript } from "./AgentTranscript";
import { useComputerAccess } from "./RemoteConversation";
import { RemoteSendReview } from "./RemoteSendReview";
import { ConnectedReview } from "./ConnectedReview";
import { TransferStatus } from "../Panels/ConnectPanel/ComputersView";

export function transcriptItems(history: Item[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  for (const job of history.slice().reverse()) {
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
  }
  return items;
}

type Review = { paths:string[]; prompt:string; resolve:(ok:boolean)=>void; task?:ComputerTask; repo:string };
const modes = {chat:"Chat",code:"Code",check:"Code and check",commit:"Code, review and commit",publish:"Complete workflow"};
type Mode = keyof typeof modes;
export function ConnectedChat({peer,owner,session,scope,project,repos:available,visible,focusNonce,composer,disabled,onDirty}:{
  peer:string;owner:string;session:SessionState;scope:string;project:string;repos:string[];visible:boolean;
  focusNonce:number;composer:Ref<ComposerActions>;disabled:boolean;onDirty:(v:boolean)=>void;
}) {
  useComputers(s=>s.version);
  const id = scope+"-connected";
  const repos = connectedRepositories(project, available);
  const d = exchange.device(peer), caps = exchange.capabilities.get(peer), ready = exchange.readiness.get(peer);
  const jobs = exchange.history.filter(i=>i.peer === peer && i.owner === owner);
  const active = jobs.find(i=>["waiting","queued","running","stopping","sending"].includes(i.state));
  const [selection,setRepo] = useState(jobs.find(i=>i.repo && (i.repo===project || repos.includes(i.repo)))?.repo);
  const selected = selection && (selection===project || repos.includes(selection)) ? selection : undefined;
  const access = useComputerAccess(selected ?? project, selected ? [] : repos);
  const repo = selected ?? access?.repo ?? project;
  const restriction = access?.reason;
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
  const blocked = !d ? "Agent unavailable" : offline ? "Offline" : restriction ?? "Checking Git…";
  const issue = blocked || (d && !permits(d,"sendPrompt") ? "Enable Send chats in Connect" : chatBlock(ready));
  const latest = jobs[0];
  useEffect(()=>{
    if (review && (!d || offline)) {review.resolve(false);setReview(undefined);}
  },[review,d,offline]);
  const send = async (draft:ComposerTransfer, action:ComputerMode|"chat"=mode, retry?:Item) => {
    if (!d || submitting.current || disabled) return false;
    if (issue) {setError(issue);return false;}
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
      const wholeProject = includeProject && !["clone","pull","status","fresh"].includes(action);
      if (wholeProject && !paths.includes(project)) paths.push(project);
      if (skipped) throw Error("Remove chat or browser attachments. Those stay on this computer.");
      if (paths.length && (!permits(d,"sendFiles") || ready?.files==="deny")) throw Error("Enable file sharing on both computers or remove the attachments.");
      const prompt = [draft.text,...inline].join("\n\n").trim() || "Review the attached files.";
      const task:ComputerTask|undefined = action==="chat" ? undefined : { mode:action,base:await computerRepository.inspect(repo,branch || undefined) };
      if (task && retry?.task && retry.accepted && ["check","commit","publish"].includes(action)) {
        if (retry.repo!==repo || task.base.head!==retry.task.base.head) throw Error("The repository or base changed. Start a new task.");
        task.retry=retry.id;
      }
      if (!mounted.current || rev!==d.revision) throw Error("Computer settings changed. Review and send again.");
      const trusted = directText(d.rules,ready,false) && (!paths.length || (ready?.files==="allow" && d.rules.sendFiles==="allow" &&
        !draft.context.some(c=>c.folder) && !paths.some(path=>path===project)));
      if (!trusted || task && action!=="status") {
        return await new Promise<boolean>(resolve=>setReview({paths,prompt,task,repo,resolve}));
      }
      const selection = paths.length ? await computerFiles.prepare(project,paths) : undefined;
      token = selection?.token;
      if (!mounted.current || rev!==d.revision || ready!==exchange.readiness.get(peer)) throw Error("Connection changed. Retry sending.");
      const accepted = exchange.submit(d,owner,prompt,selection,true,undefined,task,repo);
      token=undefined;
      return await accepted;
    } catch(e) { setError(String(e)); return false; }
    finally { if (token) void computerFiles.abort(token); submitting.current=false; setPending(false); }
  };
  useEffect(()=>{
    if (!visible || !caps?.sync || issue || active || pending || disabled) return;
    const action = takeComputerSync(owner,peer);
    if (action) void send({text:"Git · "+action,context:[],media:[]},action);
  },[owner,peer,visible,caps?.sync,issue,active,pending,disabled,repo]);
  const running = active ? { turnId:active.id, startedAt:active.at ?? Date.now(), prompt:active.prompt, context:[],
    cancelling:active.state==="stopping",workMode:"simple" as const } : null;
  const remote:SessionState = {...session,key:owner+peer,items:transcriptItems(jobs),running,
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
  const provider = caps?.provider || "Remote";
  return <>
    <div id={id+"-status"} role="status" className="flex flex-wrap items-center gap-2 px-3 py-1 text-xs text-zinc-400">
      <span id={id+"-device"}>{d?.name} · {provider} · {latest?.model || "Agent default"} · {(active?.edit ?? caps?.edit) ? "Workspace edits" : "Read only"}</span>
      <span id={id+"-state"}>{issue || (active ? active.stages?.at(-1) || active.state : caps ? "Connected" : "Legacy · Single turn")}</span>
      {d && offline && <button id={id+"-reconnect"} onClick={()=>reconnect(d)} className="text-sky-400">Reconnect</button>}
    </div>
    <AgentTranscript session={remote} project={project} scope={scope} visible={visible} onOpenDiff={()=>{}}
      onRetry={(text,_,context,media)=>void send({text,context,media})}/>
    <div id={id+"-operations"} className="max-h-[42%] overflow-auto px-3 text-xs">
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
      {exchange.history.filter(i=>i.incoming && i.peer===peer && !i.prompt && i.path && jobs.some(job=>job.id===i.returnFor)).slice(0,5).map(i=><TransferStatus key={i.id} item={i}/>)}
    </div>
    <AgentComposer repos={repos} actions={composer} {...{scope,project,visible,focusNonce,onDirty}} sessionId={session.key}
      disabled={disabled || pending} remote={{peer,owner,progress:chipProgress,send:async draft=>{const accepted=await send(draft);if(accepted)setIncludeProject(false);return accepted;},running:!!active,stop:()=>active && exchange.cancel(active),
      controls:<>
        {d && permits(d,"sendFiles") && <label id={id+"-project-label"} className="flex items-center gap-1" title="Review the filtered project before sending">
          <input id={id+"-include-project"} type="checkbox" disabled={pending} checked={includeProject}
            onChange={e=>setIncludeProject(e.target.checked)}/>Include project
        </label>}
        {sending && !!sending.files.length && <span id={id+"-progress"} role="status">{percent}% transferred</span>}
        {(caps?.sync || repos.length>0) && <select id={id+"-repo"} aria-label="Repository" title={repo} className="max-w-40 bg-zinc-900" value={repo} disabled={pending || !!active} onChange={e=>{setRepo(e.target.value);setIncludeProject(false);setError("");}}>
            {[...new Set([project,...repos])].map((r,n)=><option id={id+"-repo-"+n} key={r} value={r} title={r}>{r===project ? r.split(/[\\/]/).pop() : r.slice(project.length).replace(/^[\\/]/,"")}</option>)}
          </select>}
        {caps?.sync ? <>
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
          <select id={id+"-mode"} aria-label="Auto workflow" value={mode} className="max-w-40 bg-zinc-900" disabled={pending} onChange={e=>choose({mode:e.target.value as Mode})}>
            {Object.entries(modes).map(([k,v],n)=><option id={id+"-"+k} key={k} value={k} disabled={n>0&&!caps.edit||n>1&&!caps.check||n>2&&!caps.commit||n>3&&!caps.push}>{v}</option>)}
          </select>
        </> : <button id={id+"-setup"} onClick={()=>choose({mode:"chat"})} title="Configure Git workflows in Connect on the Agent.">Use chat · Git unavailable</button>}
      </>}}/>
  </>;
}
