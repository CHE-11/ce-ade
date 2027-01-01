import { useEffect, useSyncExternalStore } from "react";
import { Star, GripVertical } from "lucide-react";
import type { RunawayProvider, RunawayCombo } from "../../../../../types/git";
import { composerModels, providerModels, BUILTIN_AGENTS, builtinAgentLabel, offeredThinking, selectableAgents, THINKING_LEVELS } from "../../../lib/agent-models";
import { useAgentCatalog } from "../../../lib/stores/agent-catalog";
import { useSettings } from "../../../lib/stores/settings";
import { usageStore } from "../../../lib/provider-usage-store";
import { supported } from "../../../lib/provider-usage";
import { invalidProvider, move, quotaLeft } from "../../../lib/runaway-config";
import { Combobox } from "../../Combobox";
import { AgentMark } from "../../Settings/AgentCombobox";
import { ModelCombobox } from "../../Settings/ModelCombobox";
import { useAgentComposerModels } from "../../Agent/useAgentComposerModels";

const empty = () => ({model:"",thinking:""});

export function useProviderError(rows:RunawayProvider[]) {
  const settings = useSettings(s=>s.agents);
  const catalog = useAgentCatalog(s=>s.catalog);
  const advertised = useAgentCatalog(s=>s.advertised);
  const readings = useSyncExternalStore(usageStore.subscribe,usageStore.snapshot);
  for (const {agent,combos} of rows) {
    const label = builtinAgentLabel(agent);
    if (settings.enabledAgents && !settings.enabledAgents.includes(agent)) return label+" is disabled.";
    const reading = readings.get(agent);
    if (!supported.has(agent) || reading?.stale || quotaLeft(reading?.data)===null) {
      return reading?.loading ? "Checking "+label+" limits…" : "Refresh "+label+" limits or remove the provider.";
    }
    const source = providerModels(agent,settings.models[agent]??"",catalog[agent]??[],advertised,catalog,settings.modelIgnore);
    const choices = composerModels(source,settings.hiddenModels?.[agent]).catalog;
    if (combos.some(c=>!choices.some(m=>m.id===c.model) ||
        (c.thinking && !offeredThinking(advertised,agent,c.model)?.some(level=>level===c.thinking)))) {
      return "Check the model and thinking choices for "+label+".";
    }
  }
  return "";
}

function Combinations({p,id,update}:{p:RunawayProvider;id:string;update(p:RunawayProvider):void}) {
  const {catalog,modelsLoading,modelsError,ignored} = useAgentComposerModels(p.agent);
  const advertised = useAgentCatalog(s=>s.advertised);
  const patch = (i:number, c:RunawayCombo) => update({...p,combos:p.combos.map((v,j)=>i===j?c:v)});
  return <>
    {p.combos.map((c,i)=>{
      const levels = offeredThinking(advertised,p.agent,c.model);
      const invalid = c.model && (!catalog.some(m=>m.id===c.model) || (c.thinking && !levels?.some(l=>l===c.thinking)));
      return <div key={i}>
        <div className="flex flex-wrap items-center gap-1">
          <button className="text-amber-400" title="Orchestrator" aria-label={"Star combination "+(i+1)} aria-pressed={p.star===i} onClick={()=>update({...p,star:i})}><Star size={14} fill={p.star===i?"currentColor":"none"}/></button>
          <div className="min-w-0 flex-[1_1_8rem]"><ModelCombobox id={id+"-"+i} compact value={c.model} models={catalog} ignored={ignored} loading={modelsLoading} disabled={false} allowCustom={false} title={c.model||"Choose model"} onChange={model=>patch(i,{model,thinking:""})}/></div>
          <select aria-label="Thinking mode" disabled={!levels?.length} value={c.thinking} onChange={e=>patch(i,{...c,thinking:e.target.value})}>
            <option value="">Default</option>
            {THINKING_LEVELS.filter(l=>levels?.includes(l.id)).map(l=><option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
          <button aria-label="Remove combination" disabled={p.combos.length===1} onClick={()=>update({...p,star:p.star===i?0:p.star-Number(i<p.star),combos:p.combos.filter((_,j)=>j!==i)})}>×</button>
        </div>
        {invalid && !modelsLoading && <p role="alert">Choose an available model and thinking mode.</p>}
      </div>;
    })}
    {modelsError && <p>{modelsError}</p>}
    <button disabled={p.combos.length>=10} onClick={()=>update({...p,combos:[...p.combos,empty()]})}>+ Add combination · {p.combos.length}/10</button>
    <p className="text-zinc-400">{invalidProvider(p)}</p>
  </>;
}

export function RunawayProviders({rows,id,change}:{rows:RunawayProvider[];id:string;change(rows:RunawayProvider[]):void}) {
  const {enabledAgents,agentOrder,customAgents,modelIgnore} = useSettings(s=>s.agents);
  const names = selectableAgents([...BUILTIN_AGENTS,...customAgents.map(c=>c.name)],enabledAgents,agentOrder,modelIgnore);
  const remaining = names.filter(agent => !rows.some(row => row.agent === agent));
  const readings = useSyncExternalStore(usageStore.subscribe,usageStore.snapshot);
  const membership = JSON.stringify(names.filter(n=>supported.has(n)));
  useEffect(()=>usageStore.watch(JSON.parse(membership)),[membership]);
  function quota(agent:string) {
    const r = readings.get(agent);
    const left = quotaLeft(r?.data);
    if (!names.includes(agent)) return "Disabled";
    if (!supported.has(agent)) return "No quota signal";
    if (r?.stale) return "Quota stale";
    if (left!==null) return Math.floor(left)+"% minimum left";
    return r?.loading ? "Checking…" : "No subscription limit available";
  }
  return <section className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-1"><h3 className="font-medium">Providers</h3>
      <Combobox
        id={`${id}-add-provider`}
        aria-label="Add provider"
        className="w-40"
        value=""
        placeholder={remaining.length ? "+ Add provider" : "No more providers"}
        disabled={!remaining.length}
        searchable
        iconFor={agent => <AgentMark id={`${id}-provider-icon-${encodeURIComponent(agent)}`} agent={agent} />}
        onValueChange={agent => change([...rows, { agent, star: 0, combos: [empty()] }])}
      >
        {remaining.map(agent => {
          const reading = readings.get(agent);
          const disabled = !supported.has(agent) || quotaLeft(reading?.data) === null || reading?.stale;
          return (
            <option id={`${id}-provider-option-${encodeURIComponent(agent)}`} key={agent} value={agent} disabled={disabled}>
              {builtinAgentLabel(agent)} · {quota(agent)}
            </option>
          );
        })}
      </Combobox>
    </div>
    <p className="text-zinc-400">Providers run in order. Star one combination per provider to plan and review work.</p>
    {rows.map((p,i)=><div key={p.agent} className="space-y-1 border-t border-zinc-800 pt-2" onDragOver={e=>e.preventDefault()} onDrop={e=>{
      e.preventDefault();change(move(rows,rows.findIndex(r=>r.agent===e.dataTransfer.getData("application/x-runaway")),i));
    }}>
      <div className="flex flex-wrap items-center gap-1">
        <span draggable onDragStart={e=>e.dataTransfer.setData("application/x-runaway",p.agent)} className="cursor-grab"><GripVertical size={14}/></span>
        <strong className="mr-auto font-medium">{builtinAgentLabel(p.agent)}</strong>
        <button disabled={!i} aria-label="Move provider up" onClick={()=>change(move(rows,i,i-1))}>↑</button>
        <button disabled={i===rows.length-1} aria-label="Move provider down" onClick={()=>change(move(rows,i,i+1))}>↓</button>
        <button aria-label="Remove provider" onClick={()=>change(rows.filter(r=>r!==p))}>×</button>
      </div>
      <button title="Refresh limits" onClick={()=>usageStore.refresh(p.agent)}>{quota(p.agent)} ↻</button>
      <Combinations p={p} id={id+p.agent} update={next=>change(rows.map(r=>r===p?next:r))}/>
    </div>)}
  </section>;
}
