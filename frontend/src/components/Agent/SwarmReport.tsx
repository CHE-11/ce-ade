import type { Run } from "../../lib/stores/swarm";
import { comparison, countTokens, type Measurement } from "../../lib/swarm-usage";

function metrics(sample:Measurement) {
  return [sample.tokens == null ? "Tokens unknown" : sample.tokens.toLocaleString()+" tokens",
    sample.cost ? sample.cost.amount.toFixed(4)+" "+sample.cost.currency : "Cost unknown",
    (sample.durationMs/1000).toFixed(1)+"s"].join(" · ");
}

export function SwarmReport({run,id,inspect}:{run:Run;id:string;inspect:(index:number)=>void}) {
  const {baseline, measurement}=run;
  const delta = baseline && measurement ? comparison(baseline,measurement) : null;
  return <section id={id} className="space-y-2">
    <h4 id={id+"-title"} className="font-medium text-violet-200">{run.ended?"Contributions":"Work in progress"}</h4>
    {run.workers.map((w,index) => <article id={id+"-row-"+index} key={w.id} className="rounded border border-zinc-800 p-2">
      <button id={id+"-go-"+index} type="button" onClick={()=>inspect(index)} className="text-left text-violet-200 hover:underline">
        {w.task.role} · {w.state} · {countTokens(run.usage[w.id])?.toLocaleString() ?? "Unknown"} tokens
      </button>
      <p id={id+"-result-"+index} className="line-clamp-3 break-words">{w.result || w.task.goal}</p>
      {w.drafts?.map((d,i)=><p id={id+"-file-"+index+"-"+i} key={d.id} className="break-all font-mono text-zinc-400">{d.file} · {d.status}</p>)}
    </article>)}
    <p id={id+"-lead"}>Lead · {run.lead} · {run.verification?.summary ?? run.verificationNote ?? run.phase}</p>
    {measurement && <div id={id+"-comparison"} className="space-y-1 rounded bg-black/20 p-2">
      <p id={id+"-swarm"}>Swarm · {metrics(measurement)}</p>
      {baseline && delta ? <>
        <p id={id+"-single"}>Single agent · {metrics(baseline)}</p>
        <p id={id+"-delta"} className="text-violet-200">
          {delta.tokens == null ? "Token difference unknown" : Math.abs(delta.tokens).toLocaleString() + (delta.tokens>=0?" fewer tokens":" more tokens")}
          {delta.amount != null && " · "+Math.abs(delta.amount).toFixed(4)+" "+baseline.cost?.currency+(delta.amount>=0?" saved":" extra")}
          {" · "+(Math.abs(delta.ms)/1000).toFixed(1)+(delta.ms>=0?"s faster":"s slower")}
        </p>
        <p id={id+"-scope"} className="text-zinc-400">Estimate from the same prompt, project, provider, model and thinking setting. Context may differ. Time includes review waits and excludes post-turn checks.</p>
      </> : <p id={id+"-missing"} className="text-zinc-400">No earlier matching Agent run. Compare by running the same text-only request in Agent mode first.</p>}
    </div>}
  </section>;
}
