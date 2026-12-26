import { useMemo, useSyncExternalStore } from "react";
import { projectsTabSnapshot, readProjectsTabView, subscribeProjectsTabView } from "./projects-tab-view";

export function useProjectsTabView() {
  const saved = useSyncExternalStore(subscribeProjectsTabView, projectsTabSnapshot, projectsTabSnapshot);
  return useMemo(() => readProjectsTabView(saved), [saved]);
}
