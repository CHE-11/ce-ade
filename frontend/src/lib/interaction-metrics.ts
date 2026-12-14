export type InteractionKind = "typing" | "tab" | "project";
export type InteractionMetric = { count: number; p95Ms: number; p99Ms: number; maxMs: number };

const pending = new Map<InteractionKind, number>();
const samples = new Map<InteractionKind, number[]>();

export function beginInteraction(kind: InteractionKind) {
  pending.set(kind, performance.now());
}

export function finishInteraction(kind: InteractionKind) {
  const started = pending.get(kind);
  if (started === undefined) return;
  pending.delete(kind);
  requestAnimationFrame(() => {
    setTimeout(() => {
      const duration = performance.now() - started;
      const recent = samples.get(kind) ?? [];
      samples.set(kind, [...recent.slice(-119), duration]);
    }, 0);
  });
}

export function interactionMetrics(): Partial<Record<InteractionKind, InteractionMetric>> {
  return Object.fromEntries([...samples].map(([kind, values]) => {
    const sorted = [...values].sort((left, right) => left - right);
    return [kind, { count: sorted.length, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], p99Ms: sorted[Math.ceil(sorted.length * 0.99) - 1], maxMs: sorted[sorted.length - 1] }];
  }));
}

export function clearInteractionMetrics() {
  samples.clear();
  pending.clear();
}
