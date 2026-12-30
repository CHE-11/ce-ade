import { useState } from "react";
import type { ComputerDiff } from "../../../../types/git";
import { computerRepository } from "@/lib/git-client";
import type { Item } from "@/lib/remote/exchange";
import { exchange } from "@/lib/stores/remote-computers";
import { FileDiff } from "../ChatMode/LocalFileEditor";
import { Button } from "../Button";

export function ConnectedReview({item,id,current,onChanges}:{item:Item;id:string;current:boolean;onChanges:()=>void}) {
  const [data,setData]=useState<ComputerDiff>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const report=item.report!,base=item.task!.base;
  const decide=(choice:Item["decision"])=>{item.decision=choice;exchange.touch();};
  async function review(merge=false, index=0, page=0) {
    if (busy || !item.repo || merge && (!current || data?.head!==report.head || item.decision)) return;
    setBusy(true);setError("");
    try {
      const result=await computerRepository.review(item.repo,base,report,merge,index,page);
      setData(result);
      if (merge) {
        decide("merged");
        window.dispatchEvent(new CustomEvent("ce-ade-merged-repository",{detail:item.repo}));
      }
    } catch (e) {setData(undefined);setError(String(e));}
    finally {setBusy(false);}
  }
  if (!current || item.decision) return <p id={id+"-decision"} className="py-1 text-zinc-400">
    {item.decision==="merged" ? "Merged locally" : item.decision==="changes" ? "Describe the changes below and send to run checks again." :
      item.decision==="keep" ? "Branch kept" : item.decision==="rejected" ? "Rejected · Branch retained" : "Previous review superseded"} · {report.head.slice(0,8)}
  </p>;
  const patch=data?.diff ?? "";
  const lines=patch.split("\n");
  const start=lines.findIndex(line=>line.startsWith("@@"));
  const hunk=start<0 ? [] : lines.slice(start);
  const inline=data?.pages===1 && hunk.length>0 && hunk.length<=1200;
  const side=(exclude:string)=>hunk.filter(line=>!line.startsWith(exclude)).map(line=>line.startsWith("@@")?line:line.slice(1)).join("\n");
  return <section id={id+"-review"} className="space-y-2 border-t border-zinc-800 py-2">
    <p id={id+"-target"} className="font-medium">Ready for review · {report.head.slice(0,8)} → {base.branch}</p>
    <p id={id+"-findings"} className="whitespace-pre-wrap text-zinc-400">{report.review}</p>
    {data && <>
      <pre id={id+"-commits"} className="whitespace-pre-wrap">{data.commits}</pre>
      <select id={id+"-files"} aria-label="Changed files" className="max-w-full bg-zinc-900" title={data.files[data.index]} disabled={busy} value={data.index} onChange={e=>void review(false,Number(e.target.value))}>
        {data.files.map((file,n)=><option id={id+"-file-"+n} key={file} value={n}>{file}</option>)}
      </select>
      {inline && <FileDiff id={id+"-changes"} before={side("+")} after={side("-")}/>}
      {data.pages>1 && <div id={id+"-pages"} className="flex items-center gap-2">
        <Button id={id+"-prev"} size="xs" disabled={busy || data.page===0}
          onClick={()=>void review(false,data.index,data.page-1)}>Previous</Button>
        <span id={id+"-page"} aria-live="polite">Page {data.page+1} of {data.pages}</span>
        <Button id={id+"-next"} size="xs" disabled={busy || data.page+1===data.pages}
          onClick={()=>void review(false,data.index,data.page+1)}>Next</Button>
      </div>}
      {inline ? <details id={id+"-patch"} key={data.index}>
        <summary id={id+"-show"}>View file patch</summary>
        <pre id={id+"-diff"} className="max-h-96 overflow-auto">{patch}</pre>
      </details> : <pre id={id+"-diff"} key={data.index+"-"+data.page} tabIndex={0} className="max-h-96 overflow-auto">{patch}</pre>}
    </>}
    {error && <p id={id+"-error-text"} role="alert">{error}</p>}
    <div id={id+"-choices"} className="flex flex-wrap gap-1">
      <Button id={id+"-approve"} size="xs" variant="primary" disabled={busy} onClick={()=>void review(!!data)}>{busy?"Checking…":data?"Approve and merge locally":"Fetch and review"}</Button>
      <Button id={id+"-changes-request"} size="xs" disabled={busy} onClick={()=>{decide("changes");onChanges();}}>Request changes</Button>
      <Button id={id+"-keep"} size="xs" disabled={busy} onClick={()=>decide("keep")}>Keep branch</Button>
      <Button id={id+"-reject"} size="xs" disabled={busy} onClick={()=>decide("rejected")}>Reject</Button>
    </div>
  </section>;
}
