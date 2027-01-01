import type { GraphSymbol, GraphLink, GraphActivity } from "../../../../../types/git";
export const key=(s:GraphSymbol)=>JSON.stringify([s.path,s.id]);

export function visit(history: GraphSymbol[], cursor: number, node: GraphSymbol) {
  // Back must retrace cycles. Only a consecutive repeat is a no-op.
  if (history[cursor] && key(history[cursor]) === key(node)) return {history, cursor};
  const next = [...history.slice(0, cursor + 1), node].slice(-32);
  return {history: next, cursor: next.length - 1};
}
export const file=(s:GraphSymbol)=>s.path.split("/").pop();
export const why={
 exact:"Structural declaration in this file",
 inferred:"Matching module or unique declaration in scope",
 ambiguous:"Several possible targets. Inspect the candidates.",
 unresolved:"No reliable binding. Dynamic calls require source inspection."
};
export type Row={edge:GraphLink; incoming:boolean; from:GraphSymbol};
export const neighbor=({edge,incoming}:Row)=>incoming?edge.source:edge.target;
export function savings(rows:GraphActivity[]){
 const valid=rows.filter(r=>r.baseline!=null && r.outcome==="success" && r.count>0);
 const bytes=valid.reduce((n,r)=>n+r.bytes+(r.reads??0),0);
 const baseline=valid.reduce((n,r)=>n+(r.unique??r.baseline??0),0);
 return {bytes,baseline,reduction:baseline?((1-bytes/baseline)*100).toFixed(1)+"%":"Unavailable"};
}
export const size=(n:number)=>n<1024?n+" B":n<1048576?(n/1024).toFixed(1)+" KiB":(n/1048576).toFixed(1)+" MiB";
