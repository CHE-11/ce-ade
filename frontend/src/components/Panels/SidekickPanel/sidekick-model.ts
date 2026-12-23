import type { TranscriptItem } from "../../../lib/stores/agents";

export function planConflict(draft:{base:string;turn:string}, plan?:{markdown:string;turnId:string}) {
  return draft.base !== plan?.markdown || draft.turn !== plan.turnId;
}

export function ownsRequest(request:{turnId:string|null;agent?:string|null;session?:string|null},agent:string,name:string,turn?:string) {
  return request.turnId ? request.turnId === turn : request.agent===agent && request.session===name;
}

function record(value: unknown): Record<string,unknown> {
  return value && typeof value === "object" ? value as Record<string,unknown> : {};
}

export function delegated(items: TranscriptItem[], active?: string) {
  const rows = new Map<string,{ id:string; parent:string; status:string; label:string; result:string; turn:string }>();
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const output = record(item.rawOutput);
    // Wait responses can report outcomes for several previously spawned workers.
    for (const [child,outcome] of Object.entries(record(output.status))) {
      const key = item.turnId+"\0"+child;
      const old = rows.get(key);
      const fields = record(outcome);
      const state = ["completed","failed","cancelled","running"].find(k=>k in fields);
      if (old && state && !(state==="running" && /^(completed|failed|cancelled)$/i.test(old.status)))
        rows.set(key,{...old,status:state,result:String(fields[state]??old.result)});
    }
    const input = record(item.rawInput);
    const meta = record(item.metadata?.subagent ?? item.metadata);
    const id = meta.agentId ?? meta.agent_id ?? output.agent_id ?? output.agentId ?? output.new_thread_id;
    if (typeof id !== "string" || !id) continue;
    const key = item.turnId+"\0"+id;
    const old = rows.get(key);
    const status = String(meta.status ?? output.agent_status ?? (typeof output.status==="string" ? output.status : undefined) ?? (active === item.turnId ? "Reported" : "Unknown"));
    if (old && /^(completed|failed|cancelled|done)$/i.test(old.status) && !/^(completed|failed|cancelled|done)$/i.test(status)) continue;
    rows.set(key,{id,turn:item.turnId,parent:String(meta.parentAgentId ?? output.parent_agent_id ?? old?.parent ?? "Lead"),
      status,label:String(meta.name ?? output.nickname ?? input.description ?? old?.label ?? item.title),
      result:String(meta.summary ?? output.summary ?? old?.result ?? "")});
  }
  return [...rows.values()].map(row=>row.turn!==active && /^(running|pending|queued|in_progress|reported)$/i.test(row.status) ? {...row,status:"Unknown"} : row);
}

export function uniqueActivity<T extends {key:string;at:number}>(events:T[]) {
  return [...new Map(events.map(e=>[e.key,e])).values()].sort((a,b)=>b.at-a.at);
}

export function checkoutActions(row:{main:boolean;external:boolean;missing:boolean;locked:string|null;prunable:string|null;branch:string}, clean:boolean) {
  const protectedRow = row.main || row.external || row.missing || row.prunable !== null || row.branch.startsWith("swarm/");
  return { lock: !protectedRow && row.locked === null, unlock: !protectedRow && row.locked !== null,
    remove: !protectedRow && row.locked === null && !!row.branch && clean };
}
