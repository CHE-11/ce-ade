import type { UsageSample } from "../../../lib/usage";

export type UsageDiagnosticsState = {
  paused: boolean;
  collecting: boolean;
  samples: UsageSample[];
  errors: { time: number; message: string }[];
};

function percent(value: number | null | undefined) {
  return value == null ? "Unavailable" : `${value.toFixed(1)}%`;
}

function bytes(value: number | null | undefined) {
  if (value == null) return "Unavailable";
  return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : `${(value / 1024 ** 2).toFixed(0)} MB`;
}

function iso(time: number) {
  return new Date(time).toISOString();
}

function appCpu(sample: UsageSample) {
  const rows = sample.native?.processes;
  return rows?.some((row) => row.cpuPercent !== null)
    ? rows.reduce((total, row) => total + (row.cpuPercent ?? 0), 0)
    : null;
}

function residentBytes(sample: UsageSample) {
  const rows = sample.native?.processes ?? [];
  return rows.some((row) => row.residentBytes !== null)
    ? rows.reduce((total, row) => total + (row.residentBytes ?? 0), 0)
    : null;
}

export function usageClues(sample: UsageSample) {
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

function samplingStatus(state: UsageDiagnosticsState) {
  return state.paused ? "Paused" : state.collecting ? "Sampling every ~2 seconds" : "Sampling stopped";
}

function fence(content: string) {
  const fenceLength = (content.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3);
  const marks = "`".repeat(fenceLength);
  return `${marks}\n${content}\n${marks}`;
}

export function formatUsageDiagnostics(state: UsageDiagnosticsState, copiedAt = Date.now()) {
  const sample = state.samples.at(-1);
  const native = sample?.native;
  const processes = [...(native?.processes ?? [])].sort((left, right) =>
    (right.cpuPercent ?? -1) - (left.cpuPercent ?? -1)
    || (right.residentBytes ?? -1) - (left.residentBytes ?? -1)
    || left.pid - right.pid);
  const clues = sample ? usageClues(sample) : ["No sample yet. Open Usage, reproduce the slowdown, then copy diagnostics again."];
  const payload = {
    copiedAt: iso(copiedAt),
    paused: state.paused,
    collecting: state.collecting,
    samplingStatus: samplingStatus(state),
    sampleCount: state.samples.length,
    latest: sample ? {
      time: iso(sample.time),
      intervalMs: sample.intervalMs,
      appCpuPercent: appCpu(sample),
      appResidentBytes: residentBytes(sample),
      frameStalls: sample.frameStalls,
      longestFrameMs: sample.longestFrameMs,
      longTasks: sample.longTasks,
      heapBytes: sample.heapBytes,
      roundTripMs: sample.roundTripMs,
      renderer: sample.renderer,
      nativeError: sample.nativeError,
      interactions: sample.interactions,
      native: sample.native,
    } : null,
    history: state.samples.map((item) => ({
      time: iso(item.time),
      intervalMs: item.intervalMs,
      appCpuPercent: appCpu(item),
      appResidentBytes: residentBytes(item),
      systemCpuPercent: item.native?.systemCpuPercent ?? null,
      appGpuPercent: item.native?.appGpuPercent ?? null,
      frameStalls: item.frameStalls,
      longestFrameMs: item.longestFrameMs,
      longTasks: item.longTasks,
      heapBytes: item.heapBytes,
      roundTripMs: item.roundTripMs,
      processCount: item.native?.processes.length ?? 0,
      nativeError: item.nativeError,
    })),
    clues,
    errors: state.errors.map((error) => ({ time: iso(error.time), message: error.message })),
  };

  const lines = [
    "# ce-ade usage diagnostics",
    "",
    "Paste this into an AI coding agent to investigate ce-ade performance. Measurements are clues, not proof of a cause. They do not identify individual React components.",
    "",
    `- Copied: ${iso(copiedAt)}`,
    `- Sampling: ${samplingStatus(state)}`,
    `- Samples retained: ${state.samples.length} (history keeps up to 120)`,
    sample ? `- Last sample: ${iso(sample.time)}` : "- Last sample: waiting for first sample",
    native ? `- Process: ${native.debug ? "Debug" : "Release"} PID ${native.pid}` : "- Process: native snapshot unavailable",
    "",
    "## Latest sample",
  ];

  if (!sample) {
    lines.push("", "No usage sample has been collected yet.");
  } else {
    const partial = processes.some((row) => row.residentBytes === null || row.cpuPercent === null);
    lines.push(
      "",
      `- App CPU: ${percent(appCpu(sample))} (app + current child processes)`,
      `- App resident memory: ${bytes(residentBytes(sample))} (sum; shared pages may repeat)`,
      `- App GPU: ${percent(native?.appGpuPercent)} (busiest engine)`,
      `- System CPU: ${percent(native?.systemCpuPercent)}`,
      `- System memory: ${bytes(native?.systemMemoryUsed)} / ${bytes(native?.systemMemoryTotal)}`,
      `- System GPU: ${percent(native?.systemGpuPercent)}`,
      `- UI frame gaps >50 ms: ${sample.frameStalls} (longest ${sample.longestFrameMs.toFixed(0)} ms)`,
      `- Main-thread long tasks: ${sample.longTasks == null ? "Unavailable" : sample.longTasks}`,
      `- UI JavaScript heap: ${bytes(sample.heapBytes)}`,
      `- Resource request: ${sample.roundTripMs.toFixed(0)} ms (collection + IPC + scheduling)`,
      `- Sample interval: ${sample.intervalMs.toFixed(0)} ms`,
    );
    for (const kind of ["typing", "tab", "project"] as const) {
      const timing = sample.interactions[kind];
      lines.push(timing
        ? `- ${kind} latency: p95 ${timing.p95Ms.toFixed(0)} ms, p99 ${timing.p99Ms.toFixed(0)} ms, max ${timing.maxMs.toFixed(0)} ms, ${timing.count} samples`
        : `- ${kind} latency: no samples yet`);
    }
    lines.push(
      `- WebGL renderer: ${sample.renderer}`,
      native?.gpuDisabledByEnvironment
        ? "- GPU: the WebView2 environment contains --disable-gpu."
        : "- GPU: no environment GPU-disable flag reported.",
    );
    if (sample.nativeError) lines.push(`- Native metrics error: ${sample.nativeError}`);
    if (partial) lines.push("- Some process readings are unavailable or warming up; totals are partial.");
    lines.push(
      "",
      "Interaction timings estimate handler-to-paint opportunity, not display latency. Project timing ends at the shell, before background loading completes.",
      native?.note ?? "UI measurements cover this window while Usage is visible. Native counters warm up over two samples.",
    );
    if (native?.gpuNote) lines.push(native.gpuNote);
  }

  lines.push("", "## What to investigate", "");
  for (const clue of clues) lines.push(`- ${clue}`);

  lines.push("", `## Processes (${processes.length})`, "");
  if (!processes.length) {
    lines.push(sample ? "No process rows in the latest native snapshot." : "Waiting for a sample.");
  } else {
    lines.push("| PID | Name | Owner | CPU | Resident | Idle | Parent |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const row of processes) {
      lines.push(`| ${row.pid} | ${row.name.replaceAll("|", "\\|")} | ${(row.owner ?? "Unattributed").replaceAll("|", "\\|")} | ${row.cpuPercent == null ? "—" : `${row.cpuPercent.toFixed(1)}%`} | ${row.residentBytes == null ? "—" : bytes(row.residentBytes)} | ${row.idleSeconds == null ? "—" : `${row.idleSeconds}s`} | ${row.parentPid ?? "—"} |`);
    }
  }

  lines.push("", "## History", "");
  if (!state.samples.length) {
    lines.push("No samples retained.");
  } else {
    lines.push("| Time | App CPU | Resident | System CPU | App GPU | Frame gaps | Longest frame | Long tasks | Heap | Round trip | Processes |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const item of state.samples) {
      lines.push(`| ${iso(item.time)} | ${percent(appCpu(item))} | ${bytes(residentBytes(item))} | ${percent(item.native?.systemCpuPercent)} | ${percent(item.native?.appGpuPercent)} | ${item.frameStalls} | ${item.longestFrameMs.toFixed(0)} ms | ${item.longTasks == null ? "Unavailable" : item.longTasks} | ${bytes(item.heapBytes)} | ${item.roundTripMs.toFixed(0)} ms | ${item.native?.processes.length ?? 0} |`);
    }
  }

  lines.push("", `## Unhandled UI errors (${state.errors.length})`, "");
  if (!state.errors.length) lines.push("None captured while sampling. Keeps the latest 20 errors.");
  else for (const error of state.errors) lines.push(`- ${iso(error.time)} ${error.message}`);

  lines.push("", "## Raw JSON", "", fence(JSON.stringify(payload, null, 2)));
  return lines.join("\n");
}
