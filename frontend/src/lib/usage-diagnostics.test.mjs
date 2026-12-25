import assert from "node:assert/strict";
import test from "node:test";
import { formatUsageDiagnostics, usageClues } from "../components/Panels/LogsPanel/usageDiagnostics.ts";

const native = {
  pid: 42,
  debug: true,
  systemCpuPercent: 91,
  systemMemoryUsed: 15 * 1024 ** 3,
  systemMemoryTotal: 16 * 1024 ** 3,
  appGpuPercent: 12,
  systemGpuPercent: 20,
  gpuNote: "GPU counters cover this process tree.",
  gpuDisabledByEnvironment: false,
  note: "Native counters warm up over two samples.",
  processes: [
    { pid: 7, name: "helper", cpuPercent: 1.2, parentPid: 42, owner: "MCP tasks · repo", idleSeconds: 4, residentBytes: 20 * 1024 ** 2 },
    { pid: 42, name: "ce-ade.exe", cpuPercent: 18.4, parentPid: null, owner: null, idleSeconds: 0, residentBytes: 180 * 1024 ** 2 },
  ],
};

const sample = {
  time: Date.parse("2026-12-25T20:00:00.000Z"),
  native,
  nativeError: null,
  intervalMs: 2010,
  frameStalls: 2,
  longestFrameMs: 84,
  longTasks: 1,
  heapBytes: 64 * 1024 ** 2,
  roundTripMs: 40,
  interactions: { typing: { count: 8, p95Ms: 32, p99Ms: 40, maxMs: 48 } },
  renderer: "ANGLE",
};

test("usage clues flag a hot process, busy system CPU, memory pressure and UI stalls", () => {
  const clues = usageClues(sample);
  assert.match(clues.join("\n"), /ce-ade\.exe \(PID 42\) used 18\.4%/);
  assert.match(clues.join("\n"), /System CPU is busy/);
  assert.match(clues.join("\n"), /System memory is above 90%/);
  assert.match(clues.join("\n"), /2 frame gaps exceeded 50 ms/);
  assert.match(clues.join("\n"), /1 main-thread task exceeded 50 ms/);
});

test("copied diagnostics include agent instructions, metrics, processes, history and errors", () => {
  const text = formatUsageDiagnostics({
    paused: false,
    collecting: true,
    samples: [sample],
    errors: [{ time: Date.parse("2026-12-25T20:00:01.000Z"), message: "Unhandled window error" }],
  }, Date.parse("2026-12-25T20:00:02.000Z"));

  assert.match(text, /^# ce-ade usage diagnostics/);
  assert.match(text, /Paste this into an AI coding agent/);
  assert.match(text, /Sampling every ~2 seconds/);
  assert.match(text, /Debug PID 42/);
  assert.match(text, /App CPU: 19\.6%/);
  assert.match(text, /typing latency: p95 32 ms/);
  assert.match(text, /ce-ade\.exe/);
  assert.match(text, /MCP tasks · repo/);
  assert.match(text, /Unhandled window error/);
  assert.match(text, /```\n\{/);
  const json = JSON.parse(text.slice(text.indexOf("{\n"), text.lastIndexOf("}") + 1));
  assert.equal(json.latest.native.pid, 42);
  assert.equal(json.history.length, 1);
  assert.equal(json.errors[0].message, "Unhandled window error");
  assert.equal(json.clues.length > 0, true);
});

test("copied diagnostics still explain an empty usage history", () => {
  const text = formatUsageDiagnostics({ paused: true, collecting: false, samples: [], errors: [] }, Date.parse("2026-12-25T20:00:02.000Z"));
  assert.match(text, /Paused/);
  assert.match(text, /waiting for first sample/);
  assert.match(text, /No usage sample has been collected yet/);
  assert.match(text, /No sample yet/);
});
