import { create } from "zustand";
import type { CheapProgress } from "../../../../types/git";
import { acceptCheap, cheapTotals } from "../cheap-routing";
import { usageOf } from "../chat-stats";
import { readState, writeState } from "../workspace-state";

export const useCheap = create<Record<string, CheapProgress>>(() => ({}));

export function updateCheap(next: CheapProgress) {
  const current = useCheap.getState()[next.turnId];
  if (!acceptCheap(current, next)) return;
  useCheap.setState({ [next.turnId]: next });
  writeState("cheap:" + next.turnId, next);
}

export function savedCheap(id: string, project: string | null) {
  const saved = readState<CheapProgress | null>("cheap:" + id, null);
  if (!saved || saved.project !== project || saved.turnId !== id || !Array.isArray(saved.stages)) return null;
  return saved.status === "running" ? { ...saved, status: "interrupted" as const } : saved;
}

export function totals(progress: CheapProgress) {
  return cheapTotals(progress.stages, progress.model, usageOf);
}
