import type {GraphSymbol} from "../../../../../types/git";
import type {Row} from "./code-graph-utils";
export const identity=(n:GraphSymbol)=>JSON.stringify([n.path,n.id]);
export function layout(center:GraphSymbol,rows:Row[]){
 const root=identity(center);
 const nodes=new Map<string,{id:string;node:GraphSymbol|null;label:string;x:number;y:number}>();
 nodes.set(root,{id:root,node:center,label:center.name,x:0,y:0});
 const columns=new Map<number,number>();
 const edges=[];
 for(const row of rows){
 const parent=nodes.get(identity(row.from));if(!parent)continue;
 const node=row.incoming?row.edge.source:row.edge.target;
 const id=node?identity(node):JSON.stringify([parent.id,row.edge.spelling,row.edge.relation]);
 if(!nodes.has(id)){
 if(nodes.size>=45)continue;
 const x=parent.x===0?(row.incoming?-210:210):parent.x+Math.sign(parent.x)*210;
 const i=columns.get(x)??0;columns.set(x,i+1);
 nodes.set(id,{id,node,label:node?.name??row.edge.spelling,x,y:Math.ceil(i/2)*(i%2?1:-1)*72});
 }
 const child=nodes.get(id)!;
 edges.push({a:row.incoming?child:parent,b:row.incoming?parent:child,row});
 }
 return {nodes:[...nodes.values()],edges};
}
