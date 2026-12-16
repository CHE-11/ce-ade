import { useState } from "react";
import { reviewRows } from "../../lib/swarm-drafts";
import { chooseDraft, useDraftChoices } from "../../lib/stores/swarm";
import { allowsSwarmDrafts } from "../../lib/agent-security";
import type { SwarmSnapshot } from "../../../../types/git";
import { swarmControl } from "../../lib/git-client";
import { dirtyPaths, useEditor } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { joinPath, projectKey } from "../../lib/paths";

type Workers = SwarmSnapshot["workers"];

function lines(text: string) {
  return text ? text.replace(/\r?\n$/, "").split("\n").length : 0;
}

export function SwarmDraftReview({ id, project, run, review }: {
  id: string;
  project: string | null;
  run: SwarmSnapshot;
  review: boolean;
}) {
  const choices = useDraftChoices(s => s[run.turnId]);
  const [pending, setPending] = useState<number | null>(null);
  const busy = pending === run.revision;
  const [error, setError] = useState("");
  const drafts = reviewRows(run.workers, choices);
  if (!drafts.length) return null;

  const selected = drafts.filter(row => row.included).map(row => row.worker);
  async function decide(kind: "applyDrafts" | "finish" | "discard" | "reviseDraft", worker?: Workers[number], index?:number) {
    if (busy || !review) return;
    if (kind === "applyDrafts") {
      const settings = useSettings.getState().agents;
      if (!project || !allowsSwarmDrafts(settings)) {
        setError("Current permissions prevent applying drafts. Hand off to the lead or stop.");
        return;
      }
      const dirty = new Set(dirtyPaths(useEditor.getState().docs).map(projectKey));
      const conflict = selected.find(w => dirty.has(projectKey(joinPath(project,w.task.file!))));
      if (conflict) {
        setError("Unsaved edits in " + conflict.task.file + ". Resolve them before applying drafts.");
        return;
      }
    }
    setError("");
    const text = worker ? choices?.[worker.id]?.feedback?.trim() ?? "" : "";
    if (new TextEncoder().encode(text).length > 1600) {
      setError("Keep correction notes under 1,600 bytes.");
      return;
    }
    setPending(run.revision);
    try {
      await swarmControl(run.turnId, {
        kind, revision: run.revision,
        selected: kind === "applyDrafts" ? selected.map(w => w.id) : undefined,
        index,
        text,
      });
    } catch (reason) {
      setError(String(reason));
      setPending(null);
    }
  }

  return <section id={id} className="min-w-0 space-y-2 rounded-md border border-violet-400/25 bg-zinc-950/50 p-2 text-xs">
    <h4 id={id+"-heading"} className="font-medium text-violet-200">
      {review ? "Review proposed changes" : "Worker drafts"} · {drafts.length} {drafts.length===1?"file":"files"}
    </h4>
    <div id={id+"-files"} className="max-h-72 space-y-2 overflow-auto">
      {drafts.map(({worker:w, index, reviewer, choice},i) => {
        const draft = w.draft!;
        const key = id+"-file-"+i;
        const canRevise = reviewer?.state === "done" || !!choice?.feedback?.trim();
        return <details id={key} key={w.id} open={review} className="rounded border border-zinc-800">
          <summary id={key+"-title"} className="cursor-pointer break-all px-2 py-1.5 text-zinc-200">
            {draft.isNew?"New · ":""}{w.task.file} · {w.task.role} · {draft.status}
            <span id={key+"-added"} className="ml-2 text-emerald-300">+{draft.edits.reduce((n,e)=>n+lines(e.after),0)}</span>
            <span id={key+"-removed"} className="ml-1 text-red-300">−{draft.edits.reduce((n,e)=>n+lines(e.before),0)}</span>
          </summary>
          {reviewer && <div id={key+"-reviewer"} className="space-y-1 border-t border-zinc-800 p-2">
            <p id={key+"-review-status"} className="text-violet-200">
              Independent review · {reviewer.state} · {reviewer.reportedModel ?? reviewer.model ?? "Provider default"}
            </p>
            <p id={key+"-findings"} className="whitespace-pre-wrap break-words text-zinc-300">
              {reviewer.result || (review ? "Review unavailable. Inspect this draft manually." : "Awaiting findings…")}
            </p>
          </div>}
          {draft.edits.map((edit,j)=><div id={key+"-edit-"+j} key={j} className="border-t border-zinc-800 font-mono text-[11px]">
            {edit.before && <pre id={key+"-before-"+j} className="whitespace-pre-wrap break-all bg-red-500/10 p-1.5 text-red-200">{edit.before}</pre>}
            {edit.after && <pre id={key+"-after-"+j} className="whitespace-pre-wrap break-all bg-emerald-500/10 p-1.5 text-emerald-200">{edit.after}</pre>}
          </div>)}
          {review && <div id={key+"-decision"} className="space-y-2 border-t border-zinc-800 p-2">
            <label id={key+"-accept-label"} className="flex items-center gap-2 text-zinc-100">
              <input id={key+"-accept"} type="checkbox" disabled={busy} checked={!!choice?.selected}
                onChange={e => chooseDraft(run.turnId, w.id, {selected:e.target.checked})}/>
              Include {w.task.file}
            </label>
            {w.attempt < 3 ? <form id={key+"-revision"} className="flex flex-wrap gap-1" onSubmit={e => {
              e.preventDefault();
              void decide("reviseDraft", w, index);
            }}>
              <input id={key+"-feedback"} aria-label={"Correction notes for "+w.task.file} disabled={busy}
                className="min-w-0 flex-1 rounded bg-zinc-800 px-2 py-1" placeholder="Optional correction notes"
                value={choice?.feedback ?? ""} onChange={e => chooseDraft(run.turnId, w.id, {feedback:e.target.value})}/>
              <button id={key+"-revise"} type="submit" disabled={busy || !canRevise}
                className="rounded bg-zinc-800 px-2 py-1 hover:bg-zinc-700 disabled:opacity-50">Revise assignment</button>
            </form> : <p id={key+"-limit"} className="text-zinc-400">Three attempts reached.</p>}
          </div>}
        </details>;
      })}
    </div>
    {review && <>
      <p id={id+"-info"} className="text-zinc-400">Applying rejects unchecked drafts. Revising sends this note and the review to the author and replaces all drafts in that assignment. Hand off discards proposals and lets the lead do the work.</p>
      <div id={id+"-actions"} className="flex flex-wrap gap-2">
        <button id={id+"-apply"} type="button" disabled={busy || !selected.length} onClick={()=>void decide("applyDrafts")} className="rounded bg-violet-400/20 px-2 py-1 text-violet-100 hover:bg-violet-400/30 disabled:opacity-50">Apply {selected.length} of {drafts.length} and verify</button>
        <button id={id+"-handoff"} type="button" disabled={busy} onClick={()=>void decide("finish")} className="rounded px-2 py-1 hover:bg-zinc-800">Hand off</button>
        <button id={id+"-stop"} type="button" disabled={busy} onClick={()=>void decide("discard")} className="rounded px-2 py-1 text-red-300 hover:bg-red-400/10">Discard and stop</button>
      </div>
      {error && <p id={id+"-error"} role="alert" className="text-amber-300">{error}</p>}
    </>}
  </section>;
}
