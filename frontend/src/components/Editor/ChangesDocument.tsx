import { memo, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileText, GitCompare } from "lucide-react";
import { requestDiff } from "../../lib/diff-jobs";
import type { DiffRow, DiffSpan } from "../../lib/line-diff";
import { fileKey, lineCounts, type ChangeFile } from "../../lib/changes-model";
import { reviewPair } from "../../lib/git-client";
import { filePath, relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { Counts } from "../Agent/TurnChangesSummary";

type Options = { split: boolean; wrap: boolean; whitespace: boolean };
type Load = { rows: DiffRow[]; message?: string };
const cache = new Map<string, Load>();
// A turn owns its text. Weak keys let chat deletion release rendered rows too.
const turnCache = new WeakMap<NonNullable<ChangeFile["pair"]>, Load>();
const recent: WeakRef<NonNullable<ChangeFile["pair"]>>[] = [];
let cachedRows = 0;
function save(key: string, value: Load) {
  if (cache.has(key) || value.rows.length > 12000) return;
  cache.set(key,value);
  cachedRows += value.rows.length;
  while (cachedRows > 24000 || cache.size > 48) {
    const [id,old] = cache.entries().next().value!;
    cachedRows -= old.rows.length;
    cache.delete(id);
  }
}

function cell(text: string | null, spans: DiffSpan[] | null, old: number | null, next: number | null, sign: string, wrap: boolean) {
  const bg = sign === "+" ? "bg-emerald-500/10" : sign === "−" ? "bg-red-500/10" : "";
  return <div className={"flex min-h-5 flex-1 leading-5 "+bg}>
    <span className="flex shrink-0 select-none text-right text-zinc-500">
      {old !== null || next !== null ? <><span className="w-10">{old}</span><span className="w-10">{next}</span></> : null}
      <span className={"w-5 text-center "+(sign==="+"?"text-emerald-400":sign==="−"?"text-red-400":"")}>{sign}</span>
    </span>
    <span className={wrap ? "min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}>
      {spans?.length ? spans.map((s,i)=><span key={i} className={s.changed ? sign==="+"?"bg-emerald-500/25":"bg-red-500/25" : ""}>{s.text}</span>) : text}
    </span>
  </div>;
}

function Lines({ rows, options }: { rows: DiffRow[]; options: Options }) {
  const [open,setOpen] = useState(new Set<number>());
  const [limit,setLimit] = useState(500);
  const visible = useMemo(()=>{
    const out: (number | { start:number; count:number })[] = [];
    const unchanged = (r: DiffRow) => r.kind==="same" || (options.whitespace &&
      (r.remote ?? "").replace(/\s/g,"") === (r.stash ?? "").replace(/\s/g,""));
    for(let i=0;i<rows.length;) {
      if (!unchanged(rows[i])) { out.push(i++); continue; }
      let end=i+1;
      while(end<rows.length && unchanged(rows[end])) end++;
      const from=i+(i===0?0:3), to=end-(end===rows.length?0:3);
      if(to-from>2 && !open.has(from)) {
        while(i<from) out.push(i++);
        out.push({start:from,count:to-from});
        i=to;
      }
      while(i<end) {
        if (!options.whitespace || rows[i].kind==="same") out.push(i);
        i++;
      }
    }
    return out;
  },[rows,open,options.whitespace]);
  return <div className="overflow-x-auto font-mono text-[12px] select-text">
    <div className={options.wrap ? "" : "w-max min-w-full"}>
      {visible.slice(0,limit).map(value=>{
        if (typeof value !== "number") return <button key={"gap"+value.start}
          className="block w-full bg-zinc-800/40 px-4 py-1 text-left text-xs text-sky-400 hover:bg-sky-500/10"
          onClick={()=>setOpen(new Set(open).add(value.start))}>Show {value.count} lines of context</button>;
        const r=rows[value];
        const same=r.kind==="same";
        const left=cell(r.remote,r.remoteSpans,r.remoteLine,null,same || r.remote===null?"":"−",options.wrap);
        const right=cell(r.stash,r.stashSpans,null,r.stashLine,same || r.stash===null?"":"+",options.wrap);
        return options.split ? <div key={value} className="grid grid-cols-2 divide-x divide-zinc-800">{left}{right}</div>
          : <div key={value}>{same ? cell(r.remote,null,r.remoteLine,r.stashLine,"",options.wrap) :
            <>{r.remote!==null && left}{r.stash!==null && right}</>}</div>;
      })}
    </div>
    {visible.length>limit && <button className="p-2 text-sky-400" onClick={()=>setLimit(limit+500)}>Show more · {visible.length-limit} rows remaining</button>}
    {!visible.length && <p className="p-3 text-zinc-500">No visible text differences</p>}
  </div>;
}

// Limit simultaneous native Git processes, including while the user scrolls quickly.
const queued = new Set<() => void>();
let active = 0;
function loadPair(file: ChangeFile, signal: AbortSignal) {
  if (file.pair) return Promise.resolve(file.pair);
  return new Promise<NonNullable<ChangeFile["pair"]>>((resolve,reject) => {
    const run = () => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) { reject(new Error("Cancelled")); return; }
      active++;
      void reviewPair(file.repo,file).then(resolve,reject).finally(()=>{
        active--;
        while (active < 3 && queued.size) {
          const start = queued.values().next().value!;
          queued.delete(start);
          start();
        }
      });
    };
    const abort = () => {
      if (queued.delete(run)) reject(new Error("Cancelled"));
    };
    if (active < 3) run();
    else {
      queued.add(run);
      signal.addEventListener("abort", abort, { once: true });
    }
  });
}

function Body({ file, revision, options, count }: {
  file: ChangeFile; revision:string; options: Options; count:(key:string, counts:ReturnType<typeof lineCounts>)=>void;
}) {
  const key = JSON.stringify([revision,fileKey(file)]);
  const lookup = () => file.pair ? turnCache.get(file.pair) : cache.get(key);
  const [data,setData] = useState<Load | undefined>(lookup);
  const [error,setError] = useState("");
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    let stale=false;
    let cancel: (()=>void) | undefined;
    setError("");
    const controller = new AbortController();
    const done=(result:Load)=>{
      if(stale) return;
      setData(result);
      if (!file.pair && result.rows.length<6000) save(key,result);
      if (file.pair && result.rows.length<=500 && !turnCache.has(file.pair)) {
        turnCache.set(file.pair,result);
        recent.push(new WeakRef(file.pair));
        if (recent.length>48) {
          const expired=recent.shift()?.deref();
          if (expired) turnCache.delete(expired);
        }
      }
      if(file.additions===null) count(fileKey(file),lineCounts(result.rows));
    };
    const cached=lookup();
    if(cached) { done(cached); return; }
    setData(undefined);
    if(file.error) {setError(file.error);return;}
    void loadPair(file,controller.signal).then(({before,after})=>{
      if(stale) return;
      if ((before?.length ?? 0) + (after?.length ?? 0) > 2*1024*1024 ||
          (before?.split("\n",50001).length ?? 0)>50000 || (after?.split("\n",50001).length ?? 0)>50000) {
        setError("Comparison exceeds the 2 MiB or 50,000 line preview limit.");
        return;
      }
      if(before===after || (!before && !after)) {
        done({rows:[],message:before===null ? "Empty file added" : after===null ? "Empty file deleted" : "No text changes · check rename or file mode"});
        return;
      }
      cancel=requestDiff("review",before??"",after??"",rows=>done({rows,message:
        !!before && !!after && before.endsWith("\n")!==after.endsWith("\n") ? "Final newline changed" : undefined}),
        ()=>{if(!stale)setError("Comparison exceeded the worker limit.")});
    }).catch(e=>{if(!stale)setError(String(e))});
    return ()=>{stale=true;controller.abort();cancel?.();};
  },[file,key,retry,count]);
  if(error) return <p className="p-3 text-zinc-400">{error} {!file.error && <button className="text-sky-400" onClick={()=>setRetry(n=>n+1)}>Retry</button>}</p>;
  if(!data) return <p data-loading-diff="" className="p-3 text-zinc-500">Loading comparison…</p>;
  return <>{data.message && <p className="p-3 text-zinc-400">{data.message}</p>}{data.rows.length>0 && <Lines rows={data.rows} options={options}/>}</>;
}

export const ChangeSection = memo(function ChangeSection({file,project,revision,options,collapsed,toggle,count,counts}: {
  file: ChangeFile; project:string; revision:string; options: Options; collapsed:boolean;
  toggle:(key:string)=>void; count:(key:string, counts:ReturnType<typeof lineCounts>)=>void;
  counts?:ReturnType<typeof lineCounts>;
}) {
  const key=fileKey(file);
  const path=relativeTo(project,filePath(file.repo,file.path));
  const Icon=collapsed?ChevronRight:ChevronDown;
  return <section data-file={key} className="border-b border-zinc-800">
    <header className="sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-2">
      <button className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={!collapsed} onClick={()=>toggle(key)}
        title={file.repo+"/"+file.path+" · "+file.status}>
        <Icon size={14} className="shrink-0"/>
        <span className="truncate font-medium" dir="rtl"><bdi>{file.previousPath && file.previousPath+" → "}{file.path}</bdi></span>
        <span className="text-[10px] text-zinc-400">{file.status}</span>
      </button>
      <span className="shrink-0 text-[11px] text-zinc-400" title={file.confirmed?"Both versions match the completed tool report.":file.scope==="Observed"?"Observed during this turn. Another agent, user or process may also have edited this file.":file.scope}>
        {file.confirmed?"Tool match":file.scope==="Observed"?"Attribution uncertain":file.scope}
      </span>
      <Counts files={[counts ? {...file,...counts}:file]}/>
      {path && file.status!=="deleted" && <button title="Open current file" aria-label="Open current file" onClick={()=>useEditor.getState().openFile(path)}><FileText size={14}/></button>}
      {file.scope!=="Observed" && file.scope!=="Tool" && path && <button aria-label="Open working file against HEAD" title="Open working file against HEAD" onClick={()=>useEditor.getState().openDiff(file.repo,file,{preview:false})}><GitCompare size={14}/></button>}
    </header>
    {!collapsed && <Body key={revision} file={file} revision={revision} options={options} count={count}/>}
  </section>;
});
