import type {GraphSymbol} from "../../../../../types/git";
export function CodeGraphDetails({node,open}:{node:GraphSymbol;open:(s:GraphSymbol)=>void}){
 return <div className="break-words">
 <strong>{node.name}</strong> · {node.kind}
 <div className="text-zinc-400">{node.path}:{node.line}</div>
 <code>{node.signature}</code><p>{node.docs}</p>
 <div className="cg-bar"><button onClick={()=>open(node)}>Open declaration</button>
 <button onClick={()=>void navigator.clipboard.writeText(node.name)}>Copy name</button>
 <button onClick={()=>void navigator.clipboard.writeText(node.path)}>Copy path</button></div></div>
}
