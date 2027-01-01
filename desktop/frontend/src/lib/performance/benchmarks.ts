type Timing = { kind: string; at: number; ms: number };

// Analyze on request only. PerformanceObserver can deliver earlier operations
// after the frame sample, so use timestamp overlap rather than insertion order.
export function stallReport(samples: readonly Timing[], threshold = 50, period = 5000, tolerance = 500) {
  if (![threshold, period, tolerance].every(Number.isFinite) ||
      threshold <= 0 || tolerance < 0 || period <= tolerance) throw new RangeError("Invalid stall window");
  const frames = samples.filter(s => s.kind === "frame" && s.ms >= threshold)
    .sort((a, b) => a.at - b.at).slice(-120);
  const operations = samples.filter(s => s.kind !== "frame").sort((a, b) => a.at - b.at);
  const stalls = frames.map(({ at, ms }) => {
    const overlap = new Set<string>();
    for (const op of operations) {
      if (op.at >= at + ms) break;
      if (op.at + op.ms > at || op.at === at) overlap.add(op.kind);
    }
    return { at, ms, operations: [...overlap] };
  });
  // Count the longest chain for each operation, allowing unrelated slow
  // frames between occurrences. A pair alone is weak evidence of recurrence.
  const chains = new Map<string, { at: number; length: number }[]>();
  const longest = new Map<string, number>();
  for (const stall of stalls) {
    for (const kind of ["frame", ...stall.operations]) {
      const history = chains.get(kind) ?? [];
      let length = 1;
      for (const prior of history) {
        if (Math.abs(stall.at - prior.at - period) <= tolerance) length = Math.max(length, prior.length + 1);
      }
      history.push({ at: stall.at, length });
      chains.set(kind, history);
      if (length >= 3) longest.set(kind, Math.max(length, longest.get(kind) ?? 0));
    }
  }
  return { threshold, period, tolerance, stalls, recurring: Object.fromEntries(longest) };
}

export function summarize(samples: readonly Timing[], hz: number) {
  if (!Number.isFinite(hz) || hz <= 0) throw new RangeError("Expected a positive display refresh rate");
  const budget = 1000 / hz;
  const groups = new Map<string, number[]>();
  let missedFrames = 0;
  let longTasks = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const { kind, at, ms } of samples) {
    first = Math.min(first, at);
    last = Math.max(last, at + ms);
    const values = groups.get(kind) ?? [];
    values.push(ms);
    groups.set(kind, values);
    if (kind === "frame") missedFrames += Math.max(0, Math.round(ms / budget) - 1);
    if (kind.startsWith("longtask.") && ms > 50) longTasks++;
  }
  const timings = Object.fromEntries(Array.from(groups, ([kind, values]) => {
    values.sort((a, b) => a - b);
    const percentile = (p: number) => values[Math.ceil(values.length * p) - 1];
    return [kind, { count: values.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: percentile(1) }];
  }));
  return { hz, spanMs: samples.length ? last - first : 0, missedFrames, longTasks, timings };
}
