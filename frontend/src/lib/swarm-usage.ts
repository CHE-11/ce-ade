import type { SwarmSnapshot } from "../../../types/git";

/** A reconnect response and live events can arrive in either order. */
export function acceptRevision(run: {turnId:string; revision:number; ended?:number} | undefined, update:{turnId:string; revision:number}) {
  return !!run && run.ended == null && run.turnId === update.turnId && update.revision > run.revision;
}

export function childOwner(id:string) {
  return id.match(/^swarm-(turn-[\w-]+)-\d+-\d+$/)?.[1] ?? null;
}

export function countTokens(u:{total:number|null;input:number|null;output:number|null}|undefined) {
  return u?.total ?? (u?.input!=null && u.output!=null ? u.input+u.output : null);
}

export type Sample = { role: "planner" | "worker" | "review"; tokens: number };
type Workers = SwarmSnapshot["workers"];

export function sessionSamples(workers: Workers, usage: Record<string, Parameters<typeof countTokens>[0]>) {
  const samples: Sample[] = [];
  workers.forEach((w, i) => {
    const tokens = countTokens(usage[w.id]);
    if (w.state === "done" && tokens && tokens > 0 && Number.isFinite(tokens)) {
      samples.push({role: i === 0 ? "planner" : w.reviewFor != null ? "review" : "worker", tokens});
    }
  });
  return samples;
}

// One session per assignment, including one review per author even for a batch.
// The planner has already run when the user inspects the dispatch queue.
export function queuedSessions(workers: Workers) {
  const queued = workers.filter(w => w.state === "queued");
  const authors = queued.filter(w => w.reviewFor == null);
  return { planner: 0, worker: authors.length,
    review: queued.length - authors.length + authors.filter(w => w.task.file).length };
}

export function delegationEstimate(provider: string, samples: Sample[], counts: Record<Sample["role"], number>) {
  // First-run reference from the live two-author fixture, excluding the lead.
  const reference = provider === "codex" ? {planner:14887, worker:14637, review:24278} : null;
  const history = samples.filter(s => Number.isFinite(s.tokens) && s.tokens > 0);
  const sessions = counts.planner + counts.worker + counts.review;
  if (!history.length && !reference) return { sessions, tokens: null, sampleCount: 0 };
  let tokens = 0;
  for (const role of ["planner", "worker", "review"] as const) {
    const matching = history.filter(s => s.role === role);
    const values = (matching.length ? matching : history).map(s => s.tokens).sort((a,b) => a-b);
    const middle = Math.floor(values.length / 2);
    const median = !values.length ? reference?.[role] ?? 0 : values.length % 2
      ? values[middle] : (values[middle-1] + values[middle]) / 2;
    tokens += counts[role] * median;
  }
  return { sessions, tokens: Math.round(tokens), sampleCount: history.length };
}

export type Measurement = {
  tokens: number | null;
  cost: { amount:number; currency:string } | null;
  durationMs:number;
};

export function measure(attempts: string[], usage: Record<string,Parameters<typeof countTokens>[0]>,
    costs: Record<string,Measurement["cost"]>, durationMs:number): Measurement {
  const ids = [...new Set(attempts)];
  const values = ids.map(id => countTokens(usage[id]));
  const currency = costs[ids[0]]?.currency;
  const cost = currency && ids.every(id => costs[id]?.currency === currency)
    ? {currency, amount:ids.reduce((sum,id)=>sum+costs[id]!.amount,0)} : null;
  return {durationMs, cost, tokens:values.length && values.every(v=>v!=null) ? values.reduce((sum,n)=>sum+n,0) : null};
}

export function comparison(single: Measurement, swarm: Measurement) {
  const tokens = single.tokens != null && swarm.tokens != null ? single.tokens - swarm.tokens : null;
  const amount = single.cost && swarm.cost && single.cost.currency===swarm.cost.currency
    ? single.cost.amount - swarm.cost.amount : null;
  return { tokens, amount, ms:single.durationMs - swarm.durationMs };
}
