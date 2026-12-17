import { useMemo, useSyncExternalStore } from "react";
import { projectsTreeSnapshot, readProjectsTreeView, subscribeProjectsTreeView } from "./projects-tree-view";

export function useProjectsTreeView() {
  const saved = useSyncExternalStore(subscribeProjectsTreeView, projectsTreeSnapshot, projectsTreeSnapshot);
  return useMemo(() => readProjectsTreeView(saved), [saved]);
}
