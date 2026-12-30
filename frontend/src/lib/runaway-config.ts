import type { ProviderUsage, RunawayConfig, RunawayProvider } from "../../../types/git";

export function move<T>(rows: T[], index: number, to: number) {
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return rows;
  const copy = rows.slice();
  copy.splice(to, 0, ...copy.splice(index, 1));
  return copy;
}

export function quotaLeft(data?: ProviderUsage) {
  if (data?.status !== "ok") return null;
  const used = data.windows.flatMap(w => {
    if (w.unlimited || ["extra","pay-as-you-go"].includes(w.id)) return [];
    return w.usedPercent ?? (w.used != null && w.limit && w.limit > 0 ? w.used * 100 / w.limit : []);
  });
  return used.length ? Math.max(0, 100 - Math.max(...used)) : null;
}

export function invalidProvider(p: RunawayProvider) {
  const n = p.combos.length;
  if (n < 1 || n > 10 || !p.combos[p.star]) return "Choose 1–10 combinations and a star.";
  if (p.combos.some(c => !c.model.trim())) return "Choose a model for each combination.";
  if (new Set(p.combos.map(c => JSON.stringify([c.model,c.thinking]))).size !== n) return "Remove duplicate combinations.";
  return "";
}

export function invalidSetup(config: RunawayConfig) {
  if (!config.providers.length) return "Add a provider to begin.";
  for (const p of config.providers) {
    const reason = invalidProvider(p);
    if (reason) return reason;
  }
  if (!config.goals.length || config.goals.some(g => !g.text.trim() || !g.targets.length)) return "Describe the work and choose a folder for each goal.";
  return "";
}

export function newer(current: {revision:number} | null, next: {revision:number} | null) {
  return !!next && (!current || next.revision > current.revision);
}
