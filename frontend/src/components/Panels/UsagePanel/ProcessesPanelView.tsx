import { Combobox } from "@/components/Combobox";
import { useState } from "react";
import type { NativeUsage } from "../../../lib/usage";

function duration(seconds: number | null) {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

function memory(bytes: number | null) {
  return bytes == null ? "—" : `${(bytes / 1048576).toFixed(1)} MiB`;
}

const sorting = { residentBytes: "Memory", cpuPercent: "CPU", idleSeconds: "CPU idle" };

export function ProcessesPanelView({ id, native, waiting }: {
  id: string;
  native: NativeUsage | undefined | null;
  waiting: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<keyof typeof sorting>("residentBytes");
  const needle = query.trim().toLowerCase();
  const rows = (native?.processes ?? []).filter(row =>
    `${row.name} ${row.pid} ${row.owner ?? "Unattributed"}`.toLowerCase().includes(needle)
  ).sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || a.pid - b.pid);
  const total = rows.reduce((sum, row) => sum + (row.residentBytes ?? 0), 0);
  const control = "h-7 min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 text-zinc-200 focus-visible:outline focus-visible:outline-sky-500";
  return (
    <div id={`${id}-processes`} className="@container">
      <div className="flex flex-wrap gap-2">
        <input type="search" id={`${id}-process-filter`} aria-label="Filter by process, PID or owner"
          placeholder="Process, PID or owner" className={`${control} flex-1 basis-36`}
          value={query} onChange={event => setQuery(event.target.value)} />
        <Combobox aria-label="Sort processes by highest value" value={sort}
          onValueChange={picked => setSort(picked as keyof typeof sorting)}>
          {Object.entries(sorting).map(([key, label]) => <option value={key} key={key}>{label} ↓</option>)}
        </Combobox>
      </div>
      <p className="my-2 text-[11px] leading-relaxed text-zinc-400">
        CPU idle measures observed time without CPU use. Waiting servers may still be needed.
        A dash means unavailable or warming up. Detached processes may be missing.
      </p>
      {rows.length ? <>
        <p className="mb-2 font-medium tabular-nums text-zinc-300">
          {rows.length} of {native?.processes.length} · {rows.some(r => r.residentBytes != null) ? memory(total) : "—"} resident
          {rows.some(r => r.residentBytes == null) && " (partial)"}
        </p>
        <p className="mb-2 text-[11px] text-zinc-400">Shared pages may count more than once.</p>
        <ul className="divide-y divide-zinc-800">
          {rows.map(row => (
            <li key={row.pid} id={`${id}-process-${row.pid}`} className="grid min-w-0 gap-1 py-2 @xl:grid-cols-[minmax(0,1fr)_auto] @xl:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="break-all font-medium text-zinc-200">{row.name}</span>
                  <span className="text-[10px] tabular-nums text-zinc-400">PID {row.pid}{row.parentPid ? ` · Parent ${row.parentPid}` : ""}</span>
                </div>
                <div className="break-all text-[11px] text-zinc-400">{row.owner ?? "Unattributed"}</div>
              </div>
              <div className="flex flex-wrap justify-between gap-x-2 text-[11px] tabular-nums text-zinc-400 @xl:text-right">
                <span className="text-zinc-200 @xl:w-24">{memory(row.residentBytes)}</span>
                <span className="@xl:w-20">CPU {row.cpuPercent == null ? "—" : `${row.cpuPercent.toFixed(1)}%`}</span>
                <span className="@xl:w-20">Idle {duration(row.idleSeconds)}</span>
              </div>
            </li>
          ))}
        </ul>
      </> : <p role="status" className="py-4 text-zinc-400">
        {waiting ? "Waiting for a sample…" : native?.processes.length ? "No matches. Clear the filter to see all processes." : native?.note ?? "Process data unavailable. Sampling retries automatically when active."}
      </p>}
    </div>
  );
}
