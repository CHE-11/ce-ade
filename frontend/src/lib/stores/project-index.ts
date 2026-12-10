import { create } from "zustand";
import type { IndexStatus } from "../../../../types/workbench";

type ProjectIndexStore = {
  status: IndexStatus | null;
  setStatus: (status: IndexStatus | null) => void;
};

export const useProjectIndex = create<ProjectIndexStore>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));

/** Copy for the status bar and the @ menu while the project walk is still running. */
export function indexingLabel(status: IndexStatus | null) {
  if (!status || status.count <= 0) return "Indexing…";
  return `Indexing ${status.count.toLocaleString()} files…`;
}
