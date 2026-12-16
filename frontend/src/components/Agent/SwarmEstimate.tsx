import { cn } from "../../lib/cn";
import { previousSamples, useSwarmSamples } from "../../lib/stores/swarm";
import { delegationEstimate } from "../../lib/swarm-usage";

export function SwarmEstimate({id, provider, counts, budget, spent = 0}: {
  id: string;
  provider: string;
  counts: {planner: number; worker: number; review: number};
  budget: number;
  spent?: number;
}) {
  const history = useSwarmSamples(s => s[provider]) ?? previousSamples(provider);
  const {tokens, sessions, sampleCount} = delegationEstimate(provider, history, counts);
  if (!sessions) return null;
  const over = budget > 0 && tokens != null && spent + tokens > budget;
  const source = sampleCount ? `Based on ${sampleCount} recent ${provider} sessions.`
    : tokens != null ? "Based on a small Codex benchmark." : "Waiting for provider usage history.";
  return <span id={id} className={cn("block text-[11px] font-normal", over ? "text-amber-300" : "text-zinc-400")}
    title={source + " Excludes the lead, retries and follow-ups. Actual usage depends on model and context."}>
    {counts.planner ? "Example" : "Queued"} · {counts.planner ? "planner + " : ""}{counts.worker} worker{counts.worker === 1 ? "" : "s"}
    {counts.review > 0 && ` + ${counts.review} review${counts.review === 1 ? "" : "s"}`}
    {tokens != null ? ` · ~${tokens.toLocaleString()} extra tokens` : ` · ${sessions} extra sessions`}
    {over && " · Above team target"}
  </span>;
}
