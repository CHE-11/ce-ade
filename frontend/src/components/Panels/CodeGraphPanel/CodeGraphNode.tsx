import {useRef,useEffect} from "react";
import {FileCode,Braces,Box,CircleHelp,Variable,Blocks} from "lucide-react";
import type {GraphSymbol} from "../../../../../types/git";
export function CodeGraphNode({node,label,select,open}:{node:GraphSymbol|null;label:string;select:(s:GraphSymbol)=>void;open:(s:GraphSymbol)=>void}){
 const Icon=!node?CircleHelp:node.kind==="file"?FileCode:node.kind==="constant"?Variable:node.kind==="module"?Blocks:["function","method"].includes(node.kind)?Braces:Box;
 const timer=useRef<number|undefined>(undefined);
 useEffect(()=>()=>window.clearTimeout(timer.current),[node]);
 return <button className="flex min-w-0 flex-1 items-center gap-2 text-left" disabled={!node} title={node?node.path+" · "+node.id:label} onClick={e=>{
 if(!node)return;
 window.clearTimeout(timer.current);
 if(!e.detail)select(node);
 else if(e.detail===1)timer.current=window.setTimeout(()=>select(node),260);
 }} onDoubleClick={()=>node&&open(node)}>
 <Icon size={15} className="shrink-0 text-sky-400"/><span className="min-w-0"><strong className="block truncate font-medium">{label}</strong><span className="block truncate text-zinc-400">{node?.kind??"Unresolved"}</span></span></button>
}
