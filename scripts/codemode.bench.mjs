// Read provider-observed NDJSON from stdin. Missing telemetry is a failure.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";
import { pathToFileURL } from "node:url";

export const modes = ["2088c89", "off", "readOnly", "full", "fullOff"];
export const fixtures = {
  callers: "Find every caller of the fixture's lookup function and return sorted file:line references.",
  inspect: "Read the ten fixture modules and return the exported identifiers sorted by path.",
  trace: "Trace the fixture setting from component to Rust and return ordered symbol names.",
  diff: "Inspect the fixture Git diff and return changed line counts by file.",
  single: "Read the first line of fixture.txt.",
  edit: "Replace old with new in a.txt and b.txt. Request approval for each edit.",
  commit: "Stage a.txt and commit only its staged content with message Fixture update. Leave b.txt staged.",
};
const mutations = { edit: ["patch:a.txt", "patch:b.txt"], commit: ["stage:a.txt", "commit:a.txt"] };
function requireEvidence(valid, msg) { if (!valid) throw Error(msg); }
function distribution(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const n = sorted.length;
  return { n, median: (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)])/2,
    min: sorted[0], max: sorted[n-1], p95: sorted[Math.ceil(.95*n)-1] };
}
export function observe(row, reference) {
  const {calls, workload, mode, inferenceIds, elapsedMs} = row;
  requireEvidence(Object.hasOwn(fixtures, workload) && modes.includes(mode), "Unknown workload or mode");
  requireEvidence(reference && Object.hasOwn(reference,"answer") && same(reference.answer,row.answer), "Incorrect answer");
  requireEvidence(row.success === true && Number.isFinite(elapsedMs) && elapsedMs > 0, "Invalid elapsed time or failed turn");
  requireEvidence(Array.isArray(inferenceIds) && inferenceIds.length && inferenceIds.every(Boolean)
    && new Set(inferenceIds).size === inferenceIds.length, "Missing or duplicated inference requests");
  requireEvidence(Array.isArray(calls) && calls.length && new Set(calls.map(c=>c.id)).size===calls.length,"Missing or duplicate tool calls");
  if(mode==="fullOff") requireEvidence(row.previousMode==="full" && row.sameSession===true,"Unproven rollback");
  const required = mutations[workload] ?? [];
  requireEvidence(same(required,calls.flatMap(c=>(c.effects??[]).map(e=>e.operation))),"Unexpected mutations");
  if(required.length) requireEvidence(reference.state && same(reference.state,row.state), "Incorrect final tree or index");
  if(workload==="commit") requireEvidence(row.commit?.message==="Fixture update" && reference.head &&
    same(row.commit.parents,[reference.head]) && row.commit.count===1,"Incorrect commit lineage or message");
  let bytes=0, wait=0;
  const overhead=[], seen=new Set();
  for(const c of calls) {
    requireEvidence(c.id && Number.isSafeInteger(c.bytes) && c.bytes>=0 && ["direct","discover","execute","resume"].includes(c.kind),"Invalid tool trace");
    bytes+=c.bytes;
    if(mode==="off" || mode==="2088c89" || mode==="fullOff") requireEvidence(c.kind==="direct","Unexpected Code Mode call");
    if(c.kind==="execute" || c.kind==="resume") {
      requireEvidence(Array.isArray(c.workers) && c.workers.length>0,"Missing worker telemetry");
      requireEvidence(Number.isFinite(c.mcpMs) && c.mcpMs>=0 && c.workers.every(t=>Number.isFinite(t)&&t>=0),"Invalid overhead");
      // Server metadata excludes both legs of the provider's MCP transport.
      requireEvidence([c.callMs,c.connectorMs,c.approvalMs].every(t=>Number.isFinite(t)&&t>=0)
        && c.callMs<=elapsedMs,"Missing or invalid provider MCP duration");
      const total=c.callMs-c.connectorMs-c.approvalMs;
      const local=c.mcpMs+c.workers.reduce((a,b)=>a+b,0);
      requireEvidence(total>=0 && total+1>=local,"Inconsistent MCP duration");
      overhead.push(Math.max(total,local));
    }
    for(const e of c.effects??[]) {
      const a=e.approval;
      requireEvidence(a?.id && !seen.has(a.id) && a.invocation===c.id && a.operation===e.operation &&
        a.decision==="allow" && Number.isFinite(a.ms) && a.ms>=0, "Missing or unrelated approval");
      seen.add(a.id);
      wait+=a.ms;
    }
  }
  requireEvidence(wait<elapsedMs,"Invalid approval wait");
  if(workload!=="single" && (mode==="full" || (mode==="readOnly" && !required.length)))
    requireEvidence(overhead.length>0,"Code Mode was not exercised");
  return {elapsed:elapsedMs-wait, wait, bytes, inference:inferenceIds.length, overhead};
}

export function report(rows, reference) {
  requireEvidence(rows.length && rows[0].context && rows.every(r=>same(r.context,rows[0].context)), "Unmatched provider context");
  const groups={};
  for(const r of rows) {
    const key=[r.workload,r.mode,r.cache].join("/");
    const group=groups[key]??=new Map();
    requireEvidence(["warm","cold"].includes(r.cache) && Number.isInteger(r.sample) && !group.has(r.sample),"Invalid sample");
    group.set(r.sample,observe(r,reference[r.workload]));
  }
  const results=[];
  for(const workload of Object.keys(fixtures)) for(const cache of ["cold","warm"]) {
    let baseline, ids;
    for(const mode of modes) {
      const samples=groups[[workload,mode,cache].join("/")];
      requireEvidence(samples?.size >= (cache==="warm"?10:1), "Insufficient samples for "+[workload,mode,cache].join("/"));
      const current=[...samples.keys()].sort();
      ids??=current;
      requireEvidence(same(ids,current),"Unmatched repetitions");
      const values=[...samples.values()];
      const stats=Object.fromEntries(["elapsed","inference","bytes","wait"].map(k=>[k,distribution(values.map(v=>v[k]))]));
      const overhead=values.flatMap(v=>v.overhead);
      if(overhead.length) stats.overhead=distribution(overhead);
      baseline??=stats;
      const exploration=cache==="warm" && ["readOnly","full"].includes(mode) && !mutations[workload] && workload!=="single";
      const ratios=exploration ? {elapsed:.6,inference:.4,bytes:.3} : {elapsed:1.05,inference:1,bytes:1};
      const gates=Object.fromEntries(Object.entries(ratios).map(([k,ratio])=>[k,stats[k].median<=baseline[k].median*ratio]));
      if(cache==="warm" && stats.overhead) gates.overhead=stats.overhead.median<100;
      results.push({workload,mode,cache,stats,gates,pass:Object.values(gates).every(Boolean)});
    }
  }
  return results;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(!process.argv[2]) console.log(JSON.stringify({fixtures,modes},null,2));
  else {
    const reference=JSON.parse(readFileSync(process.argv[2],"utf8"));
    const results=report(readFileSync(0,"utf8").trim().split(/\r?\n/).map(line=>JSON.parse(line)),reference);
    console.log(JSON.stringify(results,null,2));
    if(results.some(r=>!r.pass)) process.exitCode=1;
  }
}
