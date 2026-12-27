import { useMemo, useSyncExternalStore } from "react";
import { dashboardSnapshot, readDashboardView, subscribeDashboardView } from "./dashboard-view";

export function useDashboardView() {
  const saved = useSyncExternalStore(subscribeDashboardView, dashboardSnapshot, dashboardSnapshot);
  return useMemo(() => readDashboardView(saved), [saved]);
}
