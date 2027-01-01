import { useMemo, useSyncExternalStore } from "react";
import { useConnect } from "@/lib/stores/connect";
import { projectsTreeSnapshot, readProjectsTreeView, subscribeProjectsTreeView } from "./projects-tree-view";

export function useProjectsTreeView() {
  const saved = useSyncExternalStore(subscribeProjectsTreeView, projectsTreeSnapshot, projectsTreeSnapshot);
  return useMemo(() => readProjectsTreeView(saved), [saved]);
}

export function useComputerViewAvailable() {
  return useConnect(state => !!state.view?.relay.trim() && state.view.devices.some(device => device.role === "agent"));
}
