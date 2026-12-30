import type { RunawayRun } from "../../../../../types/git";

export function RunawayPlan({run}:{run:RunawayRun}) {
  return <div className="divide-y divide-zinc-800">
    {run.tasks.map(t=><details key={t.id} className="py-2 break-words">
      <summary className="cursor-pointer"><span className="text-zinc-400">{t.turn?"Active":t.state} · {t.goal?"Requested":"Discovered"} · </span>{t.title}</summary>
      <p className="break-all text-zinc-400">{t.path}</p>
      <p>{t.reason}</p><p>{t.criteria}</p>
      {t.after.length>0 && <p>After {t.after.map(id=>run.tasks.find(x=>x.id===id)?.title).join(", ")}</p>}
      <p>{t.agent} {t.selection.model} {t.selection.thinking} · {t.attempts} attempts</p>
      {t.assignments.map(a=><p className="text-zinc-400" key={a.turn}>{a.role==="queued"?"Worker":a.role} · {a.agent} · {a.selection.model} {a.selection.thinking}</p>)}
      {t.files.map(f=><p key={f} className="break-all font-mono">{f}</p>)}
      <p className="whitespace-pre-wrap">{t.evidence}</p>
      {t.review && <p className="whitespace-pre-wrap text-zinc-400">{t.review}</p>}
    </details>)}
  </div>;
}
