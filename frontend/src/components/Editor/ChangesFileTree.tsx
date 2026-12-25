import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { fileName } from "../../lib/paths";
import { fileKey, type ChangeFile } from "../../lib/changes-model";
import { Counts } from "../Agent/TurnChangesSummary";
import { FileIcon } from "./FileIcon";

type Node = { key: string; name: string; files: ChangeFile[]; children: Map<string, Node>; file?: ChangeFile };

function tree(files: ChangeFile[], filter: string, closed: Set<string>) {
  const roots = new Map<string, Node>();
  const search = filter.trim().toLowerCase();
  for (const file of files) {
    if (!file.path.toLowerCase().includes(search)) continue;
    let parent = roots;
    const parts = [file.repo,file.scope,...file.path.split("/")];
    const path: string[] = [];
    for (const [i, part] of parts.entries()) {
      path.push(part);
      const leaf = i === parts.length - 1;
      const key = leaf ? fileKey(file) : JSON.stringify(path);
      let node = parent.get(part);
      if (!node) {
        node = { key, name: i === 0 ? fileName(part) || part : part, files: [], children: new Map(), file: leaf ? file : undefined };
        parent.set(part,node);
      }
      node.files.push(file);
      parent = node.children;
    }
  }
  const rows: { node: Node; depth: number }[] = [];
  function flatten(nodes: Map<string,Node>, depth: number) {
    for (const node of nodes.values()) {
      rows.push({ node, depth });
      if (search || !closed.has(node.key)) flatten(node.children,depth+1);
    }
  }
  flatten(roots,0);
  return rows;
}

export function ChangesFileTree({ files, selected, jump, closed, toggle }: {
  files: ChangeFile[]; selected: string; jump: (key:string) => void; closed: Set<string>; toggle: (key:string)=>void;
}) {
  const [filter,setFilter] = useState("");
  const [top,setTop] = useState(0);
  const [height,setHeight] = useState(600);
  const host = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => tree(files,filter,closed), [files,filter,closed]);
  const first = Math.min(Math.max(0,rows.length-1),Math.max(0, Math.floor(top/24)-6));
  const end = Math.ceil((top+height)/24)+6;
  useEffect(() => {
    const el = host.current!;
    const resize = new ResizeObserver(() => setHeight(el.clientHeight));
    resize.observe(el);
    return () => resize.disconnect();
  },[]);
  useEffect(() => {
    const el = host.current!;
    const i = rows.findIndex(r => r.node.key === selected);
    if (i >= 0 && (i*24 < el.scrollTop || (i+1)*24 > el.scrollTop+el.clientHeight))
      el.scrollTop = Math.max(0,i*24-el.clientHeight/2);
  },[selected,rows]);
  return <div className="flex h-full min-w-0 flex-col">
    <input type="search" aria-label="Search changed files" placeholder="Search files…" value={filter}
      onChange={e => { setFilter(e.target.value); host.current!.scrollTop = 0; }}
      className="m-2 rounded border border-zinc-700 bg-transparent px-2 py-1 outline-sky-500" />
    <div ref={host} onScroll={e=>setTop(e.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-auto">
      {!rows.length && <div className="p-3 text-zinc-500">No matching files</div>}
      <div style={{paddingTop:first*24,paddingBottom:Math.max(0,rows.length-end)*24}}>
        {rows.slice(first,end).map(({node,depth},offset) => {
          const file = node.file;
          const expanded = !!filter.trim() || !closed.has(node.key);
          const Icon = expanded ? ChevronDown : ChevronRight;
          return <button key={node.key} data-index={first+offset} aria-current={file && node.key === selected}
            aria-expanded={file ? undefined : expanded} title={file ? file.repo+"/"+file.path+" · "+file.status : node.files[0].repo+" / "+node.name}
            style={{paddingLeft:8+Math.min(depth,7)*10}} onClick={()=>file ? jump(node.key) : toggle(node.key)}
            onKeyDown={e=>{
              let index = first+offset;
              switch (e.key) {
                case "ArrowDown": index++; break;
                case "ArrowUp": index--; break;
                case "Home": index=0; break;
                case "End": index=rows.length-1; break;
                case "ArrowRight": if (!file && !expanded) toggle(node.key); else index++; break;
                case "ArrowLeft": if (!file && expanded) toggle(node.key); else while(index>0 && rows[index].depth>=depth) index--; break;
                default: return;
              }
              e.preventDefault();
              if (index<0 || index>=rows.length) return;
              const el = host.current!;
              if (index*24<el.scrollTop || index*24+24>el.scrollTop+el.clientHeight) {
                el.scrollTop = Math.max(0,index*24-el.clientHeight/2);
                setTop(el.scrollTop);
              }
              requestAnimationFrame(()=>el.querySelector<HTMLButtonElement>('[data-index="'+index+'"]')?.focus());
            }}
            className="flex h-6 w-full items-center gap-1 pr-2 text-left hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500 aria-current:bg-sky-500/15">
            {file ? <FileIcon id={"changes-icon-"+(first+offset)} path={file.path} size={13} /> : <Icon size={13} className="shrink-0" />}
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            {file && <span className="text-[10px] text-zinc-400">{file.status[0].toUpperCase()}</span>}
            <Counts files={node.files} />
          </button>;
        })}
      </div>
    </div>
  </div>;
}
