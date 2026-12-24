// Offline analysis of sanitized per-turn measurements, without prompts or source text.
import { stats, tasks } from "./code-graph-benchmark.mjs";

function requireValue(ok, field) {
  if (!ok) throw Error("Invalid graph trial " + field);
}
const duration = n => Number.isFinite(n) && n >= 0;
const count = n => Number.isSafeInteger(n) && n >= 0;

export function measureTurn({elapsedMs, inferenceMs = null, transportMs=null, inputTokens = null, cachedTokens=null, outputTokens=null, correct, calls}) {
  requireValue(duration(elapsedMs) && typeof correct === "boolean", "outcome");
  requireValue(inferenceMs === null || (duration(inferenceMs) && inferenceMs <= elapsedMs), "inference");
  requireValue([inputTokens,cachedTokens,outputTokens].every(v=>v===null||count(v)), "tokens");
  requireValue(transportMs===null||duration(transportMs)&&transportMs<=elapsedMs,"transport");
  const unique = new Map();
  for (const {id,start,end,bytes,kind="unknown",members=0} of calls) {
    requireValue(count(members)&&["graph","search","read","readMany","unknown"].includes(kind),"kind");
    requireValue(typeof id === "string" && id.length && duration(start) && start <= end &&
      duration(end) && end <= elapsedMs && count(bytes), "call");
    const old = unique.get(id);
    requireValue(!old || (old.start === start && old.end === end && old.bytes === bytes && old.kind===kind && old.members===members), "duplicate");
    unique.set(id,{start,end,bytes,kind,members});
  }
  let localMs = 0, until = 0, sourceBytes = 0;
  for (const {start,end,bytes} of [...unique.values()].sort((a,b)=>a.start-b.start)) {
    localMs += Math.max(0,end-Math.max(until,start));
    until = Math.max(until,end);
    sourceBytes += bytes;
  }
  const counts={graph:0,search:0,read:0,readMany:0,unknown:0,readManyMembers:0};
  for(const {kind,members} of unique.values()){
    counts[kind]++;
    if(kind==="readMany") counts.readManyMembers+=members;
  }
  return {elapsedMs,localMs,inferenceMs,transportMs,inputTokens,cachedTokens,outputTokens,sourceBytes,...counts,discoveryCalls:unique.size,correct:Number(correct)};
}

// Compare one investigation and cache condition at a time. Null telemetry stays unavailable.
export function compareTrials(rows) {
  const keys = ["task","digest","provider","model","cache","machine","profile","permissions","codeMode","promptHash"];
  const pairs = new Map();
  const outcomes={failed:0,cancelled:0,incorrect:0};
  for (const row of rows) {
    requireValue(keys.every(k=>typeof row[k] === "string" && row[k].length && row[k]===rows[0][k]),"conditions");
    requireValue(tasks.some(([id])=>id===row.task) && count(row.sample) && typeof row.enabled==="boolean","identity");
    const pair = pairs.get(row.sample) ?? {};
    const mode = row.enabled ? "graph" : "control";
    requireValue(!pair[mode],"repeated sample");
    const outcome=row.outcome??"completed";
    requireValue(["completed","failed","cancelled"].includes(outcome),"outcome");
    if(outcome!=="completed") outcomes[outcome]++;
    else if(!row.correct) outcomes.incorrect++;
    pair[mode] = measureTurn({...row,correct:outcome==="completed"&&row.correct});
    pairs.set(row.sample,pair);
  }
  const trials = [...pairs.values()];
  requireValue(trials.length>=10 && trials.every(p=>p.graph && p.control),"pairs");
  const summary = {};
  for (const key of Object.keys(trials[0].control)) {
    const metric = mode => {
      const values = trials.map(p=>p[mode][key]);
      return values.includes(null) ? null : stats(values);
    };
    const control = metric("control"), graph = metric("graph");
    summary[key] = {control,graph,reduction:control?.median && graph ? 1-graph.median/control.median : null};
  }
  const accuracy = mode=>trials.reduce((n,p)=>n+p[mode].correct,0)/trials.length;
  const controlAccuracy=accuracy("control"), graphAccuracy=accuracy("graph");
  return {summary,controlAccuracy,graphAccuracy,outcomes,
    meetsTargets:!outcomes.failed && !outcomes.cancelled && graphAccuracy>=controlAccuracy && graphAccuracy>0 &&
      summary.discoveryCalls.reduction>=0.5 && summary.sourceBytes.reduction>=0.4 &&
      summary.elapsedMs.reduction>=0.4};
}
