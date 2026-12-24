import {useId,useLayoutEffect,useMemo,useRef,useState} from "react";
import {Minus,Plus,Maximize2,RotateCcw} from "lucide-react";
import {layout} from "./code-graph-layout";
import {key,why,type Row} from "./code-graph-utils";
import type {GraphSymbol} from "../../../../../types/git";
import type {View} from "./useCodeGraphView";
import {CodeGraphNode} from "./CodeGraphNode";
export function CodeGraphCanvas({center,rows,v,update,select,open,toggle}:{center:GraphSymbol;rows:Row[];v:View;update:(p:Partial<View>)=>void;select:(s:GraphSymbol)=>void;open:(s:GraphSymbol)=>void;toggle:(s:GraphSymbol)=>void}){
 const marker=useId().replaceAll(":","");
 const box=useRef<HTMLDivElement>(null);
 const drag=useRef<{id:string;x:number;y:number;px:number;py:number;moving:boolean}|null>(null);
 const [hot,setHot]=useState("");
 const graph=useMemo(()=>layout(center,rows),[center,rows]);
 const initialized=useRef(false);
 useLayoutEffect(()=>{
 if(initialized.current||!rows.length)return;
 initialized.current=true;
 // Only frame the initial neighborhood. Leave manual pans and expansion alone.
 if(v.zoom===1&&!v.x&&!v.y&&!v.expanded.length&&graph.nodes.length<=10)fit();
 },[graph]);
 const pos=(n:typeof graph.nodes[number])=>v.positions[n.id]??n;
 const zoom=(z:number)=>update({zoom:Math.min(2.5,Math.max(.1,z))});
 function fit(){
 const xs=graph.nodes.map(n=>pos(n).x),ys=graph.nodes.map(n=>pos(n).y);
 const a=Math.min(...xs),b=Math.max(...xs),c=Math.min(...ys),d=Math.max(...ys);
 const z=Math.min(1,(box.current!.clientWidth-8)/(b-a+176),(box.current!.clientHeight-8)/(d-c+90));
 update({zoom:Math.max(.05,z),x:-(a+b)*z/2,y:-(c+d)*z/2});
 }
 return <div className="flex min-h-44 min-w-0 flex-1 flex-col">
 <div ref={box} className="relative min-h-32 flex-1 touch-none overflow-hidden bg-zinc-950 select-none" onWheel={e=>{e.preventDefault();zoom(v.zoom*(e.deltaY<0?1.12:.89))}}
 onPointerDown={e=>{
 const id=(e.target as Element).closest<HTMLElement>("[data-node]")?.dataset.node??"";
 const n=graph.nodes.find(n=>n.id===id);
 const p=n?pos(n):v;
 drag.current={id,x:e.clientX,y:e.clientY,px:p.x,py:p.y,moving:false};
 }} onPointerMove={e=>{
 const m=drag.current;if(!m||!e.buttons)return;
 const dx=e.clientX-m.x,dy=e.clientY-m.y;
 if(!m.moving&&Math.abs(dx)+Math.abs(dy)<5)return;
 m.moving=true;e.currentTarget.setPointerCapture(e.pointerId);
 if(m.id)update({positions:{...v.positions,[m.id]:{x:m.px+dx/v.zoom,y:m.py+dy/v.zoom}}});
 else update({x:m.px+dx,y:m.py+dy});
 }} onPointerCancel={()=>drag.current=null} onPointerUp={()=>drag.current=null}>
 <div className="absolute top-1/2 left-1/2 origin-top-left" style={{transform:"translate("+v.x+"px,"+v.y+"px) scale("+v.zoom+")"}}>
 <svg width="1" height="1" className="absolute overflow-visible text-zinc-400" aria-hidden>
 <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10Z" fill="currentColor"/></marker></defs>
 {graph.edges.map(({a,b,row},i)=>{
 const p=pos(a),q=pos(b),dir=p.x<q.x?1:-1,m=(p.x+q.x)/2;
 const c=row.edge.confidence;
 return <path key={i} d={a===b?"M"+p.x+" "+(p.y-27)+"c-70 -55 70 -55 20 0":"M"+(p.x+77*dir)+" "+p.y+" C"+m+" "+p.y+" "+m+" "+q.y+" "+(q.x-78*dir)+" "+q.y} fill="none" stroke="currentColor" strokeWidth={hot===a.id||hot===b.id?2.5:1.4} opacity={c==="unresolved"?.55:1} strokeDasharray={c==="exact"?undefined:c==="inferred"?"7 4":"2 4"} markerEnd={"url(#"+marker+")"}><title>{row.edge.relation} · {c} · {why[c]}</title></path>
 })}
 </svg>
 {graph.nodes.map(n=><div key={n.id} data-node={n.id} className="cg-node" style={{left:pos(n).x-77,top:pos(n).y-27}} data-active={hot===n.id||center===n.node} data-muted={!!hot&&hot!==n.id&&!graph.edges.some(e=>[e.a.id,e.b.id].includes(n.id)&&[e.a.id,e.b.id].includes(hot))} onMouseEnter={()=>setHot(n.id)} onMouseLeave={()=>setHot("")} onFocus={()=>setHot(n.id)} onBlur={()=>setHot("")}>
 <CodeGraphNode node={n.node} label={n.label} select={select} open={open}/>
 {n.node&&n.node!==center&&<button title="Expand or collapse" aria-label={"Expand or collapse "+n.label} onClick={()=>toggle(n.node!)}>{v.expanded.some(s=>key(s)===n.id)?"−":"+"}</button>}
 </div>)}
 </div></div>
 <div className="cg-bar justify-center p-1">
 <button title="Zoom out" aria-label="Zoom out" onClick={()=>zoom(v.zoom*.8)}><Minus size={14}/></button>
 <span>{Math.round(v.zoom*100)}%</span>
 <button title="Zoom in" aria-label="Zoom in" onClick={()=>zoom(v.zoom*1.25)}><Plus size={14}/></button>
 <button title="Reset view" aria-label="Reset view" onClick={()=>update({x:0,y:0,zoom:1,positions:{}})}><RotateCcw size={14}/></button>
 <button className="flex items-center gap-1" onClick={fit}><Maximize2 size={13}/>Fit</button>
 {graph.nodes.length>=45&&<span>45 node limit</span>}
 </div></div>
}
