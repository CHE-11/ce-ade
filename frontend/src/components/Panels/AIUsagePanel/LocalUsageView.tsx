import { useEffect, useMemo, useState } from "react";
import { formatCost, formatTokens, readChatStats, sumCost, sumUsage, TOKEN_FIELDS } from "../../../lib/chat-stats";
import { currencies, localTurns, type Period } from "../../../lib/local-provider-usage";
import { stateEntries } from "../../../lib/workspace-state";

const labels = { input: "Input", output: "Output", total: "Total", thought: "Reasoning", cachedRead: "Cache read", cachedWrite: "Cache write" };
export function useLocalTurns(names: string[], period: Period, day: string, active: boolean) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!active) return;
    const change = () => setVersion(n => n + 1);
    window.addEventListener("ce-ade:chat-stats-saved", change);
    return () => window.removeEventListener("ce-ade:chat-stats-saved", change);
  }, [active]);
  return useMemo(() => active ? localTurns(stateEntries("chat-stats:"), names, period, readChatStats) : null,
    [names, period, active, version, day]);
}

export function LocalUsageView({ id, names, label, day, today }: {
  id: string; names: string[]; label: (name:string) => string; day: string; today: ReturnType<typeof useLocalTurns>;
}) {
  const [period, setPeriod] = useState<Period>("Today");
  const [open, setOpen] = useState(false);
  const other = useLocalTurns(names, period, day, open && period !== "Today" && today !== null);
  const groups = period === "Today" ? today : other;
  return <details id={id} className="space-y-3 px-3 py-3" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary id={id + "-title"} className="cursor-pointer font-medium">Local ce-ade usage</summary>
    <select id={id + "-period"} value={period} onChange={e => setPeriod(e.target.value as Period)}
      aria-label="Reporting period" className="rounded border border-zinc-700 bg-zinc-900 p-1">
      {["Today", "Last 7 days", "This month"].map((p,i) => <option id={id + "-period-" + i} key={p}>{p}</option>)}
    </select>
    {names.map((name,i) => {
      const turns = groups?.get(name);
      if (!turns?.length) return null;
      const totals = sumUsage(turns.map(t => t.usage));
      const cost = currencies(turns).size > 1 ? "Mixed currencies" : formatCost(sumCost(turns.map(t => t.cost)));
      const key = id + "-" + i;
      return <div id={key} key={name} className="space-y-1 tabular-nums">
        <h4 id={key + "-name"} className="flex flex-wrap justify-between gap-1 font-medium">{label(name)}<span id={key + "-cost"}>{cost}</span></h4>
        {TOKEN_FIELDS.map(field => (totals[field] != null || ["input","output","total"].includes(field)) &&
          <div id={key + "-" + field} key={field} className="flex justify-between text-zinc-400">{labels[field]}<span id={key + "-" + field + "-amount"}>{formatTokens(totals[field])}</span></div>)}
      </div>;
    })}
    {groups && !Array.from(groups.values()).some(t => t.length) && <p id={id + "-empty"}>No retained turns in this period.</p>}
    <p id={id + "-note"} className="text-xs text-zinc-400">Across projects, up to 200 retained turns per session. Missing reports can leave totals incomplete. These figures do not determine account limits.</p>
  </details>;
}
