import { Activity, Eraser, Pause, Play } from "lucide-react";
import { appCpu, clearUsageHistory, setUsagePaused, useUsage, type UsageSample } from "../../../lib/usage";

function percent(value: number | null | undefined) {
  return value == null ? "Unavailable" : `${value.toFixed(1)}%`;
}

function bytes(value: number | null | undefined) {
  if (value == null) return "Unavailable";
  return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : `${(value / 1024 ** 2).toFixed(0)} MB`;
}

function Metric({ id, label, value, detail }: { id: string; label: string; value: string; detail: string }) {
  return (
    <div id={id} className="min-w-0 rounded border border-zinc-800 bg-zinc-900/50 p-2">
      <div className="text-[10px] text-zinc-500">{label}</div>
      <div className="truncate text-sm tabular-nums text-zinc-200">{value}</div>
      <div className="text-[10px] text-zinc-500">{detail}</div>
    </div>
  );
}

function clues(sample: UsageSample) {
  const result: string[] = [];
  const native = sample.native;
  const hottest = native?.processes.find((row) => (row.cpuPercent ?? 0) >= 10);
  if (hottest) result.push(`${hottest.name} (PID ${hottest.pid}) used ${percent(hottest.cpuPercent)} of total CPU capacity. Check the matching task, agent or WebView workload.`);
  if ((native?.systemCpuPercent ?? 0) >= 85) result.push("System CPU is busy. Other applications may compete with ce-ade for CPU time.");
  if (native?.systemMemoryTotal && (native.systemMemoryUsed ?? 0) / native.systemMemoryTotal >= 0.9) result.push("System memory is above 90%. Memory pressure may cause pauses; compare process memory while closing unused workloads.");
  if ((native?.appGpuPercent ?? 0) >= 85) result.push("An app GPU engine is busy. Compare this with browser content and rendering activity.");
  if (sample.frameStalls > 0) result.push(`${sample.frameStalls} frame gap${sample.frameStalls === 1 ? "" : "s"} exceeded 50 ms in this interval. Long tasks suggest main-thread work; GPU and scheduling pressure can also delay frames.`);
  if ((sample.longTasks ?? 0) > 0) result.push(`${sample.longTasks} main-thread task${sample.longTasks === 1 ? "" : "s"} exceeded 50 ms. Use developer tools to find the responsible code.`);
  if (sample.roundTripMs > 500) result.push("The resource request took over 500 ms. This includes collection, IPC and UI scheduling time.");
  if (result.length === 0) result.push("No threshold crossed in this sample. Reproduce the slowdown with Usage visible and compare the timeline and process list.");
  return result;
}

export function UsagePanel({ visible, instance }: { visible: boolean; instance: string }) {
  const state = useUsage(visible);
  const id = `usage-${instance}`;
  const sample = state.samples.at(-1);
  const native = sample?.native;
  const processes = native?.processes ?? [];
  const resident = processes.some((row) => row.residentBytes !== null)
    ? processes.reduce((total, row) => total + (row.residentBytes ?? 0), 0) : null;
  const partial = processes.some((row) => row.residentBytes === null || row.cpuPercent === null);
  const cpu = sample ? appCpu(sample) : null;
  const history = state.samples.slice(-60);
  const points = history.map((item, index) => {
    const value = appCpu(item);
    return value === null ? null : { x: index * 100 / 59, y: 30 - Math.min(100, value) * 0.3 };
  });

  return (
    <section id={id} data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col text-xs">
      <header id={`${id}-header`} className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <Activity size={14} className="text-zinc-400" />
        <h2 className="flex-1 font-medium text-zinc-200">Usage</h2>
        <button id={`${id}-pause`} type="button" aria-label={state.paused ? "Resume usage sampling" : "Pause usage sampling"} title={state.paused ? "Resume" : "Pause"} onClick={() => setUsagePaused(!state.paused)} className="rounded p-1 text-zinc-400 hover:bg-zinc-800">
          {state.paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        <button id={`${id}-clear`} type="button" aria-label="Clear usage history" title="Clear history" onClick={clearUsageHistory} className="rounded p-1 text-zinc-400 hover:bg-zinc-800"><Eraser size={14} /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3">
        <p id={`${id}-status`} className="text-[11px] text-zinc-500">
          {state.paused ? "Paused" : state.collecting ? "Sampling every ~2 seconds" : "Sampling stopped"}
          {sample ? ` · Last ${new Date(sample.time).toLocaleTimeString()}` : " · Waiting for first sample"}
          {native ? ` · ${native.debug ? "Debug" : "Release"} PID ${native.pid}` : ""}
        </p>
        {sample?.nativeError ? <p id={`${id}-error`} role="status" className="rounded border border-amber-900 p-2 text-amber-300">Native metrics: {sample.nativeError}</p> : null}
        <div id={`${id}-metrics`} className="grid grid-cols-2 gap-2">
          <Metric id={`${id}-cpu`} label="App CPU" value={percent(cpu)} detail="App + current child processes" />
          <Metric id={`${id}-memory`} label="App resident memory" value={bytes(resident)} detail="Sum; shared pages may repeat" />
          <Metric id={`${id}-gpu`} label="App GPU" value={percent(native?.appGpuPercent)} detail="Busiest engine" />
          <Metric id={`${id}-system-cpu`} label="System CPU" value={percent(native?.systemCpuPercent)} detail="All applications" />
          <Metric id={`${id}-system-memory`} label="System memory" value={bytes(native?.systemMemoryUsed)} detail={`Total ${bytes(native?.systemMemoryTotal)}`} />
          <Metric id={`${id}-system-gpu`} label="System GPU" value={percent(native?.systemGpuPercent)} detail="Busiest engine, all apps" />
          <Metric id={`${id}-stalls`} label="UI frame gaps >50 ms" value={sample ? String(sample.frameStalls) : "Waiting"} detail={`Longest ${sample?.longestFrameMs.toFixed(0) ?? "—"} ms`} />
          <Metric id={`${id}-long-tasks`} label="Main-thread long tasks" value={sample?.longTasks == null ? "Unavailable" : String(sample.longTasks)} detail="Tasks over 50 ms, this interval" />
          <Metric id={`${id}-heap`} label="UI JavaScript heap" value={bytes(sample?.heapBytes)} detail="Runtime estimate, when exposed" />
          <Metric id={`${id}-round-trip`} label="Resource request" value={sample ? `${sample.roundTripMs.toFixed(0)} ms` : "Waiting"} detail="Collection + IPC + scheduling" />
          {(["typing", "tab", "project"] as const).map((kind) => {
            const timing = sample?.interactions[kind];
            return <Metric key={kind} id={`${id}-${kind}-latency`} label={`${kind} p95`} value={timing ? `${timing.p95Ms.toFixed(0)} ms` : "Waiting"} detail={timing ? `${timing.count} samples; max ${timing.maxMs.toFixed(0)} ms` : "Interact with the app to measure"} />;
          })}
        </div>
        <p id={`${id}-interaction-scope`} className="text-[10px] text-zinc-500">Interaction timings estimate handler-to-paint opportunity, not display latency. Project timing ends at the shell, before background loading completes.</p>
        <p id={`${id}-renderer`} className="break-words text-[10px] text-zinc-500">WebGL renderer: {sample?.renderer ?? "Waiting"}. This does not establish compositor acceleration. {native?.gpuDisabledByEnvironment ? "The WebView2 environment contains --disable-gpu." : "No environment GPU-disable flag reported."}</p>
        <p id={`${id}-scope`} className="text-[10px] leading-relaxed text-zinc-500">{native?.note ?? "UI measurements cover this window while Usage is visible. Native counters warm up over two samples."} {partial ? "Some process readings are unavailable or warming up; totals are partial." : ""} {native?.gpuNote}</p>
        <div id={`${id}-history`}>
          <h3 className="mb-2 font-medium text-zinc-300">Recent app CPU · 0–100%</h3>
          <svg id={`${id}-chart`} viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label="App CPU history; amber marks indicate frame gaps over 50 milliseconds" className="h-20 w-full rounded border border-zinc-800 bg-zinc-900/50">
            {points.map((point, index) => {
              const previous = points[index - 1];
              return point && previous && history[index].time - history[index - 1].time < 6000 ? <line key={index} x1={previous.x} y1={previous.y} x2={point.x} y2={point.y} stroke="currentColor" strokeWidth="0.6" className="text-sky-400" /> : null;
            })}
            {history.map((item, index) => item.frameStalls > 0 ? <circle key={index} cx={index * 100 / 59} cy="31" r="0.8" className="fill-amber-400" /> : null)}
          </svg>
          <p className="mt-1 text-[10px] text-zinc-500">Last 60 samples. Amber marks: UI stalls. Sampling pauses when hidden; history retains up to 120 samples.</p>
        </div>
        <div id={`${id}-clues`}>
          <h3 className="mb-2 font-medium text-zinc-300">What to investigate</h3>
          <ul className="space-y-2 text-[11px] leading-relaxed text-zinc-400">
            {sample ? clues(sample).map((clue) => <li key={clue}>{clue}</li>) : <li>Open a workload and watch for CPU, GPU or frame-time spikes.</li>}
          </ul>
          <p className="mt-2 text-[10px] text-zinc-500">These are clues, not proof of a cause. Measurements do not identify individual React components.</p>
        </div>
        <div id={`${id}-processes`}>
          <h3 className="mb-2 font-medium text-zinc-300">App processes ({processes.length})</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] tabular-nums">
              <thead className="text-zinc-500"><tr><th className="pb-2 font-normal">Process / PID</th><th className="px-2 pb-2 text-right font-normal">CPU</th><th className="pb-2 text-right font-normal">Memory</th></tr></thead>
              <tbody>{processes.map((row) => <tr id={`${id}-process-${row.pid}`} key={row.pid} className="border-t border-zinc-800/60 text-zinc-400"><td className="py-2"><span className="break-all text-zinc-300">{row.name}</span><div className="text-[10px] text-zinc-500">{row.pid}{row.pid === native?.pid ? " · app" : " · child"}</div></td><td className="whitespace-nowrap px-2 text-right">{percent(row.cpuPercent)}</td><td className="whitespace-nowrap text-right">{bytes(row.residentBytes)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
        <div id={`${id}-errors`}>
          <h3 className="mb-2 font-medium text-zinc-300">Unhandled UI errors ({state.errors.length})</h3>
          {state.errors.length ? state.errors.slice().reverse().map((error, index) => <p key={index} className="mb-2 break-words text-[11px] text-amber-300"><span className="text-zinc-500">{new Date(error.time).toLocaleTimeString()} </span>{error.message}</p>) : <p className="text-[11px] text-zinc-500">None captured while sampling. Keeps the latest 20 errors.</p>}
        </div>
      </div>
    </section>
  );
}
