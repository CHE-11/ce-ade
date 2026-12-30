import {useEffect,useState} from "react";
import type {ComputerChange, ExchangeFile} from "../../../../types/git";
import type {Item} from "@/lib/remote/exchange";
import {exchange,useComputers} from "@/lib/stores/remote-computers";
import {computerFiles} from "@/lib/git-client";
import {useEditor} from "@/lib/stores/editor";
import {Button} from "../Button";
import {FileDiff} from "../ChatMode/LocalFileEditor";

type Change={name:string;before?:ExchangeFile;after?:ExchangeFile};

function guard(project:string,item:Item,name:string) {
  const editor=useEditor.getState();
  if(editor.project!==project || exchange.device(item.peer)?.revision!==item.revision ||
    item.decision || !exchange.history.includes(item))throw Error("The project or access changed. Reopen the review.");
  const normalize=(s:string)=>s.replaceAll("\\","/").toLowerCase();
  if(Object.values(editor.docs).some(d=>d.dirty && [normalize(name),normalize(project+"/"+name)].includes(normalize(d.path))))
    throw Error("Save or resolve unsaved changes to "+name+" first.");
}

export function RemoteChangesReview({item,id,project,disabled}:{item:Item;id:string;project:string;disabled:boolean}){
  const changes=item.changes!;
  const returned=useComputers(()=>exchange.history.find(i=>i.incoming && i.peer===item.peer && i.returnFor===item.id && i.path)?.path);
  const rows:Change[]=[...changes.files.map(after=>({name:after.path,after,before:item.files.find(f=>f.path===after.path)})),
    ...changes.deleted.map(name=>({name,before:item.files.find(f=>f.path===name)}))];
  const remaining=rows.filter(row=>!item.applied?.includes(row.name));
  const [selected,select]=useState<string[]>([]);
  const [name,open]=useState("");
  const [preview,setPreview]=useState<ComputerChange|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [waiting,wait]=useState(false);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    if(!waiting || returned)return;
    const timer=setTimeout(()=>{wait(false);setError("Check the file inbox and transfer permissions, then retry.");},30000);
    return ()=>clearTimeout(timer);
  },[waiting,returned]);
  useEffect(()=>{
    const row=rows.find(r=>r.name===name);
    if(!row)return;
    let current=true;
    setPreview(null);
    void computerFiles.change(project,returned,row.before,row.after).then(data=>{
      if(current)setPreview(data);
    },e=>{if(current)setError(String(e));});
    return ()=>{current=false;};
  },[project,returned,name,revision]);
  function finish(choice:Item["decision"]){item.decision=choice;exchange.touch();refresh(n=>n+1);}
  async function apply(list:Change[]){
    setBusy(true);setError("");
    try{
      for(const row of list){
        guard(project,item,row.name);
        await computerFiles.change(project,returned,row.before,row.after,true);
        (item.applied??=[]).push(row.name);
        exchange.touch();
        window.dispatchEvent(new CustomEvent("ce-ade-merged-repository",{detail:project}));
      }
      if(list.length===remaining.length)finish("merged");
    }catch(e){setError(String(e));}
    finally{open("");select([]);refresh(n=>n+1);setBusy(false);}
  }
  if(item.decision)return <p id={id+"-result"}>{item.decision==="merged"?"Applied locally":item.decision==="changes"?"Describe your requested changes below.":"Changes rejected"}</p>;
  return <section id={id} className="grid gap-2 border-t border-zinc-800 py-2">
    <strong id={id+"-title"}>{remaining.length} changes ready for review</strong>
    {changes.files.length>0 && !returned ?
      <Button id={id+"-fetch"} size="xs" disabled={disabled||waiting} onClick={()=>{
        wait(true);setError("");void exchange.fetchChanges(item).catch(e=>{setError(String(e));wait(false);});
      }}>{waiting?"Waiting for files…":"Fetch changes"}</Button> :
      <>
        {remaining.map((row,index)=><div id={id+"-row-"+index} key={row.name} className="flex items-center gap-2">
          <input id={id+"-include-"+index} type="checkbox" aria-label={"Include "+row.name} checked={selected.includes(row.name)}
            onChange={e=>select(e.target.checked?[...selected,row.name]:selected.filter(n=>n!==row.name))}/>
          <button id={id+"-view-"+index} className="truncate text-left hover:text-zinc-100" title={row.name}
            onClick={()=>{setError("");open(row.name);refresh(n=>n+1);}}>
            {row.after?row.before?"Modified":"Added":"Deleted"} · {row.name}
          </button>
        </div>)}
        {name && preview && (preview.before===null || preview.after===null ?
          <p id={id+"-binary"}>Binary or large file. Text preview unavailable.</p>:
          <FileDiff id={id+"-diff"} before={preview.before} after={preview.after}/>)}
        <div id={id+"-actions"} className="flex flex-wrap gap-2">
          <Button id={id+"-apply"} size="xs" disabled={busy||disabled||!selected.length} onClick={()=>void apply(remaining.filter(r=>selected.includes(r.name)))}>Apply selected</Button>
          <Button id={id+"-all"} size="xs" disabled={busy||disabled} onClick={()=>void apply(remaining)}>Apply all</Button>
        </div>
      </>}
    <div id={id+"-other"} className="flex gap-2">
      <Button id={id+"-request"} size="xs" disabled={disabled||busy} onClick={()=>finish("changes")}>Request changes</Button>
      <Button id={id+"-reject"} size="xs" disabled={disabled||busy} onClick={()=>finish("rejected")}>Reject</Button>
    </div>
    {error && <p id={id+"-error"} role="alert" className="text-amber-400">{error}</p>}
  </section>;
}
