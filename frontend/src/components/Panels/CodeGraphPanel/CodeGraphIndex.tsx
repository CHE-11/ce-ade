import type {CodeGraphStatus,GraphReply} from "../../../../../types/git";
import {size} from "./code-graph-utils";
export function CodeGraphIndex({status:s,data,run}:{status:CodeGraphStatus;data?:GraphReply;run:(op:string)=>void}){
 const p=s.progress;
 return <div className="min-h-0 overflow-auto p-3">
 <div className="cg-bar"><strong className="mr-auto capitalize">{s.state}</strong>
 {s.state!=="disabled"&&<><button onClick={()=>run("refresh")} title="Reuse unchanged files">{s.error?"Retry":"Refresh"}</button>
 <button onClick={()=>run("rebuild")} title="Reparse every eligible file">Full rebuild</button></>}</div>
 <label className="my-3 block"><input type="checkbox" checked={s.state!=="disabled"} onChange={()=>run("toggle")}/> Enable Code Graph for all projects</label>
 {p&&s.state!=="disabled"&&<>{["indexing","updating"].includes(s.state)&&
 <progress aria-label="Indexing progress" className="block h-1 w-full accent-sky-500" max={p.total||1} value={p.total?p.processed:undefined}/>}
 <p>{p.processed} / {p.total||"unknown"} processed · {p.elapsed<1000?p.elapsed+" ms":(p.elapsed/1000).toFixed(1)+" s"}</p>
 <p>{p.reused} reused · {p.changed} changed · {p.skipped} skipped · {p.failed} failed</p></>}
 <p className="mt-2">Generation {s.generation??"—"} · Cache {data?.size!=null?size(data.size):"—"}</p>
 <p>Last success {s.updated?new Date(s.updated).toLocaleString():"—"}</p>
 {data?.unavailable&&<p>Statistics unavailable</p>}
 {Object.entries(data?.stats??{}).map(([label,counts])=><section className="mt-3 border-t border-zinc-800 pt-2" key={label}>
 <strong className="capitalize">{label}</strong>
 {Object.entries(counts).map(([name,n])=><div key={name} className="flex justify-between py-0.5"><span>{name}</span>{n.toLocaleString()}</div>)}</section>)}
 <p className="mt-3 text-zinc-400">Rust and JS/TS files up to 1 MiB. Source verification is limited to 512 KiB. Ignored files are excluded. Incomplete syntax and dynamic calls can leave gaps. Stored confidence counts precede candidate lookup.</p>
 </div>
}
