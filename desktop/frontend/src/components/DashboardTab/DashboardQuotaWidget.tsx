import { ChevronDown, Gauge, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { cn } from "../../lib/cn";
import { countdown, meter, supported } from "../../lib/provider-usage";
import { usageStore } from "../../lib/provider-usage-store";
import { useChatProviders } from "../Agent/useChatProviders";
import { useClock } from "./clock";
import { writeDashboardView } from "./dashboard-view";
import { IconButton, ProviderIcon } from "./DashboardParts";

type Props = {
  id: string;
  expanded: boolean;
};

export function DashboardQuotaWidget({ id, expanded }: Props) {
  const { agents, labelOf } = useChatProviders();
  const names = useMemo(() => agents.filter((name) => supported.has(name)), [agents]);
  const membership = JSON.stringify([...names].sort());
  const readings = useSyncExternalStore(usageStore.subscribe, usageStore.snapshot);
  const [awake, setAwake] = useState(!document.hidden);
  const now = useClock(15_000);

  useEffect(() => {
    const change = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);

  useEffect(() => (expanded && awake ? usageStore.watch(JSON.parse(membership)) : undefined), [expanded, awake, membership]);

  if (!names.length) return null;

  return (
    <section id={id} aria-labelledby={`${id}-title`} className="min-w-0">
      <button
        id={`${id}-toggle`}
        type="button"
        aria-expanded={expanded}
        title="Read account usage using the enabled provider CLIs"
        onClick={() => writeDashboardView({ showOverviewLimits: !expanded })}
        className="flex min-h-7 w-full items-center gap-1.5 rounded text-left text-[12px] font-medium text-zinc-100 hover:text-zinc-50 focus-visible:outline-1 focus-visible:outline-sky-500"
      >
        <Gauge id={`${id}-icon`} size={13} className="shrink-0 text-zinc-400" />
        <span id={`${id}-title`} className="min-w-0 flex-1 truncate">Account limits</span>
        <ChevronDown id={`${id}-chevron`} size={13} className={cn("shrink-0 text-zinc-400 motion-safe:transition-transform", expanded && "rotate-180")} />
      </button>

      {expanded ? (
        <div id={`${id}-body`} className="mt-1.5 space-y-2">
          {names.map((name) => {
            const reading = readings.get(name);
            const windows = reading?.data?.windows ?? [];
            const topWindow = [...windows].sort((a, b) => (b.usedPercent ?? -1) - (a.usedPercent ?? -1))[0];
            const bar = topWindow ? meter(topWindow, false) : null;
            const pct = bar?.value ?? null;
            const reset = topWindow?.resetsAt ? countdown(topWindow.resetsAt - now) : "";
            const rowId = `${id}-${name}`;
            const statusText = reading?.loading
              ? "Checking…"
              : reading?.data && reading.data.status !== "ok"
                ? reading.data.status
                : "No active quota window";
            return (
              <div id={rowId} key={name} className="rounded-md border border-zinc-800/80 bg-zinc-900/30 px-2.5 py-2">
                <div id={`${rowId}-head`} className="flex items-center gap-1.5 text-[11px]">
                  <ProviderIcon id={`${rowId}-icon`} agent={name} className="size-3.5" />
                  <span id={`${rowId}-name`} className="min-w-0 flex-1 truncate font-medium text-zinc-200">{labelOf(name)}</span>
                  {pct !== null ? (
                    <span
                      id={`${rowId}-pct`}
                      className={cn(
                        "shrink-0 tabular-nums",
                        pct >= 85 ? "text-red-300" : pct >= 65 ? "text-amber-300" : "text-zinc-300",
                      )}
                    >
                      {Math.round(pct)}%
                    </span>
                  ) : null}
                  <IconButton
                    id={`${rowId}-refresh`}
                    icon={RefreshCw}
                    label={`Refresh ${labelOf(name)} limits`}
                    className="size-5"
                    disabled={reading?.loading}
                    onClick={() => usageStore.refresh(name)}
                  />
                </div>
                {bar && pct !== null ? (
                  <>
                    <div id={`${rowId}-track`} aria-hidden className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                      <div
                        id={`${rowId}-fill`}
                        className={cn(
                          "h-full rounded-full",
                          pct >= 85 ? "bg-red-400" : pct >= 65 ? "bg-amber-400" : "bg-sky-400",
                        )}
                        style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                      />
                    </div>
                    <p id={`${rowId}-meta`} className="mt-1 flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                      <span id={`${rowId}-window`} className="truncate">{topWindow?.label || "Quota"}</span>
                      {reset ? <span id={`${rowId}-reset`} className="shrink-0 tabular-nums">Resets {reset}</span> : null}
                    </p>
                  </>
                ) : (
                  <p id={`${rowId}-status`} className="mt-1 truncate text-[11px] text-zinc-500">
                    {statusText}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
