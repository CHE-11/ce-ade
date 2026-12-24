import { Combobox } from "@/components/Combobox";
import {useState} from "react";
import {GraphWindow} from "./GraphWindow";
import type {GraphActivity} from "../../../../../types/git";
import {size,savings} from "./code-graph-utils";
export function CodeGraphActivity({items,clear,find}:{items:GraphActivity[];clear:()=>void;find:(term:string)=>void}){
 const [filter,set]=useState("");
 const rows=items.filter(r=>!filter||[r.agent,r.session,r.turn].includes(filter));
 const summary=savings(rows);
 return <div className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
 <div className="cg-bar"><strong className="mr-auto">This session · {rows.length} queries</strong><button onClick={clear}>Clear history</button></div>
 <Combobox aria-label="Agent, session or turn" value={filter} onValueChange={picked =>set(picked)}>
 <option value="">All agents and turns</option>
 {[...new Set(items.flatMap(r=>[r.agent,r.session,r.turn]).filter(Boolean))].map(s=><option key={s}>{s}</option>)}</Combobox>
 <p className="mt-2">{rows.filter(r=>r.outcome==="success").length} successful · {size(rows.reduce((n,r)=>n+r.bytes,0))} returned</p>
 <p title="1 − (serialized graph bytes + overlapping follow-up reads) / deduplicated 80-line source page bytes per turn. Only matched results included. This does not measure provider billing.">Estimated context reduction · {summary.reduction}</p>
 <p className="mb-3 text-zinc-400">Graph and matched reads {size(summary.bytes)} / {summary.baseline?size(summary.baseline):"—"} equivalent 80-line pages.</p>
 {!items.length&&<p>Agent calls to project.graph() will appear here. Panel searches are excluded.</p>}
 <GraphWindow key={filter} heights={rows.map(()=>74)} render={i=>{
 const r=rows[i];
 return <button className="block w-full border-t border-zinc-800 text-left leading-5 [&>span]:truncate" title={[r.agent,r.op,r.target,r.outcome,r.session,r.turn].join(" · ")} disabled={!r.target} onClick={()=>find(r.target)}>
 <span className="block">{new Date(r.time).toLocaleTimeString()} · {r.agent} · {r.op} {r.target}</span>
 <span className="block text-zinc-400">{r.outcome} · {r.ms} ms · {r.count} results · {size(r.bytes)} · {savings([{...r,unique:undefined}]).reduction} estimated</span>
 <span className="block text-zinc-400">Generation {r.generation??"—"} {r.fresh===false?"· stale":""} {r.truncated?"· truncated":""} · {r.session} / {r.turn}</span>
 </button>}}/></div>
}
