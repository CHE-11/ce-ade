import {useEffect,useRef,useState,type ReactNode} from "react";
import {ChevronLeft, Folder, RefreshCw, FileText} from "lucide-react";
import type {WorkspaceMethod,WorkspacePage,WorkspacePreview,WorkspaceStatus} from "../../../../types/git";
import type {Linked} from "@/lib/remote/workspaces";
import type {Device} from "@/lib/remote/exchange";
import {exchange,useComputers,workspaces} from "@/lib/stores/remote-computers";
import {useEditor,type ChangesTab} from "@/lib/stores/editor";
import {Button} from "../Button";
import {computerRepository} from "@/lib/git-client";

const field="h-6 min-w-0 max-w-full truncate rounded border border-zinc-700 bg-zinc-900 px-1 text-xs text-zinc-200";
const link="min-w-0 truncate rounded px-1 py-0.5 text-sky-400 hover:bg-zinc-800 focus-visible:ring-1 disabled:text-zinc-500";
const line="flex min-w-0 flex-wrap items-center gap-1.5";
const label=(r:Linked)=>[exchange.device(r.peer)?.name,r.base.branch,r.id.slice(0,8),r.incoming?"Incoming":r.transfer?"Paused":null].filter(Boolean).join(" · ");
export function openWorkspace(row:Linked,target?:string){
  useEditor.getState().openChanges({mode:"workspace",repo:row.repo,slot:row.slot,target});
}
function useRows(repo?:string|null){
  useComputers(s=>exchange.devices.some(d=>d.owner&&d.workspaceView)?s.version:-1);
  return workspaces.rows.filter(r=>{
    const d=exchange.device(r.peer);
    return d?.owner&&d.workspaceView&&d.inbox===r.inbox&&r.repo===repo;
  });
}
function useWatch(row?:Linked,visible=true){
  useEffect(()=>row?.ready&&visible?workspaces.watch(row):undefined,[row,row?.ready,visible]);
}
function useOperation(){
  const [issue,setIssue]=useState(""),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  const run=async (work:()=>Promise<unknown>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setIssue("");
    try{await work();}catch(e){setIssue(e instanceof Error?e.message:String(e));}
    finally{lock.current=false;setBusy(false);}
  };
  return {run,busy,issue:issue&&<p className="w-full break-words text-amber-400" role="alert">{issue}</p>};
}
function status(s?:WorkspaceStatus){
  if(!s)return "Checking…";
  return s.branch+" · "+s.head.slice(0,8)+" · "+s.changes.length+" changed"+(s.ahead!==undefined?" · "+s.ahead+" ahead":"")+(s.behind!==undefined?" · "+s.behind+" behind":"");
}
function State({row}:{row:Linked}){
  return <div className="grid min-w-0 gap-0.5 text-zinc-400">
    {row.stale&&<span role="status" className="text-amber-400">Stale · {row.last?"Last update "+new Date(row.last).toLocaleString():"Waiting for Agent"}</span>}
    {row.problem&&<p role="alert" className="break-words text-amber-400">{row.problem}</p>}
    {row.ready&&<>
      <span className="break-all">Controller · {status(row.local)}</span>
      <span className="break-all">Agent · {status(row.agent)}</span>
      <span>Origin · {row.local?.origin?row.local.origin.slice(0,8)+" at last fetch":"No tracking branch"}</span>
    </>}
  </div>;
}

export function WorkspaceMenu({device,repo,id,owner,visible,disabled}:{device:Device;repo:string;id:string;owner:string;visible:boolean;disabled?:boolean}){
  const rows=useRows(repo).filter(r=>r.peer===device.id);
  const row=workspaces.selected(device.id,repo,owner);
  const [draft,setDraft]=useState<Linked>();
  const op=useOperation();
  const access=workspaces.available(device);
  useWatch(row,visible);
  const locked=disabled||op.busy||row?.busy;
  return <div id={id} className="max-h-[40%] min-w-0 overflow-auto border-b border-zinc-800 px-3 py-1 text-xs">
    <div className={line}>
      <select className={field+" max-w-64 flex-1"} aria-label="Switch workspace" disabled={locked} value={draft?.id??row?.id??""}
        onChange={e=>{
          const next=rows.find(r=>r.id===e.target.value);
          setDraft(next&&!next.ready?next:undefined);
          if(!next||next.ready)workspaces.select(device.id,repo,owner,next?.id);
        }}>
        <option value="">Separate chat workspace</option>
        {rows.map(r=><option key={r.id} value={r.id}>{label(r)}</option>)}
      </select>
      {row&&<button className={link} onClick={()=>openWorkspace(row)}>{row.incoming?"Review incoming":row.stale?"Last known changes":(row.agent?.changes.length??0)+" changes"}</button>}
      {access.send&&<button id={id+"-new"} className={link} title="Prepare a new isolated workspace from this checkout" disabled={locked} onClick={()=>void op.run(async()=>setDraft(await workspaces.prepare(device,repo)))}>
        {op.busy?"Preparing…":row?"New isolated workspace":"Send local work"}
      </button>}
      {!access.view&&<span className="text-amber-400">{exchange.links.has(device.id)?"Enable linked workspaces on both computers in Connect.":"Offline · showing saved workspaces"}</span>}
      {access.view&&!access.send&&!row&&<span>Enable handoffs and allow file sending and receiving in Connect.</span>}
    </div>
    {draft?.transfer&&<div className="grid gap-1 py-2">
      <span className="break-all">{repo} · {draft.base.branch} at {draft.base.head.slice(0,8)}</span>
      <span>{draft.transfer.package.commits} commits · {draft.transfer.package.files} working changes · {Math.ceil(draft.transfer.package.size/1024)} KiB · {draft.transfer.package.excluded} excluded changes</span>
      <p className="text-zinc-400">Send saved files, staged edits and unpublished history to a new copy on {device.name}. Check for secrets. Unsaved editor text stays here.</p>
      <div className={line}>
        <Button id={id+"-back"} size="xs" disabled={locked||draft.busy} onClick={()=>setDraft(undefined)}>Back</Button>
        <Button id={id+"-send"} size="xs" variant="primary" disabled={locked||draft.busy||!access.send} onClick={()=>void op.run(async()=>{await workspaces.resume(draft,owner);setDraft(undefined);})}>
          {draft.busy?"Sending "+Math.floor(draft.transfer.offset*100/draft.transfer.package.size)+"%":draft.transfer.offset?"Resume handoff":"Send to Agent"}
        </Button>
      </div>
    </div>}
    {op.issue}
  </div>;
}

function WorkspaceChooser({repo}:{repo:string}){
  const rows=useRows(repo);
  const peers=exchange.devices.filter(d=>d.owner&&d.workspaceView);
  return <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-xs">
    <h2 className="font-medium">Agent workspaces</h2>
    <p className="break-all text-zinc-400">{repo}</p>
    {!peers.length&&<p>Pair an Agent in Connect and enable linked workspaces on both computers.</p>}
    {peers.map(d=><div key={d.id} className="grid min-w-0 gap-1">
      <h3 className="font-medium">{d.name}</h3>
      <WorkspaceMenu device={d} repo={repo} id={"workspace-choose-"+d.id} owner={"workspace:"+repo} visible/>
      {rows.filter(row=>row.peer===d.id&&row.ready).map(row=>
        <button className={link+" text-left"} title={label(row)} key={row.slot} onClick={()=>openWorkspace(row)}>{label(row)}</button>)}
    </div>)}
  </div>;
}

export function WorkspacePicker({repo}:{repo?:string}){
  const rows=useRows(repo).filter(r=>r.ready);
  if(!repo||repo==="*"||!exchange.devices.some(d=>d.owner&&d.workspaceView))return null;
  return <select className={field+" max-w-36"} aria-label="Open Agent changes" value="" onChange={e=>{const row=rows.find(r=>r.slot===e.target.value);if(row)openWorkspace(row);else useEditor.getState().openChanges({mode:"workspace",repo,slot:"choose"});}}>
    <option value="">Agent changes…</option>
    <option value="choose">Manage workspaces…</option>
    {rows.map(row=><option key={row.slot} value={row.slot}>{label(row)}</option>)}
  </select>;
}

export function WorkspaceSwitch({repo,children,explorer=false,visible,disabled}:{repo?:string|null;children:ReactNode;explorer?:boolean;visible:boolean;disabled?:boolean}){
  const rows=useRows(repo).filter(r=>r.ready);
  const [slot,choose]=useState("");
  const row=disabled?undefined:rows.find(r=>r.slot===slot);
  useWatch(row,visible);
  return <>
    {!disabled&&repo&&(rows.length>0||!explorer&&exchange.devices.some(d=>d.owner&&d.workspaceView))&&<div className="flex shrink-0 items-center gap-1 border-b border-zinc-800 px-2 py-1 text-xs">
      <select className={field+" flex-1"} aria-label={explorer?"Explorer computer":"Source control computer"} value={row?.slot??""} onChange={e=>e.target.value==="choose"?useEditor.getState().openChanges({mode:"workspace",repo,slot:"choose"}):choose(e.target.value)}>
        <option value="">This computer</option>
        <option value="choose">Manage workspaces…</option>
        {rows.map(r=><option key={r.slot} value={r.slot}>{label(r)}</option>)}
      </select>
      {row&&<button className={link} onClick={()=>openWorkspace(row)}>Review</button>}
    </div>}
    <div className={row?"hidden":"contents"}>{children}</div>
    {row&&<section key={row.slot} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto px-2 py-2 text-xs">
      <State row={row}/>
      {explorer?<Directory row={row}/>:<Changes row={row} choose={path=>openWorkspace(row,path)}/>}
    </section>}
  </>;
}
function Directory({row}:{row:Linked}){
  const [path,setPath]=useState(""),[offset,page]=useState(0);
  const [result,set]=useState<WorkspacePage>(),[error,fail]=useState("");
  const rev=row.agent?.revision;
  useEffect(()=>{
    let live=true;
    if(!row.stale)void Promise.resolve().then(()=>workspaces.read<WorkspacePage>(row,{op:"list",path,offset}))
      .then(v=>{if(live){set(v);fail("");}},e=>{if(live)fail(String(e));});
    return ()=>{live=false;};
  },[path,offset,rev,row,row.stale]);
  const go=(next:string,index=0)=>{set(undefined);setPath(next);page(index);};
  return <div className="grid gap-1">
    {path&&<button className={link+" flex items-center"} onClick={()=>go(path.split("/").slice(0,-1).join("/"))}><ChevronLeft size={14}/> {path}</button>}
    {error&&<span role="alert">{error}</span>}
    {result?.entries.map(f=><button key={f.path} title={f.path} disabled={row.stale} className="flex min-w-0 items-center gap-1.5 truncate rounded px-1 py-1 hover:bg-zinc-800"
      onClick={()=>f.directory?go(f.path):openWorkspace(row,f.path)}>
      {f.directory?<Folder size={14}/>:<FileText size={14}/>}<span className="truncate">{f.path.split("/").pop()}</span>
    </button>)}
    {result?.entries.length===0&&<span>No shared files in this folder.</span>}
    {offset>0&&<button className={link} onClick={()=>go(path,offset-100)}>Previous page</button>}
    {result?.more&&<button className={link} onClick={()=>go(path,offset+100)}>Next page</button>}
  </div>;
}
function Changes({row,choose,selected}:{row:Linked;choose:(path:string)=>void;selected?:string}){
  return <div className="grid min-w-0 content-start gap-0.5">
    {!!row.agent?.committed?.length&&<details open>
      <summary className="cursor-pointer py-1">Committed on Agent · {row.agent.committed.length}</summary>
      {row.agent.committed.map(p=><button key={p} className={link+" block w-full text-left"} title={p} onClick={()=>choose(p)}>{p}</button>)}
    </details>}
    {row.agent?.changes.length===0&&<span className="p-1 text-zinc-400">No uncommitted Agent changes.</span>}
    {!!row.agent?.changes.length&&<span className="px-1.5 text-zinc-400">Index · Working tree</span>}
    {row.agent?.changes.map(c=><button key={c.path} aria-pressed={selected===c.path} title={(c.old?c.old+" → ":"")+c.path}
      className="flex min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-zinc-800 aria-pressed:bg-zinc-800" onClick={()=>choose(c.path)}>
      <code className="whitespace-pre text-sky-400" title={c.code==="??"?"Untracked":c.code.includes("U")||["AA","DD"].includes(c.code)?"Conflict":"Index and working tree status"}>{c.code}</code>
      <span dir="rtl" className="min-w-0 truncate text-left"><bdi>{c.path}</bdi></span>
    </button>)}
  </div>;
}

export function WorkspaceDocument({tab}:{tab:ChangesTab}){
  const row=useRows(tab.repo).find(r=>r.slot===tab.slot);
  useWatch(row);
  if(tab.slot==="choose"&&tab.repo)return <WorkspaceChooser key={tab.repo} repo={tab.repo}/>;
  if(!row?.ready)return <p className="p-4 text-xs">Workspace unavailable. Check the paired computer and inbox in Connect.</p>;
  return <WorkspaceReviewPanel row={row} tab={tab}/>;
}
const methods:Record<WorkspaceMethod,string>={apply:"Apply as edits",ff:"Fast-forward",merge:"Merge commit",squash:"Squash",pick:"Cherry-pick"};
function WorkspaceReviewPanel({row,tab}:{row:Linked;tab:ChangesTab}){
  const op=useOperation();
  const [target,setTarget]=useState(tab.target??"");
  const [view,setView]=useState("diff");
  const [mode,choose]=useState<WorkspaceMethod>(row.review?.method??"apply");
  const [commit,pick]=useState("");
  const [path,select]=useState("");
  const [approval,approve]=useState("");
  const [message,setMessage]=useState("");
  const [selected,mark]=useState<string[]>([]);
  const [showReview,toggle]=useState(!!row.incoming);
  const d=exchange.device(row.peer)!;
  const incoming=row.incoming;
  const review=row.review;
  const busy=row.busy||op.busy;
  const access=workspaces.available(d);
  const live=target||row.agent?.changes[0]?.path||"";
  const chosen=review?.paths.includes(path)?path:review?.conflicts[0]??review?.paths[0]??"";
  const choosePath=(p:string)=>{setTarget(p);setView(row.agent?.committed?.includes(p)?"all":"diff");toggle(false);};
  useEffect(()=>{
    if(tab.target){setTarget(tab.target);setView(row.agent?.committed?.includes(tab.target)?"all":row.agent?.changes.some(c=>c.path===tab.target)?"diff":"file");toggle(false);}
  },[tab.nonce,tab.target]);
  const action=async()=>{
    setMessage("");approve("");mark([]);select("");
    if(row.transfer)await workspaces.resume(row);
    else await workspaces.bring(row);
    toggle(true);
  };
  const integrate=async()=>{
    if(!review||review.token!==approval)return;
    if(Object.values(useEditor.getState().docs).some(doc=>doc.dirty))throw Error("Save open editor changes before applying, then review again.");
    await workspaces.apply(row,review);
    setMessage("Applied to "+review.branch);approve("");toggle(false);
    window.dispatchEvent(new CustomEvent("ce-ade-merged-repository",{detail:row.repo}));
  };
  return <section id={"linked-review-"+row.slot} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto text-xs">
    <header className="grid shrink-0 gap-2 border-b border-zinc-800 p-3">
      <div className={line}>
        <strong className="min-w-0 truncate font-medium" title={row.repo}>{label(row)}</strong>
        <button className={link} onClick={()=>useEditor.getState().openChanges({mode:"git",repo:row.repo})}>This computer</button>
        <button className={link} aria-pressed={!showReview} onClick={()=>toggle(false)}>Live files</button>
        {incoming&&<button className={link} aria-pressed={showReview} onClick={()=>toggle(true)}>Incoming</button>}
        <button className={link} title="Refresh workspace" aria-label="Refresh workspace" disabled={!access.view} onClick={()=>workspaces.refresh(row)}><RefreshCw size={14}/></button>
        <Button id={"workspace-bring-"+row.slot} size="xs" disabled={busy||!access.bring} onClick={()=>void op.run(action)}>{row.transfer?
          (busy?"Transferring ":"Resume ")+Math.floor(row.transfer.offset*100/row.transfer.package.size)+"%":"Bring Agent work back"}</Button>
      </div>
      <State row={row}/>
      {message&&<span role="status">{message}</span>}
      {op.issue}
    </header>
    {incoming&&showReview?<div className="grid min-w-0 gap-2 p-3">
      <div className={line}>
        <span>Incoming · {incoming.result.head.slice(0,8)}{incoming.result.dirty?" with working changes":""}</span>
        <select className={field} aria-label="Integration method" value={mode} onChange={e=>{choose(e.target.value as WorkspaceMethod);approve("");}}>
          {Object.entries(methods).map(([value,title])=><option key={value} value={value} disabled={incoming.result.dirty&&value!=="apply"}>{title}</option>)}
        </select>
        {mode==="pick"&&<select aria-label="Incoming commit" className={field} value={commit} onChange={e=>pick(e.target.value)}>
          <option value="">Select commit</option>
          {incoming.result.commits?.map(c=><option key={c} value={c.split("\t")[0]}>{c}</option>)}
        </select>}
        <Button id={"workspace-prepare-"+row.slot} size="xs" disabled={busy||(mode==="pick"&&!commit)} onClick={()=>void op.run(async()=>{
          approve("");select("");await workspaces.review(row,mode,commit||undefined,mode==="apply"&&selected.length?selected:undefined);
        })}>Prepare review</Button>
      </div>
      {!!incoming.result.commits?.length&&<details><summary className="cursor-pointer">{incoming.result.commits.length} incoming commits</summary>
        {incoming.result.commits.map(c=><p key={c} className="break-all font-mono">{c}</p>)}</details>}
      {review&&<div className="grid min-w-0 gap-2">
        <p className="break-all">{methods[review.method]} into {review.branch} at {review.target.slice(0,8)} · {review.paths.length} changed files · {review.conflicts.length} conflicts</p>
        <div className="max-h-40 overflow-auto">{review.paths.map(p=><div key={p} className={line}>
          {mode==="apply"&&<input type="checkbox" aria-label={"Include "+p} checked={selected.includes(p)}
            onChange={e=>{approve("");mark(e.target.checked?[...selected,p]:selected.filter(x=>x!==p));}}/>}
          <button className={link+" aria-pressed:bg-zinc-800"} aria-pressed={p===chosen} title={p} onClick={()=>select(p)}>{review.conflicts.includes(p)?"Conflict · ":""}{p}</button>
        </div>)}</div>
        {selected.length>0&&mode==="apply"&&<p>Prepare review again to include only the checked files.</p>}
        {review.tree&&<CheckReview key={review.token} row={row}/>}
        {chosen&&<ReviewNote key={"note"+chosen} row={row} path={chosen}/>}
        {chosen&&<Preview key={review.token+chosen} row={row} path={chosen} view="review"/>}
        <div className={line}>
          {approval===review.token?<>
            <span>Change {review.branch} on this computer using this review?</span>
            <Button id={"workspace-cancel-"+row.slot} size="xs" disabled={busy} onClick={()=>approve("")}>Cancel</Button>
            <Button id={"workspace-apply-"+row.slot} size="xs" variant="primary" disabled={busy} onClick={()=>void op.run(integrate)}>Approve and apply</Button>
          </>:<Button id={"workspace-confirm-"+row.slot} size="xs" disabled={busy||!review.tree||!!review.conflicts.length||mode!==review.method||
            (mode==="apply"&&selected.length>0&&(selected.length!==review.paths.length||selected.some(p=>!review.paths.includes(p))))}
            onClick={()=>approve(review.token)}>{methods[review.method]}…</Button>}
          <span className="min-w-0 truncate text-zinc-400" tabIndex={0} title={review.folder}>Isolated review · {review.folder}</span>
        </div>
      </div>}
      {!review&&<p>Prepare an isolated review to compare with the current checkout. Your checkout stays untouched until you approve.</p>}
    </div>:<div className="grid min-w-0 gap-2 p-3">
      <div className="max-h-44 overflow-auto"><Changes row={row} choose={choosePath} selected={live}/></div>
      {live&&<>
        <div className={line}>
          <span className="min-w-0 truncate" title={live}>{live}</span>
          <select className={field} aria-label="Agent preview" value={view} onChange={e=>setView(e.target.value)}>
            <option value="diff">Working diff</option><option value="staged">Staged</option><option value="unstaged">Unstaged</option>
            <option value="all">Since handoff commit</option><option value="file">File · read only</option>
          </select>
        </div>
        <ReviewNote key={"note"+live} row={row} path={live}/>
        {access.files?<Preview key={live+view} row={row} path={live} view={view}/>:<span>Reconnect and allow file previews in Connect to view contents.</span>}
      </>}
    </div>}
  </section>;
}
function ReviewNote({row,path}:{row:Linked;path:string}){
  const note=row.feedback?.find(n=>n.path===path);
  const [text,edit]=useState(note?.text??"");
  const op=useOperation();
  return <details>
    <summary className="cursor-pointer text-sky-400">{note?"Review note saved":"Request changes…"}</summary>
    <textarea aria-label="Review note" maxLength={4000} value={text} onChange={e=>edit(e.target.value)}
      className="my-1 min-h-16 w-full rounded border border-zinc-700 bg-zinc-900 p-2" placeholder="Describe the change or ask the Agent to help resolve this conflict"/>
    <div className={line}>
      <button className={link} onClick={()=>void op.run(async()=>workspaces.comment(row,path,text))}>Save note</button>
      <span className="text-zinc-400">Review and send from a chat attached to this workspace.</span>
      {op.issue}
    </div>
  </details>;
}

function CheckReview({row}:{row:Linked}){
  const [checks,setChecks]=useState<Awaited<ReturnType<typeof computerRepository.checks>>>();
  const [choice,select]=useState(""),[passed,confirm]=useState("");
  const op=useOperation();
  const check=checks?.find(c=>c.id===choice);
  const review=row.review!;
  return <div className={line}>
    {!checks?<button className={link} disabled={op.busy} onClick={()=>void op.run(async()=>setChecks(await computerRepository.checks(row.repo)))}>Verify integration…</button>:
      !checks.length?<p className="text-zinc-400">No standalone project checks available.</p>:<>
        <select aria-label="Project check" className={field} value={choice} disabled={op.busy} onChange={e=>select(e.target.value)}>
          <option value="">Choose a check</option>
          {checks.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {check&&<>
          <span className="break-all">Runs incoming code locally · <code>{check.command}</code></span>
          <Button id={"workspace-check-"+row.slot} size="xs" disabled={row.busy||op.busy}
            onClick={()=>void op.run(async()=>{confirm("");await workspaces.verify(row,review,check.id);confirm(check.id);})}>
            {op.busy?"Checking…":"Approve and run check"}
          </Button>
          {passed===check.id&&<span role="status">Passed</span>}
        </>}
      </>}
    {op.issue}
  </div>;
}
function Preview({row,path,view}:{row:Linked;path:string;view:string}){
  const [value,set]=useState<WorkspacePreview>(),[error,fail]=useState(""),[manual,edit]=useState("");
  const op=useOperation();
  const [hunks,check]=useState<number[]>([]);
  const rev=view==="review"?row.review:row.agent?.revision;
  useEffect(()=>{
    let current=true;
    void Promise.resolve().then(()=>view==="review"?workspaces.inspect(row,path):
      workspaces.read<WorkspacePreview>(row,{op:"preview",path,view})).then(v=>{
      if(current){set(v);fail("");edit(v.controller??"");}
    },e=>{if(current)fail(String(e));});
    return ()=>{current=false;};
  },[row,path,view,rev]);
  if(error)return <p role="alert" className="break-all text-amber-400">{error}</p>;
  if(!value)return <span role="status">Loading preview…</span>;
  if(value.conflict)return <div className="grid min-w-0 gap-2">
    {(["base","controller","agent"] as const).map(k=><details key={k} open>
      <summary className="cursor-pointer capitalize">{k}</summary><pre className="max-h-40 overflow-auto p-1">{value[k]??"Absent, binary or too large"}</pre>
    </details>)}
    <textarea aria-label="Resolved text" className="min-h-32 rounded border border-zinc-700 bg-zinc-900 p-2 font-mono" value={manual} onChange={e=>edit(e.target.value)}/>
    <div className={line}>
      <button className={link} disabled={value.controller==null} onClick={()=>edit(value.controller??"")}>Use Controller</button>
      <button className={link} disabled={value.agent==null} onClick={()=>edit(value.agent??"")}>Use Agent</button>
      <Button id={"workspace-resolve-"+row.slot} size="xs" disabled={op.busy} onClick={()=>void op.run(()=>workspaces.resolve(row,path,manual))}>Resolve in review</Button>
      <Button id={"workspace-delete-"+row.slot} size="xs" disabled={op.busy} onClick={()=>void op.run(()=>workspaces.resolve(row,path,null))}>Delete in review</Button>
    </div>
    {op.issue}
  </div>;
  if(value.text===null)return <span>Binary or large file · text preview unavailable</span>;
  const parts=view==="review"&&row.review?.method==="apply"&&row.review.tree&&!value.text.includes("/dev/null")&&!value.text.includes("old mode ")?
    value.text.split("\n").filter(s=>s.startsWith("@@ ")):[];
  return <>
    {parts.length>1&&<div className="grid gap-1">
      {parts.map((title,n)=><label key={n} className="flex min-w-0 items-center gap-2">
        <input type="checkbox" checked={hunks.includes(n)} onChange={e=>check(e.target.checked?[...hunks,n]:hunks.filter(i=>i!==n))}/>
        <code className="truncate" title={title}>{title}</code>
      </label>)}
      <button className={link+" justify-self-start"} disabled={op.busy||!hunks.length||hunks.length===parts.length}
        onClick={()=>void op.run(()=>workspaces.hunks(row,path,hunks))}>Review only checked hunks in this file</button>
      {op.issue}
    </div>}
    <pre tabIndex={0} className="max-h-[65vh] min-w-0 overflow-auto rounded bg-zinc-950 p-2 font-mono leading-5" aria-label={"Read-only preview of "+path}>
    {value.text?value.text.split("\n").map((s,i)=><span key={i} className={view==="file"?"":s.startsWith("+")?"text-emerald-400":s.startsWith("-")?"text-red-400":s.startsWith("@@")?"text-sky-400":""}>{s+"\n"}</span>):"No text changes"}
  </pre></>;
}
