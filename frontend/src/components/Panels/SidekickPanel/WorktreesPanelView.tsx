import { useEffect, useState } from "react";
import type { CheckoutChange, WorktreeCheckout } from "../../../../../types/git";
import { changeWorktree, createWorktree, discoverRepos, listWorktrees, revealInExplorer, worktreeStatus } from "../../../lib/git-client";
import { collectRepos } from "../../../lib/tree";
import { useShallow } from "zustand/react/shallow";
import { filePath, relativeTo, sameProject } from "../../../lib/paths";
import { useEditor } from "../../../lib/stores/editor";
import { useRuns } from "../../../lib/stores/swarm";
import { useAgents } from "../../../lib/stores/agents";
import { AgentFileChange } from "../../Agent/AgentFileChange";
import { action } from "./PlanPanelView";
import { checkoutActions } from "./sidekick-model";

type Group = { repo:string; rows:WorktreeCheckout[] };
type Props = { project:string; id:string; changes:boolean; all:boolean; chat:string };

export function WorktreesPanelView({project,id,changes,all,chat}:Props) {
  const [groups,setGroups] = useState<Group[]>([]);
  const [files,setFiles] = useState<Record<string,CheckoutChange[]>>({});
  const [refresh,reload] = useState(0);
  const [errors,setErrors] = useState<string[]>([]);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [filter,setFilter] = useState("All");
  const [query,setQuery] = useState("");
  const [limit,setLimit] = useState(100);
  const [creating,setCreating] = useState(false);
  const [owner,setOwner] = useState("");
  const session = useAgents(useShallow(s=>{
    const c=s.states[owner || chat];
    return c && {agent:c.agent,name:c.name,changed:c.changed,running:c.running};
  }));
  const runs = useRuns(s=>Object.values(s).filter(r=>r.project && sameProject(r.project,project)).map(r=>r.turnId+":"+r.ended+":"+r.workers.map(w=>w.branch?.path).join()).join("|"));
  const tracked = changes && (!all || !!owner);
  useEffect(()=>{
    let cancelled = false;
    setLoading(true);
    setErrors([]);
    setFiles({});
    const fail = (error:unknown) => { if(!cancelled) setErrors(old=>[...old,String(error)]); };
    async function load() {
      const repos = collectRepos(await discoverRepos(project));
      const found:Group[] = [];
      const seen = new Set<string>();
      for(const node of repos) {
        if(cancelled) return;
        const repo = relativeTo(project,node.path);
        if(repo === null) continue;
        try {
          const rows = await listWorktrees(project,repo || ".");
          const primary = rows[0]?.path;
          if(!primary || seen.has(primary)) continue;
          seen.add(primary);
          found.push({repo:repo || ".",rows});
        } catch(e) { fail(node.name+" · "+String(e)); }
      }
      if(cancelled) return;
      setGroups(found);
      if(tracked) return;
      for(const {repo,rows} of found) for(const row of rows) {
        if(cancelled) return;
        if(row.external || row.missing || row.prunable !== null) continue;
        try {
          const list = await worktreeStatus(project,repo,row);
          if(!cancelled) setFiles(old=>({...old,[row.path]:list}));
        } catch(e) { fail(row.path+" · "+String(e)); }
      }
    }
    void load().catch(fail).finally(()=>{if(!cancelled) setLoading(false);});
    return ()=>{cancelled=true;};
  },[project,refresh,tracked,runs]);
  async function run(job:()=>Promise<void>) {
    if(busy) return;
    setBusy(true);
    try { await job(); setCreating(false); reload(n=>n+1); }
    catch(e) { setErrors([String(e)]); }
    finally { setBusy(false); }
  }
  const sessions = useAgents(s=>all && changes ? Object.values(s.states).filter(c=>Object.keys(c.changed).length).map(c=>c.key).join("\n") : "");
  const matches = (value:string)=>value.toLowerCase().includes(query.trim().toLowerCase());
  const paths = groups.flatMap(g=>g.rows.filter(r=>!r.external && !r.missing).map(r=>r.path));
  const turns = new Set(useAgents(useShallow(s=>s.states[owner||chat]?.items.flatMap(item=>item.kind==="user" ? [item.swarmId??item.turnId] : [])??[])));
  if(session?.running) turns.add(session.running.turnId);
  const workers = Object.values(useRuns.getState()).filter(r=>r.project && sameProject(r.project,project)).flatMap(r=>r.workers.map(w=>({w,r})));
  return <section id={id} className="space-y-2 py-2 text-xs break-words">
    <div id={id+"-tools"} className="flex flex-wrap gap-1">
      <button id={id+"-refresh"} className={action} disabled={busy} onClick={()=>reload(n=>n+1)}>Refresh</button>
      {!changes && <button id={id+"-create"} className={action} disabled={!groups.length || busy} onClick={()=>setCreating(!creating)}>New worktree</button>}
      {changes && all && <select id={id+"-source"} className="max-w-full bg-zinc-900 h-7 rounded px-2" value={owner} aria-label="Changes source" onChange={e=>setOwner(e.target.value)}>
        <option id={id+"-working"} value="">Working changes · all repositories</option>
        {sessions.split("\n").filter(Boolean).map((key,i)=><option id={id+"-chat-"+i} key={key} value={key}>{useAgents.getState().states[key]?.name} · chat edits</option>)}
      </select>}
      {!tracked && <select id={id+"-filter"} className="bg-zinc-900 h-7 rounded px-2" aria-label="Worktree filter" value={filter} onChange={e=>setFilter(e.target.value)}>
        {["All","Current chat","Active workers","Dirty","Locked","External"].map((f,i)=><option id={id+"-f"+i} key={f}>{f}</option>)}
      </select>}
    </div>
    <input id={id+"-search"} className="h-7 w-full rounded bg-zinc-900 px-2 py-1" type="search" placeholder="Repository, worker, branch or file" aria-label="Filter changes and worktrees" value={query} onChange={e=>setQuery(e.target.value)}/>
    {loading && <p id={id+"-loading"}>Reading repositories…</p>}
    {errors.map((e,i)=><p id={id+"-error-"+i} key={i} role="alert" className="text-amber-400">{e}</p>)}
    {creating && <form id={id+"-form"} className="grid gap-2 border-y border-zinc-800 py-2" onSubmit={e=>{
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const read = (key:string)=>String(data.get(key)??"").trim();
      void run(()=>createWorktree(project,read("repo"),read("destination"),read("branch"),data.has("existing")?null:read("base")||"HEAD"));
    }}>
      <select id={id+"-repo"} className="min-w-0 bg-zinc-900 h-7 rounded px-2" aria-label="Repository" name="repo">{groups.map(({repo},i)=><option id={id+"-repo-"+i} key={repo}>{repo}</option>)}</select>
      {["branch","base","destination"].map((field,i)=><input id={id+"-"+field} key={field} name={field} aria-label={field} required={i!==1} className="min-w-0 rounded bg-zinc-900 p-1" placeholder={["Branch","Base revision (HEAD)","New folder relative to project"][i]}/>)}
      <label id={id+"-existing-label"}><input id={id+"-existing"} name="existing" type="checkbox"/> Use existing branch (ignore base)</label>
      <button id={id+"-submit"} disabled={busy} className={action}>Create worktree</button>
    </form>}
    {tracked ? <>
      <p id={id+"-tracked"}>Chat edits awaiting review · {Object.keys(session?.changed??{}).length}</p>
      {session && Object.entries(session.changed).filter(([path])=>matches(path)).slice(0,limit).map(([path,at],i)=><AgentFileChange key={path} id={id+"-edit-"+i} project={project} repos={paths} agent={session.agent} session={session.name} path={path} changedAt={at} running={!!session.running}/>)}
    </> : groups.map(({repo,rows},g)=>{
      const prefix=id+"-group-"+g;
      return <section id={prefix} key={repo}>
        <h3 id={prefix+"-title"} className="truncate py-1 font-medium" title={repo}>{repo==="."?project.split(/[\\/]/).at(-1):repo}</h3>
        {rows.map((row,i)=>{
          const key=prefix+"-"+i;
          const list=files[row.path];
          const worker=workers.find(({w})=>w.branch && sameProject(w.branch.path,row.path));
          const allowed=checkoutActions(row,list?.length===0);
          const label=row.branch||"Detached HEAD";
          const details=[repo,label,row.path,worker?.w.task.role].join(" ");
          const filtered=matches(details)?list:list?.filter(f=>matches(f.path));
          if((changes && !filtered?.length) || (!matches(details) && !filtered?.length) ||
             (filter==="Current chat" && (!worker || !turns.has(worker.r.turnId))) ||
             (filter==="Active workers" && (!worker || worker.r.ended || worker.w.state!=="running")) ||
             (filter==="Dirty" && !list?.length) || (filter==="Locked" && row.locked===null) || (filter==="External" && !row.external)) return null;
          const target=label+" · "+row.path;
          return <details id={key} key={row.path} open={changes} className="border-t border-zinc-800 py-2">
            <summary id={key+"-summary"} className="cursor-pointer" title={target}>
              {label} · {row.head.slice(0,8)} {row.main && "· Primary"} {worker?.w.task.role}
              <span id={key+"-path"} className="block truncate text-zinc-400">{relativeTo(project,row.path)||row.path}</span>
              {row.external && "External · read only"} {row.missing && "Missing"} {row.prunable!==null && "Prunable "+row.prunable}
              {row.locked!==null && "Locked "+row.locked}
              {list && (list.length ? list.filter(f=>f.status==="modified").length+" modified · "+list.filter(f=>f.staged).length+" staged · "+list.filter(f=>f.status==="untracked").length+" untracked · "+list.length+" total":"Clean")}
            </summary>
            {!changes && !row.external && !row.missing && <div id={key+"-actions"} className="flex flex-wrap">
              <button id={key+"-open"} className={action} onClick={()=>void revealInExplorer(row.path,{openFolder:true}).catch(e=>setErrors([String(e)]))}>Open folder</button>
              {(["lock","unlock","remove"] as const).map(op=>allowed[op] && <button id={key+"-"+op} key={op} className={action} disabled={busy || loading} onClick={()=>{
                const reason=op==="lock"?window.prompt("Lock "+target+" · optional reason",""):"";
                if(reason===null || (op!=="lock" && !window.confirm(op+" "+target+"?"))) return;
                void run(()=>changeWorktree(project,repo,row,op,reason));
              }}>{op}</button>)}
            </div>}
            {filtered?.slice(0,limit).map((f,n)=><div id={key+"-file-"+n} key={f.path} className="flex items-center gap-1">
              <button id={key+"-diff-"+n} className={action+" min-w-0 flex-1 truncate text-left"} title={f.path} onClick={()=>useEditor.getState().openDiff(row.path,f)}>{f.status} · {f.path.split("/").at(-1)}</button>
              {f.additions!==null && <span id={key+"-counts-"+n} className="shrink-0 text-zinc-400">+{f.additions} −{f.deletions}</span>}
              {f.status!=="deleted" && <button id={key+"-open-"+n} className={action} onClick={()=>useEditor.getState().openFile(filePath(row.path,f.path))}>Open</button>}
            </div>)}
          </details>;
        })}
      </section>;
    })}
    {!loading && !groups.length && <p id={id+"-empty"}>No repositories found.</p>}
    {(tracked ? Object.keys(session?.changed??{}).length>limit : Object.values(files).some(list=>list.length>limit)) && <button id={id+"-more"} className={action} onClick={()=>setLimit(limit+100)}>Show more files</button>}
  </section>;
}
