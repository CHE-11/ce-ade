import { Combobox } from "@/components/Combobox";
import type {View} from "./useCodeGraphView";
import {why} from "./code-graph-utils";
export function CodeGraphToolbar({v,update,choose,count,index,set}:{v:View;update:(p:Partial<View>)=>void;choose:(i:number)=>void;count:number;index:number;set:(n:number)=>void}){
 function options(field:"kind"|"language"|"direction"|"relation"|"confidence",values:string[]){
 return <Combobox key={field} aria-label={field} value={v[field]} onValueChange={picked =>update({[field]:picked})}>
 {field!=="direction"&&<option value="">Any {field}</option>}
 {values.map(value=><option key={value} value={value}>{value.toLowerCase()}</option>)}</Combobox>
 }
 function move(cursor:number){update({cursor,expanded:[],positions:{},x:0,y:0,zoom:1,term:"",scroll:0})}
 return <div className="border-b border-zinc-800 p-1">
 <div className="cg-bar">{["Graph","Relationships","Agent activity","Index"].map(tab=><button key={tab} aria-pressed={tab===v.tab} onClick={()=>update({tab})}>{tab}</button>)}</div>
 {["Graph","Relationships"].includes(v.tab)&&<>
 <div className="cg-bar my-1">
 <button aria-label="Back" title="Back" disabled={v.cursor<1} onClick={()=>move(v.cursor-1)}>←</button>
 <button aria-label="Forward" title="Forward" disabled={v.cursor>=v.history.length-1} onClick={()=>move(v.cursor+1)}>→</button>
 <input className="flex-1" aria-label="Search symbols and files" placeholder="Search symbols and files…" maxLength={128} value={v.term} onChange={e=>{set(0);update({term:e.target.value})}}
 onKeyDown={e=>{
 if(e.key==="Escape")update({term:""});
 if(!count)return;
 if(e.key==="Enter")choose(index%count);
 if(["ArrowDown","ArrowUp"].includes(e.key)){
 e.preventDefault();const next=(index+(e.key==="ArrowDown"?1:count-1))%count;set(next);
 const buttons=e.currentTarget.closest(".code-graph")?.querySelectorAll<HTMLElement>("[data-result]");
 buttons?.[next]?.scrollIntoView({block:"nearest"});
 }
 }}/>
 </div>
 <details><summary className="cursor-pointer px-1">Filters and navigation</summary>
 <div className="cg-bar">
 {options("kind",["file","function","method","class","interface","struct","trait","type","enum","module","constant","impl"])}
 {options("language",["rs","ts","tsx","js","jsx","mjs","cjs","mts","cts"])}
 {options("direction",["both","in","out"])}
 {options("relation",["CALLS","IMPORTS","EXPORTS","REEXPORTS","REFERENCES","IMPLEMENTS","DECLARES"])}
 {options("confidence",Object.keys(why))}
 <Combobox aria-label="Depth" value={v.depth} onValueChange={picked =>update({depth:Number(picked)})}>{[1,2,3].map(d=><option key={d} value={d}>Depth {d}</option>)}</Combobox>
 <label><input type="checkbox" checked={v.follow} onChange={e=>update({follow:e.target.checked})}/> Follow active editor</label>
 {v.history.length>0&&<Combobox aria-label="Recent selections" value={v.cursor} onValueChange={picked =>move(Number(picked))}>{v.history.map((s,i)=><option key={i} value={i}>{s.name} · {s.path}</option>)}</Combobox>}
 </div>
 <p>Solid · exact. Dashed · inferred. Dotted · ambiguous or unresolved. Verify against source.</p>
 </details></>}
 </div>
}
