import { useEffect, useState } from "react";
import type { RunawayRun } from "../../../../../types/git";
import type { AgentQuestionRequest } from "../../../../../types/agents";
import { respondAgentPermission, respondAgentQuestion } from "../../../lib/agent-client";
import { useRunaway } from "../../../lib/stores/runaway";

function reply(call:Promise<void>) {
  void call.catch(error=>useRunaway.setState({error:String(error)}));
}

function Question({ask}:{ask:AgentQuestionRequest}) {
  const [values,set] = useState<Record<string,string[]>>({});
  const [other,write] = useState<Record<string,string>>({});
  return <div>{ask.questions.map(q=><fieldset key={q.id}>
    <legend>{q.question}</legend>
    {q.options.map(o=><label className="block" key={o.label}>
      <input type={q.multiSelect?"checkbox":"radio"} name={ask.requestId+q.id} checked={values[q.id]?.includes(o.label)??false}
        onChange={e=>set({...values,[q.id]:!q.multiSelect?[o.label]:e.target.checked?[...(values[q.id]??[]),o.label]:values[q.id].filter(x=>x!==o.label)})}/>
      {o.label} {o.description}</label>)}
    <input aria-label="Custom answer" placeholder="Your answer" value={other[q.id]??""} onChange={e=>write({...other,[q.id]:e.target.value})}/>
  </fieldset>)}
  <button disabled={ask.questions.some(q=>!values[q.id]?.length&&!other[q.id]?.trim())} onClick={()=>reply(respondAgentQuestion(ask.requestId,ask.questions.map(q=>({id:q.id,question:q.question,selected:values[q.id]??[],other:other[q.id]}))))}>Send answers</button>
  <button onClick={()=>reply(respondAgentQuestion(ask.requestId,[],true))}>Skip</button></div>;
}

function Elapsed({run}:{run:RunawayRun}) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{if(run.since){const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer);}},[run.since]);
  const seconds=Math.floor((run.elapsed+(run.since?Math.max(0,now-run.since):0))/1000);
  return <>{Math.floor(seconds/60)}m {seconds%60}s</>;
}

export function RunawayActivity({run}:{run:RunawayRun}) {
  return <div className="space-y-3 break-words">
    <p><Elapsed run={run}/> · {run.tasks.filter(t=>t.state==="accepted").length} accepted · {run.tasks.filter(t=>t.state==="blocked").length} blocked</p>
    {run.requests.map(r=>{
      const task=run.tasks.find(t=>t.turn===r.turnId);
      return <section key={r.requestId} className="border-y border-zinc-700 py-2"><h3>Waiting for you · {task?.title}</h3>
        <p className="break-all">{task?.path}</p>
        {"questions" in r?<Question ask={r}/>:<>
          <p>{r.prompt}</p><pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(r.call,null,2)}</pre>
          <button onClick={()=>reply(respondAgentPermission(r.turnId,r.requestId,true,"once"))}>Allow once</button>
          <button onClick={()=>reply(respondAgentPermission(r.turnId,r.requestId,false,"deny"))}>Deny</button>
        </>}
      </section>;
    })}
    {run.config.providers.map((p,i)=><div key={p.agent} className="border-t border-zinc-800 pt-2">
      <p className="font-medium">{p.agent} · {i<run.index?"Finished":i>run.index?"Waiting":run.phase}</p>
      <p>★ {p.combos[p.star].model} · {p.combos[p.star].thinking||"Default"} {i===run.index && run.remaining!=null && " · "+Math.floor(run.remaining)+"% left"}</p>
      {i===run.index && run.disabled.length>0 && <p>Limit reached · {run.disabled.join(", ")}</p>}
      {run.handoffs[i] && <p>{run.handoffs[i]}</p>}
      {Array.from(new Set(run.tasks.filter(t=>t.assignments.some(a=>a.agent===p.agent)).map(t=>t.path))).map(path=>{
        const tasks=run.tasks.filter(t=>t.path===path&&t.agent===p.agent);
        const worked=run.tasks.filter(t=>t.path===path&&t.assignments.some(a=>a.agent===p.agent&&a.role==="queued"));
        return <div key={path} className="mt-1 break-all text-zinc-400">{path} · {worked.length} worked · {tasks.filter(t=>t.state==="accepted").length} accepted
          {tasks.filter(t=>t.turn||t.state==="blocked").map(t=><p key={t.id} className="break-words text-zinc-200">{t.selection.model} {t.selection.thinking} · {t.turn&&t.state==="queued"?"Working":t.state} · {t.title} {t.review}</p>)}
        </div>;
      })}
    </div>)}
  </div>;
}
