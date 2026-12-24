import {useState} from "react";
import type {GraphSymbol} from "../../../../../types/git";
import {visit} from "./code-graph-utils";
export const initial={tab:"Graph",term:"",language:"",kind:"",direction:"both",relation:"",confidence:"",filter:"",depth:1,follow:false,
 history:[] as GraphSymbol[],cursor:-1, expanded:[] as GraphSymbol[],zoom:1,x:0,y:0,positions:{} as Record<string,{x:number;y:number}>,scroll:0};
export type View=typeof initial;
const saved=new Map<string,View>();
export function useCodeGraphView(scope:string){
 const [v,set]=useState(()=>saved.get(scope)??initial);
 function update(patch:Partial<View>){
 set(old=>{
 const next={...old,...patch};
 saved.delete(scope);saved.set(scope,next);
 if(saved.size>40)saved.delete(saved.keys().next().value!);
 return next;
 });
 }
 function select(s:GraphSymbol){
 update({...visit(v.history,v.cursor,s),term:"",tab:v.tab==="Relationships"?v.tab:"Graph",expanded:[],positions:{},zoom:1,x:0,y:0,scroll:0,filter:""});
 }
 return {v,update,select};
}
