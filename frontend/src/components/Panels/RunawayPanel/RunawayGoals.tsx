import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import type { RunawayGoal, RunawayTarget } from "../../../../../types/git";
import { useSettings } from "../../../lib/stores/settings";
import { move } from "../../../lib/runaway-config";

export function RunawayGoals({goals, change}: {goals: RunawayGoal[]; change(rows: RunawayGoal[]):void}) {
  const projects = useSettings(s => s.settings?.projects);
  const [search, setSearch] = useState("");
  const [error,setError] = useState("");
  return <section className="space-y-2">
    <h3 className="flex items-center justify-between font-medium">Work list
      <button onClick={() => change([...goals,{id:crypto.randomUUID(),text:"",targets:[]}])}>+ Add goal</button>
    </h3>
    {!goals.length && <p className="text-zinc-400">Describe what to work on and where.</p>}
    {goals.map((goal,i) => {
      const patch = (v:Partial<RunawayGoal>) => change(goals.map(g => g.id === goal.id ? {...g,...v} : g));
      const toggle = (t:RunawayTarget) => patch({targets: goal.targets.some(x => x.path === t.path)
        ? goal.targets.filter(x => x.path !== t.path) : [...goal.targets,t]});
      return <div key={goal.id} className="space-y-1 border-t border-zinc-800 pt-2">
        <div className="flex items-center gap-1"><span className="mr-auto">Goal {i+1}</span>
          <button aria-label="Move goal up" disabled={!i} onClick={() => change(move(goals,i,i-1))}>↑</button>
          <button aria-label="Move goal down" disabled={i===goals.length-1} onClick={() => change(move(goals,i,i+1))}>↓</button>
          <button onClick={() => change(goals.filter(g => g.id!==goal.id))}>Remove</button>
        </div>
        <textarea aria-label={"Goal "+(i+1)} rows={3} value={goal.text} placeholder="Describe the outcome…" onChange={e=>patch({text:e.target.value})}/>
        {goal.targets.map(t => <button key={t.path} className="block w-full text-left break-all" title={"Remove "+t.path} onClick={()=>toggle(t)}>× {t.path}</button>)}
        <div className="flex flex-wrap gap-1">
          <button onClick={async () => {
            try {
              const path = await open({directory:true,multiple:false,title:"Choose a Runaway folder"});
              if (path && !goal.targets.some(x=>x.path===path)) toggle({path});
            } catch(e) {setError(String(e));}
          }}>Choose folder</button>
          <details className="min-w-0 flex-auto"><summary className="cursor-pointer py-1">Select projects</summary>
            <input aria-label="Search projects" placeholder="Search projects…" value={search} onChange={e=>setSearch(e.target.value)}/>
            <div className="max-h-40 overflow-auto">{projects?.filter(p=>p.localPath && (p.name+" "+p.path).toLowerCase().includes(search.toLowerCase())).map(p=>
              <button className="block w-full truncate text-left" key={p.id} title={p.path} aria-pressed={goal.targets.some(t=>t.path===p.path)} onClick={()=>toggle({path:p.path,projectId:p.id})}>{p.name} · {p.path}</button>)}</div>
          </details>
        </div>
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
  </section>;
}
