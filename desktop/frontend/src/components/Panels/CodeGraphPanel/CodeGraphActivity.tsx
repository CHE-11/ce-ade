import { Combobox } from "@/components/Combobox";
import {useState} from "react";
import {GraphWindow} from "./GraphWindow";
import {GraphUsage} from "./GraphUsage";
import type {GraphActivity} from "../../../../../types/git";
import {size,savings} from "./code-graph-utils";
export function CodeGraphActivity({items,clear,find}:{items:GraphActivity[];clear:()=>void;find:(term:string)=>void}){
 const [filter,set]=useState("");
 const options=new Set(items.flatMap(r=>[r.agent,r.session,r.turn]).filter(Boolean));
 const selected=options.has(filter)?filter:"";
 const rows=items.filter(r=>!selected||[r.agent,r.session,r.turn].includes(selected));
 return <div className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
 <div className="cg-bar"><strong className="mr-auto">Recent activity · {rows.length} {rows.length===1?"call":"calls"}</strong><button disabled={!items.length} onClick={()=>{set("");clear()}}>Clear history</button></div>
 <Combobox aria-label="Agent, session or turn" value={selected} onValueChange={picked =>set(picked)}>
 <option value="">All agents and turns</option>
 {[...options].map(s=><option key={s}>{s}</option>)}</Combobox>
 <div className="my-2 leading-5"><GraphUsage activity={rows}/>
 <p className="text-zinc-400">This project · {size(rows.reduce((n,r)=>n+r.bytes,0))} returned</p>
 <details className="text-zinc-400"><summary className="cursor-pointer">What counts?</summary>
 Agent calls to project.graph() appear here. The app keeps the latest 256 calls across projects until restart.
 A matching read overlaps a result’s 80-line source page in the same turn. Panel searches and shell reads are excluded.
 </details></div>
 <GraphWindow key={selected} heights={rows.map(()=>74)} render={i=>{
 const r=rows[i];
 return <button className="block w-full border-t border-zinc-800 text-left leading-5 [&>span]:truncate" title={[r.agent,r.op,r.target,r.outcome,r.session,r.turn].join(" · ")} disabled={!r.target} onClick={()=>find(r.target)}>
 <span className="block">{new Date(r.time).toLocaleTimeString()} · {r.agent} · {r.op} {r.target}</span>
 <span className="block text-zinc-400">{r.outcome}{r.reads?" · source read":""} · {r.ms} ms · {r.count} results · {size(r.bytes)}{r.baseline?" · "+savings([{...r,unique:undefined}]).reduction+" est. reduction":""}</span>
 <span className="block text-zinc-400">Generation {r.generation??"—"} {r.fresh===false?"· stale":""} {r.truncated?"· truncated":""} · {r.session} / {r.turn}</span>
 </button>}}/></div>
}
