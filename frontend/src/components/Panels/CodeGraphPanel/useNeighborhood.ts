import {useEffect,useMemo,useState} from "react";
import type {GraphSymbol,GraphReply} from "../../../../../types/git";
import {pageCache} from "./graph-window";
import {graphPanel} from "@/lib/git-client";
import {key,neighbor,type Row} from "./code-graph-utils";
import type {View} from "./useCodeGraphView";

type Data={token:string;rows:Row[];more:boolean;notice:string;unavailable?:boolean};
export function useNeighborhood(project:string,center:GraphSymbol|undefined,v:View,generation:number|null|undefined,revision:number){
 // Only extend a currently displayed, verified neighborhood. Switching
 // projects, losing the selection or refreshing releases the whole cache.
 const cached=useMemo(()=>pageCache<GraphReply>(32),[project,center,generation,revision,v.direction,v.relation]);
 const base=useMemo(()=>JSON.stringify([project,center&&key(center),generation,v.direction,v.relation,v.depth,v.expanded.map(key),revision]),
   [project,center,generation,v.direction,v.relation,v.depth,v.expanded,revision]);
 const [page,setPage]=useState({base,count:1});
 const count=page.base===base?page.count:1;
 const token=base+count;
 const [data,set]=useState<Data>();
 useEffect(()=>{
 if(!center)return;
 let live=true;
 const queue=[{node:center,depth:1}];
 const visited=new Set<string>();
 const rows:Row[]=[];
 async function load(){
 let more=false,notice="";
 for(const {node,depth} of queue){
 if(!live)return;
 if(visited.has(key(node)))continue;
 if(visited.size>=12){notice="Expansion limit reached. Select a neighbor to explore further.";break}
 visited.add(key(node));
 for(const direction of v.direction==="both"?["in","out"]:[v.direction]){
 let offset=0;
 for(let page=0;page<(depth===1?count:1);page++){
 if(!live)return;
 const result=await cached(JSON.stringify([node.path,node.id,direction,offset]),
   ()=>graphPanel(project,{op:"links",path:node.path,id:node.id,direction,relation:v.relation,offset}),
   page=>page.generation===generation&&!page.stale&&!page.unavailable);
 if(!live)return;
 if(result.generation!==generation||result.unavailable)throw Error();
 if(result.stale)notice="Some source locations changed or are unavailable. Refresh the index.";
 for(const edge of result.links??[]){
 const row={edge,incoming:direction==="in",from:node};
 rows.push(row);
 const n=neighbor(row);
 if(n&&(depth<v.depth||v.expanded.some(s=>key(s)===key(n))))queue.push({node:n,depth:depth+1});
 }
 if(result.next==null)break;
 offset=result.next;
 if(depth===1&&page===count-1)more=true;
 if(depth>1)notice="Some neighbors have more links. Select them to inspect.";
 }
 }
 }
 if(live)set({token,rows,more,notice});
 }
 void load().catch(()=>{if(live)set({token,rows:[],more:false,unavailable:true,notice:"Relationships unavailable. Refresh or retry."})});
 return ()=>{live=false};
 },[token,cached]);
 return {data:data?.token===token?data:undefined,loadMore:()=>setPage({base,count:count+1}),limit:count>=5};
}
