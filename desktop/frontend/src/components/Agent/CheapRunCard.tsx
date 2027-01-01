import { useMemo } from "react";
import { Coins } from "lucide-react";
import { cn } from "../../lib/cn";
import { savedCheap, totals, useCheap } from "../../lib/stores/cheap";
import { usageOf } from "../../lib/chat-stats";

const money = (value: number) => "$" + value.toFixed(5);

export function CheapRunCard({ id, project, turn, live = false }: {
  id: string; project: string | null; turn: string; live?: boolean;
}) {
  const current = useCheap(state => state[turn]);
  const saved = useMemo(() => current || turn === "history" ? null : savedCheap(turn, project), [current, turn, project]);
  const run = current ?? saved;
  if (!run || run.project !== project || (run.status === "running") !== live) return null;
  const { stages, model, thinking, status, worker, fallback } = run;
  const { estimate, usage, reported } = totals(run);
  const active = stages.at(-1);
  const delta = estimate ? estimate.baseline - estimate.cost : 0;
  return (
    <section id={id} aria-label="Cheap mode" className={cn("my-2 rounded-lg border border-zinc-700/80 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400", live && "mx-3 shrink-0")}>
      <details id={id + "-details"}>
        <summary id={id + "-summary"} className="flex cursor-pointer flex-wrap items-center gap-2 rounded focus-visible:outline-emerald-400">
          <Coins size={14} className="text-emerald-400" />
          <span id={id + "-phase"} role="status" className="font-medium text-zinc-200">Cheap · {live ? active?.phase ?? "Choosing model" : status}</span>
          <span id={id + "-count"}>{stages.filter(s => s.status === "done").length} stages complete</span>
          {live && active && <span id={id + "-assignment"}>{active.model ?? "Default"} · {active.thinking ?? "Default"}</span>}
          <span id={id + "-more"} className="ml-auto text-emerald-400">Details</span>
        </summary>
        <div id={id + "-body"} className="mt-2 max-h-48 space-y-1.5 overflow-auto break-words">
          {stages.map((stage, index) => {
            const tokens = usageOf(stage.usage);
            return <div id={id + "-stage-" + index} key={index} className="border-t border-zinc-800 pt-1">
              <span id={id + "-name-" + index} className="text-zinc-200">{stage.phase} · {stage.status}</span>
              <div id={id + "-model-" + index}>{stage.model ?? "Default"} · {stage.thinking ?? "Default thinking"}</div>
              {stage.verification && <div id={id + "-checks-" + index} className={cn(stage.verification === "Passed" ? "text-emerald-400" : "text-amber-300")}>Reported checks · {stage.verification}</div>}
              {tokens && <div id={id + "-usage-" + index}>{tokens.input ?? "?"} in · {tokens.output ?? "?"} out · {tokens.cachedRead ?? "?"} cached · {tokens.thought ?? "?"} reasoning</div>}
            </div>;
          })}
          {reported > 0 && <p id={id + "-tokens"}>{usage.total?.toLocaleString() ?? "Unknown"} tokens reported across {reported} of {stages.length} stages</p>}
          {estimate && <p id={id + "-estimate"}>Estimated API cost {money(estimate.cost)} · {money(estimate.baseline)} at the maximum model’s rates ({money(Math.abs(delta))} {delta >= 0 ? "less" : "more"}). Same token counts at standard rates. Actual Agent usage, caching and subscription billing may differ.</p>}
        </div>
      </details>
      <p id={id + "-limits"} className="mt-1 break-words">Max {model ?? "Provider default"} · {thinking ?? "Default thinking"}{worker && " · Worker " + worker}</p>
      {run.estimatedTier && <p id={id + "-tier"} className="text-amber-300">Estimated from model names · Comparable prices unavailable</p>}
      {fallback && <p id={id + "-fallback"} className="mt-1 break-words text-amber-300">Using selected model · {fallback}</p>}
    </section>
  );
}
