import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, PanelLeft, RefreshCw } from "lucide-react";
import { type ChangesTab, useEditor } from "../../lib/stores/editor";
import type { Workspace } from "../../lib/use-git-ui";
import { useTurns } from "../../lib/turn-changes";
import { reviewFiles } from "../../lib/git-client";
import { anchorAfterRefresh, fileAt, fileOffsets, fileKey, ordered, type ChangeSet, type ChangeFile } from "../../lib/changes-model";
import { readState, writeState } from "../../lib/workspace-state";
import { Counts } from "../Agent/TurnChangesSummary";
import { ChangesFileTree } from "./ChangesFileTree";
import { ChangeSection } from "./ChangesDocument";

const defaults = { tree:true, width:235, split:false, wrap:false, whitespace:false };
type Position = { heights:Map<string,number>; nonce:number; selected:string; top:number; closed:Set<string>; folders:Set<string> };
const positions = new Map<string,Position>();
const button = "flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40 aria-pressed:bg-sky-500/15 aria-pressed:text-sky-400";
function toggle(set:Set<string>,key:string) {
  const next=new Set(set);
  if(next.has(key)) next.delete(key); else next.add(key);
  return next;
}

function useGit(project:string, roots:string, token:string, active:boolean) {
  const [state,setState]=useState<ChangeSet & {roots:string; error:string}>();
  const [busy,setBusy]=useState(false);
  const [refresh,reload]=useState(0);
  useEffect(()=>{
    if(!active) return;
    let stale=false;
    setBusy(true);
    const timer=window.setTimeout(async()=>{
      const repos:string[]=JSON.parse(roots);
      const files:ChangeFile[]=[];
      const errors:string[]=[];
      for(const repo of repos) {
        if(stale) return;
        try { for(const f of await reviewFiles(repo)) files.push({...f,repo}); }
        catch(e) { errors.push(repo+" · "+String(e)); }
      }
      if(stale) return;
      setState({project,roots,mode:"git",revision:crypto.randomUUID(),files:ordered(files),partial:!!errors.length,error:errors.join(" · ")});
      setBusy(false);
    },120);
    return ()=>{stale=true;clearTimeout(timer);};
  },[project,roots,token,active,refresh]);
  return { data: state?.roots===roots && state.project===project ? state : undefined, busy, refresh:()=>reload(n=>n+1) };
}

import {WorkspaceDocument,WorkspacePicker} from "../Agent/LinkedWorkspace";

export function SourceControlChangesTab(props:{project:string;tab:ChangesTab;workspace:Workspace;gitToken:string}){
  if(props.tab.mode==="workspace")return <WorkspaceDocument key={props.tab.slot} tab={props.tab}/>;
  return <LocalChangesEditor {...props}/>;
}
function LocalChangesEditor({project,tab,workspace,gitToken}:{
  project:string; tab:ChangesTab; workspace:Workspace; gitToken:string;
}) {
  const turns=useTurns(state=>state.turns);
  const available=turns.filter(t=>t.project===project && (t.files.length || t.partial));
  const selectedTurn=tab.turn ? available.find(t=>t.revision===tab.turn) : available[0];
  const repos=workspace.repos;
  const repo=tab.repo==="*" ? "*" : repos.find(r=>r.path===tab.repo)?.path ?? workspace.activePath ?? repos[0]?.path;
  const roots=JSON.stringify(repo==="*" ? repos.map(r=>r.path) : repo?[repo]:[]);
  const git=useGit(project,roots,gitToken,tab.mode==="git");
  const data=tab.mode==="git"?git.data:selectedTurn;
  const scope=JSON.stringify([project,tab.id,tab.mode,tab.mode==="git"?roots:selectedTurn?.revision]);
  const [prefs,setPrefs]=useState(()=>({...defaults,...readState("changeView",defaults)}));
  useEffect(()=>writeState("changeView",prefs),[prefs]);
  const open=(input:Parameters<ReturnType<typeof useEditor.getState>["openChanges"]>[0])=>{
    const editor=useEditor.getState();
    editor.openChanges(input,editor.groups.find(g=>g.tabs.includes(tab.id))?.id);
  };
  const host=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(800);
  const [overlay,setOverlay]=useState(false);
  useLayoutEffect(()=>{
    const el=host.current!;
    const observer=new ResizeObserver(()=>setWidth(el.clientWidth));
    observer.observe(el);
    setWidth(el.clientWidth);
    return ()=>observer.disconnect();
  },[]);
  const narrow=width<580;
  const tree=narrow?overlay:prefs.tree;
  const treeWidth=Math.min(width*0.7,Math.max(150,Math.min(prefs.width,Math.max(160,width-340))));
  const options=useMemo(()=>({split:prefs.split && width-(tree?treeWidth:0)>680,wrap:prefs.wrap,whitespace:prefs.whitespace}),[prefs,width,tree,treeWidth]);
  return <div ref={host} id={"changes-"+tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col text-xs text-zinc-300">
    <div className="flex flex-wrap items-center gap-1 border-b border-zinc-800 px-2 py-1">
      <button className={button} aria-label="Toggle file tree" title="Toggle file tree" aria-pressed={tree}
        onClick={()=>narrow?setOverlay(!overlay):setPrefs({...prefs,tree:!prefs.tree})}><PanelLeft size={14}/></button>
      <WorkspacePicker repo={repo} />
      <button className={button} aria-pressed={tab.mode==="turn"} onClick={()=>open({mode:"turn",turn:selectedTurn?.revision})}>Turn changes</button>
      <button className={button} aria-pressed={tab.mode==="git"} onClick={()=>open({mode:"git"})}>Git changes</button>
      {tab.mode==="turn" ? <>
        <select aria-label="Recorded turn" className="h-6 min-w-0 max-w-56 flex-1 rounded bg-zinc-900" value={selectedTurn?.revision??""} onChange={e=>open({mode:"turn",turn:e.target.value})}>
          {!selectedTurn && <option value="">Select turn</option>}
          {available.map(t=><option key={t.revision} value={t.revision}>{t.agent} · {t.session} · {t.label}</option>)}
        </select>
        <button className={button} disabled={!available.length} onClick={()=>open({mode:"turn",turn:available[0]?.revision})}>Latest</button>
      </> : <>
        <select aria-label="Repository" className="h-6 min-w-0 max-w-56 flex-1 rounded bg-zinc-900" value={repo??""} onChange={e=>open({mode:"git",repo:e.target.value})}>
          <option value="*">All repositories</option>
          {repos.map(r=><option key={r.path} value={r.path} title={r.path}>{r.name}</option>)}
        </select>
        <button title="Refresh changes" aria-label="Refresh changes" disabled={git.busy} className={button} onClick={git.refresh}><RefreshCw size={13} className={git.busy?"motion-safe:animate-spin":""}/></button>
      </>}
      <div className="flex flex-wrap gap-1">
        <button className={button} aria-pressed={prefs.split} title={prefs.split&&!options.split?"Widen the pane for split layout":"Toggle layout"} onClick={()=>setPrefs({...prefs,split:!prefs.split})}>{options.split?"Split":"Unified"}</button>
        <button className={button} aria-pressed={prefs.wrap} onClick={()=>setPrefs({...prefs,wrap:!prefs.wrap})}>Wrap</button>
        <button className={button} aria-pressed={prefs.whitespace} onClick={()=>setPrefs({...prefs,whitespace:!prefs.whitespace})}>Hide whitespace</button>
      </div>
    </div>
    {tab.mode==="git" && git.data?.error && <div className="break-all p-2 text-amber-400">{git.data.error} <button onClick={git.refresh}>Retry</button></div>}
    {data?.partial && tab.mode==="turn" && <p className="px-3 py-1 text-amber-400">Partial comparison · only available observations and recorded edits are shown.</p>}
    {data?.files.length ? <Document key={scope} scope={scope} data={data} tab={tab} options={options} tree={tree} overlay={narrow}
      hide={()=>setOverlay(false)} treeWidth={treeWidth} resize={width=>setPrefs(p=>({...p,width}))}/> :
      <div role="status" className="p-6 text-center text-zinc-400">{tab.mode==="turn" ? tab.turn ? "Turn comparison unavailable or expired. Open a recorded edit in chat." : "No turn changes yet." :
        git.busy || !data ? "Loading changes…" : !repo ? "Select a repository." : git.data?.error ? "Comparison unavailable." : "Working tree clean."}</div>}
  </div>;
}

function Document({scope,data,tab,options,tree,treeWidth,resize,overlay,hide}:{
  scope:string; data:ChangeSet; tab:ChangesTab; options:{split:boolean;wrap:boolean;whitespace:boolean};
  tree:boolean; treeWidth:number; resize:(width:number)=>void; overlay:boolean; hide:()=>void;
}) {
  const [saved]=useState(()=>positions.get(scope));
  const initial = useRef(true);
  const [selected,select]=useState(saved?.selected ?? fileKey(data.files[0]));
  const [closed,setClosed]=useState(saved?.closed ?? new Set<string>());
  const [folders,setFolders]=useState(saved?.folders ?? new Set<string>());
  const [counts,setCounts]=useState<Record<string,{additions:number;deletions:number}>>({});
  const count=useCallback((k:string,c:{additions:number;deletions:number})=>setCounts(old=>({...old,[k]:c})),[]);
  const files=useMemo(()=>Object.keys(counts).length ? data.files.map(f=>counts[fileKey(f)]?{...f,...counts[fileKey(f)]}:f) : data.files,[counts,data.files]);
  const scroll=useRef<HTMLDivElement>(null);
  const [heights]=useState(()=>saved?.heights ?? new Map<string,number>());
  const [measurement,measure]=useState(0);
  const [viewport,setViewport]=useState({top:saved?.top??0,height:700});
  const keys=useMemo(()=>data.files.map(fileKey),[data.files]);
  const offsets=useMemo(()=>fileOffsets(keys,closed,heights),[keys,closed,heights,measurement]);
  const start=fileAt(offsets,viewport.top-360);
  const end=fileAt(offsets,viewport.top+viewport.height+360)+1;
  const previous=useRef({offsets,keys});
  const current=useRef<Position>({heights,nonce:tab.nonce,selected,closed,folders,top:saved?.top??0});
  useLayoutEffect(()=>{Object.assign(current.current,{nonce:tab.nonce,selected,closed,folders});},[selected,closed,folders,tab.nonce]);
  useLayoutEffect(()=>{
    scroll.current!.scrollTop=current.current.top;
    return ()=>{
      positions.set(scope,current.current);
      if(positions.size>80) positions.delete(positions.keys().next().value!);
    };
  },[scope]);
  useLayoutEffect(()=>{
    const el=scroll.current!;
    const last=previous.current;
    if (last.offsets!==offsets) {
      const anchor = anchorAfterRefresh(last, { offsets, keys }, current.current.top);
      if (last.keys !== keys) {
        const present = new Set(keys);
        for (const key of heights.keys()) if (!present.has(key)) heights.delete(key);
        if (!present.has(current.current.selected)) select(anchor.key);
      }
      el.scrollTop = anchor.top;
      current.current.top = el.scrollTop;
      if (Math.abs(viewport.top - el.scrollTop) > 1) setViewport(v => ({ ...v, top: el.scrollTop }));
      previous.current={offsets,keys};
    }
    const observer=new ResizeObserver(entries=>{
      let changed=false;
      for(const entry of entries) {
        const node=entry.target as HTMLElement;
        if(node===el) {
          setViewport(v=>v.height===el.clientHeight?v:{...v,height:el.clientHeight});
          continue;
        }
        const key=node.dataset.file;
        if(key && !closed.has(key) && !node.querySelector("[data-loading-diff]") && node.offsetHeight>33 && heights.get(key)!==node.offsetHeight) {
          heights.set(key,node.offsetHeight);
          changed=true;
        }
      }
      if(changed) measure(n=>n+1);
    });
    observer.observe(el);
    el.querySelectorAll("section[data-file]").forEach(node=>observer.observe(node));
    return ()=>observer.disconnect();
  },[offsets,keys,start,end,closed,heights]);
  const toggleFile=useCallback((key:string)=>setClosed(c=>toggle(c,key)),[]);
  function jump(key:string) {
    const i=files.findIndex(f=>fileKey(f)===key);
    if(i<0) return;
    select(key);
    setClosed(c=>c.has(key)?toggle(c,key):c);
    if(overlay) hide();
    const el=scroll.current!;
    el.scrollTop=offsets[i];
    current.current.top=offsets[i];
    setViewport({top:offsets[i],height:el.clientHeight});
  }
  useLayoutEffect(()=>{
    const restored = initial.current && saved;
    initial.current=false;
    if(!tab.target || (restored && restored.nonce===tab.nonce)) return;
    const f=files.find(f=>fileKey(f)===tab.target || f.path===tab.target);
    if(f) jump(fileKey(f));
  },[tab.nonce]);
  useLayoutEffect(()=>setCounts(old=>Object.keys(old).length ? {} : old),[data.revision]);
  const index=files.findIndex(f=>fileKey(f)===selected);
  const all=files.every(f=>closed.has(fileKey(f)));
  const fileCount=useMemo(()=>new Set(files.map(f=>JSON.stringify([f.repo,f.path]))).size,[files]);
  return <>
    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-1">
      <span>{fileCount} {fileCount===1?"file":"files"}</span>
      <Counts files={files}/>
      <div className="flex-1"/>
      <button className={button} onClick={()=>setClosed(all?new Set():new Set(files.map(fileKey)))}>{all?"Expand all":"Collapse all"}</button>
      <button className={button} aria-label="Previous changed file" title="Previous changed file" disabled={index<=0} onClick={()=>jump(fileKey(files[index-1]))}><ChevronUp size={14}/></button>
      <button className={button} aria-label="Next changed file" title="Next changed file" disabled={index>=files.length-1} onClick={()=>jump(fileKey(files[index+1]))}><ChevronDown size={14}/></button>
    </div>
    <div className="relative flex min-h-0 flex-1">
      {tree && <aside style={{width:treeWidth}} className={"h-full shrink-0 border-r border-zinc-800 "+(overlay?"absolute inset-y-0 left-0 z-20 bg-zinc-900 shadow-xl":"relative")}>
        <ChangesFileTree files={files} selected={selected} jump={jump} closed={folders} toggle={key=>setFolders(toggle(folders,key))}/>
        <div role="separator" tabIndex={0} aria-label="File tree width" aria-orientation="vertical" aria-valuenow={Math.round(treeWidth)}
          className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-sky-500/50"
          onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight") resize(treeWidth+(e.key==="ArrowRight"?12:-12))}}
          onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e.clientX-e.currentTarget.parentElement!.getBoundingClientRect().left)}}/>
      </aside>}
      <div ref={scroll} tabIndex={0} aria-label="File comparisons" className="relative min-w-0 flex-1 overflow-y-auto [overflow-anchor:none]" onScroll={e=>{
        const el=e.currentTarget;
        current.current.top=el.scrollTop;
        const lo=fileAt(offsets,el.scrollTop+1);
        if(keys[lo]) select(keys[lo]);
        if(start!==fileAt(offsets,el.scrollTop-360) || end!==fileAt(offsets,el.scrollTop+el.clientHeight+360)+1)
          setViewport({top:el.scrollTop,height:el.clientHeight});
      }}>
        <div style={{height:offsets[start]}}/>
        {data.files.slice(start,end).map(file=><ChangeSection key={fileKey(file)} file={file} project={data.project} revision={data.revision}
          options={options} collapsed={closed.has(fileKey(file))} toggle={toggleFile} count={count} counts={counts[fileKey(file)]}/>)}
        <div style={{height:offsets[keys.length]-offsets[end]+Math.max(0,viewport.height-33)}}/>
      </div>
    </div>
  </>;
}
