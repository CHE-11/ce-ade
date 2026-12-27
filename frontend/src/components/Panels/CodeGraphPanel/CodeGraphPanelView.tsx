import {useEffect,useMemo,useRef,useState} from "react";
import {useEditor,activeTabOf} from "@/lib/stores/editor";
import {useSettings} from "@/lib/stores/settings";
import {useLayout} from "@/lib/stores/layout";
import {isAbsolutePath,relativeTo,sameProject} from "@/lib/paths";
import {graphPanel,setCodeGraph,refreshCodeGraph,rebuildCodeGraph} from "@/lib/git-client";
import type {GraphSymbol,GraphLink} from "../../../../../types/git";
import {useStatus,useQuery} from "./useCodeGraph";
import {useCodeGraphView} from "./useCodeGraphView";
import {useNeighborhood} from "./useNeighborhood";
import {key,file,neighbor} from "./code-graph-utils";
import {CodeGraphToolbar} from "./CodeGraphToolbar";
import {CodeGraphCanvas} from "./CodeGraphCanvas";
import {CodeGraphRelationships} from "./CodeGraphRelationships";
import {CodeGraphDetails} from "./CodeGraphDetails";
import {CodeGraphActivity} from "./CodeGraphActivity";
import {CodeGraphIndex} from "./CodeGraphIndex";

export function CodeGraphPanelView({project,scope,instance}:{project:string;scope:string;instance:string}){
 const {v,update,select}=useCodeGraphView(scope);
 const [revision,bump]=useState(0);
 const [notice,tell]=useState("");
 const [page,setPage]=useState(0);
 const [highlight,setHighlight]=useState(0);
 const {status:s,error}=useStatus(project,revision);
 const ready=!error&&s?.generation!=null&&["ready","updating","indexing"].includes(s.state);
 const version=JSON.stringify([s?.generation,revision,ready,s?.state]);
 const browsing=ready&&["Graph","Relationships"].includes(v.tab);
 const current=v.history[v.cursor];
 const active=useEditor(state=>{
 const t=activeTabOf(state);
 const path=t?.kind==="file"?t.path:state.recent[0];
 if(!path||!state.project||!sameProject(project,state.project))return null;
 return isAbsolutePath(path)?relativeTo(project,path):path.replaceAll("\\","/");
 });
 const epoch=useRef(0);
 const followed=useRef<string|null>(null);
 useEffect(()=>()=>{epoch.current++},[version]);
 useEffect(()=>{
 if(!v.follow)followed.current=null;
 if(!browsing||!active||v.term||(!v.follow&&current)||followed.current===active)return;
 let live=true;
 void graphPanel(project,{op:"location",path:active,id:"@file"}).then(r=>{
 if(live&&r.generation===s?.generation&&r.items?.length){
 if(v.follow)followed.current=active;
 if(!current||key(current)!==key(r.items[0]))select(r.items[0]);
 }
 },()=>{});
 return ()=>{live=false};
 },[active,version,v.follow,browsing,!!v.term,current?.id,current?.path]);
 const searching=browsing&&(!current||!!v.term);
 useEffect(()=>setPage(0),[v.term,v.language,v.kind]);
 useEffect(()=>setHighlight(0),[v.term,v.language,v.kind,page]);
 const search=useQuery(project,searching?{op:"search",term:v.term,kind:v.kind,language:v.language,offset:page}:null,version);
 const results=search?.generation===s?.generation?search?.items??[]:[];
 const location=useQuery(project,browsing&&current&&!searching?{op:"location",path:current.path,id:current.id}:null,version);
 const center=location?.generation===s?.generation?location?.items?.[0]:undefined;
 const {data,loadMore,limit}=useNeighborhood(project,center,v,s?.generation,revision);
 const rows=useMemo(()=>data?.rows.filter(r=>(!v.confidence||v.confidence===r.edge.confidence)&&
 (v.tab==="Graph"||[neighbor(r)?.name,r.edge.spelling,r.edge.source.path].join(" ").toLowerCase().includes(v.filter.toLowerCase())))??[],[data,v.confidence,v.filter,v.tab]);
 const activity=v.tab==="Agent activity";
 const info=useQuery(project,activity?{op:"activity"}:ready&&v.tab==="Index"?{op:"statistics"}:null,activity?String(revision):version);
 async function run(op:string){
 tell("");
 try{
 if(op==="toggle"){
 const enabled=s?.state==="disabled";
 await setCodeGraph(enabled);
 useSettings.setState(state=>({agents:{...state.agents,codeGraph:enabled}}));
 }else if(op==="clear")await graphPanel(project,{op:"clear"});
 else if(op==="rebuild")await rebuildCodeGraph(project);
 else await refreshCodeGraph(project);
 bump(n=>n+1);
 }catch{tell("Action failed. Check the project and retry.")}
 }
 async function open(node:GraphSymbol,site?:GraphLink){
 const id=++epoch.current;
 try{
 const result=await graphPanel(project,{op:"location",path:node.path,id:node.id});
 if(id!==epoch.current)return;
 const target=result.items?.[0];
 if(!target||result.generation!==s?.generation)throw Error();
 const editor=useEditor.getState();
 if(!editor.project||!sameProject(project,editor.project))return;
 // Single-project tabs and dirty documents are keyed by relative path.
 const path=target.path;
 if(isAbsolutePath(path))throw Error();
 if(editor.docs[path]?.dirty){tell("Unsaved changes may shift this location. Save before jumping.");return}
 editor.openFile(path,{line:site?.line??target.line,column:site?.column??target.column});
 }catch{if(id===epoch.current)tell("Source changed or is no longer accessible. Refresh the index.")}
 }
 function toggle(node:GraphSymbol){
 const others=v.expanded.filter(x=>key(x)!==key(node));
 update({expanded:others.length<v.expanded.length?others:[...others,node].slice(-11)});
 }
 return <section id={"code-graph-"+instance} aria-label="Code Graph" className="code-graph">
 <div className="cg-bar px-2 py-1"><strong className="mr-auto">Code Graph</strong>
 <button className="capitalize" onClick={()=>update({tab:"Index"})}>{error?"Unavailable":s?.state??"Waiting"}</button>
 <button onClick={()=>{tell("");bump(n=>n+1)}} title="Reload graph data">Reload</button></div>
 <CodeGraphToolbar v={v} update={update} index={highlight} set={setHighlight} count={results.length} choose={i=>select(results[i])}/>
 {(notice||s?.error||error)&&<p role="alert" className="p-2 break-words text-amber-400">{notice||s?.error||"Unable to load graph status. Reload to retry."}</p>}
 {(!ready || search?.unavailable || search?.stale || (location && !center) || data?.unavailable) && (
   <button className="mx-2 my-1 shrink-0 self-start text-sky-400" onClick={()=>useLayout.getState().showTool("search")}>Open Search</button>
 )}
 {s&&v.tab==="Index"?<CodeGraphIndex status={s} data={info?.generation===s.generation?info:undefined} run={run}/>:
 activity?<>{!info?<p role="status" className="p-2">Loading agent activity…</p>:
 !info.activity?<p className="p-2">Agent activity unavailable. Reload to retry.</p>:
 <CodeGraphActivity items={info.activity} clear={()=>run("clear")} find={term=>update({tab:"Graph",term,kind:"",language:""})}/>}</>:
 !ready?<div className="p-3" role="status">
 <p>Graph {error?"unavailable":s?.state??"waiting"}. See Index for progress and controls.</p>
 </div>:
 searching?<div className="min-h-0 flex-1 overflow-auto p-1">
 {!search?"Searching…":search.unavailable?"Search unavailable. Reload to retry.":!results.length?"No indexed match. Try another name or check Index.":null}
 {search?.stale&&<p>Some matches were excluded. Check Index for updates.</p>}
 {results.map((n,i)=><button key={key(n)} data-result="" aria-pressed={highlight===i} className="block w-full truncate text-left" title={n.path+" · "+n.id} onClick={()=>select(n)}>
 <strong>{n.name}</strong> · {n.kind}<span className="block truncate text-zinc-400">{file(n)}:{n.line} · {n.id}</span></button>)}
 {page>0&&<button onClick={()=>setPage(Math.max(0,page-40))}>Previous</button>}
 {search?.next!=null&&<button onClick={()=>setPage(search.next!)}>Next</button>}</div>:
 !center?<p className="p-2">{location?"Selection unavailable. Search again or refresh the index.":"Locating declaration…"}</p>:
 <>
 <div className="cg-bar px-2">{data?(rows.length===1?"1 loaded link":rows.length+" loaded links"):"Loading links…"} {data?.notice}
 {data?.more&&(limit?"Limit reached. Filter by relationship.":<button onClick={loadMore}>Load more</button>)}</div>
 <div className="cg-body">
 {v.tab==="Graph"?<CodeGraphCanvas {...{center,rows,v,update,select,open,toggle}}/>:
 <CodeGraphRelationships {...{rows,v,update,select}} site={e=>open(e.source,e)}/>}
 <aside className="cg-detail"><CodeGraphDetails node={center} open={open}/>
 {v.tab==="Graph"&&<button onClick={()=>update({tab:"Relationships"})}>Inspect relationships →</button>}</aside>
 </div></>}
 {s&&<footer className="shrink-0 border-t border-zinc-800 px-2 py-1 text-zinc-400">{s.files} files · {s.symbols} symbols · {s.edges} links</footer>}
 </section>
}
