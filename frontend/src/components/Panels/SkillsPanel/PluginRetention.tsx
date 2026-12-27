import { Combobox } from "@/components/Combobox";
import { useState } from "react";
import type { PluginRetentionReview } from "../../../../../types/git";
import { pluginRetention } from "../../../lib/git-client";

export function PluginRetention({ prefix, project }: { prefix: string; project: string }) {
  const id = prefix + "plugins-retention";
  const [days, setDays] = useState(30);
  const [review, setReview] = useState<PluginRetentionReview>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  async function request(confirmed?: PluginRetentionReview) {
    setBusy(true);
    setReview(undefined);
    setStatus(confirmed ? "Deleting…" : "Checking local records…");
    try {
      const result = await pluginRetention(project, days, confirmed);
      if (confirmed) setStatus("Deleted " + result.ids.length + " captures. Review again to check for more.");
      else if (result.ids.length) {
        setReview(result);
        setStatus("");
      } else setStatus("No matching captures recorded on this device.");
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  return <fieldset id={id} disabled={busy} className="min-w-0 space-y-2 border-t border-zinc-800 pt-2">
    <legend id={id+"-title"}>Hindsight cleanup</legend>
    <p id={id+"-scope"} className="text-zinc-400">Review up to 50 captures recorded for this project on this device. Older untracked documents stay in Hindsight.</p>
    <Combobox id={id+"-age"} aria-label="Capture age"
      value={days} onValueChange={picked =>{setDays(Number(picked)); setReview(undefined); setStatus("");}}>
      {[7,30,90,0].map(n=><option id={id+"-days-"+n} key={n} value={n}>{n ? "Older than "+n+" days" : "All ages"}</option>)}
    </Combobox>
    {review ? <>
      <p id={id+"-warning"} className="break-words text-amber-300">Permanently delete {review.ids.length} documents and their associated memories from {review.bank} on port {review.port}? This affects everyone sharing the bank.</p>
      <button id={id+"-cancel"} className="mr-2 rounded bg-zinc-800 px-2 py-1" onClick={()=>setReview(undefined)}>Cancel</button>
      <button id={id+"-delete"} className="rounded bg-red-950 px-2 py-1 text-red-200" onClick={()=>void request(review)}>Delete permanently</button>
    </> : <button id={id+"-review"} className="block rounded bg-zinc-800 px-2 py-1" onClick={()=>void request()}>Review cleanup</button>}
    <p id={id+"-status"} role="status" className="break-words">{status}</p>
  </fieldset>;
}
